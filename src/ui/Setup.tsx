import { lazy, Suspense } from 'react';
import Board2D from '../board/Board2D.tsx';
import { hitAt } from '../game/board.ts';
import { MODES, modeOf, replay, type BotLevel, type MatchConfig, type ModeId, type PlayerConfig } from '../game/engine.ts';
import type { BoardKind } from '../vision/pipeline.ts';
import { KINDS } from './CameraPanel.tsx';
import Segmented from './Segmented.tsx';
import { COLORS, useStored, type InputMode, type SavedMatch, type ViewMode } from './store.ts';

const Board3D = lazy(() => import('../board/Board3D.tsx'));
const SHOW = [hitAt(3, 104), hitAt(-9, 101), hitAt(8, 99)].map((hit) => ({ hit, color: COLORS[0] }));
const NONE: never[] = [];
const LEVELS: { value: BotLevel; label: string }[] = [{ value: 'easy', label: 'Easy' }, { value: 'medium', label: 'Medium' }, { value: 'hard', label: 'Hard' }];
const INPUTS: { value: InputMode; name: string; text: string }[] = [
  { value: 'throw', name: 'On screen', text: 'Aim, hold steady and let go to throw.' },
  { value: 'camera', name: 'Real board, phone camera', text: 'Steel-tip or magnetic. Point your phone at the board and darts score themselves.' },
  { value: 'score', name: 'Real board, enter scores', text: 'Tap where each dart landed.' },
];

interface Props {
  resume: SavedMatch | null; onResume: () => void; onStart: (c: MatchConfig) => void;
  input: InputMode; setInput: (i: InputMode) => void; view: ViewMode; setView: (v: ViewMode) => void;
}

export default function Setup({ resume, onResume, onStart, input, setInput, view, setView }: Props) {
  const [mode, setMode] = useStored<ModeId>('darts.mode', 'x01');
  const [allOptions, setOptions] = useStored<Record<string, MatchConfig['options']>>('darts.options', {});
  const [players, setPlayers] = useStored<PlayerConfig[]>('darts.players', [{ name: 'Player 1' }, { name: 'Computer', bot: 'medium' }]);
  const [kind, setKind] = useStored<BoardKind>('darts.kind', 'steel');
  const def = modeOf(mode), options = { ...Object.fromEntries(def.options.map((o) => [o.id, o.initial])), ...allOptions[mode] };
  const short = players.length < def.minPlayers;
  const change = (i: number, p: Partial<PlayerConfig>) => setPlayers(players.map((q, j) => (j === i ? { ...q, ...p } : q)));
  const start = () => onStart({ mode, options, seed: 1, players: players.map((p, i) => ({ ...p, name: p.name.trim() || `Player ${i + 1}` })) });
  const last = resume && replay(resume.config, resume.events);

  return (
    <div className="setup">
      <main className="setup-form">
        <header className="setup-head">
          <h1>Oche</h1>
          <p>Darts on screen, or on your own board with your phone keeping score.</p>
        </header>

        {resume && last?.winner === null && (
          <button type="button" className="resume" onClick={onResume}>
            <span><strong>Continue {modeOf(resume.config.mode).name}</strong><small>{resume.config.players.map((p) => p.name).join(', ')} · round {last.round}</small></span>
            <span aria-hidden>→</span>
          </button>
        )}

        <section>
          <h2>Game</h2>
          <div className="modes" role="radiogroup" aria-label="Game">
            {MODES.map((m) => (
              <button key={m.id} type="button" role="radio" aria-checked={m.id === mode} onClick={() => setMode(m.id)}>
                <strong>{m.name}</strong><span>{m.blurb}</span>
              </button>
            ))}
          </div>
          {def.options.length > 0 && (
            <div className="options">
              {def.options.map((o) => (
                <div key={o.id} className="option"><span>{o.label}</span>
                  <Segmented label={o.label} value={options[o.id]} options={o.choices} onChange={(v) => setOptions({ ...allOptions, [mode]: { ...options, [o.id]: v } })} />
                </div>
              ))}
            </div>
          )}
        </section>

        <section>
          <h2>Players</h2>
          <ul className="players">
            {players.map((p, i) => (
              <li key={i}>
                <i style={{ background: COLORS[i] }} />
                <input value={p.name} maxLength={16} aria-label={`Name of player ${i + 1}`} onChange={(e) => change(i, { name: e.target.value })} />
                {p.bot && <select value={p.bot} aria-label={`Level of ${p.name}`} onChange={(e) => change(i, { bot: e.target.value as BotLevel })}>{LEVELS.map((l) => <option key={l.value} value={l.value}>{l.label}</option>)}</select>}
                {players.length > 1 && <button type="button" className="quiet" aria-label={`Remove ${p.name}`} onClick={() => setPlayers(players.filter((_, j) => j !== i))}>×</button>}
              </li>
            ))}
          </ul>
          {players.length < COLORS.length && (
            <div className="row">
              <button type="button" className="secondary" onClick={() => setPlayers([...players, { name: `Player ${players.length + 1}` }])}>Add player</button>
              <button type="button" className="secondary" onClick={() => setPlayers([...players, { name: 'Computer', bot: 'medium' }])}>Add computer</button>
            </div>
          )}
        </section>

        <section>
          <h2>How you throw</h2>
          <div className="modes" role="radiogroup" aria-label="How you throw">
            {INPUTS.map((m) => (
              <button key={m.value} type="button" role="radio" aria-checked={m.value === input} onClick={() => setInput(m.value)}>
                <strong>{m.name}</strong><span>{m.text}</span>
              </button>
            ))}
          </div>
          {input === 'camera' && (
            <div className="options"><div className="option"><span>Your board</span><Segmented label="Your board" value={kind} options={KINDS} onChange={setKind} /></div></div>
          )}
        </section>

        <div className="start">
          <button type="button" className="primary" disabled={short} onClick={start}>Start {def.name}</button>
          {short && <p>{def.name} needs at least {def.minPlayers} players.</p>}
        </div>
        <footer><small>Dart detection by <a href="https://huggingface.co/geforcefan/dartscribe">dartscribe</a> (AGPL-3.0). Pictures never leave your device. <a href="https://github.com/NexusMMORPG/oche">Source code</a></small></footer>
      </main>

      <aside className="setup-board">
        {view === '3d' ? <Suspense fallback={null}><Board3D darts={SHOW} targets={NONE} spin /></Suspense> : <Board2D darts={SHOW} targets={NONE} />}
        <Segmented label="Board" value={view} onChange={setView} options={[{ value: '3d', label: '3D' }, { value: '2d', label: '2D' }]} />
      </aside>
    </div>
  );
}
