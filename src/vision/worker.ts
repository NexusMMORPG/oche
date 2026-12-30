import * as ort from 'onnxruntime-web/webgpu';
import { loadModels } from './models.ts';
import { calibrate, findDarts, type BoardKind, type NetName } from './pipeline.ts';
import type { Frame } from './geometry.ts';
import type { SeenReport } from './session.ts';
import { NOTHING, toFrame, type Seen } from './frame.ts';

export type Backend = 'webgpu' | 'wasm';
/** Runs the networks. Tracking has a worker of its own (live.ts), because a network can take seconds on a slow device. */
export type ToWorker =
  | { type: 'load'; kind: BoardKind; /** What was fastest on this device last time. */ known?: Backend }
  /** Where live.ts sends its requests. */
  | { type: 'port'; port: MessagePort }
  | { type: 'photo'; id: number; bitmap: ImageBitmap };
export type FromWorker =
  | { type: 'progress'; fraction: number }
  | { type: 'ready'; backend: Backend; note: string }
  | { type: 'failed'; message: string }
  | Seen;
export interface NetRequest { id: number; net: NetName; tensor: Float32Array; size: number }
export interface NetReply { id: number; out?: Float32Array; error?: string }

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

async function photo(f: Frame): Promise<SeenReport> {
  const p = await calibrate(run, f), darts = p ? await findDarts(run, f, p) : [];
  return { pose: p, state: p ? 'ready' : 'missing', darts, added: darts.slice(0, 3), cleared: false };
}

// One job at a time: the runtime does not allow overlapping runs of a session.
let queue: Promise<unknown> = Promise.resolve();
const inTurn = <T>(work: () => Promise<T>): Promise<T> => { const p = queue.then(work); queue = p.catch(() => {}); return p; };
const text = (e: unknown) => (e instanceof Error ? e.message : String(e));

// In the built site the runtime starts its threads from this same file. They have their own message handler, so leave it alone.
if (!self.name.startsWith('em-pthread')) onmessage = ({ data: m }: MessageEvent<ToWorker>) => {
  if (m.type === 'load') inTurn(() => load(m.kind, m.known)).catch((e) => post({ type: 'failed', message: text(e) }));
  else if (m.type === 'port') m.port.onmessage = ({ data: q }: MessageEvent<NetRequest>) => {
    inTurn(() => run(q.net, q.tensor, q.size)).then((out) => { const copy = out.slice(); m.port.postMessage({ id: q.id, out: copy } satisfies NetReply, [copy.buffer]); }, (e) => m.port.postMessage({ id: q.id, error: text(e) } satisfies NetReply));
  };
  else {
    const f = toFrame(m.bitmap);
    inTurn(() => photo(f)).then((r) => post({ type: 'seen', id: m.id, width: f.width, height: f.height, ...r }), (e) => post({ ...NOTHING, id: m.id, error: text(e) }));
  }
};
