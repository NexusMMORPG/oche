import { expect, it } from 'vitest';
import { apply, invert, mul, type Frame, type Mat3, type Pose } from '../src/vision/geometry.ts';
import { Session } from '../src/vision/session.ts';
import { movement, Tracker } from '../src/vision/track.ts';

// A magnetic board seen from the right, drawn pixel by pixel, with a camera that can be shifted, turned and zoomed.
const W = 640, H = 480, s = Math.SQRT1_2, D = 800, F = 620;
const base: Mat3 = [F * s - (W / 2) * s, 0, (W / 2) * D, -(H / 2) * s, F, (H / 2) * D, -s, 0, D];
const px = (m: Mat3, x: number, y: number, z: number) => { const X = x * s - z * s, Z = D - x * s - z * s; return apply(m, W / 2 + (F * X) / Z, H / 2 + (F * y) / Z); };
const move = (dx: number, dy: number, turn: number, zoom = 1): Mat3 => { const c = Math.cos(turn) * zoom, q = Math.sin(turn) * zoom; return [c, -q, dx + W / 2 - (c * W - q * H) / 2, q, c, dy + H / 2 - (q * W + c * H) / 2, 0, 0, 1]; };
const poseAt = (m: Mat3): Pose => { const inv = mul(m, base); return { inv, h: invert(inv)!, rings: { doubleIn: 154, trebleOut: 110, trebleIn: 94 }, error: 0, inliers: 80 }; };
type P = [number, number];
let seed = 3; const rnd = () => ((seed = (seed * 48271) % 2147483647) / 2147483647);
function picture(m: Mat3, darts: P[], light = 1, cover = false): Frame {
  const data = new Uint8ClampedArray(W * H * 4), h = poseAt(m).h;
  for (let y = 0, k = 0; y < H; y++) for (let x = 0; x < W; x++, k += 4) {
    const p = apply(h, x, y), r = Math.hypot(p.x, p.y), e = Math.floor((((Math.atan2(p.x, -p.y) * 180) / Math.PI + 369) % 360) / 18) % 2;
    let c = [30, 30, 34]; if (r < 170) c = r > 154 || (r > 94 && r < 110) ? (e ? [35, 110, 85] : [205, 70, 90]) : e ? [205, 178, 120] : [28, 28, 30]; else if (r > 260) c = [150, 160, 170];
    if (cover && x > 200 && x < 460) c = [60, 70, 110];
    for (let j = 0; j < 3; j++) data[k + j] = c[j] * light + rnd() * 8; data[k + 3] = 255;
  }
  for (const [x, y] of darts) for (let z = 0; z <= 75; z++) { const p = px(m, x, -y, z), r = z < 12 ? 5 : z < 45 ? 3 : 10, c = z < 12 ? [215, 220, 230] : [40, 90, 220]; for (let v = Math.floor(p.y - r); v <= p.y + r; v++) for (let u = Math.floor(p.x - r); u <= p.x + r; u++) if (u >= 0 && v >= 0 && u < W && v < H && (u - p.x) ** 2 + (v - p.y) ** 2 <= r * r) data.set(c, (v * W + u) * 4); }
  return { data, width: W, height: H };
}
const sway = (t: number) => move(9 * Math.sin(t * 1.3), 7 * Math.cos(t * 0.9), 0.02 * Math.sin(t * 0.7), 1 + 0.02 * Math.sin(t));

it('keeps the overlay on the board while the camera sways', () => {
  const t = new Tracker(picture(sway(0), []), poseAt(sway(0)));
  for (let k = 1; k < 15; k++) { const p = t.follow(picture(sway(k * 0.4), k > 5 ? [[40, 60]] : [], 1 + 0.1 * Math.sin(k))); expect(p).not.toBeNull(); expect(movement(p!, poseAt(sway(k * 0.4)))).toBeLessThan(1.5); }
});
it('does not follow something that is not the board', () => {
  const t = new Tracker(picture(sway(0), []), poseAt(sway(0))), d = new Uint8ClampedArray(W * H * 4).map(() => rnd() * 255); expect(t.follow({ data: d, width: W, height: H })).toBeNull();
});
it('scores a turn with a hand-held camera, somebody walking past and the board leaving the picture', async () => {
  let where = sway(0), searches = 0; const ses = new Session('magnetic', { board: async () => { searches++; return poseAt(where); }, darts: async () => [] });
  const darts: P[] = [[0, 130], [-70, -50], [90, -20]], got: { x: number; y: number }[] = []; let cleared = 0, t = 0;
  const show = async (n: number, frames: number, o: { cover?: boolean; far?: boolean } = {}) => {
    for (let k = 0; k < frames; k++) { t += 0.12; where = o.far ? move(150, 20, 0.05) : sway(t); const r = ses.frame(picture(where, darts.slice(0, n), 1 + 0.05 * Math.sin(t), o.cover), t * 1000); await ses.idle(); got.push(...r.added.map((d) => d.hit)); cleared += +r.cleared; }
  };
  await show(0, 6); await show(1, 8); await show(1, 4, { cover: true }); await show(2, 8); await show(2, 14, { far: true }); await show(2, 14); await show(3, 8);
  expect(got).toHaveLength(3); got.forEach((g, i) => { const [x, y] = darts[i]; expect(Math.hypot(g.x - x, g.y - y)).toBeLessThan(9); });
  expect(cleared).toBe(0); await show(0, 8); expect(cleared).toBe(1); expect(got).toHaveLength(3); expect(searches).toBeGreaterThan(1);
}, 60000);

// Nothing is thrown in any of these, so nothing may be counted.
const recolour = (f: Frame, light: (x: number, y: number) => number, add: (x: number, y: number) => number = () => 0) => { for (let y = 0, i = 0; y < H; y++) for (let x = 0; x < W; x++, i += 4) for (let k = 0; k < 3; k++) f.data[i + k] = f.data[i + k] * light(x, y) + add(x, y); return f; };
const spot = (x: number, y: number, r: number) => Math.max(0, Math.min(1, (1.3 - Math.hypot(x, y) / r) * 2));
const nothing: Record<string, (f: Frame, k: number) => Frame> = {
  'a lamp reflected in the board': (f, k) => (k < 5 ? f : recolour(f, () => 1, (x, y) => 110 * spot(x - 330, y - 200, 24))),
  'a shadow that stays': (f, k) => (k < 5 ? f : recolour(f, (x, y) => 1 - 0.5 * spot(x - 300, y - 260, 60))),
  'an arm held into the picture': (f, k) => { if (k > 4 && k < 14) for (let y = 230; y < 285; y++) for (let x = 0; x < 330; x++) f.data.set([200, 155, 130], (y * W + x) * 4); return f; },
  'the light being switched': (f, k) => recolour(f, () => (k < 5 ? 1 : 0.55)),
};
for (const [name, change] of Object.entries(nothing)) it(`counts no dart on an empty board with ${name}`, async () => {
  const ses = new Session('magnetic', { board: async () => poseAt(sway(0)), darts: async () => [] }); let n = 0;
  for (let k = 0; k < 24; k++) { n += ses.frame(change(picture(sway(k * 0.1), []), k), k * 200).added.length; await ses.idle(); }
  expect(n).toBe(0);
}, 30000);
it('counts no dart when the board is found again a little off', async () => {
  let where = sway(0), n = 0, k = 0; const off = (m: Mat3) => { const p = poseAt(mul(move(2.5, -2, 0.006, 1.008), m)); return p; }, ses = new Session('magnetic', { board: async () => off(where), darts: async () => [] });
  for (; k < 34; k++) { where = k < 8 ? sway(k * 0.1) : move(150, 20, 0.05); const f = k > 7 && k < 15 ? recolour(picture(where, []), () => 0) : recolour(picture(where, []), () => (k < 15 ? 1 : 0.6)); n += ses.frame(f, k * 200).added.length; await ses.idle(); }
  expect(n).toBe(0); expect(ses.frame(picture(where, []), k * 200).pose).not.toBeNull();
}, 30000);
