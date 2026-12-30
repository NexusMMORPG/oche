import { expect, it } from 'vitest';
import type { Frame, Pose } from '../src/vision/geometry.ts';
import { toBoard } from '../src/vision/geometry.ts';
import { cameraFoot } from '../src/vision/change.ts';
import { pickTips, Watcher } from '../src/vision/watcher.ts';
import { hitAt } from '../src/game/board.ts';

// A camera 45 degrees to the right of a plain grey board, drawn by hand.
const W = 1280, H = 720, F = 1000, s = Math.SQRT1_2, D = 800;
/** Board point (y down, z towards the player) to pixels. */
const px = (x: number, y: number, z = 0) => { const X = x * s - z * s, Z = D - x * s - z * s; return { x: W / 2 + (F * X) / Z, y: H / 2 + (F * y) / Z }; };
const inv = [F * s - (W / 2) * s, 0, (W / 2) * D, -(H / 2) * s, F, (H / 2) * D, -s, 0, D];
const [a, b, c, d, e, f, g, h, i] = inv, det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);
const pose: Pose = { inv, h: [e * i - f * h, c * h - b * i, b * f - c * e, f * g - d * i, a * i - c * g, c * d - a * f, d * h - e * g, b * g - a * h, a * e - b * d].map((v) => v / det), rings: { doubleIn: 162, trebleOut: 107, trebleIn: 99 }, error: 0, inliers: 80 };
type P = [number, number];
let seed = 1; const rnd = () => ((seed = (seed * 48271) % 2147483647) / 2147483647);
/** Darts are given in app coordinates, y up. */
function picture(darts: P[], light = 1, cover = false): Frame {
  const data = new Uint8ClampedArray(W * H * 4);
  for (let k = 0; k < W * H; k++) { const v = 150 * light + rnd() * 6; data[k * 4] = v; data[k * 4 + 1] = v * 0.9; data[k * 4 + 2] = v * 0.7; data[k * 4 + 3] = 255; }
  const dot = (p: { x: number; y: number }, r: number, col: number[]) => { for (let y = Math.floor(p.y - r); y <= p.y + r; y++) for (let x = Math.floor(p.x - r); x <= p.x + r; x++) if (x >= 0 && y >= 0 && x < W && y < H && (x - p.x) ** 2 + (y - p.y) ** 2 <= r * r) { const k = (y * W + x) * 4; col.forEach((v, j) => (data[k + j] = v)); } };
  for (const [x, y] of darts) for (let z = 0; z <= 75; z++) dot(px(x, -y, z), z < 12 ? 8 : z < 45 ? 4 : 16, z < 12 ? [220, 230, 250] : [200, 30, 30]);
  if (cover) for (let k = 0; k < W * H * 0.6; k++) data[k * 4] = data[k * 4 + 1] = data[k * 4 + 2] = 40;
  return { data, width: W, height: H };
}
const magnet = () => { const w = new Watcher('magnetic', null); w.start({ frame: picture([]), pose }); return w; };
const see = async (w: Watcher, darts: P[], light = 1, cover = false) => w.look({ frame: picture(darts, light, cover), pose });
/** A dart counts at the third look: these are the first two. */
const wait = async (w: Watcher, darts: P[]) => { for (let k = 0; k < 2; k++) expect((await see(w, darts)).added).toHaveLength(0); };

it('knows where the camera is', () => {
  const f = cameraFoot(pose, { data: new Uint8Array(), width: W, height: H });
  expect(Math.hypot(f.x - D * s, f.y)).toBeLessThan(5); expect(Math.abs(f.height - D * s)).toBeLessThan(5);
  const q = px(50, -80); expect(toBoard(pose, q.x, q.y).x).toBeCloseTo(50, 3);
});
it('follows a whole magnetic turn, dart by dart, until the darts are pulled', async () => {
  const w = magnet(), one: P = [0, 103], two: P = [-60, -40], three: P = [12, 118];
  await wait(w, [one]);
  const r = await see(w, [one]); expect(r.added).toHaveLength(1); expect(Math.hypot(r.added[0].hit.x - 0, r.added[0].hit.y - 103)).toBeLessThan(7);
  expect((await see(w, [one])).added).toHaveLength(0);
  await wait(w, [one, two]); expect((await see(w, [one, two])).added[0].hit.score).toBe(hitAt(...two).score);
  await wait(w, [one, two, three]); expect((await see(w, [one, two, three])).added).toHaveLength(1);
  await see(w, [one, two, three]); await see(w, []); expect((await see(w, [])).cleared).toBe(true);
  await wait(w, [three]); expect((await see(w, [three])).added).toHaveLength(1);
});
it('does not count a dart when another one is taken out', async () => {
  const w = magnet(), one: P = [0, 103], two: P = [-60, -40]; await wait(w, [one, two]); expect((await see(w, [one, two])).added).toHaveLength(2);
  for (let k = 0; k < 3; k++) { const r = await see(w, [one]); expect(r.added).toHaveLength(0); expect(r.state).toBe('pulling'); }
  await see(w, []); expect((await see(w, [])).cleared).toBe(true);
});
it('ignores a player in front of the board and a change of light', async () => {
  const w = magnet(); for (let k = 0; k < 3; k++) expect((await see(w, [], 1, true)).state).toBe('disturbed');
  for (const l of [0.95, 0.9, 1.1]) for (let k = 0; k < 2; k++) expect((await see(w, [], l)).added).toHaveLength(0);
});
it('after a manual next, waits for the empty board and does not end the new turn', async () => {
  const w = magnet(), one: P = [0, 103]; await wait(w, [one]); await see(w, [one]); w.nextTurn();
  expect((await see(w, [one])).state).toBe('pulling'); await see(w, []); expect((await see(w, [])).cleared).toBe(false);
  await wait(w, [one]); expect((await see(w, [one])).added).toHaveLength(1);
});
it('prefers an exact tip near the change, and keeps the change when the tip is hidden', () => {
  const t = (x: number, y: number, conf = 0.5) => ({ hit: hitAt(x, y), image: { x: 0, y: 0 }, conf });
  expect(pickTips([t(10, 100)], [t(4, 95), t(-90, 0, 0.3)], [])[0].hit.x).toBe(4);
  expect(pickTips([t(10, 100)], [t(-60, 5, 0.3)], [])[0].hit.x).toBe(10);
  expect(pickTips([t(10, 100)], [t(12, 101)], [t(12, 101)])[0].hit.x).toBe(10);
});
