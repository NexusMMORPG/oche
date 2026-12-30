import { findChange, MAGNETIC_DART, STEEL_DART } from './change.ts';
import type { Frame, Pose } from './geometry.ts';
import type { BoardKind, FoundDart } from './pipeline.ts';

type Network = (f: Frame, p: Pose) => Promise<FoundDart[]>;
export type WatchState = 'ready' | 'pulling' | 'disturbed';
export interface WatchResult { added: FoundDart[]; cleared: boolean; state: WatchState; known: FoundDart[] }

/** Same spot in two looks in a row, mm. */
const SAME = 7;
/** More of the board than this is not a dart: somebody stands in front of it, or the phone was moved. */
const TOO_MUCH = 0.15;
/** The board counts as empty again below this. */
const EMPTY = 0.0012;
/** Below this nothing changed at all. */
const FAINT = 0.00015;

/**
 * Follows one turn from still pictures of the board. It compares every picture with the one after the last
 * dart, to find a new dart, and with the empty board, to see when the darts have been pulled.
 */
export class Watcher {
  private kind: BoardKind;
  private network: Network | null;
  private empty: Frame | null = null;
  private last: Frame | null = null;
  private known: FoundDart[] = [];
  private maybe: FoundDart[] = [];
  private clear = 0;
  private odd = 0;
  private pulling = false;

  /** `network` finds dart tips in the picture. Magnetic darts have none, for those pass null. */
  constructor(kind: BoardKind, network: Network | null) { this.kind = kind; this.network = network; }

  get started() { return this.empty !== null; }
  /** Looks in a row that made no sense. A few of them mean that the board has to be found again. */
  get confused() { return this.odd; }

  get count() { return this.known.length; }
  /** Nothing is wrong with the pose, so give it another try. */
  calm() { this.odd = 0; }

  /** Call with a picture of the board without darts. */
  start(board: Frame) { this.empty = this.last = board; this.known = []; this.maybe = []; this.clear = this.odd = 0; this.pulling = false; }

  /** The phone was moved during a turn: go on with the darts that are already counted. */
  resume(now: Frame) { this.last = now; this.empty = this.known.length ? null : now; this.maybe = []; this.odd = 0; }

  /** The player moved on by hand: wait until the board is empty. */
  nextTurn() { this.pulling = this.known.length > 0; this.maybe = []; if (this.empty === null) { this.known = []; this.pulling = false; this.last = null; } }

  async look(now: Frame, pose: Pose): Promise<WatchResult> {
    const none = (state: WatchState = this.pulling ? 'pulling' : 'ready'): WatchResult => ({ added: [], cleared: false, state, known: this.known });
    if (!this.last) { this.start(now); return none(); }
    const shape = this.kind === 'steel' ? STEEL_DART : MAGNETIC_DART, room = 3 - this.known.length;
    const whole = this.empty ? findChange(this.empty, now, pose, shape, 0) : null;

    if (this.known.length && whole && whole.share < EMPTY) {
      if (++this.clear < 2) return none();
      const cleared = !this.pulling; this.start(now);
      return { added: [], cleared, state: 'ready', known: [] };
    }
    this.clear = 0;

    const c = findChange(this.last, now, pose, shape, Math.max(1, room), whole?.mask);
    if (c.share > TOO_MUCH) { this.odd++; this.maybe = []; return none('disturbed'); }
    this.odd = 0;
    // Something that was there is gone: the player has begun to pull the darts.
    if (this.known.length && c.removed) { this.maybe = []; return none('pulling'); }
    if (this.pulling || room <= 0) return none();
    let tips: FoundDart[] | null = null;
    if (!c.darts.length && this.network && c.share > FAINT) {
      // Hardly any change, as when only the point is in the picture. The network can still be sure.
      tips = await this.network(now, pose);
      const sure = tips.filter((t) => t.conf >= 0.4 && !this.known.some((k) => Math.hypot(k.hit.x - t.hit.x, k.hit.y - t.hit.y) < 12));
      c.darts = sure.slice(0, 1);
    }
    if (!c.darts.length) {
      this.maybe = [];
      // Follow slow changes of the light, but only while nothing is going on.
      if (c.share < EMPTY / 2) { this.last = now; if (!this.known.length) this.empty = now; }
      return none();
    }

    const twice = c.darts.filter((d) => this.maybe.some((m) => Math.hypot(m.hit.x - d.hit.x, m.hit.y - d.hit.y) < SAME));
    this.maybe = c.darts;
    if (twice.length < c.darts.length) return none();
    const added = (this.network ? pickTips(c.darts, tips ?? (await this.network(now, pose)), this.known) : c.darts).slice(0, room);
    this.known = [...this.known, ...added]; this.maybe = []; this.last = now;
    return { added, cleared: false, state: 'ready', known: this.known };
  }
}

/**
 * The network is more exact, but overlooks hidden darts and sometimes takes a barrel for a tip. The comparison
 * knows how many darts are new and roughly where. Together: 76 of 80 labelled darts right, 69 with the network alone.
 */
export function pickTips(changed: FoundDart[], tips: FoundDart[], known: FoundDart[]): FoundDart[] {
  const gap = (a: FoundDart, b: FoundDart) => Math.hypot(a.hit.x - b.hit.x, a.hit.y - b.hit.y);
  const free = tips.filter((t) => !known.some((k) => gap(k, t) < 9)), out: FoundDart[] = [];
  for (const c of changed) {
    const open = free.filter((t) => !out.includes(t)), close = open.filter((t) => gap(t, c) < 30).sort((a, b) => b.conf - a.conf)[0];
    out.push(close ?? (changed.length === 1 ? open.find((t) => t.conf >= 0.4) : undefined) ?? c);
  }
  return out;
}
