import { useEffect, useRef } from 'react';
import type { Point } from '../game/board.ts';
import type { BoardView } from '../board/types.ts';

/**
 * Press, aim and let go. With `sway` the hand trembles: it settles while you hold still and gets worse
 * again if you wait too long. Without it the point is taken exactly, for entering real scores.
 */
export function useAim(view: BoardView | null, o: { enabled: boolean; sway: boolean; onAim: (p: Point | null) => void; onRelease: (p: Point) => void }) {
  const now = useRef(o); now.current = o;
  const { enabled, sway } = o;
  useEffect(() => {
    if (!view || !enabled) return;
    const el = view.element; let id: number | null = null, raw: Point | null = null, shown: Point | null = null, t0 = 0, raf = 0;
    const seed = Math.random() * 100;
    // A finger hides what it points at, so the aim sits above it.
    const place = (e: PointerEvent) => { raw = view.toBoard(e.clientX, e.clientY - (e.pointerType === 'touch' ? 56 : 0)); };
    const tick = (t: number) => {
      raf = requestAnimationFrame(tick); if (!raw) return;
      if (sway) {
        const s = (t - t0) / 1000, size = 5 + 24 * Math.exp(-s * 2.6) + Math.max(0, s - 2.2) * 6, k = t / 1000 + seed;
        shown = { x: raw.x + size * (Math.sin(k * 2.9) * 0.7 + Math.sin(k * 5.3 + 1) * 0.3), y: raw.y + size * (Math.cos(k * 2.3) * 0.7 + Math.sin(k * 6.1) * 0.3) };
      } else shown = raw;
      view.setReticle(shown); now.current.onAim(shown);
    };
    const stop = () => { cancelAnimationFrame(raf); id = null; raw = shown = null; view.setReticle(null); now.current.onAim(null); };
    const down = (e: PointerEvent) => { if (id !== null || e.button) return; id = e.pointerId; el.setPointerCapture(id); t0 = performance.now(); place(e); raf = requestAnimationFrame(tick); e.preventDefault(); };
    const move = (e: PointerEvent) => { if (e.pointerId === id) place(e); };
    const up = (e: PointerEvent) => { if (e.pointerId !== id) return; if (!sway) { place(e); shown = raw; } const p = shown ?? raw; stop(); if (p) now.current.onRelease(p); };
    const cancel = (e: PointerEvent) => { if (e.pointerId === id) stop(); };
    el.addEventListener('pointerdown', down); el.addEventListener('pointermove', move); el.addEventListener('pointerup', up); el.addEventListener('pointercancel', cancel);
    return () => { stop(); el.removeEventListener('pointerdown', down); el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', cancel); };
  }, [view, enabled, sway]);
}
