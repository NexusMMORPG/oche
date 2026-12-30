import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Board2D from '../board/Board2D.tsx';
import type { BoardView } from '../board/types.ts';
import { hitAt, label, type Hit, type Point } from '../game/board.ts';
import { average, botAim, modeOf, replay, targetLabel, targets as targetsOf, type GameEvent } from '../game/engine.ts';
import CameraPanel from './CameraPanel.tsx';
import Keypad from './Keypad.tsx';
import Scoreboard from './Scoreboard.tsx';
import Segmented from './Segmented.tsx';
import { COLORS, useStored, type InputMode, type SavedMatch, type ViewMode } from './store.ts';
import { useAim } from './useAim.ts';

const Board3D = lazy(() => import('../board/Board3D.tsx'));

interface Props {
  saved: SavedMatch; onChange: (e: GameEvent[]) => void; onExit: () => void; onRematch: () => void;
  input: InputMode; setInput: (i: InputMode) => void; view: ViewMode; setView: (v: ViewMode) => void;
}

function say(text: string) {
  if (!('speechSynthesis' in window)) return;
  speechSynthesis.cancel(); const u = new SpeechSynthesisUtterance(text); u.lang = 'en-GB'; u.rate = 1.05; speechSynthesis.speak(u);
}

export default function Match({ saved, onChange, onExit, onRematch, input, setInput, view, setView }: Props) {
  const { config, events } = saved, latest = useRef(events); latest.current = events;
  const state = useMemo(() => replay(config, events), [config, events]);
  const [board, setBoard] = useState<BoardView | null>(null), [flying, setFlying] = useState(false), [aim, setAim] = useState<Point | null>(null);
  const [editing, setEditing] = useState<number | null>(null), [pad, setPad] = useState(false), [short, setShort] = useState(false), [caller, setCaller] = useStored('darts.caller', true);

  const player = config.players[state.current], bot = player.bot, color = COLORS[state.current], done = state.winner !== null;
  const human = !bot && !done, turnNo = useMemo(() => events.filter((e) => e.type === 'next').length, [events]);
  const commit = useCallback((e: GameEvent[]) => { latest.current = e; onChange(e); }, [onChange]);
  const push = useCallback((e: GameEvent) => commit([...latest.current, e]), [commit]);

  const targets = useMemo(() => (editing === null ? targetsOf(state) : []), [state, editing]);
  const hinted = useMemo(() => (config.mode === 'x01' ? targets.slice(0, 1) : config.mode === 'cricket' ? [] : targets), [targets, config.mode]);
  const placed = useMemo(() => state.turn.map((hit) => ({ hit, color })), [state.turn, color]);

  // ---- throwing ----
  const alive = useRef(true); useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const fly = useCallback(async (p: Point) => {
    const hit = hitAt(p.x, p.y); setFlying(true);
    await board?.fly(hit, color); if (!alive.current) return;
    setFlying(false); push({ type: 'dart', hit });
  }, [board, color, push]);

  const place = (hit: Hit) => {
    if (editing !== null && editing >= state.turn.length) {
      setEditing(null); push({ type: 'dart', hit });
    } else if (editing !== null) {
      // Darts of the current turn are the last ones in the list.
      const at = latest.current.length - state.turn.length + editing;
      commit(latest.current.map((e, i) => (i === at ? { type: 'dart', hit } : e))); setEditing(null);
    } else if (!state.turnOver) push({ type: 'dart', hit });
  };
  const virtual = input === 'throw' && editing === null;
  useAim(board, {
    enabled: editing !== null || (human && !flying && !state.turnOver && input !== 'camera'), sway: virtual, onAim: setAim,
    onRelease: (p) => { if (!virtual) return place(hitAt(p.x, p.y)); const j = () => (Math.random() + Math.random() - 1) * 5; void fly({ x: p.x + j(), y: p.y + j() }); },
  });

  // ---- the computer ----
  useEffect(() => {
    if (!bot || done || state.turnOver || flying || !board || editing !== null) return;
    const t = setTimeout(() => void fly(botAim(state, bot)), 750); return () => clearTimeout(t);
  }, [bot, done, state, flying, board, fly, editing]);

  // On-screen darts are pulled automatically. On a real board the player says when, or the camera sees it.
  const auto = !!bot || input === 'throw';
  useEffect(() => {
    if (!state.turnOver || done || !auto || editing !== null) return;
    const t = setTimeout(() => push({ type: 'next' }), 1900); return () => clearTimeout(t);
  }, [state.turnOver, done, auto, editing, push, events]);

  // The camera saw the darts being pulled. With fewer than three counted, one was probably hidden: ask first.
  const cleared = () => {
    if (replay(config, latest.current).turnOver) return push({ type: 'next' });
    setShort(true); if (caller) say('Check your darts');
  };
  useEffect(() => setShort(false), [turnNo]);
  useEffect(() => { if (short && state.turnOver && !done && editing === null) push({ type: 'next' }); }, [short, state.turnOver, done, editing, push]);

  // ---- caller ----
  const total = state.turn.reduce((s, h) => s + h.score, 0), called = useRef(state.turnOver ? events.length : -1);
  useEffect(() => {
    if (!state.turnOver || called.current === events.length) return;
    called.current = events.length; if (!caller) return;
    const name = done && state.winner! >= 0 ? config.players[state.winner!].name : '';
    say(done ? (name ? `Game shot, ${name}` : 'It’s a draw') : state.bust ? 'Bust' : config.mode === 'x01' || config.mode === 'countup' ? (total ? String(total) : 'No score') : state.note.replace('−', 'minus ') || (total ? '' : 'No score'));
  }, [state, events.length, caller, done, total, config]);

  /** Takes back the last dart a person threw, with everything after it. */
  const undo = () => {
    const e = [...latest.current]; setEditing(null);
    while (e.length) { const last = e.pop()!; if (last.type === 'dart' && !config.players[replay(config, e).current].bot) break; }
    commit(e);
  };
  const canUndo = events.some((e) => e.type === 'dart') && !flying && (!bot || done || config.players.some((p) => !p.bot));

  const boardProps = { darts: placed, targets: hinted, onReady: setBoard };
  const line = editing !== null ? `Tap where dart ${editing + 1} landed`
    : short ? `Saw ${state.turn.length} of 3 darts. Tap a slot to add one, or go on.`
    : aim ? (input === 'throw' ? 'Hold steady, then let go' : label(hitAt(aim.x, aim.y)))
    : state.note ? state.note
    : config.mode === 'x01' && targets.length ? (state.players[state.current].open ? targets.map(targetLabel).join('  ') : 'Any double to start')
    : bot ? `${player.name} is throwing`
    : input === 'throw' && !events.length ? 'Press and hold on the board to aim' : ' ';

  return (
    <div className={`match${editing !== null ? ' editing' : ''} input-${input}${pad && input === 'score' ? ' with-pad' : ''}`}>
      <header className="bar">
        <button type="button" className="quiet" onClick={onExit}>← Games</button>
        <h1>{modeOf(config.mode).name}<small>Round {state.round}{config.mode === 'x01' && +config.options.legs > 1 ? `, leg ${state.leg}` : ''}</small></h1>
        <button type="button" className="quiet" aria-pressed={caller} onClick={() => { setCaller(!caller); if (caller) window.speechSynthesis?.cancel(); }}>Caller {caller ? 'on' : 'off'}</button>
      </header>

      <Scoreboard state={state} />

      <div className="stage">
        <div className="board-host">
          {view === '3d'
            ? <Suspense fallback={null}><Board3D {...boardProps} orbit={input === 'camera' && editing === null} inspect={state.turnOver && auto && editing === null} /></Suspense>
            : <Board2D {...boardProps} />}
        </div>
        <Segmented label="Board" value={view} onChange={(v) => { setBoard(null); setFlying(false); setView(v); }} options={[{ value: '3d', label: '3D' }, { value: '2d', label: '2D' }]} />
      </div>

      <section className="turn" aria-label="This turn">
        <p className={`line${state.bust ? ' bust' : ''}`} aria-live="polite">{line}</p>
        <div className="slots">
          {[0, 1, 2].map((i) => (
            <button key={i} type="button" disabled={!!bot || flying || (state.turn[i] ? false : input === 'throw' || i !== state.turn.length || state.turnOver)} aria-pressed={editing === i} aria-label={state.turn[i] ? `Dart ${i + 1}: ${label(state.turn[i])}. Correct it` : `Add dart ${i + 1}`}
              onClick={() => setEditing(editing === i ? null : i)}>{label(state.turn[i]) || <i />}</button>
          ))}
          <output aria-label="Turn total">{total}</output>
        </div>
        <div className="row">
          <button type="button" className="secondary" disabled={!canUndo} onClick={undo}>Undo</button>
          {input === 'score' && <button type="button" className="secondary" aria-pressed={pad} onClick={() => setPad(!pad)}>Keypad</button>}
          <button type="button" className="primary" disabled={!human || flying || (input === 'throw' && !state.turnOver)} onClick={() => { setEditing(null); push({ type: 'next' }); }}>{config.players.length > 1 ? 'Next player' : 'Next turn'}</button>
        </div>
      </section>

      <div className="tools">
        {input === 'camera' && <CameraPanel active={human && !short} turn={turnNo} onHit={(h) => { if (!replay(config, latest.current).turnOver) push({ type: 'dart', hit: h }); }} onCleared={cleared} />}
        {input === 'score' && pad && <Keypad disabled={editing === null && (!human || state.turnOver)} onHit={place} />}
        <Segmented label="How you throw" value={input} onChange={(v) => { setEditing(null); setInput(v); }} options={[{ value: 'throw', label: 'Throw' }, { value: 'score', label: 'Tap score' }, { value: 'camera', label: 'Camera' }]} />
      </div>

      {done && !flying && editing === null && (
        <div className="result" role="dialog" aria-label="Result">
          <div>
            <h2>{state.winner! >= 0 ? `${config.players[state.winner!].name} wins` : 'It’s a draw'}</h2>
            <ul>{state.players.map((p, i) => <li key={i}><i style={{ background: COLORS[i] }} /><span>{config.players[i].name}</span><strong>{config.mode === 'killer' ? p.lives : p.score}</strong><small>{p.darts} darts{config.mode === 'x01' ? `, avg ${average(p).toFixed(1)}` : ''}</small></li>)}</ul>
            <div className="row"><button type="button" className="secondary" onClick={undo}>Undo last dart</button><button type="button" className="secondary" onClick={onExit}>Other game</button><button type="button" className="primary" onClick={onRematch}>Play again</button></div>
          </div>
        </div>
      )}
    </div>
  );
}
