import type { BoardKind } from './pipeline.ts';
import type { Backend, FromWorker, ToWorker } from './worker.ts';

export type Seen = Extract<FromWorker, { type: 'seen' }>;

// Measuring which backend is faster can take most of a minute on an old graphics chip, so do it once.
const KEY = 'darts.backend';
function remembered(): Backend | undefined { try { const v = localStorage.getItem(KEY); return v === 'webgpu' || v === 'wasm' ? v : undefined; } catch { return undefined; } }
function remember(b: Backend | null) { try { if (b) localStorage.setItem(KEY, b); else localStorage.removeItem(KEY); } catch { /* private mode */ } }

/** Main-thread side of the vision worker. One per page: the models take a while to start. */
class Detector {
  private worker: Worker | null = null;
  private waiting = new Map<number, { ok: (s: Seen) => void; fail: (e: Error) => void }>();
  private nextId = 1;
  private loading = new Map<BoardKind, Promise<string>>();
  private settle: { ok: (b: string) => void; fail: (e: Error) => void }[] = [];
  onProgress: (fraction: number) => void = () => {};

  load(kind: BoardKind): Promise<string> {
    let p = this.loading.get(kind);
    if (!p) {
      p = new Promise<string>((ok, fail) => { this.settle.push({ ok, fail }); this.send({ type: 'load', kind, known: remembered() }); });
      this.loading.set(kind, p);
    }
    return p;
  }

  send(m: Exclude<ToWorker, { type: 'look' }>) { this.start().postMessage(m); }

  look(bitmap: ImageBitmap, photo = false): Promise<Seen> {
    return new Promise((ok, fail) => {
      const id = this.nextId++; this.waiting.set(id, { ok, fail });
      this.start().postMessage({ type: 'look', id, bitmap, photo } satisfies ToWorker, [bitmap]);
    });
  }

  private start(): Worker {
    if (this.worker) return this.worker;
    const w = (this.worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' }));
    const give = (message: string) => {
      remember(null); // Measure again next time, in case the choice was the reason.
      const e = new Error(message), open = [...this.waiting.values(), ...this.settle];
      w.terminate(); this.worker = null; this.loading.clear(); this.waiting.clear(); this.settle = [];
      for (const p of open) p.fail(e);
    };
    w.onerror = (e) => give(e.message || 'The detector stopped working.');
    w.onmessage = ({ data }: MessageEvent<FromWorker>) => {
      if (data.type === 'progress') this.onProgress(data.fraction);
      else if (data.type === 'ready') { remember(data.backend); this.settle.shift()?.ok(`${data.backend}, ${data.note}`); }
      else if (data.type === 'failed') give(data.message);
      else { const p = this.waiting.get(data.id); this.waiting.delete(data.id); if (data.error) p?.fail(new Error(data.error)); else p?.ok(data); }
    };
    return w;
  }
}
export const detector = new Detector();
