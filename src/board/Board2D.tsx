import { useEffect, useMemo, useRef } from 'react';
import { R, SEGMENTS } from '../game/board.ts';
import { reducedMotion, type BoardProps, type BoardView } from './types.ts';

const RAD = Math.PI / 180;
const at = (r: number, deg: number) => `${(Math.sin(deg * RAD) * r).toFixed(2)} ${(-Math.cos(deg * RAD) * r).toFixed(2)}`;
export function bed(i: number, r0: number, r1: number) {
  const a = i * 18 - 9, b = a + 18;
  return `M${at(r0, a)}L${at(r1, a)}A${r1} ${r1} 0 0 1 ${at(r1, b)}L${at(r0, b)}A${r0} ${r0} 0 0 0 ${at(r0, a)}Z`;
}
export function targetPath(number: number, mult: number) {
  const i = SEGMENTS.indexOf(number as 20);
  return mult === 2 ? bed(i, R.doubleIn, R.doubleOut) : mult === 3 ? bed(i, R.trebleIn, R.trebleOut) : bed(i, R.outerBull, R.doubleIn);
}

function Face() {
  return (
    <>
      <circle r={R.board} fill="var(--board-edge)" stroke="#39423e" strokeWidth="2" />
      {SEGMENTS.map((n, i) => {
        const dark = i % 2 === 0, tone = dark ? 'var(--board-black)' : 'var(--board-cream)', hot = dark ? 'var(--board-red)' : 'var(--board-green)';
        return (
          <g key={n}>
            <path d={bed(i, R.outerBull, R.doubleIn)} fill={tone} />
            <path d={bed(i, R.trebleIn, R.trebleOut)} fill={hot} />
            <path d={bed(i, R.doubleIn, R.doubleOut)} fill={hot} />
            <text x={Math.sin(i * 18 * RAD) * 196} y={-Math.cos(i * 18 * RAD) * 196} className="board-number">{n}</text>
          </g>
        );
      })}
      <g className="board-wire" fill="none">
        {SEGMENTS.map((n, i) => <path key={n} d={`M${at(R.outerBull, i * 18 + 9)}L${at(R.doubleOut + 3, i * 18 + 9)}`} />)}
        {[R.trebleIn, R.trebleOut, R.doubleIn, R.doubleOut].map((r) => <circle key={r} r={r} />)}
      </g>
      <circle r={R.outerBull} fill="var(--board-green)" className="board-wire" />
      <circle r={R.bull} fill="var(--board-red)" className="board-wire" />
    </>
  );
}

export default function Board2D({ darts, targets, onReady }: BoardProps) {
  const svg = useRef<SVGSVGElement>(null), reticle = useRef<SVGGElement>(null), flying = useRef<SVGGElement>(null);
  const face = useMemo(() => <Face />, []);

  useEffect(() => {
    const el = svg.current!;
    const view: BoardView = {
      element: el as unknown as HTMLElement,
      toBoard(x, y) {
        const m = el.getScreenCTM(); if (!m) return null;
        const p = new DOMPoint(x, y).matrixTransform(m.inverse()); return { x: p.x, y: -p.y };
      },
      setReticle(p) {
        const g = reticle.current!; g.style.display = p ? '' : 'none';
        if (p) g.setAttribute('transform', `translate(${p.x} ${-p.y})`);
      },
      async fly(hit, color) {
        const g = flying.current!; if (reducedMotion()) return;
        g.style.color = color;
        await g.animate(
          [{ transform: `translate(${hit.x * 0.6}px, ${-hit.y + 150}px) scale(5)`, opacity: 0 }, { opacity: 1, offset: 0.35 }, { transform: `translate(${hit.x}px, ${-hit.y}px) scale(1)`, opacity: 1 }],
          { duration: 260, easing: 'cubic-bezier(.3,.1,.7,1)' }).finished.catch(() => {});
      },
    };
    onReady?.(view);
  }, []);

  return (
    <svg ref={svg} className="board2d" viewBox="-232 -232 464 464" role="img" aria-label="Dartboard">
      {face}
      {targets.map((t) => t.number === 25
        ? <circle key="25" r={t.mult === 2 ? R.bull : R.outerBull} className="board-target" />
        : <path key={`${t.number}-${t.mult}`} d={targetPath(t.number, t.mult)} className="board-target" />)}
      {darts.map((d, i) => (
        <g key={i} transform={`translate(${d.hit.x} ${-d.hit.y})`} style={{ color: d.color }}><Marker /></g>
      ))}
      <g ref={flying} className="board-flying"><Marker /></g>
      <g ref={reticle} style={{ display: 'none' }} className="board-reticle"><circle r="13" /><circle r="1.6" className="dot" /></g>
    </svg>
  );
}

const Marker = () => (
  <>
    <circle r="7.5" fill="rgb(0 0 0 / .35)" cy="1.5" />
    <circle r="6.5" fill="currentColor" stroke="#fff" strokeWidth="2" />
    <circle r="1.7" fill="#fff" />
  </>
);
