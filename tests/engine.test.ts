import { describe, expect, it } from 'vitest';
import { centreOf, hitAt, label } from '../src/game/board.ts';
import { botAim, checkout, MODES, modeOf, replay, targetLabel, type GameEvent, type MatchConfig, type ModeId } from '../src/game/engine.ts';

const cfg = (mode: ModeId, options = {}, players = 2): MatchConfig => ({
  mode, seed: 7, players: Array.from({ length: players }, (_, i) => ({ name: `P${i + 1}` })),
  options: { ...Object.fromEntries(modeOf(mode).options.map((o) => [o.id, o.initial])), ...options },
});
/** "T20 5 D16 / 0" : darts, and `/` for the next player. */
const ev = (text: string): GameEvent[] => text.trim().split(/\s+/).filter(Boolean).map((w) => {
  if (w === '/') return { type: 'next' };
  if (w === '0') return { type: 'dart', hit: hitAt(200, 0) };
  const m = w[0] === 'T' ? 3 : w[0] === 'D' ? 2 : 1, n = w === 'BULL' ? 25 : +w.replace(/[TD]/, '');
  const c = centreOf(n, w === 'BULL' ? 2 : m); return { type: 'dart', hit: hitAt(c.x, c.y) };
});

describe('board', () => {
  it('reads every bed back from its centre', () => {
    for (let n = 1; n <= 20; n++) for (const m of [1, 2, 3]) { const c = centreOf(n, m); expect(hitAt(c.x, c.y)).toMatchObject({ number: n, mult: m }); }
    expect(label(hitAt(0, 0))).toBe('Bull'); expect(hitAt(0, 12).score).toBe(25); expect(hitAt(0, 171).score).toBe(0);
    expect(hitAt(103, 0).number).toBe(6); expect(hitAt(0, -103).number).toBe(3); expect(hitAt(-103, 0).number).toBe(11);
  });
});
describe('x01', () => {
  it('finishes only on a double', () => {
    const s = replay(cfg('x01', { start: 301 }), ev('T20 T20 T20 / 0 0 0 / T20 T19 D2'));
    expect(s.winner).toBe(0); expect(s.players[0].score).toBe(0);
  });
  it('busts back to the start of the turn', () => {
    for (const last of ['T20', '1 20', '1 19 20']) { // below zero, single finish, one left then over
      const s = replay(cfg('x01', { start: 301 }), ev(`T20 T20 T20 / 0 0 0 / T20 20 0 / 0 0 0 / 20 1 0 / 0 0 0 / 1 1 1 / 0 / ${last}`));
      expect(s.players[0].score).toBeLessThanOrEqual(17);
    }
    const s = replay(cfg('x01', { start: 301 }), ev('T20 T20 T20 / 0 / T20 1 20 / 0 / 20 20'));
    expect(s.bust).toBe(true); expect(s.players[0].score).toBe(40); expect(s.players[0].scored).toBe(261); expect(s.turnOver).toBe(true);
  });
  it('double in: nothing counts before the double, also after a bust in the first turn', () => {
    expect(replay(cfg('x01', { doubleIn: true }), ev('T20 D20 T20')).players[0].score).toBe(401);
    const s = replay(cfg('x01', { doubleIn: true, start: 101 }), ev('D20 T20 1'));
    expect(s.bust).toBe(true); expect(s.players[0]).toMatchObject({ score: 101, open: false });
  });
  it('plays legs and swaps who starts', () => {
    const leg = 'T20 T20 T20 / 0 / T20 T19 D2 /';
    const s = replay(cfg('x01', { start: 301, legs: 2 }), ev(leg));
    expect(s).toMatchObject({ leg: 2, current: 1, winner: null }); expect(s.players[0].score).toBe(301);
    expect(replay(cfg('x01', { start: 301, legs: 2 }), ev(leg + ' 0 / T20 T20 T20 / 0 / T20 T19 D2')).winner).toBe(0);
  });
  it('suggests finishes that add up and end on a double', () => {
    expect(checkout(170, 3, true)!.map(targetLabel)).toEqual(['T20', 'T20', 'Bull']);
    expect(checkout(40, 3, true)!.map(targetLabel)).toEqual(['D20']);
    const none = [169, 168, 166, 165, 163, 162, 159, 1];
    for (let n = 1; n <= 170; n++) {
      const r = checkout(n, 3, true);
      if (none.includes(n)) { expect(r, `${n}`).toBeNull(); continue; }
      expect(r!.reduce((a, t) => a + t.number * t.mult, 0), `${n}`).toBe(n); expect(r!.at(-1)!.mult).toBe(2);
    }
  });
});
describe('cricket', () => {
  it('scores only on open numbers and needs the lead to win', () => {
    let s = replay(cfg('cricket'), ev('T20 T20 20 / T20 20 0'));
    expect(s.players.map((p) => p.score)).toEqual([80, 0]);
    s = replay(cfg('cricket'), ev('T20 T20 T19 / 0 / T18 T17 T16 / 0 / T15 BULL 25'));
    expect(s.winner).toBe(0);
    s = replay(cfg('cricket'), ev('T20 T20 0 / T20 T19 T18 / 0 / T17 T16 T15 / 0 / BULL 25'));
    expect(s.winner).toBeNull();
  });
});
describe('the other modes', () => {
  it('around the clock ends on the bull', () => {
    const all = Array.from({ length: 20 }, (_, i) => i + 1), text = all.map((n) => n + (n % 3 ? '' : ' / 0 /')).join(' ') + ' 25';
    expect(replay(cfg('clock'), ev(text)).winner).toBe(0);
    expect(replay(cfg('clock', { jump: true }), ev('T1 D4')).players[0].step).toBe(5);
  });
  it('shanghai: outright win, and a draw after the last round', () => {
    expect(replay(cfg('shanghai'), ev('T1 1 D1')).winner).toBe(0);
    expect(replay(cfg('shanghai'), ev('0 / '.repeat(14))).winner).toBe(-1);
  });
  it('count up ends after the rounds', () => {
    const s = replay(cfg('countup', { rounds: 5 }), ev('1 / 2 / '.repeat(4) + '1 / 2 / '));
    expect(s.winner).toBe(1); expect(s.players.map((p) => p.score)).toEqual([5, 10]);
  });
  it('killer: earn it, take lives, skip whoever is out', () => {
    const c = cfg('killer', { lives: 3 }, 3), n = replay(c, []).players.map((p) => p.number);
    expect(new Set(n).size).toBe(3);
    const s = replay(c, ev(`D${n[1]} D${n[0]} D${n[1]} / 0 / 0 / D${n[1]} D${n[1]} 0 /`));
    expect(s.players[1].lives).toBe(0); expect(s.current).toBe(2);
    expect(replay(c, ev(`D${n[0]} D${n[1]} D${n[1]} / 0 / 0 / D${n[1]} D${n[2]} D${n[2]} / 0 / D${n[2]}`)).winner).toBe(0);
  });
  it('bob’s 27 adds hits, subtracts misses and stops at zero', () => {
    const s = replay(cfg('bobs27', {}, 1), ev('D1 D1 0 / 0 0 0'));
    expect(s.players[0].score).toBe(27);
    expect(replay(cfg('bobs27', {}, 1), ev('0 / '.repeat(12))).winner).not.toBeNull();
  });
  it('bots finish every mode, for 1 to 4 players', () => {
    let x = 1; const rnd = () => ((x = (x * 48271) % 2147483647) / 2147483647);
    for (const m of MODES) for (let n = m.minPlayers; n <= 4; n++) {
      const c = cfg(m.id, {}, n), e: GameEvent[] = []; let s = replay(c, e);
      while (s.winner === null && e.length < 1500) { if (s.turnOver) e.push({ type: 'next' }); else { const p = botAim(s, 'hard', rnd); e.push({ type: 'dart', hit: hitAt(p.x, p.y) }); } s = replay(c, e); }
      expect(s.winner, `${m.id} x${n} after ${e.length}`).not.toBeNull();
    }
  });
});
