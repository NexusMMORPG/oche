/**
 * Finds darts by comparing the board with an earlier picture of it. Needs no trained network, so it works
 * for darts the network has never seen, above all magnetic ones.
 *
 * A dart stands out of the board. Seen from the camera and projected onto the board plane, everything above
 * the plane moves away from the camera's foot point (the spot on the board plane right in front of the lens).
 * So the end of the changed area that is nearest to that foot point is where the dart touches the board.
 */
import { apply, mul, toBoard, type Frame, type Pose } from './geometry.ts';
import { hitAt } from '../game/board.ts';
import type { FoundDart } from './pipeline.ts';

/** Work on every second pixel: precise enough and four times faster. */
const STEP = 2;
/** Share of the normal threshold that still counts when following a dart to its tip. */
const FAINT = 0.8;

export interface DartShape {
  /** Millimetres (board units) from the board to the end of the flights. */
  length: number;
  /** Half the width of the flights. */
  flight: number;
  /** From the edge of the tip or magnet to its middle. */
  inset: number;
  /** Weight of a change that could be a shadow. Grey steel barrels look like one, so they need a milder filter. */
  shadow: number;
}
export const MAGNETIC_DART: DartShape = { length: 75, flight: 20, inset: 6, shadow: 0.1 };
export const STEEL_DART: DartShape = { length: 150, flight: 20, inset: 0, shadow: 0.35 };

export interface Foot { x: number; y: number; height: number }

/** Where the camera is, in board mm (y down), from the pose and a lens that keeps the board's axes square. */
export function cameraFoot(pose: Pose, f: Frame): Foot {
  const m = pose.inv, cx = f.width / 2, cy = f.height / 2, long = Math.max(f.width, f.height);
  const col = (j: number) => [m[j] - cx * m[6 + j], m[3 + j] - cy * m[6 + j], m[6 + j]];
  const a = col(0), b = col(1), t = col(2);
  // The board's axes are square and equally long, which gives two equations for the focal length.
  const f1 = -(a[0] * b[0] + a[1] * b[1]) / (a[2] * b[2]);
  const f2 = -(a[0] ** 2 + a[1] ** 2 - b[0] ** 2 - b[1] ** 2) / (a[2] ** 2 - b[2] ** 2);
  const w1 = Math.abs(a[2] * b[2]), w2 = Math.abs(a[2] ** 2 - b[2] ** 2), sq = w1 > w2 ? f1 : f2;
  // Head on the equations say nothing: use the usual lens of a phone.
  let focal = Math.sqrt(sq) / long; if (!(focal > 0.5 && focal < 1.7)) focal = 0.78;
  const F = focal * long, r1 = [a[0] / F, a[1] / F, a[2]], r2 = [b[0] / F, b[1] / F, b[2]], T = [t[0] / F, t[1] / F, t[2]];
  const s = 2 / (Math.hypot(...r1) + Math.hypot(...r2)), n1 = r1.map((v) => v * s), n2 = r2.map((v) => v * s), T1 = T.map((v) => v * s);
  const n3 = [n1[1] * n2[2] - n1[2] * n2[1], n1[2] * n2[0] - n1[0] * n2[2], n1[0] * n2[1] - n1[1] * n2[0]];
  const dot = (p: number[], q: number[]) => p[0] * q[0] + p[1] * q[1] + p[2] * q[2];
  return { x: -dot(n1, T1), y: -dot(n2, T1), height: Math.abs(dot(n3, T1)) };
}

/** A picture and where the board is in it. */
export interface Shot { frame: Frame; pose: Pose }

export interface Change { darts: FoundDart[]; /** Share of the board that looks different, 0-1. */ share: number; /** Size of the biggest piece that disappeared, compared with `present`. */ removed: number; mask: Uint8Array; /** Size of the biggest piece, as a share of the board. */ biggest: number; /** Size of the biggest piece that is no dart: a hand, a shadow, glare. */ other: number; /** Share of the board that changed without being part of a dart. */ rest: number }

/**
 * Up to `most` darts that are in `now` but not in `then`. The camera may have moved in between: the board of the
 * earlier picture is laid over the new one first. `present` marks where `now` differs from the empty board: an
 * area outside it looks empty now, so a dart was taken away there rather than added.
 * `old` marks the darts in `then`: they show a different side when the camera moves, which is no new dart.
 */
export function findChange(then: Shot, shot: Shot, shape: DartShape, most = 3, present?: () => Uint8Array, old?: () => Uint8Array): Change {
  const { frame: now, pose } = shot, W = Math.floor(now.width / STEP), H = Math.floor(now.height / STEP), n = W * H;
  const inside = new Uint8Array(n), diff = new Uint8Array(n), B = now.data, h = pose.h;
  // Look a little past the edge of the board, because the flights stick out.
  for (let y = 0, i = 0; y < H; y++) for (let x = 0; x < W; x++, i++) {
    const X = x * STEP, Y = y * STEP, w = h[6] * X + h[7] * Y + h[8], u = (h[0] * X + h[1] * Y + h[2]) / w, v = (h[3] * X + h[4] * Y + h[5]) / w, r = u * u + v * v;
    if (r < 330 * 330) inside[i] = r < 215 * 215 ? 2 : 1;
  }
  const moved = then.pose.inv !== pose.inv, toThen = mul(then.pose.inv, h), A = overlay(then, shot, inside, W, H, moved);
  const src = (i: number) => (((i / W) | 0) * STEP * now.width + (i % W) * STEP) * 4;
  // Phones keep adjusting exposure and white balance: remove the overall change first.
  const gain = [0, 1, 2].map((k) => {
    const q: number[] = []; for (let i = 0; i < n; i += 13) if (inside[i] === 2 && A[i * 3 + k] > 40) q.push((B[src(i) + k] + 1) / (A[i * 3 + k] + 1));
    q.sort((a, b) => a - b); return q.length ? q[q.length >> 1] : 1;
  });
  const raw = new Float32Array(n), noise: number[] = [], [g0, g1, g2] = gain;
  for (let i = 0; i < n; i++) if (inside[i]) {
    const s = src(i), a = i * 3, b0 = A[a] * g0, b1 = A[a + 1] * g1, b2 = A[a + 2] * g2, c0 = B[s], c1 = B[s + 1], c2 = B[s + 2];
    let d = Math.max(Math.abs(c0 - b0), Math.abs(c1 - b1), Math.abs(c2 - b2));
    // A shadow makes all colours darker by the same factor. It is a change, but not a dart.
    const lb = b0 + b1 + b2, q = (c0 + c1 + c2) / (lb || 1);
    if (lb > 90 && q < 0.96 && q > 0.35 && Math.max(Math.abs(c0 - b0 * q), Math.abs(c1 - b1 * q), Math.abs(c2 - b2 * q)) < (shape.shadow < 0.2 ? 9 + lb * 0.018 : 14)) d *= shape.shadow;
    // Edges never line up perfectly after a movement: a colour that was right next to this spot is no change.
    if (moved && d > 12 && i > W && i < n - W) {
      let e = 0;
      for (let k = 0; k < 3; k++) {
        const o = a + k, l = A[o - 3], r = A[o + 3], u = A[o - 3 * W], v = A[o + 3 * W], c = B[s + k] / gain[k];
        const lo = Math.min(A[o], l, r, u, v), hi = Math.max(A[o], l, r, u, v); e = Math.max(e, (c < lo ? lo - c : c > hi ? c - hi : 0) * gain[k]);
      }
      d = Math.min(d, e);
    }
    raw[i] = d; if (i % 11 === 0 && inside[i] === 2) noise.push(d);
  }
  noise.sort((a, b) => a - b);
  const limit = Math.max(26, (noise[noise.length >> 1] ?? 0) * 4.5);
  // Average over 3x3 so that single noisy pixels and one-pixel shifts of the wires drop out.
  let changed = 0, area = 0;
  for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
    const i = y * W + x; if (!inside[i]) continue;
    let s = 0; for (let v = -W; v <= W; v += W) s += raw[i + v - 1] + raw[i + v] + raw[i + v + 1];
    if (s / 9 > limit) diff[i] = 1;
    if (inside[i] === 2) { area++; changed += diff[i]; }
  }
  let pieces = most > 0 ? blobs(diff, W, H, 4) : [];
  if (moved && old && pieces.length) {
    // Drop the edges of the darts that were there already, before one of them is taken for the tip of a new dart.
    // A piece as big as the dart itself stays: that is another dart in front of it, or the dart was taken out.
    const was = label(old(), W, H);
    pieces = pieces.filter((px) => {
      let on = 0, size = 0;
      for (const i of px) {
        const q = apply(toThen, (i % W) * STEP, ((i / W) | 0) * STEP), s = near(was, W, H, Math.round(q.x / STEP), Math.round(q.y / STEP));
        if (s) { on++; size = Math.max(size, s); }
      }
      return on <= px.length * 0.75 || px.length >= size * 0.6;
    });
  }
  const foot = cameraFoot(pose, now), darts: FoundDart[] = [], least = Math.max(10, area * 0.00025);
  let mask: Uint8Array | null = null;
  let removed = 0, first = 0, biggest = 0, other = 0, used = 0;
  while (pieces.length && darts.length < most) {
    const dart = assemble(pieces, W, pose, foot, now);
    if (dart.length < least) break;
    if (present) {
      mask ??= present(); let there = 0; for (const i of dart) there += mask[i];
      if (there < dart.length * 0.4) { removed ||= dart.length / area; continue; }
    }
    biggest ||= dart.length / area;
    // Darts of one set are about equally big. Anything much smaller is a loose part of the first one.
    if (first && dart.length < first * 0.45) break;
    first ||= dart.length;
    const tip = touchPoint(dart, W, pose, foot, shape, (x, y) => (x < 1 || y < 1 || x >= W - 1 || y >= H - 1 ? 0 : raw[y * W + x] / limit));
    if (!tip || Math.hypot(tip.x, tip.y) > 235) continue;
    const look = looks(dart, W, H, inside, A, B, src, gain, pose, foot, shape); const size = dart.length / area, ok = isDart(look, size, shape);
    if (!ok) { other = Math.max(other, size); continue; }
    const im = apply(pose.inv, tip.x, tip.y), p = toBoard(pose, im.x, im.y);
    // Two new darts at once are rare, two pieces of the same one are not.
    if (darts.some((d) => Math.hypot(d.hit.x - p.x, d.hit.y - p.y) < 45)) continue;
    used += dart.length;
    darts.push({ hit: hitAt(p.x, p.y), image: im, conf: Math.min(1, dart.length / (area * 0.004)) });
  }
  return { darts, share: area ? changed / area : 0, removed, mask: diff, biggest, other, rest: area ? Math.max(0, changed - used) / area : 0 };
}

/** What a changed area looks like, to tell a dart from light, hands and edges that do not line up. */
export interface Looks {
  /** Size on the board in mm: from tail to tip, and across. */
  long: number; wide: number;
  /** Length a dart would have here, mm. */
  expected: number;
  /** How much of the board's pattern still shows through, 0-1. Light and shadow leave it, a dart covers it. */
  pattern: number;
  /** Share of the area that is more than an edge. */
  solid: number;
  /** It reaches in from outside. */
  reaches: boolean;
}
/** Limits from 360 comparisons with magnetic darts and 57 with none. */
function isDart(l: Looks, size: number, shape: DartShape) {
  if (size > 0.08 || l.wide > 95) return false;
  // Seen from the side a steel dart reaches far beyond the board and is thin. The network confirms those.
  return shape === STEEL_DART || (!l.reaches && l.wide > 13 && l.long > Math.max(13, l.expected * 0.35) && l.long < 170 + l.expected * 1.3 && l.pattern < 0.5 && l.solid > 0.12);
}
function looks(px: number[], W: number, H: number, inside: Uint8Array, A: Float32Array, B: ArrayLike<number>, src: (i: number) => number, gain: number[], pose: Pose, foot: Foot, shape: DartShape): Looks {
  const on = new Set(px), pts = px.map((i) => apply(pose.h, (i % W) * STEP, ((i / W) | 0) * STEP)), n = px.length;
  const mx = pts.reduce((s, p) => s + p.x, 0) / n, my = pts.reduce((s, p) => s + p.y, 0) / n, far = Math.hypot(mx - foot.x, my - foot.y) || 1, dx = (mx - foot.x) / far, dy = (my - foot.y) / far;
  const along = pts.map((p) => (p.x - mx) * dx + (p.y - my) * dy).sort((a, b) => a - b), side = pts.map((p) => (p.y - my) * dx - (p.x - mx) * dy).sort((a, b) => a - b), at = (v: number[], q: number) => v[Math.min(n - 1, Math.floor(q * n))];
  let edge = 0, core = 0, sa = 0, sb = 0, saa = 0, sbb = 0, sab = 0;
  for (const i of px) {
    const x = i % W, y = (i / W) | 0;
    if (x < 3 || y < 3 || x >= W - 3 || y >= H - 3) continue;
    if (!inside[i - 2] || !inside[i + 2] || !inside[i - 2 * W] || !inside[i + 2 * W]) edge++;
    if (on.has(i - 2) && on.has(i + 2) && on.has(i - 2 * W) && on.has(i + 2 * W)) core++;
    const s = src(i); let a = 0, b = 0; for (let k = 0; k < 3; k++) { a += A[i * 3 + k] * gain[k]; b += B[s + k]; }
    sa += a; sb += b; saa += a * a; sbb += b * b; sab += a * b;
  }
  const va = saa - (sa * sa) / n, vb = sbb - (sb * sb) / n, c = sab - (sa * sb) / n;
  return {
    long: at(along, 0.98) - at(along, 0.02), wide: at(side, 0.98) - at(side, 0.02), expected: (far * shape.length) / Math.max(shape.length, foot.height), solid: core / n, reaches: edge > 3,
    pattern: va > n * 400 && vb > 0 && c > 0 ? (c * c) / (va * vb) : 0,
  };
}

/** Every marked pixel gets the size of the area it belongs to. */
function label(mask: Uint8Array, W: number, H: number): Uint32Array {
  const out = new Uint32Array(mask.length); for (const px of blobs(mask, W, H, 4)) for (const i of px) out[i] = px.length; return out;
}
function near(size: Uint32Array, W: number, H: number, x: number, y: number) {
  let most = 0; for (let v = Math.max(0, y - 3); v <= Math.min(H - 1, y + 3); v++) for (let u = Math.max(0, x - 3); u <= Math.min(W - 1, x + 3); u++) most = Math.max(most, size[v * W + u]);
  return most;
}

/** The earlier picture as the camera would see it now, at every STEP-th pixel. */
function overlay(then: Shot, now: Shot, inside: Uint8Array, W: number, H: number, moved: boolean): Float32Array {
  const out = new Float32Array(W * H * 3), { data, width, height } = then.frame, m = mul(then.pose.inv, now.pose.h);
  for (let y = 0, i = 0; y < H; y++) for (let x = 0; x < W; x++, i++) {
    if (!inside[i]) continue;
    const X = x * STEP, Y = y * STEP;
    if (!moved) { const s = (Y * width + X) * 4; out[i * 3] = data[s]; out[i * 3 + 1] = data[s + 1]; out[i * 3 + 2] = data[s + 2]; continue; }
    const w = m[6] * X + m[7] * Y + m[8], u = (m[0] * X + m[1] * Y + m[2]) / w, v = (m[3] * X + m[4] * Y + m[5]) / w;
    // Was not in the picture then, so nothing can be said about it.
    if (!(u >= 0 && v >= 0 && u < width - 1 && v < height - 1)) { inside[i] = 0; continue; }
    const a = u | 0, b = v | 0, fx = u - a, fy = v - b, s = (b * width + a) * 4, r = s + width * 4;
    for (let k = 0; k < 3; k++) out[i * 3 + k] = (data[s + k] * (1 - fx) + data[s + 4 + k] * fx) * (1 - fy) + (data[r + k] * (1 - fx) + data[r + 4 + k] * fx) * fy;
  }
  return out;
}

/** Direction in the picture from a dart's tail to its tip. */
function towardsBoard(x: number, y: number, pose: Pose, foot: Foot) {
  const p = apply(pose.h, x, y), q = apply(pose.inv, p.x + (foot.x - p.x) * 0.02, p.y + (foot.y - p.y) * 0.02), l = Math.hypot(q.x - x, q.y - y) || 1;
  return { x: (q.x - x) / l, y: (q.y - y) / l };
}

/**
 * Takes the biggest piece out of the list together with the pieces that continue it. Where a dart has the
 * colour of the board behind it there is no change, so one dart often arrives in several pieces.
 */
function assemble(pieces: number[][], W: number, pose: Pose, foot: Foot, f: Frame): number[] {
  const dart = pieces.shift()!, reach = Math.max(f.width, f.height) * 0.06;
  const middle = (px: number[]) => { let x = 0, y = 0; for (const i of px) { x += i % W; y += (i / W) | 0; } return { x: (x / px.length) * STEP, y: (y / px.length) * STEP }; };
  const m = middle(dart), d = towardsBoard(m.x, m.y, pose, foot);
  const span = (px: number[]) => { let lo = Infinity, hi = -Infinity; for (const i of px) { const a = ((i % W) * STEP - m.x) * d.x + (((i / W) | 0) * STEP - m.y) * d.y; if (a < lo) lo = a; if (a > hi) hi = a; } return { lo, hi }; };
  let own = span(dart);
  for (let again = true; again;) {
    again = false;
    for (let k = 0; k < pieces.length; k++) {
      const s = span(pieces[k]), gap = Math.max(s.lo - own.hi, own.lo - s.hi, 0), c = middle(pieces[k]);
      const along = (c.x - m.x) * d.x + (c.y - m.y) * d.y, side = Math.abs((c.y - m.y) * d.x - (c.x - m.x) * d.y);
      // Darts lean a little, so allow more to the side the further away a piece is.
      if (gap > reach || side > 10 + Math.abs(along) * 0.28) continue;
      for (const i of pieces[k]) dart.push(i);
      pieces.splice(k, 1); own = { lo: Math.min(own.lo, s.lo), hi: Math.max(own.hi, s.hi) }; again = true; break;
    }
  }
  return dart;
}

/** Where the dart touches the board, in board mm (y down). */
function touchPoint(px: number[], W: number, pose: Pose, foot: Foot, shape: DartShape, change: (x: number, y: number) => number) {
  const xs = px.map((i) => (i % W) * STEP), ys = px.map((i) => ((i / W) | 0) * STEP);
  const mx = xs.reduce((s, v) => s + v, 0) / px.length, my = ys.reduce((s, v) => s + v, 0) / px.length, c = apply(pose.h, mx, my);
  const far = Math.hypot(c.x - foot.x, c.y - foot.y), stretch = shape.length / Math.max(shape.length, foot.height - shape.length);
  if (far * stretch < shape.flight * 1.3) {
    // Looking along the dart: the flights hide the tip, but it is almost behind their middle.
    const k = (shape.length * 0.75) / Math.max(shape.length, foot.height - shape.length * 0.75);
    return { x: (c.x + foot.x * k) / (1 + k), y: (c.y + foot.y * k) / (1 + k) };
  }
  const d = towardsBoard(mx, my, pose, foot), along = xs.map((x, i) => (x - mx) * d.x + (ys[i] - my) * d.y), end = along.reduce((a, b) => Math.max(a, b), -Infinity);
  let sx = 0, sy = 0, n = 0;
  along.forEach((a, i) => { if (a > end - 5) { sx += xs[i]; sy += ys[i]; n++; } });
  // The point itself is thin and changes little: follow it on from there with a lower threshold.
  let x = sx / n / STEP, y = sy / n / STEP, tx = x, ty = y;
  for (let k = 0, quiet = 0; k < 40 && quiet < 3; k++) {
    let best = 0, side = 0;
    for (const s of [0, -1, 1, -2, 2]) { const v = change(Math.round(x + d.x - s * d.y), Math.round(y + d.y + s * d.x)); if (v > best * 1.15) { best = v; side = s; } }
    x += d.x - side * 0.5 * d.y; y += d.y + side * 0.5 * d.x;
    if (best > FAINT) { tx = x; ty = y; quiet = 0; } else quiet++;
  }
  const t = apply(pose.h, tx * STEP, ty * STEP), l = Math.hypot(t.x - foot.x, t.y - foot.y) || 1;
  return { x: t.x + ((t.x - foot.x) / l) * shape.inset, y: t.y + ((t.y - foot.y) / l) * shape.inset };
}

/** Connected areas, biggest first. Gaps of a few pixels are bridged: the barrel often has the colour of the board. */
function blobs(mask: Uint8Array, W: number, H: number, least: number): number[][] {
  const GAP = 3, seen = new Uint8Array(mask.length), out: number[][] = [];
  for (let i = 0; i < mask.length; i++) if (mask[i] && !seen[i]) {
    const px = [i]; seen[i] = 1;
    for (let k = 0; k < px.length; k++) {
      const x = px[k] % W, y = Math.floor(px[k] / W);
      for (let v = Math.max(0, y - GAP); v <= Math.min(H - 1, y + GAP); v++) for (let u = Math.max(0, x - GAP); u <= Math.min(W - 1, x + GAP); u++) {
        const j = v * W + u; if (mask[j] && !seen[j]) { seen[j] = 1; px.push(j); }
      }
    }
    if (px.length >= least) out.push(px);
  }
  return out.sort((a, b) => b.length - a.length);
}
