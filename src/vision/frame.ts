import type { Frame } from './geometry.ts';
import type { SeenReport } from './session.ts';

/** Longest side of the pictures everything works on, pixels. */
export const LONGEST = 1280;
export type Seen = { type: 'seen'; id: number; width: number; height: number; error?: string } & SeenReport;
export const NOTHING: Seen = { type: 'seen', id: 0, width: 1, height: 1, pose: null, state: 'missing', darts: [], added: [], cleared: false };

let canvas: OffscreenCanvas | null = null;
export function toFrame(bitmap: ImageBitmap): Frame {
  const k = LONGEST / Math.max(bitmap.width, bitmap.height), width = Math.round(bitmap.width * k), height = Math.round(bitmap.height * k);
  canvas ??= new OffscreenCanvas(width, height); if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height; }
  const g = canvas.getContext('2d', { willReadFrequently: true })!; g.imageSmoothingQuality = 'high';
  g.drawImage(bitmap, 0, 0, width, height); bitmap.close();
  return g.getImageData(0, 0, width, height);
}
