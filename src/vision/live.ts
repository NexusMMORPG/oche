/** Follows the board in the camera picture. Quick enough for every frame; asks worker.ts when it needs a network. */
import { NOTHING, toFrame, type Seen } from './frame.ts';
import { calibrate, findDarts, type BoardKind, type RunNet } from './pipeline.ts';
import { Session } from './session.ts';
import type { NetReply, NetRequest } from './worker.ts';

export type ToLive =
  | { type: 'port'; port: MessagePort }
  /** A new camera session. */
  | { type: 'open'; kind: BoardKind }
  /** Search the board again. */
  | { type: 'find' }
  | { type: 'next' }
  /** Move the 20 one segment clockwise. */
  | { type: 'turn' }
  | { type: 'frame'; id: number; bitmap: ImageBitmap; count: boolean };

let port: MessagePort | null = null, nextId = 1, session: Session | null = null;
const waiting = new Map<number, { ok: (v: Float32Array) => void; fail: (e: Error) => void }>();
const run: RunNet = (net, tensor, size) => new Promise((ok, fail) => {
  const id = nextId++; waiting.set(id, { ok, fail }); port!.postMessage({ id, net, tensor, size } satisfies NetRequest, [tensor.buffer]);
});

onmessage = ({ data: m }: MessageEvent<ToLive>) => {
  switch (m.type) {
    case 'port':
      port = m.port;
      port.onmessage = ({ data }: MessageEvent<NetReply>) => { const p = waiting.get(data.id); waiting.delete(data.id); if (data.out) p?.ok(data.out); else p?.fail(new Error(data.error)); };
      return;
    case 'open': session = new Session(m.kind, { board: (f, earlier) => calibrate(run, f, m.kind, earlier), darts: (s) => findDarts(run, s.frame, s.pose) }); return;
    case 'find': return session?.again();
    case 'next': return session?.next();
    case 'turn': return session?.turn();
    case 'frame': {
      const f = toFrame(m.bitmap); let out: Seen;
      try { out = { type: 'seen', id: m.id, width: f.width, height: f.height, ...session!.frame(f, performance.now(), m.count) }; }
      catch (e) { out = { ...NOTHING, id: m.id, error: e instanceof Error ? e.message : String(e) }; }
      postMessage(out);
    }
  }
};
