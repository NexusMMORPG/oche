/** The 3D board. One unit is 100 mm; the face of the board is the plane z = 0. */
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { R, SEGMENTS, type Hit, type Point } from '../game/board.ts';
import type { Target } from '../game/engine.ts';
import { reducedMotion, type PlacedDart } from './types.ts';

const U = 0.01, RAD = Math.PI / 180, THICK = 0.38;

export class BoardScene {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(30, 1, 0.1, 100);
  private controls: OrbitControls;
  private darts: { hit: Hit; mesh: THREE.Group }[] = [];
  private targetGroup = new THREE.Group();
  private reticle: THREE.Group;
  private wall: THREE.Mesh;
  private resize: ResizeObserver;
  private distance = 12;
  private pose: 'front' | 'inspect' | 'free' = 'front';
  private flights: ((now: number) => boolean)[] = [];
  private raf = 0;
  private dirty = 2;
  private spin = false;

  constructor(private host: HTMLElement) {
    const r = (this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true }));
    r.shadowMap.enabled = true; r.shadowMap.type = THREE.PCFShadowMap;
    r.toneMapping = THREE.ACESFilmicToneMapping; r.toneMappingExposure = 0.82;
    host.appendChild(r.domElement);

    const pm = new THREE.PMREMGenerator(r);
    this.scene.environment = pm.fromScene(new RoomEnvironment(), 0.04).texture; this.scene.environmentIntensity = 0.55; pm.dispose();
    const sun = new THREE.DirectionalLight(0xfff4e6, 2.6);
    sun.position.set(-3.5, 6.5, 8); sun.castShadow = true; sun.shadow.mapSize.set(2048, 2048); sun.shadow.radius = 6; sun.shadow.bias = -0.0004;
    Object.assign(sun.shadow.camera, { left: -4, right: 4, top: 4, bottom: -4, near: 1, far: 18 });
    this.scene.add(sun);

    this.wall = new THREE.Mesh(new THREE.PlaneGeometry(40, 40), new THREE.ShadowMaterial({ opacity: 0.26 }));
    this.wall.position.z = -THICK; this.wall.receiveShadow = true;
    this.scene.add(this.wall, buildBoard(r.capabilities.getMaxAnisotropy()), this.targetGroup);
    this.reticle = buildReticle(); this.reticle.visible = false; this.scene.add(this.reticle);

    this.controls = new OrbitControls(this.camera, r.domElement);
    Object.assign(this.controls, { enablePan: false, enableDamping: true, minAzimuthAngle: -1.25, maxAzimuthAngle: 1.25, minPolarAngle: 0.5, maxPolarAngle: 2.4, enabled: false });
    this.controls.addEventListener('start', () => { this.pose = 'free'; this.touch(); });
    this.controls.addEventListener('change', () => this.touch());

    this.resize = new ResizeObserver(() => this.fit()); this.resize.observe(host); this.fit();
    this.camera.position.copy(this.home());
    this.raf = requestAnimationFrame(this.frame);
  }

  private touch() { this.dirty = 3; }

  private fit() {
    const w = this.host.clientWidth || 1, h = this.host.clientHeight || 1;
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2)); this.renderer.setSize(w, h);
    this.camera.aspect = w / h;
    // Far enough back for the whole board to fit the shorter side.
    this.distance = 2.72 / Math.tan((this.camera.fov / 2) * RAD) / Math.min(1, w / h);
    this.controls.minDistance = this.distance * 0.3; this.controls.maxDistance = this.distance * 1.4;
    this.camera.updateProjectionMatrix();
    if (this.pose !== 'free') this.camera.position.copy(this.home());
    this.touch();
  }

  private home(now = 0) {
    const d = this.distance;
    if (this.pose === 'inspect') return new THREE.Vector3(d * 0.5, d * 0.12, d * 0.72);
    if (this.spin) return new THREE.Vector3(Math.sin(now / 3200) * d * 0.45, d * 0.1, d * 0.92);
    return new THREE.Vector3(0, 0, d);
  }

  private frame = (now: number) => {
    this.raf = requestAnimationFrame(this.frame);
    if (this.flights.length) { this.flights = this.flights.filter((f) => f(now)); this.touch(); }
    if (this.pose !== 'free') {
      const to = this.home(now), gap = this.camera.position.distanceTo(to);
      if (gap > 0.002) { this.camera.position.lerp(to, reducedMotion() ? 1 : 0.07); this.touch(); }
      this.camera.lookAt(0, 0, 0);
    } else this.controls.update();
    if (this.dirty > 0) { this.dirty--; this.renderer.render(this.scene, this.camera); }
  };

  setSpin(on: boolean) { this.spin = on && !reducedMotion(); this.touch(); }
  setOrbit(on: boolean) { this.controls.enabled = on; if (!on && this.pose === 'free') this.pose = 'front'; this.touch(); }
  setInspect(on: boolean) { if (this.pose !== 'free') this.pose = on ? 'inspect' : 'front'; this.touch(); }

  toBoard(clientX: number, clientY: number): Point | null {
    const b = this.renderer.domElement.getBoundingClientRect(), ray = new THREE.Raycaster(), p = new THREE.Vector3();
    this.camera.updateMatrixWorld();
    ray.setFromCamera(new THREE.Vector2(((clientX - b.left) / b.width) * 2 - 1, 1 - ((clientY - b.top) / b.height) * 2), this.camera);
    return ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 0, 1), 0), p) ? { x: p.x / U, y: p.y / U } : null;
  }

  setReticle(p: Point | null) {
    this.reticle.visible = !!p; if (p) this.reticle.position.set(p.x * U, p.y * U, 0.05); this.touch();
  }

  setTargets(list: Target[]) {
    for (const c of [...this.targetGroup.children] as THREE.Mesh[]) { c.geometry.dispose(); this.targetGroup.remove(c); }
    for (const t of list) {
      const m = new THREE.Mesh(bedGeometry(t), TARGET); m.position.z = 0.012; this.targetGroup.add(m);
    }
    this.touch();
  }

  /** Makes the darts in the board match the list. Darts that flew in already are kept as they are. */
  setDarts(list: PlacedDart[]) {
    this.darts = this.darts.filter((d) => { const keep = list.some((l) => l.hit === d.hit); if (!keep) this.scene.remove(d.mesh); return keep; });
    for (const l of list) if (!this.darts.some((d) => d.hit === l.hit)) {
      const mesh = buildDart(l.color); rest(mesh, l.hit); this.scene.add(mesh); this.darts.push({ hit: l.hit, mesh });
    }
    this.touch();
  }

  fly(hit: Hit, color: string): Promise<void> {
    const mesh = buildDart(color), end = buildDart(color); rest(end, hit);
    this.scene.add(mesh); this.darts.push({ hit, mesh });
    if (reducedMotion()) { rest(mesh, hit); this.touch(); return Promise.resolve(); }
    const from = new THREE.Vector3(hit.x * U * 0.3 + 0.5, hit.y * U * 0.3 - 1.4, this.distance * 0.82), to = end.position, q = end.quaternion.clone();
    const start = performance.now(), time = 330;
    return new Promise((done) => {
      let landed = false;
      this.flights.push((now) => {
        const t = Math.max(0, (now - start) / time);
        if (t < 1) {
          mesh.position.lerpVectors(from, to, t); mesh.position.y += Math.sin(Math.PI * t) * 0.55;
          mesh.quaternion.copy(q); mesh.rotateX(0.22 * Math.cos(Math.PI * t)); mesh.rotateZ(t * 5);
          return true;
        }
        if (!landed) { landed = true; done(); }
        // A short shiver after the hit.
        const s = (now - start - time) / 340; mesh.position.copy(to); mesh.quaternion.copy(q);
        if (s < 1) { mesh.rotateX(Math.sin(s * 38) * 0.05 * (1 - s) ** 2); return true; }
        return false;
      });
    });
  }

  dispose() {
    cancelAnimationFrame(this.raf); this.resize.disconnect(); this.controls.dispose();
    this.scene.traverse((o) => { if (o instanceof THREE.Mesh) o.geometry.dispose(); });
    this.scene.environment?.dispose(); this.renderer.dispose(); this.renderer.domElement.remove();
  }
}

const TARGET = new THREE.MeshBasicMaterial({ color: 0xffd84a, transparent: true, opacity: 0.5, depthWrite: false });

function bedGeometry({ number, mult }: Target) {
  if (number === 25) return new THREE.CircleGeometry((mult === 2 ? R.bull : R.outerBull) * U, 48);
  const [a, b] = mult === 3 ? [R.trebleIn, R.trebleOut] : mult === 2 ? [R.doubleIn, R.doubleOut] : [R.outerBull, R.doubleIn];
  const i = SEGMENTS.indexOf(number as 20);
  return new THREE.RingGeometry(a * U, b * U, 24, 1, (90 - i * 18 - 9) * RAD, 18 * RAD);
}

/** Darts hang nose first, tail slightly up and each a little different. */
function rest(mesh: THREE.Group, hit: Hit) {
  mesh.position.set(hit.x * U, hit.y * U, 0);
  mesh.rotation.set(-0.1 - 0.05 * Math.sin(hit.x * 1.7), 0.07 * Math.sin(hit.y * 2.3), Math.sin(hit.x + hit.y) * 0.8);
}

function buildReticle() {
  const g = new THREE.Group();
  const mat = new THREE.MeshBasicMaterial({ color: 0xffffff, depthTest: false }), edge = new THREE.MeshBasicMaterial({ color: 0x101512, depthTest: false, transparent: true, opacity: 0.6 });
  const add = (geo: THREE.BufferGeometry, m: THREE.Material, order: number) => { const x = new THREE.Mesh(geo, m); x.renderOrder = order; g.add(x); };
  add(new THREE.RingGeometry(0.108, 0.162, 48), edge, 10); add(new THREE.RingGeometry(0.12, 0.15, 48), mat, 11);
  add(new THREE.CircleGeometry(0.03, 24), edge, 10); add(new THREE.CircleGeometry(0.018, 24), mat, 11);
  return g;
}

const COLORS = { black: '#1c1d1b', cream: '#e2cfa4', red: '#b8242c', green: '#0d6b45', edge: '#141514' };

function faceTexture(anisotropy: number) {
  const size = 2048, c = document.createElement('canvas'); c.width = c.height = size;
  const g = c.getContext('2d')!, k = size / (2 * R.board);
  g.translate(size / 2, size / 2); g.fillStyle = COLORS.edge; g.fillRect(-size / 2, -size / 2, size, size);
  SEGMENTS.forEach((_, i) => {
    const a = (i * 18 - 99) * RAD, b = a + 18 * RAD, dark = i % 2 === 0;
    for (const [r, color] of [[R.doubleOut, dark ? COLORS.red : COLORS.green], [R.doubleIn, dark ? COLORS.black : COLORS.cream], [R.trebleOut, dark ? COLORS.red : COLORS.green], [R.trebleIn, dark ? COLORS.black : COLORS.cream]] as const) {
      g.beginPath(); g.moveTo(0, 0); g.arc(0, 0, r * k, a, b); g.fillStyle = color; g.fill();
    }
  });
  for (const [r, color] of [[R.outerBull, COLORS.green], [R.bull, COLORS.red]] as const) { g.beginPath(); g.arc(0, 0, r * k, 0, 7); g.fillStyle = color; g.fill(); }
  // Sisal: fine speckle, no pattern.
  const im = g.getImageData(0, 0, size, size), d = im.data;
  for (let i = 0; i < d.length; i += 4) { const n = (Math.random() - 0.5) * 20; d[i] += n; d[i + 1] += n; d[i + 2] += n; }
  g.putImageData(im, 0, 0);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = anisotropy; return t;
}

function numberTexture(n: number) {
  const c = document.createElement('canvas'); c.width = c.height = 192; const g = c.getContext('2d')!;
  g.font = '600 128px "Archivo Variable", sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillStyle = '#fff'; g.fillText(String(n), 96, 102);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; return t;
}

function buildBoard(anisotropy: number) {
  const g = new THREE.Group();
  const side = new THREE.MeshStandardMaterial({ color: 0x191a19, roughness: 0.85 });
  const body = new THREE.Mesh(new THREE.CylinderGeometry(R.board * U, R.board * U, THICK, 128, 1, true), side);
  body.rotation.x = Math.PI / 2; body.position.z = -THICK / 2;
  const face = new THREE.Mesh(new THREE.CircleGeometry(R.board * U, 128), new THREE.MeshStandardMaterial({ map: faceTexture(anisotropy), roughness: 0.95, envMapIntensity: 0.4 }));
  const rim = new THREE.Mesh(new THREE.TorusGeometry(R.board * U, 0.035, 12, 160), new THREE.MeshStandardMaterial({ color: 0x232524, roughness: 0.5, metalness: 0.6 }));
  g.add(body, face, rim);

  const steel = new THREE.MeshStandardMaterial({ color: 0xc9ced0, metalness: 1, roughness: 0.28 });
  const wire = 0.0075, len = (R.doubleOut + 4 - R.outerBull) * U;
  for (const r of [R.bull, R.outerBull, R.trebleIn, R.trebleOut, R.doubleIn, R.doubleOut]) g.add(new THREE.Mesh(new THREE.TorusGeometry(r * U, wire, 8, 180), steel));
  const spokes = new THREE.InstancedMesh(new THREE.CylinderGeometry(wire, wire, len, 6), steel, 20), o = new THREE.Object3D();
  for (let i = 0; i < 20; i++) {
    const a = (i * 18 + 9) * RAD, m = R.outerBull * U + len / 2;
    o.position.set(Math.sin(a) * m, Math.cos(a) * m, 0.002); o.rotation.set(0, 0, -a); o.updateMatrix(); spokes.setMatrixAt(i, o.matrix);
  }
  g.add(spokes);
  SEGMENTS.forEach((n, i) => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(0.4, 0.4), new THREE.MeshStandardMaterial({ map: numberTexture(n), transparent: true, roughness: 0.6, metalness: 0.1 }));
    m.position.set(Math.sin(i * 18 * RAD) * 1.965, Math.cos(i * 18 * RAD) * 1.965, 0.015); g.add(m);
  });
  g.traverse((x) => { if (x instanceof THREE.Mesh) { x.castShadow = x === body || x === face || x === rim; x.receiveShadow = true; } });
  return g;
}

/** Tip at the origin, tail along +z. Real darts are about 150 mm long. */
function buildDart(color: string) {
  const g = new THREE.Group();
  const steel = new THREE.MeshStandardMaterial({ color: 0xd5d9da, metalness: 1, roughness: 0.25 }), tungsten = new THREE.MeshStandardMaterial({ color: 0x7b8083, metalness: 1, roughness: 0.38 });
  const shaft = new THREE.MeshStandardMaterial({ color: 0x1d1f1f, roughness: 0.5 }), flight = new THREE.MeshStandardMaterial({ color, roughness: 0.55, side: THREE.DoubleSide });
  const add = (pts: [number, number][], m: THREE.Material) => { const x = new THREE.Mesh(new THREE.LatheGeometry(pts.map(([r, z]) => new THREE.Vector2(r, z)), 20), m); x.rotation.x = Math.PI / 2; g.add(x); };
  add([[0, -0.07], [0.011, 0.02], [0.012, 0.27]], steel);
  const grip: [number, number][] = [[0.012, 0.26], [0.032, 0.3]];
  for (let i = 0; i < 9; i++) { const z = 0.33 + i * 0.04; grip.push([0.035, z], [0.035, z + 0.026], [0.029, z + 0.028], [0.029, z + 0.038]); }
  add([...grip, [0.03, 0.72], [0.018, 0.75]], tungsten);
  add([[0.018, 0.74], [0.021, 0.78], [0.015, 0.9], [0.015, 1.45], [0, 1.46]], shaft);
  const s = new THREE.Shape(); s.moveTo(0, 1.08); s.lineTo(0.17, 1.2); s.quadraticCurveTo(0.2, 1.23, 0.2, 1.28); s.lineTo(0.2, 1.44); s.quadraticCurveTo(0.2, 1.5, 0.14, 1.5); s.lineTo(0, 1.47); s.closePath();
  const geo = new THREE.ShapeGeometry(s, 8);
  for (let i = 0; i < 4; i++) { const holder = new THREE.Group(), f = new THREE.Mesh(geo, flight); f.rotation.x = Math.PI / 2; holder.add(f); holder.rotation.z = Math.PI / 4 + (i * Math.PI) / 2; g.add(holder); }
  g.traverse((x) => { if (x instanceof THREE.Mesh) x.castShadow = true; });
  return g;
}
