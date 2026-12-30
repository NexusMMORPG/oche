import type { BoardKind } from './pipeline.ts';
import type { Seen } from './frame.ts';
import type { ToLive } from './live.ts';
import type { Backend, FromWorker, ToWorker } from './worker.ts';

export type { Seen };

// Measuring which backend is faster can take most of a minute on an old graphics chip, so do it once.
const KEY = 'darts.backend';
function remembered(): Backend | undefined { try { const v = localStorage.getItem(KEY); return v === 'webgpu' || v === 'wasm' ? v : undefined; } catch { return undefined; } }
function remember(b: Backend | null) { try { if (b) localStorage.setItem(KEY, b); else localStorage.removeItem(KEY); } catch { /* private mode */ } }

/** Main-thread side of the two vision workers. One per page: the models take a while to start. */
class Detector {
  private nets: Worker | null = null;
  private live: Worker | null = null;
  private waiting = new Map<number, { ok: (s: Seen) => void; fail: (e: Error) => void }>();
  private nextId = 1;
  private loading = new Map<BoardKind, Promise<string>>();
  private settle: { ok: (b: string) => void; fail: (e: Error) => void }[] = [];
  onProgress: (fraction: number) => void = () => {};

  load(kind: BoardKind): Promise<string> {
    let p = this.loading.get(kind);
    if (!p) {
      p = new Promise<string>((ok, fail) => { this.settle.push({ ok, fail }); this.start(); this.nets!.postMessage({ type: 'load', kind, known: remembered() } satisfies ToWorker); });
      this.loading.set(kind, p);
    }
    return p;
  }

  send(m: Exclude<ToLive, { type: 'frame' | 'port' }>) { this.start(); this.live!.postMessage(m); }

  /** One camera frame. */
  frame(bitmap: ImageBitmap, count: boolean): Promise<Seen> { return this.ask((id) => this.live!.postMessage({ type: 'frame', id, bitmap, count } satisfies ToLive, [bitmap])); }
  /** A single picture, without anything to compare it with. */
  photo(bitmap: ImageBitmap): Promise<Seen> { return this.ask((id) => this.nets!.postMessage({ type: 'photo', id, bitmap } satisfies ToWorker, [bitmap])); }

  private ask(post: (id: number) => void): Promise<Seen> {
    return new Promise((ok, fail) => { const id = this.nextId++; this.waiting.set(id, { ok, fail }); this.start(); post(id); });
  }

  private start() {
    if (this.nets) return;
    const nets = (this.nets = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })), live = (this.live = new Worker(new URL('./live.ts', import.meta.url), { type: 'module' }));
    const line = new MessageChannel();
    nets.postMessage({ type: 'port', port: line.port1 } satisfies ToWorker, [line.port1]); live.postMessage({ type: 'port', port: line.port2 } satisfies ToLive, [line.port2]);
    const give = (message: string) => {
      remember(null); // Measure again next time, in case the choice was the reason.
      const e = new Error(message), open = [...this.waiting.values(), ...this.settle];
      nets.terminate(); live.terminate(); this.nets = this.live = null; this.loading.clear(); this.waiting.clear(); this.settle = [];
      for (const p of open) p.fail(e);
    };
    nets.onerror = live.onerror = (e) => give(e.message || 'The detector stopped working.');
    nets.onmessage = live.onmessage = ({ data }: MessageEvent<FromWorker>) => {
      if (data.type === 'progress') this.onProgress(data.fraction);
      else if (data.type === 'ready') { remember(data.backend); this.settle.shift()?.ok(`${data.backend}, ${data.note}`); }
      else if (data.type === 'failed') give(data.message);
      else { const p = this.waiting.get(data.id); this.waiting.delete(data.id); if (data.error) p?.fail(new Error(data.error)); else p?.ok(data); }
    };
  }
}
export const detector = new Detector();
