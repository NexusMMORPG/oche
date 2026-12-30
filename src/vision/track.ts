/**
 * Follows the board from frame to frame while the camera moves.
 *
 * The first picture, seen square on, is the template. In every new frame the pose is adjusted until the board
 * looks like the template again (Lucas-Kanade on a homography, coarse to fine). It always compares with that
 * same template, so small errors do not add up. Cells that do not fit, such as darts and hands, count for little.
 */
import { apply, invert, mul, type Frame, type Mat3, type Pose } from './geometry.ts';

/** Half the width of the template, mm. Includes the numbers. */
const EXTENT = 215;
const SIZES = [40, 80, 160];
/** Share of the cells that have to look like the template. An unrelated picture gets about half. */
const MIN_FIT = 0.68;
/** Do not move the overlay for less than this many pixels: it would only jitter. */
const REST = 0.7;

interface Plane { d: Float32Array; w: number; h: number }
interface Template { n: number; v: Float32Array; x: Float32Array; y: Float32Array; j: Float32Array; count: number; at: Int32Array }

/** Grey pictures at 1/2, 1/4, 1/8 and 1/16 of the size. */
function pyramid(f: Frame): Plane[] {
  const w = f.width >> 1, h = f.height >> 1, d = new Float32Array(w * h), s = f.data, row = f.width * 4;
  for (let y = 0, i = 0; y < h; y++) for (let x = 0, a = y * 2 * row; x < w; x++, i++, a += 8) {
    const b = a + row; d[i] = (s[a] + s[a + 4] + s[b] + s[b + 4] + 2 * (s[a + 1] + s[a + 5] + s[b + 1] + s[b + 5]) + s[a + 2] + s[a + 6] + s[b + 2] + s[b + 6]) / 16;
  }
  const out = [{ d, w, h }];
  for (let k = 1; k < 4; k++) {
    const p = out[k - 1], W = p.w >> 1, H = p.h >> 1, q = new Float32Array(W * H);
    for (let y = 0, i = 0; y < H; y++) for (let x = 0; x < W; x++, i++) { const a = y * 2 * p.w + x * 2; q[i] = (p.d[a] + p.d[a + 1] + p.d[a + p.w] + p.d[a + p.w + 1]) / 4; }
    out.push({ d: q, w: W, h: H });
  }
  return out;
}

/** Reads the board at the template's cells. `m` maps -1..1 to pixels. Cells outside the picture become NaN. */
function read(pyr: Plane[], m: Mat3, t: { n: number; x: Float32Array; y: Float32Array; count: number }, out: Float32Array) {
  const c = apply(m, 0, 0), e = apply(m, 2 / t.n, 0), g = apply(m, 0, 2 / t.n), cell = Math.max(Math.hypot(e.x - c.x, e.y - c.y), Math.hypot(g.x - c.x, g.y - c.y)) / 2;
  const k = Math.max(0, Math.min(3, Math.round(Math.log2(Math.max(1, cell))))), p = pyr[k], s = 1 / (2 << k), d = p.d, w = p.w;
  for (let i = 0; i < t.count; i++) {
    const x = t.x[i], y = t.y[i], z = m[6] * x + m[7] * y + m[8], u = ((m[0] * x + m[1] * y + m[2]) / z + 0.5) * s - 0.5, v = ((m[3] * x + m[4] * y + m[5]) / z + 0.5) * s - 0.5;
    if (!(u >= 0 && v >= 0 && u < w - 1 && v < p.h - 1)) { out[i] = NaN; continue; }
    const a = u | 0, b = v | 0, fx = u - a, fy = v - b, o = b * w + a;
    out[i] = (d[o] * (1 - fx) + d[o + 1] * fx) * (1 - fy) + (d[o + w] * (1 - fx) + d[o + w + 1] * fx) * fy;
  }
}

function template(pyr: Plane[], m: Mat3, n: number): Template {
  const x: number[] = [], y: number[] = [], at = new Int32Array(n * n).fill(-1);
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) {
    const u = ((c + 0.5) * 2) / n - 1, v = ((r + 0.5) * 2) / n - 1; if (u * u + v * v > 1) continue;
    at[r * n + c] = x.length; x.push(u); y.push(v);
  }
  const count = x.length, t = { n, count, x: Float32Array.from(x), y: Float32Array.from(y), at, v: new Float32Array(count), j: new Float32Array(count * 8) };
  read(pyr, m, t, t.v);
  let s = 0, q = 0, k = 0; for (const v of t.v) if (v === v) { s += v; q += v * v; k++; }
  const mean = s / k, dev = Math.sqrt(Math.max(1, q / k - mean * mean));
  for (let i = 0; i < count; i++) t.v[i] = (t.v[i] - mean) / dev;
  for (let r = 1; r < n - 1; r++) for (let c = 1; c < n - 1; c++) {
    const i = at[r * n + c], l = at[r * n + c - 1], e = at[r * n + c + 1], u = at[(r - 1) * n + c], d = at[(r + 1) * n + c]; if (i < 0 || l < 0 || e < 0 || u < 0 || d < 0) continue;
    const gx = ((t.v[e] - t.v[l]) * n) / 4, gy = ((t.v[d] - t.v[u]) * n) / 4, X = t.x[i], Y = t.y[i], z = gx * X + gy * Y;
    if (z === z) t.j.set([gx * X, gx * Y, gx, gy * X, gy * Y, gy, -X * z, -Y * z], i * 8);
  }
  return t;
}

/** Brightness and contrast of `v` against the template, from the cells that agree. Returns the share of cells that fit. */
function compare(t: Template, v: Float32Array, r: Float32Array): number {
  let g = 0, b = 0;
  for (let round = 0; round < 3; round++) {
    let n = 0, st = 0, sv = 0, tt = 0, tv = 0;
    for (let i = 0; i < t.count; i++) { if (v[i] !== v[i] || t.v[i] !== t.v[i] || (round && Math.abs(r[i]) > 0.8)) continue; n++; st += t.v[i]; sv += v[i]; tt += t.v[i] * t.v[i]; tv += t.v[i] * v[i]; }
    if (n < t.count * 0.2) return 0;
    g = (n * tv - st * sv) / (n * tt - st * st); b = (sv - g * st) / n; if (!(g > 4)) return 0;
    for (let i = 0; i < t.count; i++) r[i] = (v[i] - b) / g - t.v[i];
  }
  let ok = 0; for (let i = 0; i < t.count; i++) if (Math.abs(r[i]) < 0.5) ok++;
  return ok / t.count;
}

export class Tracker {
  private levels: Template[];
  private base: Pose;
  private m: Mat3;
  private shown: Pose;
  private buffers: Float32Array[][];
  /** Share of the board that looked as expected in the last frame. */
  fit = 1;

  constructor(f: Frame, pose: Pose) {
    this.base = this.shown = pose; this.m = scaled(pose.inv);
    const p = pyramid(f); this.levels = SIZES.map((n) => template(p, this.m, n)); this.buffers = this.levels.map((l) => [new Float32Array(l.count), new Float32Array(l.count)]);
  }

  /** The pose in this frame, or null when the board is hidden or has moved too far. Then it stays where it was. */
  follow(f: Frame, from?: Pose): Pose | null {
    const p = pyramid(f), t = this.levels[0], [v, r] = this.buffers[0]; let m = from ? scaled(from.inv) : this.m;
    read(p, m, t, v); let fit = compare(t, v, r);
    if (fit < 0.85) {
      // It jumped: try shifts of up to a quarter of the board first.
      const start = m;
      for (let y = -6; y <= 6; y++) for (let x = -6; x <= 6; x++) {
        const q = mul(start, [1, 0, (x * 2) / t.n, 0, 1, (y * 2) / t.n, 0, 0, 1]); read(p, q, t, v); const s = compare(t, v, r); if (s > fit + 0.01) { fit = s; m = q; }
      }
    }
    for (let k = 0; k < this.levels.length; k++) { const q = this.refine(p, m, k, [10, 6, 4][k]); if (!q) { this.fit = 0; return null; } m = q; }
    const [v1, r1] = this.buffers[1]; read(p, m, this.levels[1], v1); this.fit = compare(this.levels[1], v1, r1);
    if (this.fit < MIN_FIT) return null;
    const c = m.map((x, i) => (i % 3 < 2 ? x / EXTENT : x)), inv = c.map((x) => x / c[8]), h = invert(inv); if (!h) return null;
    this.m = scaled(inv);
    const pose = { ...this.base, inv, h };
    return movement(pose, this.shown) < REST ? this.shown : (this.shown = pose);
  }

  /** The player turned the 20 by hand. */
  turned(change: (p: Pose) => Pose) {
    // Same board, other numbering: the template has to turn along, so start it from the turned pose.
    this.base = this.shown = change(this.shown); return this.base;
  }

  private refine(p: Plane[], m: Mat3, level: number, rounds: number): Mat3 | null {
    const t = this.levels[level], [v, r] = this.buffers[level], A = new Float64Array(64), B = new Float64Array(8);
    for (let round = 0; round < rounds; round++) {
      read(p, m, t, v); if (!compare(t, v, r)) return null;
      A.fill(0); B.fill(0);
      for (let i = 0; i < t.count; i++) {
        const e = r[i]; if (!(e > -1 && e < 1)) continue;
        const w = (1 - e * e) ** 2, o = i * 8, j = t.j;
        for (let a = 0; a < 8; a++) { const q = j[o + a] * w; if (q === 0) continue; B[a] += q * e; for (let b = a; b < 8; b++) A[a * 8 + b] += q * j[o + b]; }
      }
      for (let a = 0; a < 8; a++) { A[a * 9] *= 1.0001; A[a * 9] += 1e-6; for (let b = 0; b < a; b++) A[a * 8 + b] = A[b * 8 + a]; }
      const d = solve(A, B); if (!d) return null;
      const back = invert([1 + d[0], d[1], d[2], d[3], 1 + d[4], d[5], d[6], d[7], 1]); if (!back) return null;
      m = mul(m, back);
      if (Math.max(...d.map(Math.abs)) < 0.0003) break;
    }
    return m;
  }
}

const scaled = (inv: Mat3): Mat3 => inv.map((v, i) => (i % 3 < 2 ? v * EXTENT : v));

/** How far the edge of the board is apart in two poses, pixels. */
export function movement(a: Pose, b: Pose): number {
  if (a === b) return 0;
  let most = 0;
  for (const [x, y] of [[170, 0], [-170, 0], [0, 170], [0, -170]]) { const p = apply(a.inv, x, y), q = apply(b.inv, x, y); most = Math.max(most, Math.hypot(p.x - q.x, p.y - q.y)); }
  return most;
}

/** Gauss with pivoting for the 8 unknowns. */
function solve(A: Float64Array, B: Float64Array): number[] | null {
  const n = 8;
  for (let c = 0; c < n; c++) {
    let p = c; for (let r = c + 1; r < n; r++) if (Math.abs(A[r * n + c]) > Math.abs(A[p * n + c])) p = r;
    if (Math.abs(A[p * n + c]) < 1e-9) return null;
    if (p !== c) { for (let k = 0; k < n; k++) { const s = A[c * n + k]; A[c * n + k] = A[p * n + k]; A[p * n + k] = s; } const s = B[c]; B[c] = B[p]; B[p] = s; }
    for (let r = c + 1; r < n; r++) { const q = A[r * n + c] / A[c * n + c]; if (q) { for (let k = c; k < n; k++) A[r * n + k] -= q * A[c * n + k]; B[r] -= q * B[c]; } }
  }
  const x = new Array<number>(n).fill(0);
  for (let r = n - 1; r >= 0; r--) { let s = B[r]; for (let k = r + 1; k < n; k++) s -= A[r * n + k] * x[k]; x[r] = s / A[r * n + r]; }
  return x.every(Number.isFinite) ? x : null;
}
