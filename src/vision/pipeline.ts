import { decode, fitBoard, letterbox, rotatePose, sameTurn, toBoard, uprightTurn, warpBoard, type Det, type Frame, type Pose } from './geometry.ts';
import { hitAt, type Hit } from '../game/board.ts';

export type BoardKind = 'steel' | 'magnetic';
export type NetName = 'crossings' | 'orientation' | 'darts';
/** Runs one network on a [1, 3, size, size] tensor and returns its first output. */
export type RunNet = (net: NetName, tensor: Float32Array, size: number) => Promise<Float32Array>;

export interface FoundDart { hit: Hit; image: { x: number; y: number }; conf: number }

const MIN_CROSSINGS = 30;
const MAX_ERROR = 3.5;

/**
 * Finds the board and which way up it is. Null when the board is not clearly visible.
 * `earlier` is a pose whose 20 is known to be right, because the player turned it by hand.
 */
export async function calibrate(run: RunNet, f: Frame, kind: BoardKind = 'steel', earlier: Pose | null = null): Promise<Pose | null> {
  const { tensor, box } = letterbox(f, 960);
  const pose = fitBoard(decode(await run('crossings', tensor, 960), 5, box, 0.3));
  if (!pose || pose.inliers < MIN_CROSSINGS || pose.error > MAX_ERROR) return null;
  if (earlier) return rotatePose(pose, sameTurn(pose, earlier));
  // The orientation network knows the numbers of steel-tip boards. On magnetic ones it got 3 of 5 wrong.
  if (kind === 'magnetic') return rotatePose(pose, uprightTurn(pose));
  const top = await run('orientation', warpBoard(f, pose.inv, 512), 512);
  return rotatePose(pose, top.indexOf(Math.max(...top)));
}

/**
 * Tuned on 91 labelled photos with three darts each: these values find 239 of 270 darts with 6 false ones.
 * Lower confidence finds a few more darts, but reads the same dart twice much more often.
 */
const MIN_CONF = 0.2;
const MIN_GAP = 7;

export async function findDarts(run: RunNet, f: Frame, pose: Pose): Promise<FoundDart[]> {
  const { tensor, box } = letterbox(f, 1280);
  return chooseDarts(decode(await run('darts', tensor, 1280), 1, box, MIN_CONF, 0.6), pose);
}

/** Expects the surest first, as decode() returns them: of two that are too close the better one stays. */
export function chooseDarts(dets: Det[], pose: Pose): FoundDart[] {
  const found: FoundDart[] = [];
  for (const d of dets) {
    const p = toBoard(pose, d.x, d.y);
    // Ignore anything well outside the board, such as spare darts on a shelf.
    if (d.conf < MIN_CONF || Math.hypot(p.x, p.y) > 235 || found.some((o) => Math.hypot(o.hit.x - p.x, o.hit.y - p.y) < MIN_GAP)) continue;
    found.push({ hit: hitAt(p.x, p.y), image: { x: d.x, y: d.y }, conf: d.conf });
  }
  return found;
}
