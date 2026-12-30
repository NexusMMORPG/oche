import { cameraFoot, type Shot } from './change.ts';
import { rotatePose, sameTurn, type Frame, type Pose } from './geometry.ts';
import type { BoardKind, FoundDart } from './pipeline.ts';
import { movement, Tracker } from './track.ts';
import { Watcher } from './watcher.ts';

export type SeenState = 'finding' | 'missing' | 'lost' | 'darts' | 'ready' | 'pulling' | 'disturbed';
export interface SeenReport {
  /** Where the board is in this very frame. */
  pose: Pose | null;
  state: SeenState;
  darts: FoundDart[];
  added: FoundDart[];
  cleared: boolean;
  /** The camera is almost straight in front, where flights hide the points. */
  frontal?: boolean;
}
export interface Finder {
  /** Finds the board with the networks. Slow. `earlier` tells which way up it is. */
  board(f: Frame, earlier: Pose | null): Promise<Pose | null>;
  darts(s: Shot): Promise<FoundDart[]>;
}

/** Time between two looks for darts, ms. */
const LOOK = 180;
/** Faster than this between two frames, as a share of the picture, and it is blurred. */
const BLUR = 0.012;
/** The board may be hidden for this long before it is searched again, ms. */
const PATIENCE = 900;

/**
 * One camera session. Every frame goes through `frame`, which only tracks the board and is quick. Looking for
 * darts and running the networks happens on the side; what they find is part of a later report.
 */
export class Session {
  private kind: BoardKind;
  private find: Finder;
  private tracker: Tracker | null = null;
  private watcher: Watcher;
  private pose: Pose | null = null;
  private state: SeenState = 'finding';
  private added: FoundDart[] = [];
  private cleared = false;
  private job: Promise<void> | null = null;
  private lookedAt = -Infinity;
  private seenAt = -Infinity;
  private now = 0;
  private problem: unknown = null;
  private tries = 0;
  private byHand = false;

  constructor(kind: BoardKind, find: Finder) { this.kind = kind; this.find = find; this.watcher = new Watcher(kind, kind === 'steel' ? (s) => find.darts(s) : null); }

  /** With `count` off the board is only tracked, because nobody is throwing at it. */
  frame(f: Frame, time: number, count = true): SeenReport {
    if (this.problem) { const e = this.problem; this.problem = null; throw e; }
    let pose: Pose | null = null; this.now = time;
    if (!this.tracker) this.run(() => this.search(f));
    else {
      pose = this.tracker.follow(f);
      if (pose) {
        const speed = this.pose && time - this.seenAt < 500 ? movement(pose, this.pose) / Math.max(f.width, f.height) : 0;
        this.pose = pose; this.seenAt = time;
        if (this.state === 'lost') this.state = 'ready';
        if (count && !this.job && speed < BLUR && time - this.lookedAt > LOOK) { this.lookedAt = time; const s = { frame: f, pose }; this.run(() => this.look(s)); }
      } else if (time - this.seenAt > PATIENCE) { this.state = 'lost'; this.run(() => this.recover(f)); }
      else if (time - this.seenAt > PATIENCE / 3) this.state = 'disturbed';
    }
    const foot = pose && cameraFoot(pose, f), out: SeenReport = {
      pose, state: this.state, darts: this.watcher.darts, added: this.added, cleared: this.cleared,
      frontal: !!foot && Math.hypot(foot.x, foot.y) < foot.height * 0.36, // 20 degrees
    };
    this.added = []; this.cleared = false;
    return out;
  }

  /** Waits for whatever is going on beside the tracking. */
  async idle() { while (this.job) await this.job; }

  next() { this.watcher.nextTurn(); }
  /** Start again: the board is empty, and the overlay is in the wrong place. */
  again() { this.tracker = null; this.state = 'finding'; this.tries = 0; }
  /** Move the 20 one segment clockwise. */
  turn() {
    if (!this.tracker || !this.pose) return;
    const change = (p: Pose) => rotatePose(p, -1); this.byHand = true;
    this.pose = change(this.pose); this.tracker.turned(change); this.watcher.turned((s) => ({ ...s, pose: change(s.pose) }));
  }

  private run(work: () => Promise<void>) { if (!this.job) this.job = work().catch((e: unknown) => { this.problem = e; }).finally(() => { this.job = null; }); }

  private async search(f: Frame) {
    const pose = await this.find.board(f, this.byHand ? this.pose : null);
    if (!pose) { this.state = 'missing'; return; }
    // Darts in the first picture would be taken for part of the board. Give up after a while, in case it is a false alarm.
    if (this.kind === 'steel' && this.tries++ < 5 && (await this.find.darts({ frame: f, pose })).some((d) => d.conf > 0.45)) { this.state = 'darts'; return; }
    this.tracker = new Tracker(f, pose); this.pose = pose; this.seenAt = this.now; this.watcher.start({ frame: f, pose }); this.state = 'ready';
  }

  private async look(s: Shot) {
    const r = await this.watcher.look(s);
    this.added.push(...r.added); this.cleared ||= r.cleared; this.state = r.state;
  }

  /** The board is somewhere else in the picture. Find it and go on: nothing of the turn is lost. */
  private async recover(f: Frame) {
    const found = await this.find.board(f, this.pose);
    if (!found || !this.tracker || !this.pose) return;
    const near = rotatePose(found, sameTurn(found, this.pose));
    if (this.tracker.follow(f, near)) { this.pose = near; this.state = 'ready'; return; }
    // It looks different now, for example because of the light. The networks are a few pixels off, which would make
    // every edge of the board look new, so line up with the latest picture, or else start from this one.
    const last = this.watcher.latest, newer = last && new Tracker(last.frame, last.pose), pose = newer?.follow(f, near) ?? null;
    if (newer && pose) { this.tracker = newer; this.pose = pose; }
    else { this.tracker = new Tracker(f, near); this.pose = near; this.watcher.rebase({ frame: f, pose: near }); }
    this.state = 'ready';
  }
}
