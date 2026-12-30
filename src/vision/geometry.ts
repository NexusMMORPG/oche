/**
 * Turns the raw outputs of the dartscribe networks into a board pose and dart positions.
 * No DOM and no ONNX in here, so the same code runs in the worker and in the accuracy test.
 *
 * "Board" coordinates in this file are millimetres with y DOWN, so that an image and the board
 * have the same handedness. `toBoard` flips to the y-up system the rest of the app uses.
 */
import { R, type Point } from '../game/board.ts';

export interface Frame { data: Uint8ClampedArray | Uint8Array; width: number; height: number }
export interface Det extends Point { w: number; h: number; cls: number; conf: number }
export type Mat3 = number[];
export interface Pose {
  /** image pixels -> board mm (y down) */
  h: Mat3;
  /** board mm (y down) -> image pixels */
  inv: Mat3;
  /** Ring radii as measured on this board, in the frame of the fit. */
  rings: { doubleIn: number; trebleOut: number; trebleIn: number };
  /** Mean distance between detected wire crossings and the fitted board, mm. */
  error: number;
  /** Number of crossings that agree with the fit, of 80. */
  inliers: number;
}

// ---------- image to tensor ----------

export interface Letterbox { size: number; scale: number; dx: number; dy: number }

export function letterbox(f: Frame, size: number): { tensor: Float32Array; box: Letterbox } {
  const scale = size / Math.max(f.width, f.height);
  const w = Math.round(f.width * scale), h = Math.round(f.height * scale);
  const dx = Math.floor((size - w) / 2), dy = Math.floor((size - h) / 2);
  const n = size * size;
  const out = new Float32Array(n * 3).fill(114 / 255);
  for (let y = 0; y < h; y++) {
    const sy = (y + 0.5) / scale - 0.5;
    for (let x = 0; x < w; x++) sample(f, (x + 0.5) / scale - 0.5, sy, out, (y + dy) * size + x + dx, n);
  }
  return { tensor: out, box: { size, scale, dx, dy } };
}

function sample(f: Frame, x: number, y: number, out: Float32Array, at: number, plane: number) {
  const { data, width, height } = f;
  const cx = x < 0 ? 0 : x > width - 1 ? width - 1 : x, cy = y < 0 ? 0 : y > height - 1 ? height - 1 : y;
  const x0 = cx | 0, y0 = cy | 0, x1 = x0 < width - 1 ? x0 + 1 : x0, y1 = y0 < height - 1 ? y0 + 1 : y0;
  const fx = cx - x0, fy = cy - y0;
  const a = (y0 * width + x0) * 4, b = (y0 * width + x1) * 4, c = (y1 * width + x0) * 4, d = (y1 * width + x1) * 4;
  const wa = (1 - fx) * (1 - fy) / 255, wb = fx * (1 - fy) / 255, wc = (1 - fx) * fy / 255, wd = fx * fy / 255;
  for (let k = 0; k < 3; k++) out[at + k * plane] = data[a + k] * wa + data[b + k] * wb + data[c + k] * wc + data[d + k] * wd;
}

/** The board seen square on, centre in the middle, 1.6 double radii to the edge. */
export function warpBoard(f: Frame, inv: Mat3, size: number): Float32Array {
  const n = size * size, out = new Float32Array(n * 3).fill(114 / 255), mm = (2 * 1.6 * R.doubleOut) / size;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const p = apply(inv, (x + 0.5 - size / 2) * mm, (y + 0.5 - size / 2) * mm);
    if (p.x >= 0 && p.y >= 0 && p.x <= f.width - 1 && p.y <= f.height - 1) sample(f, p.x, p.y, out, y * size + x, n);
  }
  return out;
}

// ---------- network output ----------

/** Reads a [1, 4 + classes, n] YOLO output, back in image pixels, with per-class suppression. */
export function decode(out: Float32Array, classes: number, box: Letterbox, minConf: number, maxOverlap = 0.45): Det[] {
  const n = out.length / (4 + classes), all: Det[] = [];
  for (let i = 0; i < n; i++) {
    let cls = 0, conf = 0;
    for (let c = 0; c < classes; c++) { const v = out[(4 + c) * n + i]; if (v > conf) { conf = v; cls = c; } }
    if (conf < minConf) continue;
    all.push({
      cls, conf,
      x: (out[i] - box.dx) / box.scale - 0.5, y: (out[n + i] - box.dy) / box.scale - 0.5,
      w: out[2 * n + i] / box.scale, h: out[3 * n + i] / box.scale,
    });
  }
  all.sort((a, b) => b.conf - a.conf);
  const keep: Det[] = [];
  for (const d of all) if (!keep.some((k) => k.cls === d.cls && iou(k, d) > maxOverlap)) keep.push(d);
  return keep;
}

function iou(a: Det, b: Det) {
  const w = Math.min(a.x + a.w / 2, b.x + b.w / 2) - Math.max(a.x - a.w / 2, b.x - b.w / 2);
  const h = Math.min(a.y + a.h / 2, b.y + b.h / 2) - Math.max(a.y - a.h / 2, b.y - b.h / 2);
  if (w <= 0 || h <= 0) return 0;
  return (w * h) / (a.w * a.h + b.w * b.h - w * h);
}

// ---------- board pose ----------

const BULL = 0;
const RAD = Math.PI / 180;

/**
 * Finds the board from its wire crossings. The network does not say WHICH wire a crossing is on:
 *  1. The outer ring is a circle, so its image is a conic. With the bull as the circle's centre that
 *     fixes the pose up to a rotation.
 *  2. The 20 wires repeat every 18 degrees, which fixes the rotation up to whole segments.
 *  3. Every crossing now has a known partner on the board: refine with all of them. The inner rings are
 *     measured, not assumed: magnetic boards have much wider doubles and trebles than steel-tip boards.
 * The remaining question, which segment is the 20, is answered by the orientation network.
 */
export function fitBoard(dets: Det[]): Pose | null {
  const outer = dets.filter((d) => d.cls === 1);
  if (outer.length < 8) return null;
  // A dart in the middle can hide the bull; the rings still share that centre.
  const bull: Point | null = dets.find((d) => d.cls === BULL) ?? centreFromRings(dets);
  if (!bull) return null;
  let h = poseFromCircle(outer, bull, R.doubleOut);
  if (!h) return null;

  const pts = dets.filter((d) => d.cls !== BULL);
  let s = 0, c = 0;
  for (const p of pts) { const q = apply(h, p.x, p.y), a = 20 * Math.atan2(q.y, q.x); s += Math.sin(a); c += Math.cos(a); }
  // Wires sit at 9 + 18k degrees. Rotate by less than half a segment to put them there.
  h = mul(rot(9 * RAD - Math.atan2(s, c) / 20), h);

  const measure = (cls: number) => {
    const r = pts.filter((p) => p.cls === cls).map((p) => { const q = apply(h!, p.x, p.y); return Math.hypot(q.x, q.y); }).sort((a, b) => a - b);
    return r.length >= 5 ? r[r.length >> 1] : null;
  };
  let radius: (number | null)[] = [], pairs: { from: Point; to: Point }[] = [];
  for (const tol of [14, 7, 4, 4]) {
    radius = [0, R.doubleOut, measure(2), measure(3), measure(4)];
    pairs = [{ from: bull, to: { x: 0, y: 0 } }];
    for (const p of pts) {
      const r = radius[p.cls]; if (r === null) continue;
      const q = apply(h, p.x, p.y), a = (Math.round((Math.atan2(q.y, q.x) / RAD - 9) / 18) * 18 + 9) * RAD;
      const to = { x: Math.cos(a) * r, y: Math.sin(a) * r };
      if (Math.hypot(q.x - to.x, q.y - to.y) < tol) pairs.push({ from: p, to });
    }
    if (pairs.length < 13) return null;
    const next = homography(pairs);
    if (!next) return null;
    h = next;
  }
  const inv = invert(h);
  if (!inv) return null;
  const rings = { doubleIn: measure(2) ?? R.doubleIn, trebleOut: measure(3) ?? R.trebleOut, trebleIn: measure(4) ?? R.trebleIn };
  // Rings out of order mean that something else was taken for a board.
  if (!(rings.trebleIn > 50 && rings.trebleOut > rings.trebleIn + 3 && rings.doubleIn > rings.trebleOut + 10 && rings.doubleIn < R.doubleOut - 3)) return null;
  const error = pairs.reduce((e, p) => { const q = apply(h!, p.from.x, p.from.y); return e + Math.hypot(q.x - p.to.x, q.y - p.to.y); }, 0) / pairs.length;
  return { h, inv, rings, error, inliers: pairs.length - 1 };
}

/**
 * Two circles around the same point, seen at an angle, give away where that point is: with C1 and C2 their
 * conics, it is the eigenvector of C2^-1 C1 that belongs to the eigenvalue occurring only once.
 */
function centreFromRings(dets: Det[]): Point | null {
  const outer = dets.filter((d) => d.cls === 1), inner = [3, 4].map((c) => dets.filter((d) => d.cls === c)).sort((a, b) => b.length - a.length)[0];
  if (inner.length < 8) return null;
  const N = normaliser(outer), on = (p: Point[]) => fitConic(p.map((q) => apply(N, q.x, q.y))), Ci = invert(on(inner)), Ni = invert(N);
  if (!Ci || !Ni) return null;
  let M = mul(Ci, on(outer));
  const size = Math.max(...M.map(Math.abs)); M = M.map((v) => v / size);
  const T = M[0] + M[4] + M[8], M2 = mul(M, M), T2 = M2[0] + M2[4] + M2[8], root = Math.sqrt(Math.max(0, (3 * T2 - T * T) / 2));
  const det = M[0] * (M[4] * M[8] - M[5] * M[7]) - M[1] * (M[3] * M[8] - M[5] * M[6]) + M[2] * (M[3] * M[7] - M[4] * M[6]);
  // Trace and determinant leave two candidates for the double eigenvalue; the determinant picks one.
  const twice = [(T + root) / 3, (T - root) / 3].map((l) => ({ l, e: Math.abs(l * l * (T - 2 * l) - det) })).sort((a, b) => a.e - b.e)[0].l;
  const K = M.map((v, i) => v - (i % 4 === 0 ? twice : 0));
  const col = [0, 1, 2].map((j) => [K[j], K[3 + j], K[6 + j]]).sort((a, b) => Math.hypot(...b) - Math.hypot(...a))[0];
  return Math.abs(col[2]) < 1e-9 ? null : apply(Ni, col[0] / col[2], col[1] / col[2]);
}

/** Turns the pose so that the segment `k` steps clockwise from the top becomes the 20. */
export function rotatePose(p: Pose, k: number): Pose {
  const h = mul(rot(-k * 18 * RAD), p.h);
  return { ...p, h, inv: invert(h)! };
}

/** The turn for rotatePose that puts the 20 where the picture's top is. */
export function uprightTurn(p: Pose): number { return turnTowards(p, { x: 0, y: -1 }); }

/** The turn that keeps the 20 where an earlier pose had it, after the phone moved a little. */
export function sameTurn(p: Pose, earlier: Pose): number {
  const a = apply(earlier.inv, 0, 0), b = apply(earlier.inv, 0, -R.doubleOut); return turnTowards(p, { x: b.x - a.x, y: b.y - a.y });
}

function turnTowards(p: Pose, to: Point): number {
  let best = 0, most = -Infinity; const c = apply(p.inv, 0, 0);
  for (let k = 0; k < 20; k++) {
    const a = k * 18 * RAD, q = apply(p.inv, Math.sin(a) * R.doubleOut, -Math.cos(a) * R.doubleOut), l = Math.hypot(q.x - c.x, q.y - c.y);
    const v = ((q.x - c.x) * to.x + (q.y - c.y) * to.y) / l; if (v > most) { most = v; best = k; }
  }
  return best;
}

/** Image pixel -> app board coordinates, with this board's rings mapped onto the standard ones. */
export function toBoard(p: Pose, x: number, y: number): Point {
  const q = apply(p.h, x, y), r = Math.hypot(q.x, q.y);
  if (r === 0) return { x: 0, y: 0 };
  const from = [0, 20, p.rings.trebleIn, p.rings.trebleOut, p.rings.doubleIn, R.doubleOut];
  const to = [0, 20, R.trebleIn, R.trebleOut, R.doubleIn, R.doubleOut];
  let k = r;
  for (let i = 1; i < from.length; i++) if (r <= from[i]) {
    k = to[i - 1] + ((r - from[i - 1]) / (from[i] - from[i - 1])) * (to[i] - to[i - 1]);
    break;
  }
  return { x: (q.x * k) / r, y: (-q.y * k) / r };
}

/** The other way round: where a point of the app's board is in the picture. */
export function fromBoard(p: Pose, x: number, y: number): Point {
  const r = Math.hypot(x, y), from = [0, 20, R.trebleIn, R.trebleOut, R.doubleIn, R.doubleOut], to = [0, 20, p.rings.trebleIn, p.rings.trebleOut, p.rings.doubleIn, R.doubleOut];
  let k = r;
  for (let i = 1; i < from.length; i++) if (r <= from[i]) { k = to[i - 1] + ((r - from[i - 1]) / (from[i] - from[i - 1])) * (to[i] - to[i - 1]); break; }
  return r === 0 ? toImage(p, 0, 0) : toImage(p, (x * k) / r, (y * k) / r);
}

export function toImage(p: Pose, x: number, y: number): Point { return apply(p.inv, x, -y); }

// ---------- linear algebra ----------

export function apply(m: Mat3, x: number, y: number): Point {
  const w = m[6] * x + m[7] * y + m[8];
  return { x: (m[0] * x + m[1] * y + m[2]) / w, y: (m[3] * x + m[4] * y + m[5]) / w };
}
export function mul(a: Mat3, b: Mat3): Mat3 {
  const o = new Array(9).fill(0);
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) for (let k = 0; k < 3; k++) o[i * 3 + j] += a[i * 3 + k] * b[k * 3 + j];
  return o;
}
function rot(a: number): Mat3 { const c = Math.cos(a), s = Math.sin(a); return [c, -s, 0, s, c, 0, 0, 0, 1]; }
export function invert(m: Mat3): Mat3 | null {
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h, B = f * g - d * i, C = d * h - e * g, det = a * A + b * B + c * C;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-18) return null;
  return [A, c * h - b * i, b * f - c * e, B, a * i - c * g, c * d - a * f, C, b * g - a * h, a * e - b * d].map((v) => v / det);
}

/** Moves points to mean 0 and unit size, which keeps the least squares below well conditioned. */
function normaliser(p: Point[]): Mat3 {
  const x = p.reduce((s, q) => s + q.x, 0) / p.length, y = p.reduce((s, q) => s + q.y, 0) / p.length;
  const d = p.reduce((s, q) => s + Math.hypot(q.x - x, q.y - y), 0) / p.length || 1, k = Math.SQRT2 / d;
  return [k, 0, -k * x, 0, k, -k * y, 0, 0, 1];
}

/** Unit vector v that minimises |rows * v|: the eigenvector of the smallest eigenvalue (Jacobi). */
function nullVector(rows: number[][]): number[] {
  const n = rows[0].length;
  const a = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => rows.reduce((s, r) => s + r[i] * r[j], 0)));
  const v: number[][] = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => (i === j ? 1 : 0)));
  for (let sweep = 0; sweep < 60; sweep++) {
    let off = 0;
    for (let p = 0; p < n; p++) for (let q = p + 1; q < n; q++) {
      off += a[p][q] ** 2;
      if (Math.abs(a[p][q]) < 1e-300) continue;
      const th = (a[q][q] - a[p][p]) / (2 * a[p][q]), t = (th >= 0 ? 1 : -1) / (Math.abs(th) + Math.sqrt(th * th + 1));
      const c = 1 / Math.sqrt(t * t + 1), s = t * c;
      for (let k = 0; k < n; k++) { const x = a[k][p], y = a[k][q]; a[k][p] = c * x - s * y; a[k][q] = s * x + c * y; }
      for (let k = 0; k < n; k++) { const x = a[p][k], y = a[q][k]; a[p][k] = c * x - s * y; a[q][k] = s * x + c * y; }
      for (let k = 0; k < n; k++) { const x = v[k][p], y = v[k][q]; v[k][p] = c * x - s * y; v[k][q] = s * x + c * y; }
    }
    if (off < 1e-26) break;
  }
  let best = 0;
  for (let i = 1; i < n; i++) if (a[i][i] < a[best][best]) best = i;
  return v.map((r) => r[best]);
}

function homography(pairs: { from: Point; to: Point }[]): Mat3 | null {
  const A = normaliser(pairs.map((p) => p.from)), B = normaliser(pairs.map((p) => p.to)), rows: number[][] = [];
  for (const p of pairs) {
    const f = apply(A, p.from.x, p.from.y), t = apply(B, p.to.x, p.to.y);
    rows.push([-f.x, -f.y, -1, 0, 0, 0, t.x * f.x, t.x * f.y, t.x], [0, 0, 0, -f.x, -f.y, -1, t.y * f.x, t.y * f.y, t.y]);
  }
  const Bi = invert(B);
  return Bi && mul(mul(Bi, nullVector(rows)), A);
}

function fitConic(p: Point[]): Mat3 {
  const v = nullVector(p.map(({ x, y }) => [x * x, x * y, y * y, x, y, 1]));
  return [v[0], v[1] / 2, v[3] / 2, v[1] / 2, v[2], v[4] / 2, v[3] / 2, v[4] / 2, v[5]];
}

function poseFromCircle(points: Point[], centre: Point, radius: number): Mat3 | null {
  const N = normaliser(points), c = apply(N, centre.x, centre.y);
  let use = points.map((p) => apply(N, p.x, p.y)), h: Mat3 | null = null;
  // Refit without the points that are far off, e.g. a crossing of another ring with the wrong label.
  for (let round = 0; round < 3; round++) {
    h = circlePose(fitConic(use), c);
    if (!h) return null;
    const good = use.filter((p) => { const q = apply(h!, p.x, p.y); return Math.abs(Math.hypot(q.x, q.y) - 1) < 0.06; });
    if (good.length === use.length) break;
    if (good.length < 6) return null;
    use = good;
  }
  return mul([radius, 0, 0, 0, radius, 0, 0, 0, 1], mul(h!, N));
}

/** Pose that sends the conic to the unit circle and c to its centre, image-up staying up. */
function circlePose(C: Mat3, c: Point): Mat3 | null {
  // The polar line of the centre is the horizon of the board plane: send it to infinity.
  const l = [0, 1, 2].map((i) => C[i * 3] * c.x + C[i * 3 + 1] * c.y + C[i * 3 + 2]);
  const lc = l[0] * c.x + l[1] * c.y + l[2];
  if (Math.abs(lc) < 1e-12) return null;
  const P: Mat3 = [1, 0, 0, 0, 1, 0, l[0] / lc, l[1] / lc, l[2] / lc], Pi = invert(P);
  if (!Pi) return null;
  const Pt = [Pi[0], Pi[3], Pi[6], Pi[1], Pi[4], Pi[7], Pi[2], Pi[5], Pi[8]];
  const E = mul(mul(Pt, C), Pi), q = apply(P, c.x, c.y);
  // Now an ellipse around q: E = [a b; b d] up to scale, and -k its value at the centre.
  const k = -(E[0] * q.x * q.x + 2 * E[1] * q.x * q.y + E[4] * q.y * q.y + 2 * E[2] * q.x + 2 * E[5] * q.y + E[8]);
  const a = E[0] / k, b = E[1] / k, d = E[4] / k;
  if (!(a > 0 && a * d - b * b > 0)) return null;
  // Cholesky with the free rotation chosen so that image x stays board x.
  const u = Math.sqrt(d), s = b / u, t = Math.sqrt(a - s * s);
  return mul([t, 0, -t * q.x, s, u, -s * q.x - u * q.y, 0, 0, 1], P);
}
