import { useEffect, useRef } from 'react';
import { BoardScene } from './scene.ts';
import type { BoardProps } from './types.ts';

export default function Board3D({ darts, targets, onReady, orbit = false, inspect = false, spin = false }: BoardProps & { spin?: boolean }) {
  const host = useRef<HTMLDivElement>(null), scene = useRef<BoardScene | null>(null);
  useEffect(() => {
    const s = (scene.current = new BoardScene(host.current!));
    onReady?.({ element: host.current!, toBoard: (x, y) => s.toBoard(x, y), setReticle: (p) => s.setReticle(p), fly: (h, c) => s.fly(h, c) });
    return () => { s.dispose(); scene.current = null; };
  }, []);
  useEffect(() => scene.current?.setDarts(darts), [darts]);
  useEffect(() => scene.current?.setTargets(targets), [targets]);
  useEffect(() => scene.current?.setOrbit(orbit), [orbit]);
  useEffect(() => scene.current?.setInspect(inspect), [inspect]);
  useEffect(() => scene.current?.setSpin(spin), [spin]);
  return <div ref={host} className="board3d" role="img" aria-label="Dartboard in 3D" />;
}
