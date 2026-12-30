/** Board geometry. Millimetres, origin at the bull, x right, y UP, the 20 at the top. */
export const SEGMENTS = [20, 1, 18, 4, 13, 6, 10, 15, 2, 17, 3, 19, 7, 16, 8, 11, 14, 9, 12, 5] as const;

export const R = { bull: 6.35, outerBull: 15.9, trebleIn: 99, trebleOut: 107, doubleIn: 162, doubleOut: 170, board: 225.5 };

export type Ring = 'S' | 'D' | 'T' | 'OB' | 'BULL' | 'MISS';
export interface Point { x: number; y: number }
export interface Hit extends Point {
  ring: Ring;
  /** 1-20, 25 for both bulls, 0 for a miss. */
  number: number;
  /** 0 for a miss, otherwise 1-3. */
  mult: number;
  score: number;
}

export function hitAt(x: number, y: number): Hit {
  const r = Math.hypot(x, y);
  if (r <= R.bull) return { x, y, ring: 'BULL', number: 25, mult: 2, score: 50 };
  if (r <= R.outerBull) return { x, y, ring: 'OB', number: 25, mult: 1, score: 25 };
  if (r > R.doubleOut) return { x, y, ring: 'MISS', number: 0, mult: 0, score: 0 };
  const deg = (Math.atan2(x, y) * 180) / Math.PI;
  const number = SEGMENTS[Math.floor((((deg + 9) % 360) + 360) % 360 / 18) % 20];
  const mult = r >= R.doubleIn ? 2 : r >= R.trebleIn && r <= R.trebleOut ? 3 : 1;
  return { x, y, ring: mult === 3 ? 'T' : mult === 2 ? 'D' : 'S', number, mult, score: number * mult };
}

/** Centre of a bed. Singles aim at the wide part between the treble and the double. */
export function centreOf(number: number, mult: number): Point {
  if (number === 25) return mult === 2 ? { x: 0, y: 0 } : { x: 0, y: 11 };
  const a = (SEGMENTS.indexOf(number as (typeof SEGMENTS)[number]) * 18 * Math.PI) / 180;
  const r = mult === 3 ? (R.trebleIn + R.trebleOut) / 2 : mult === 2 ? (R.doubleIn + R.doubleOut) / 2 : 134;
  return { x: Math.sin(a) * r, y: Math.cos(a) * r };
}

export function label(h: Hit | null | undefined): string {
  if (!h) return '';
  if (h.ring === 'MISS') return 'Miss';
  if (h.ring === 'BULL') return 'Bull';
  if (h.ring === 'OB') return '25';
  return (h.mult === 3 ? 'T' : h.mult === 2 ? 'D' : '') + h.number;
}
