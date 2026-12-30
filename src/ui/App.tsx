import { useState } from 'react';
import Setup from './Setup.tsx';
import Match from './Match.tsx';
import { useStored, type InputMode, type SavedMatch, type ViewMode } from './store.ts';

export default function App() {
  const [saved, setSaved] = useStored<SavedMatch | null>('darts.match', null);
  const [input, setInput] = useStored<InputMode>('darts.input', 'throw');
  const [view, setView] = useStored<ViewMode>('darts.view', '3d');
  const [playing, setPlaying] = useState(false);
  const shared = { input, setInput, view, setView };
  if (playing && saved) return (
    <Match key={saved.config.seed} saved={saved} onChange={(events) => setSaved({ config: saved.config, events })} onExit={() => setPlaying(false)}
      onRematch={() => setSaved({ config: { ...saved.config, seed: newSeed() }, events: [] })} {...shared} />
  );
  return <Setup resume={saved && saved.events.length > 0 ? saved : null} onResume={() => setPlaying(true)}
    onStart={(config) => { setSaved({ config: { ...config, seed: newSeed() }, events: [] }); setPlaying(true); }} {...shared} />;
}
const newSeed = () => (Math.random() * 2 ** 31) | 1;
