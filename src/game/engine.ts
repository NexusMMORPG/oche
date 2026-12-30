/**
 * A match is its settings plus a list of events. The state is always replayed from those, so undo and
 * correcting a misread dart are just edits to the list.
 */
import { centreOf, SEGMENTS, type Hit, type Point } from './board.ts';

export type ModeId = 'x01' | 'cricket' | 'clock' | 'shanghai' | 'countup' | 'killer' | 'bobs27';
export type BotLevel = 'easy' | 'medium' | 'hard';
export interface PlayerConfig { name: string; bot?: BotLevel }
export interface MatchConfig {
  mode: ModeId;
  players: PlayerConfig[];
  options: Record<string, number | boolean>;
  /** Fixes the random numbers dealt in Killer, so that a replay gives the same match. */
  seed: number;
}

export type GameEvent = { type: 'dart'; hit: Hit } | { type: 'next' };

export interface PlayerState {
  /** The big number on the scoreboard. */
  score: number;
  legs: number;
  darts: number;
  /** Points scored in X01, for the average. */
  scored: number;
  /** X01 with double in: has the player started? */
  open: boolean;
  /** Cricket marks per number, 0-3. */
  marks: Record<number, number>;
  /** Around the Clock: position in 1..20, bull. */
  step: number;
  /** Killer. */
  number: number;
  lives: number;
  killer: boolean;
}

export interface MatchState {
  config: MatchConfig;
  players: PlayerState[];
  current: number;
  /** 1-based. */
  round: number;
  leg: number;
  turn: Hit[];
  /** The current player as they were when the turn began. */
  before: PlayerState;
  /** No more darts count until the next `next` event. */
  turnOver: boolean;
  bust: boolean;
  /** Player index, or -1 for a draw. */
  winner: number | null;
  legWinner: number | null;
  /** One short line about what just happened. */
  note: string;
}

export interface OptionDef { id: string; label: string; choices: { value: number | boolean; label: string }[]; initial: number | boolean }
export interface ModeDef { id: ModeId; name: string; blurb: string; minPlayers: number; options: OptionDef[] }

const yesNo = (id: string, label: string, initial: boolean): OptionDef =>
  ({ id, label, initial, choices: [{ value: true, label: 'On' }, { value: false, label: 'Off' }] });
const pick = (id: string, label: string, initial: number, values: number[]): OptionDef =>
  ({ id, label, initial, choices: values.map((v) => ({ value: v, label: String(v) })) });

export const MODES: ModeDef[] = [
  { id: 'x01', name: 'X01', blurb: 'Count down to exactly zero.', minPlayers: 1, options: [
    pick('start', 'Start at', 501, [301, 501, 701]), yesNo('doubleOut', 'Double out', true), yesNo('doubleIn', 'Double in', false), pick('legs', 'Legs to win', 1, [1, 2, 3, 5])] },
  { id: 'cricket', name: 'Cricket', blurb: 'Close 15 to 20 and the bull, then score on what others left open.', minPlayers: 1, options: [yesNo('points', 'Points', true)] },
  { id: 'clock', name: 'Around the Clock', blurb: 'Hit 1 to 20 in order, then the bull.', minPlayers: 1, options: [yesNo('jump', 'Doubles and trebles skip ahead', false)] },
  { id: 'shanghai', name: 'Shanghai', blurb: 'One number per round. Single, double and treble in one turn wins outright.', minPlayers: 1, options: [pick('rounds', 'Rounds', 7, [7, 10, 20])] },
  { id: 'countup', name: 'Count Up', blurb: 'Highest total after the last round wins.', minPlayers: 1, options: [pick('rounds', 'Rounds', 8, [5, 8, 10])] },
  { id: 'killer', name: 'Killer', blurb: 'Hit your own double to become a killer, then take the others’ lives.', minPlayers: 2, options: [pick('lives', 'Lives', 3, [3, 5])] },
  { id: 'bobs27', name: 'Bob’s 27', blurb: 'Doubles practice. Miss all three and you lose the double’s value.', minPlayers: 1, options: [] },
];
export const modeOf = (id: ModeId) => MODES.find((m) => m.id === id)!;

export const CRICKET = [20, 19, 18, 17, 16, 15, 25];
export const clockTarget = (step: number) => (step < 20 ? step + 1 : 25);

// ---------- replay ----------

export function replay(config: MatchConfig, events: GameEvent[]): MatchState {
  const s = start(config);
  for (const e of events) if (e.type === 'dart') throwDart(s, e.hit); else endTurn(s);
  return s;
}

function start(config: MatchConfig): MatchState {
  const deal = shuffled(SEGMENTS, config.seed), o = config.options;
  const score = config.mode === 'x01' ? +o.start : config.mode === 'bobs27' ? 27 : 0;
  const players = config.players.map((_, i): PlayerState => ({
    score, legs: 0, darts: 0, scored: 0, open: !o.doubleIn, marks: {}, step: 0, number: deal[i], lives: +(o.lives ?? 0), killer: false,
  }));
  return {
    config, players, before: { ...players[0] }, current: 0, round: 1, leg: 1, turn: [], turnOver: false, bust: false, winner: null, legWinner: null, note: '',
  };
}

function throwDart(s: MatchState, hit: Hit) {
  if (s.turnOver || s.winner !== null) return;
  const p = s.players[s.current];
  s.turn.push(hit); p.darts++; s.note = '';
  rules[s.config.mode](s, p, hit);
  if (s.turn.length === 3 || s.winner !== null) s.turnOver = true;
  if (s.turnOver) afterTurn(s, p);
}

type Rule = (s: MatchState, p: PlayerState, h: Hit) => void;
const rules: Record<ModeId, Rule> = {
  x01(s, p, h) {
    const o = s.config.options, isDouble = h.mult === 2;
    if (!p.open) { if (!isDouble) return; p.open = true; }
    const left = p.score - h.score;
    if (left < 0 || (o.doubleOut && (left === 1 || (left === 0 && !isDouble)))) {
      // Bust: the whole turn is worth nothing.
      p.score = s.before.score; p.scored = s.before.scored; p.open = s.before.open;
      s.bust = true; s.turnOver = true; s.note = 'Bust';
      return;
    }
    p.score = left; p.scored += h.score;
    if (left === 0) {
      p.legs++; s.turnOver = true; s.legWinner = s.current;
      if (p.legs >= +o.legs) s.winner = s.current; else s.note = `Leg to ${s.config.players[s.current].name}`;
    }
  },
  cricket(s, p, h) {
    if (!CRICKET.includes(h.number)) return;
    const had = p.marks[h.number] ?? 0, now = Math.min(3, had + h.mult), extra = had + h.mult - now;
    p.marks[h.number] = now;
    const open = s.players.some((q) => q !== p && (q.marks[h.number] ?? 0) < 3);
    if (extra && open && s.config.options.points) p.score += extra * h.number;
    if (now === 3 && had < 3) s.note = `${h.number === 25 ? 'Bull' : h.number} closed`;
    if (CRICKET.every((n) => (p.marks[n] ?? 0) === 3) && s.players.every((q) => q.score <= p.score)) s.winner = s.current;
  },
  clock(s, p, h) {
    if (h.number !== clockTarget(p.step)) return;
    if (p.step === 20) { p.score = 21; s.winner = s.current; return; }
    p.step = Math.min(20, p.step + (s.config.options.jump ? h.mult : 1));
    p.score = p.step;
  },
  shanghai(s, p, h) {
    if (h.number !== s.round) return;
    p.score += h.score;
    if ([1, 2, 3].every((m) => s.turn.some((d) => d.number === s.round && d.mult === m))) { s.winner = s.current; s.note = 'Shanghai!'; }
  },
  countup(_s, p, h) { p.score += h.score; },
  killer(s, p, h) {
    if (h.mult !== 2) return;
    const i = s.players.findIndex((q) => q.number === h.number && q.lives > 0);
    if (i < 0) return;
    const q = s.players[i], name = s.config.players[i].name;
    if (!p.killer) { if (q === p) { p.killer = true; s.note = `${name} is a killer`; } return; }
    q.lives--;
    s.note = q === p ? `${name} hit their own double` : q.lives ? `${name} loses a life` : `${name} is out`;
    const alive = s.players.filter((x) => x.lives > 0);
    if (alive.length === 1) s.winner = s.players.indexOf(alive[0]);
    if (q === p && !q.lives) s.turnOver = true;
  },
  bobs27() { /* counted at the end of the turn */ },
};

function afterTurn(s: MatchState, p: PlayerState) {
  if (s.config.mode === 'bobs27') {
    const n = bobTarget(s.round), value = (n === 25 ? 25 : n) * 2, hits = s.turn.filter((h) => h.number === n && h.mult === 2).length;
    p.score += hits ? hits * value : -value;
    s.note = hits ? `+${hits * value}` : `−${value}`;
    if (p.score <= 0) { p.score = 0; p.lives = -1; }
  }
  if (s.winner === null && isLast(s)) finishOnRounds(s);
}
export const bobTarget = (round: number) => (round <= 20 ? round : 25);

/** Who can still throw. */
const playing = (s: MatchState, i: number) =>
  s.config.mode === 'killer' ? s.players[i].lives > 0 : s.config.mode === 'bobs27' ? s.players[i].lives >= 0 : true;

const roundLimit = (s: MatchState) =>
  s.config.mode === 'bobs27' ? 21 : s.config.mode === 'shanghai' || s.config.mode === 'countup' ? +s.config.options.rounds : Infinity;

function isLast(s: MatchState) {
  const later = s.players.some((_, i) => i > s.current && playing(s, i));
  if (later) return false;
  return s.round >= roundLimit(s) || (s.config.mode === 'bobs27' && !s.players.some((_, i) => playing(s, i)));
}

function finishOnRounds(s: MatchState) {
  const top = Math.max(...s.players.map((p) => p.score)), best = s.players.filter((p) => p.score === top);
  s.winner = best.length === 1 ? s.players.indexOf(best[0]) : -1;
  s.turnOver = true;
}

function endTurn(s: MatchState) {
  if (s.winner !== null) return;
  if (!s.turnOver) {
    // Ended early, e.g. a dart missed the board and the others were pulled.
    s.turnOver = true;
    afterTurn(s, s.players[s.current]);
    if ((s.winner as number | null) !== null) return;
  }
  const n = s.players.length;
  if (s.legWinner !== null) {
    s.leg++; s.round = 1; s.legWinner = null;
    s.current = (s.leg - 1) % n;
    for (const p of s.players) { p.score = +s.config.options.start; p.open = !s.config.options.doubleIn; }
  } else {
    const first = s.config.mode === 'x01' ? (s.leg - 1) % n : 0;
    do {
      s.current = (s.current + 1) % n;
      if (s.current === first) s.round++;
    } while (!playing(s, s.current));
  }
  s.turn = []; s.turnOver = false; s.bust = false; s.note = '';
  s.before = { ...s.players[s.current] };
}

function shuffled(list: readonly number[], seed: number): number[] {
  const a = [...list]; let x = seed >>> 0 || 1;
  for (let i = a.length - 1; i > 0; i--) { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; const j = x % (i + 1); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

// ---------- checkouts, targets, bots ----------

export interface Target { number: number; mult: number }
export const targetLabel = (t: Target) => (t.number === 25 ? (t.mult === 2 ? 'Bull' : '25') : ['', '', 'D', 'T'][t.mult] + t.number);

const FINISH = [20, 16, 18, 12, 10, 8, 14, 6, 4, 2, 19, 17, 15, 13, 11, 9, 7, 5, 3, 1, 25];
const SETUP: Target[] = [
  ...[20, 19, 18, 17, 16, 15, 14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1].map((number) => ({ number, mult: 3 })),
  { number: 25, mult: 2 }, { number: 25, mult: 1 }];
const SINGLES: Target[] = [20, 19, 18, 17, 16, 15, 14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1].map((number) => ({ number, mult: 1 }));

/** The usual way to finish `left` with this many darts, or null. */
export function checkout(left: number, darts: number, doubleOut: boolean): Target[] | null {
  if (left <= 0 || darts <= 0 || left > 180) return null;
  for (let n = 1; n <= darts; n++) { const r = route(left, n, doubleOut); if (r) return r; }
  return null;
}
function route(left: number, darts: number, doubleOut: boolean): Target[] | null {
  if (darts === 1) {
    if (!doubleOut) { const t = [...SINGLES, ...SETUP].find((x) => x.number * x.mult === left); if (t) return [t]; }
    const f = FINISH.find((x) => x * 2 === left);
    return f ? [{ number: f, mult: 2 }] : null;
  }
  // Prefer leaving a comfortable double: try the good finishes in order before settling for any.
  let best: Target[] | null = null, bestRank = Infinity;
  for (const t of darts === 2 ? [...SINGLES, ...SETUP] : SETUP) {
    const rest = left - t.number * t.mult;
    if (rest < (doubleOut ? 2 : 1)) continue;
    const r = route(rest, darts - 1, doubleOut);
    if (!r) continue;
    const rank = FINISH.indexOf(r[r.length - 1].number) + (t.mult === 1 ? 0 : 3) + (t.number === 25 ? 8 : 0) + (20 - Math.min(20, t.number)) * 0.4;
    if (rank < bestRank) { bestRank = rank; best = [t, ...r]; }
  }
  return best;
}

/** What the current player should go for. Used for hints and by the computer. */
export function targets(s: MatchState): Target[] {
  const p = s.players[s.current], o = s.config.options, left = 3 - s.turn.length;
  if (s.turnOver || s.winner !== null) return [];
  switch (s.config.mode) {
    case 'x01': {
      if (!p.open) return [{ number: 20, mult: 2 }];
      return checkout(p.score, left, !!o.doubleOut) ?? [];
    }
    case 'cricket': return CRICKET.filter((n) => (p.marks[n] ?? 0) < 3).map((n) => ({ number: n, mult: n === 25 ? 2 : 3 }));
    case 'clock': return [{ number: clockTarget(p.step), mult: 1 }];
    case 'shanghai': return [{ number: s.round, mult: 3 }];
    case 'countup': return [];
    case 'killer': return p.killer
      ? s.players.filter((q) => q !== p && q.lives > 0).map((q) => ({ number: q.number, mult: 2 }))
      : [{ number: p.number, mult: 2 }];
    case 'bobs27': return [{ number: bobTarget(s.round), mult: 2 }];
  }
}

/** Spread of the computer's darts, mm. */
const SPREAD: Record<BotLevel, number> = { easy: 36, medium: 19, hard: 9 };

export function botAim(s: MatchState, level: BotLevel, random: () => number = Math.random): Point {
  let t = targets(s)[0] ?? { number: 20, mult: 3 };
  const p = s.players[s.current];
  if (s.config.mode === 'x01' && p.open && !targets(s).length && p.score <= 62) {
    // No finish with the darts in hand: leave an even number instead of risking a bust.
    const n = p.score % 2 ? 1 : 2;
    t = { number: p.score > 41 ? Math.min(20, p.score - 40) : n, mult: 1 };
  }
  const c = centreOf(t.number, t.mult), g = () => Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
  return { x: c.x + g() * SPREAD[level], y: c.y + g() * SPREAD[level] };
}

export function average(p: PlayerState) { return p.darts ? (p.scored / p.darts) * 3 : 0; }
