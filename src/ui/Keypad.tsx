import { useState } from 'react';
import { centreOf, hitAt, type Hit } from '../game/board.ts';
import Segmented from './Segmented.tsx';

export default function Keypad({ disabled, onHit }: { disabled: boolean; onHit: (h: Hit) => void }) {
  const [mult, setMult] = useState(1);
  const send = (n: number, m: number) => { const c = centreOf(n, m); onHit(hitAt(c.x, c.y)); setMult(1); };
  return (
    <div className="keypad">
      <Segmented label="Bed" value={mult} onChange={setMult} options={[{ value: 1, label: 'Single' }, { value: 2, label: 'Double' }, { value: 3, label: 'Treble' }]} />
      <div className="keys">
        {Array.from({ length: 20 }, (_, i) => i + 1).map((n) => <button key={n} type="button" disabled={disabled} onClick={() => send(n, mult)}>{['', '', 'D', 'T'][mult]}{n}</button>)}
      </div>
      <div className="keys wide">
        <button type="button" disabled={disabled} onClick={() => send(25, 1)}>25</button>
        <button type="button" disabled={disabled} onClick={() => send(25, 2)}>Bull</button>
        <button type="button" disabled={disabled} onClick={() => onHit(hitAt(0, 200))}>Miss</button>
      </div>
    </div>
  );
}
