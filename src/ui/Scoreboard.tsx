import { useEffect, useRef } from 'react';
import { average, bobTarget, clockTarget, CRICKET, type MatchState } from '../game/engine.ts';
import { COLORS } from './store.ts';

const bull = (n: number) => (n === 25 ? 'Bull' : String(n));

/** The line below each name: whatever matters in this game. */
function detail(s: MatchState, i: number) {
  const p = s.players[i];
  switch (s.config.mode) {
    case 'x01': return [+s.config.options.legs > 1 && `${p.legs} ${p.legs === 1 ? 'leg' : 'legs'}`, `avg ${average(p).toFixed(1)}`, !p.open && 'double to start'].filter(Boolean).join(' · ');
    case 'clock': return s.winner === i ? 'Done' : `Next: ${bull(clockTarget(p.step))}`;
    case 'killer': return p.lives > 0 ? `Double ${p.number}${p.killer ? ' · killer' : ''}` : 'Out';
    case 'bobs27': return p.lives < 0 ? 'Out' : `Double ${bull(bobTarget(s.round))}`;
    case 'shanghai': return `Number ${s.round}`;
    default: return `${p.darts} ${p.darts === 1 ? 'dart' : 'darts'}`;
  }
}

export default function Scoreboard({ state: s }: { state: MatchState }) {
  const mode = s.config.mode, list = useRef<HTMLOListElement>(null);
  // On a phone the players sit side by side: keep the one throwing in view.
  useEffect(() => {
    const l = list.current!, li = l.children[s.current] as HTMLElement; l.scrollTo({ left: li.offsetLeft - l.offsetLeft - (l.clientWidth - li.clientWidth) / 2 });
  }, [s.current]);
  return (
    <div className="scoreboard">
      <ol className="scores" ref={list}>
        {s.players.map((p, i) => (
          <li key={i} className={i === s.current && s.winner === null ? 'current' : ''} aria-current={i === s.current}>
            <span className="name"><i style={{ background: COLORS[i] }} />{s.config.players[i].name}</span>
            <strong key={mode === 'killer' ? p.lives : p.score}>{mode === 'killer' ? p.lives : p.score}</strong>
            <small>{mode === 'killer' ? `${p.lives === 1 ? 'life' : 'lives'} · ` : ''}{detail(s, i)}</small>
          </li>
        ))}
      </ol>
      {mode === 'cricket' && (
        <table className="cricket">
          <thead><tr><th />{s.players.map((_, i) => <th key={i} scope="col"><i style={{ background: COLORS[i] }} title={s.config.players[i].name} /></th>)}</tr></thead>
          <tbody>
            {CRICKET.map((n) => (
              <tr key={n} className={s.players.every((p) => (p.marks[n] ?? 0) >= 3) ? 'dead' : ''}>
                <th scope="row">{bull(n)}</th>
                {s.players.map((p, i) => <td key={i}><Mark n={p.marks[n] ?? 0} /></td>)}
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

/** Chalk marks: / then X then a circled X. */
const Mark = ({ n }: { n: number }) => (
  <svg viewBox="0 0 20 20" role="img" aria-label={`${n} of 3`}>
    {n > 0 && <path d="M5 15 15 5" />}{n > 1 && <path d="M5 5 15 15" />}{n > 2 && <circle cx="10" cy="10" r="8.6" />}
  </svg>
);
