import { findChange, MAGNETIC_DART, STEEL_DART, type DartShape, type Shot } from './change.ts';
import type { BoardKind, FoundDart } from './pipeline.ts';

type Network = (s: Shot) => Promise<FoundDart[]>;
export type WatchState = 'ready' | 'pulling' | 'disturbed';
export interface WatchResult { added: FoundDart[]; cleared: boolean; state: WatchState; known: FoundDart[] }

/** A magnetic dart is counted when this many looks in a row show it in the same spot. With a network to confirm it, two do. */
const LOOKS = 3;
/** The network has to see at least a hint of a steel dart. */
const HINT = 0.15;
/** With more than this changing elsewhere the pictures do not line up, or the light changed. Then nothing is counted. */
const RESTLESS = 0.04;
/** After this many looks a change that is no dart, like a lamp, is part of the board. */
const PATIENCE = 14;
/** Same spot, mm. */
const SAME = 8;
/** More of the board than this is not a dart: somebody stands in front of it. */
const TOO_MUCH = 0.15;
/** Below this nothing changed at all. */
const FAINT = 0.00015;
/** Nothing smaller than this is a dart, as a share of the board. */
const SMALLEST = 0.0008;
/** Part of the size of the darts already there that a new one has at least. */
const SLIVER = 0.22;

/**
 * Follows one turn from pictures of the board. It compares every picture with the one after the last dart, to
 * find a new dart, and with the empty board, to see when the darts have been pulled.
 */
export class Watcher {
  private kind: BoardKind;
  private network: Network | null;
  private empty: Shot | null = null;
  private last: Shot | null = null;
  private known: FoundDart[] = [];
  private maybe: FoundDart[] = [];
  private times = 0;
  private odd = 0;
  /** Size of the smallest dart of this turn. */
  private size = Infinity;
  private clear = 0;
  private pulling = false;

  /** `network` finds dart tips in the picture. Magnetic darts have none, for those pass null. */
  constructor(kind: BoardKind, network: Network | null) { this.kind = kind; this.network = network; }

  get darts() { return this.known; }

  /** Call with a picture of the board without darts. */
  start(board: Shot) { this.empty = this.last = board; this.known = []; this.maybe = []; this.times = this.odd = this.clear = 0; this.size = Infinity; this.pulling = false; }

  /** The player moved on by hand: wait until the board is empty. */
  nextTurn() { this.pulling = this.known.length > 0; this.maybe = []; }

  /** The 20 was moved: the pictures stay, their poses turn along. */
  turned(change: (s: Shot) => Shot) { if (this.empty) this.empty = change(this.empty); if (this.last) this.last = change(this.last); this.maybe = []; }

  /** The picture after the last dart. */
  get latest() { return this.last; }
  /** The camera or the light changed too much to compare with earlier pictures: go on from this one. */
  rebase(now: Shot) { if (!this.known.length) this.start(now); else { this.last = now; this.maybe = []; this.times = this.odd = 0; } }

  /** The darts in the last picture. */
  private old(shape: DartShape): Uint8Array {
    if (this.oldOf !== this.last) { this.oldOf = this.last; this.oldMask = findChange(this.empty!, this.last!, shape, 0).mask; }
    return this.oldMask!;
  }
  /** The clearest tip the network sees that is not one of the darts already counted. */
  private sure(tips: FoundDart[]) { return tips.filter((t) => t.conf >= 0.4 && !this.known.some((k) => Math.hypot(k.hit.x - t.hit.x, k.hit.y - t.hit.y) < 12)).sort((a, b) => b.conf - a.conf).slice(0, 1); }
  private oldOf: Shot | null = null;
  private oldMask: Uint8Array | null = null;

  async look(now: Shot): Promise<WatchResult> {
    const none = (state: WatchState = this.pulling ? 'pulling' : 'ready'): WatchResult => ({ added: [], cleared: false, state, known: this.known });
    if (!this.last || !this.empty) { this.start(now); return none(); }
    const shape = this.kind === 'steel' ? STEEL_DART : MAGNETIC_DART, room = 3 - this.known.length, empty = this.empty;
    let whole: ReturnType<typeof findChange> | null = null;
    const all = () => (whole ??= findChange(empty, now, shape, 1));

    const c = findChange(this.last, now, shape, Math.max(1, room), this.known.length ? () => all().mask : undefined, this.known.length ? () => this.old(shape) : undefined);
    if (c.share > TOO_MUCH) { this.maybe = []; this.clear = 0; return none('disturbed'); }

    // Empty again when nothing of the size of these darts is left.
    if (this.known.length && (c.biggest > SMALLEST || c.removed > SMALLEST || this.pulling) && all().biggest < Math.max(SMALLEST, this.size * 0.3) && all().share < 0.02) {
      if (++this.clear < 2) return none();
      const cleared = !this.pulling; this.start(now);
      return { added: [], cleared, state: 'ready', known: [] };
    }
    this.clear = 0;
    // Something that was there is gone: the player has begun to pull the darts.
    if (c.removed > this.size * 0.5) { this.maybe = []; return none('pulling'); }
    if (this.pulling || room <= 0) return none();
    // When the camera moves, the darts that are already there show a slightly different side. That is much smaller than a new dart.
    const least = Math.max(SMALLEST, this.known.length ? this.size * SLIVER : 0);
    if (c.biggest < least) c.darts = [];
    let tips: FoundDart[] | null = null;
    if (!c.darts.length && this.network && c.share > FAINT) {
      // Hardly any change, as when only the point is in the picture. The network can still be sure.
      tips = await this.network(now);
      c.darts = this.sure(tips);
    }
    if (c.darts.length && c.biggest && c.rest > RESTLESS) c.darts = [];
    if (!c.darts.length) {
      this.maybe = []; this.times = 0;
      // Follow slow changes of the light and of the camera, but only while nothing is going on.
      if (c.biggest < least || ++this.odd > PATIENCE) { this.last = now; this.odd = 0; if (!this.known.length) this.empty = now; }
      return none(c.other > 0.02 || c.rest > RESTLESS ? 'disturbed' : undefined);
    }

    const same = c.darts.length === this.maybe.length && c.darts.every((d) => this.maybe.some((m) => Math.hypot(m.hit.x - d.hit.x, m.hit.y - d.hit.y) < SAME));
    this.times = same ? this.times + 1 : 1; this.maybe = c.darts;
    if (this.times < (this.network ? 2 : LOOKS)) return none();
    let found = c.darts;
    if (this.network) {
      tips ??= await this.network(now); const all = tips;
      found = found.filter((d) => all.some((t) => t.conf >= HINT && Math.hypot(t.hit.x - d.hit.x, t.hit.y - d.hit.y) < 45));
      // Seen from the side the comparison can be far off. A new tip that the network is sure of counts too.
      if (!found.length) found = this.sure(tips);
      if (!found.length) { if (++this.odd > PATIENCE / 2) { this.last = now; this.odd = 0; this.maybe = []; this.times = 0; } return none(); }
      found = pickTips(found, tips, this.known);
    }
    const added = found.slice(0, room);
    this.known = [...this.known, ...added]; this.maybe = []; this.times = this.odd = 0; this.last = now; if (c.biggest) this.size = Math.min(this.size, c.biggest / c.darts.length);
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
