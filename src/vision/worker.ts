import * as ort from 'onnxruntime-web/webgpu';
import { loadModels } from './models.ts';
import { calibrate, findDarts, type BoardKind, type FoundDart, type NetName } from './pipeline.ts';
import { rotatePose, toImage, type Frame, type Pose } from './geometry.ts';
import { cameraFoot } from './change.ts';
import { Watcher } from './watcher.ts';

export type Backend = 'webgpu' | 'wasm';
export type ToWorker =
  | { type: 'load'; kind: BoardKind; /** What was fastest on this device last time. */ known?: Backend }
  /** A new camera session. */
  | { type: 'open'; kind: BoardKind }
  | { type: 'find' }
  | { type: 'next' }
  /** Move the 20 one segment clockwise. */
  | { type: 'turn' }
  | { type: 'look'; id: number; bitmap: ImageBitmap; photo: boolean };
export type SeenState = 'missing' | 'darts' | 'ready' | 'pulling' | 'disturbed' | 'moved';
export interface SeenReport { pose: Pose | null; state: SeenState; darts: FoundDart[]; added: FoundDart[]; cleared: boolean; /** The camera is almost straight in front, where flights hide the points. */ frontal?: boolean }
export type FromWorker =
  | { type: 'progress'; fraction: number }
  | { type: 'ready'; backend: Backend; note: string }
  | { type: 'failed'; message: string }
  | ({ type: 'seen'; id: number; width: number; height: number; ms: number; error?: string } & SeenReport);

const post = (m: FromWorker) => postMessage(m);
const nets: Partial<Record<NetName, ort.InferenceSession>> = {};

let backend: { ep: Backend; note: string } | null = null;

async function load(kind: BoardKind, known?: Backend) {
  // Magnetic darts are found without the dart network, which saves a download.
  const names = (kind === 'steel' ? ['crossings', 'orientation', 'darts'] : ['crossings', 'orientation']) as NetName[];
  const missing = names.filter((n) => !nets[n]);
  if (missing.length) {
    const files = await loadModels(missing, (fraction) => post({ type: 'progress', fraction }));
    const open = (n: NetName, ep: Backend) => ort.InferenceSession.create(files[n]!, { executionProviders: [ep] });
    // Several threads help a lot, but need the cross-origin isolation headers. Half the cores: the page and the camera need the rest.
    ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, Math.max(2, (navigator.hardwareConcurrency || 2) >> 1)) : 1;
    backend ??= known ? { ep: known, note: 'remembered' } : await choose((ep) => open('orientation', ep));
    for (const n of missing) nets[n] = await open(n, backend.ep);
  }
  post({ type: 'ready', backend: backend!.ep, note: backend!.note });
}

/** An old graphics chip can be several times slower than the processor, so measure instead of assuming. */
async function choose(open: (ep: Backend) => Promise<ort.InferenceSession>) {
  const gpu = 'gpu' in navigator && (await (navigator as unknown as { gpu: { requestAdapter(): Promise<unknown> } }).gpu.requestAdapter().catch(() => null));
  /** The first run compiles, then the best of three, as other work can slow one down. */
  const probe = async (ep: Backend) => {
    nets.orientation = await open(ep);
    const blank = new Float32Array(3 * 512 * 512); await run('orientation', blank, 512);
    let ms = Infinity;
    for (let i = 0; i < 3 && ms > 50; i++) { const t = performance.now(); await run('orientation', blank, 512); ms = Math.min(ms, performance.now() - t); }
    await nets.orientation.release(); delete nets.orientation; return ms;
  };
  const gpuMs = gpu ? await probe('webgpu').catch(() => Infinity) : Infinity, cpuMs = gpuMs > 50 ? await probe('wasm') : Infinity;
  return { ep: (gpuMs <= cpuMs ? 'webgpu' : 'wasm') as Backend, note: `probe ${Math.round(gpuMs)} / ${Math.round(cpuMs)} ms` };
}

async function run(name: NetName, data: Float32Array, size: number) {
  const net = nets[name]!, input = new ort.Tensor('float32', data, [1, 3, size, size]);
  const out = (await net.run({ [net.inputNames[0]]: input }))[net.outputNames[0]], values = (await out.getData()) as Float32Array;
  out.dispose(); return values;
}

let canvas: OffscreenCanvas | null = null;
function read(bitmap: ImageBitmap): Frame {
  const k = 1280 / Math.max(bitmap.width, bitmap.height), width = Math.round(bitmap.width * k), height = Math.round(bitmap.height * k);
  canvas ??= new OffscreenCanvas(width, height); if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height; }
  const g = canvas.getContext('2d', { willReadFrequently: true })!; g.imageSmoothingQuality = 'high';
  g.drawImage(bitmap, 0, 0, width, height); bitmap.close();
  return g.getImageData(0, 0, width, height);
}

// ---------- live session ----------

let kind: BoardKind = 'steel', watcher: Watcher, pose: Pose | null = null, byHand = false, find = true, tries = 0, strikes = 0;

function open(k: BoardKind) {
  kind = k; pose = null; byHand = false; find = true; tries = strikes = 0;
  watcher = new Watcher(k, k === 'steel' ? (f, p) => findDarts(run, f, p) : null);
}

async function live(f: Frame): Promise<SeenReport> {
  const say = (state: SeenState, more: Partial<SeenReport> = {}): SeenReport => {
    const foot = pose && cameraFoot(pose, f), frontal = !!foot && Math.hypot(foot.x, foot.y) < foot.height * 0.36; // 20 degrees
    return { pose, state, darts: [], added: [], cleared: false, frontal, ...more };
  };
  if (find || !pose || !watcher.started) {
    const p = await calibrate(run, f, kind, byHand ? pose : null);
    if (!p) return { ...say('missing'), pose: null };
    pose = p;
    // Darts in the first picture would be taken for part of the board. Give up after a while, in case it is a false alarm.
    if (kind === 'steel' && tries++ < 5 && (await findDarts(run, f, p)).some((d) => d.conf > 0.45)) return say('darts');
    find = false; tries = 0; watcher.start(f); return say('ready');
  }
  const r = await watcher.look(f, pose);
  if (watcher.confused >= 4) {
    const p = await calibrate(run, f, kind, byHand || kind === 'magnetic' ? pose : null);
    if (p && (shift(p, pose) > 6 || ++strikes >= 3)) {
      pose = p; strikes = 0; const during = watcher.count > 0; watcher.resume(f); return say(during ? 'moved' : 'ready');
    }
    watcher.calm();
  } else if (r.state !== 'disturbed') strikes = 0;
  return say(watcher.started ? r.state : 'moved', { darts: r.known, added: r.added, cleared: r.cleared });
}

/** How far the edge of the board moved in the picture, pixels. */
function shift(a: Pose, b: Pose) {
  let most = 0;
  for (let k = 0; k < 4; k++) { const x = 170 * Math.sin((k * Math.PI) / 2), y = 170 * Math.cos((k * Math.PI) / 2), p = toImage(a, x, y), q = toImage(b, x, y); most = Math.max(most, Math.hypot(p.x - q.x, p.y - q.y)); }
  return most;
}

async function photo(f: Frame): Promise<SeenReport> {
  const p = await calibrate(run, f), darts = p ? await findDarts(run, f, p) : [];
  return { pose: p, state: p ? 'ready' : 'missing', darts, added: darts.slice(0, 3), cleared: false };
}

async function handle(m: ToWorker) {
  switch (m.type) {
    case 'load': return load(m.kind, m.known);
    case 'open': return open(m.kind);
    case 'find': find = true; tries = 0; return;
    case 'next': return watcher?.nextTurn();
    case 'turn': if (pose) { pose = rotatePose(pose, -1); byHand = true; } return;
    case 'look': {
      const t = performance.now(), f = read(m.bitmap), r = await (m.photo ? photo(f) : live(f));
      post({ type: 'seen', id: m.id, width: f.width, height: f.height, ms: performance.now() - t, ...r });
    }
  }
}

// One job at a time: the runtime does not allow overlapping runs of a session.
let queue: Promise<unknown> = Promise.resolve();
// In the built site the runtime starts its threads from this same file. They have their own message handler, so leave it alone.
if (!self.name.startsWith('em-pthread')) onmessage = ({ data }: MessageEvent<ToWorker>) => {
  queue = queue.then(() => handle(data)).catch((e: unknown) => {
    const message = e instanceof Error ? e.message : String(e);
    if (data.type === 'load') post({ type: 'failed', message });
    else if (data.type === 'look') post({ type: 'seen', id: data.id, width: 1, height: 1, ms: 0, error: message, pose: null, state: 'missing', darts: [], added: [], cleared: false });
  });
};
