import { useCallback, useEffect, useRef, useState } from 'react';
import { R, type Hit } from '../game/board.ts';
import { detector, type Seen } from '../vision/detector.ts';
import { toImage, type Pose } from '../vision/geometry.ts';
import type { BoardKind } from '../vision/pipeline.ts';
import Segmented from './Segmented.tsx';
import { useStored } from './store.ts';

interface Props {
  /** A person is throwing, so darts in the picture count. */
  active: boolean;
  /** Changes with every turn. */
  turn: number;
  onHit: (h: Hit) => void;
  onCleared: () => void;
}
type Status = { tone: 'busy' | 'ok' | 'warn'; text: string };

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const PLACE: Record<BoardKind, string> = {
  steel: 'Prop your phone up to one side, with the whole board in the picture. From the front, the flights hide the points.',
  magnetic: 'Prop your phone up to one side, with the whole board in the picture and the 20 at the top. It must not move while you play.',
};
export const KINDS: { value: BoardKind; label: string }[] = [{ value: 'steel', label: 'Steel tip' }, { value: 'magnetic', label: 'Magnetic' }];

export default function CameraPanel({ active, turn, onHit, onCleared }: Props) {
  const video = useRef<HTMLVideoElement>(null), overlay = useRef<HTMLCanvasElement>(null), zoom = useRef<HTMLDivElement>(null), file = useRef<HTMLInputElement>(null);
  const live = useRef({ active, onHit, onCleared }); live.current = { active, onHit, onCleared };
  const [kind, setKind] = useStored<BoardKind>('darts.kind', 'steel');
  const [on, setOn] = useState(false), [photo, setPhoto] = useState<string | null>(null), [load, setLoad] = useState<number | null>(null);
  const [status, setStatus] = useState<Status | null>(null);

  const first = useRef(true);
  useEffect(() => { if (first.current) { first.current = false; return; } if (on) detector.send({ type: 'next' }); if (photo) setPhoto(null); }, [turn]);

  const ready = useCallback(async () => {
    detector.onProgress = setLoad; setLoad(0);
    try { await detector.load(kind); } finally { setLoad(null); }
  }, [kind]);

  // Show the whole picture until the board is found.
  useEffect(() => { zoom.current!.style.transform = ''; overlay.current!.width = 1; }, [on, photo]);

  // ---- live camera ----
  useEffect(() => {
    if (!on) return;
    let stopped = false, stream: MediaStream | null = null, lock: { release(): Promise<void> } | null = null;
    const v = video.current!;
    const say = (tone: Status['tone'], text: string) => !stopped && setStatus({ tone, text });

    (async () => {
      if (!navigator.mediaDevices) throw new Error('The camera only works on a secure (https) page.');
      stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } } });
      if (stopped) return stream.getTracks().forEach((t) => t.stop());
      v.srcObject = stream; await v.play();
      lock = await (navigator as unknown as { wakeLock?: { request(t: 'screen'): Promise<{ release(): Promise<void> }> } }).wakeLock?.request('screen').catch(() => null) ?? null;
      say('busy', 'Getting the dart detector ready. The first time can take a minute…'); await ready();
      if (stopped) return;
      detector.send({ type: 'open', kind }); say('busy', 'Looking for the board…');

      const small = document.createElement('canvas'); small.width = 96; small.height = 72;
      const g = small.getContext('2d', { willReadFrequently: true })!;
      let before: Uint8ClampedArray | null = null, stillSince = 0, lastLook = 0, missing = 0, thrown = 0;
      while (!stopped) {
        await wait(100);
        if (document.hidden || v.readyState < 2) continue;
        // Wait until hands and flying darts are out of the picture before looking properly.
        g.drawImage(v, 0, 0, 96, 72); const px = g.getImageData(0, 0, 96, 72).data;
        let diff = 0; if (before) for (let i = 0; i < px.length; i += 4) diff += Math.abs(px[i + 1] - before[i + 1]) > 22 ? 1 : 0;
        before = px; const t = performance.now();
        if (diff > 40) { stillSince = t; continue; }
        if (t - stillSince < 300 || t - lastLook < 350 || !live.current.active) continue;

        const seen = await detector.look(await createImageBitmap(v));
        lastLook = performance.now();
        if (stopped) return;
        draw(overlay.current!, seen); if (seen.pose) focus(zoom.current!, seen);
        if (seen.state === 'missing') { if (++missing > 1) say('warn', 'Can’t see the whole board. Move the phone back or turn on a light.'); continue; }
        missing = 0; if (!live.current.active) continue;
        thrown = seen.darts.length;
        seen.added.forEach((d) => live.current.onHit(d.hit));
        if (seen.cleared) live.current.onCleared();
        if (seen.state === 'darts') say('warn', 'Take all darts out of the board to begin.');
        else if (seen.state === 'moved') say('warn', 'The phone moved. Pull your darts, then go to the next turn.');
        else if (seen.state === 'pulling') say('busy', 'Pull all your darts to go on.');
        else if (seen.state === 'disturbed') say('busy', 'Something is in front of the board.');
        else say('ok', thrown >= 3 ? 'Three darts in. Pull them for the next turn.' : thrown ? 'Throw.' : seen.frontal ? 'Board found. Scores are more exact with the phone further to one side.' : 'Board found. Throw.');
      }
    })().catch((e: Error) => {
      if (stopped) return;
      setOn(false); setStatus({ tone: 'warn', text: e.name === 'NotAllowedError' ? 'Camera access is blocked. Allow it in your browser’s site settings, then try again.' : e.name === 'NotFoundError' ? `No camera found on this device.${kind === 'steel' ? ' You can use a photo instead.' : ''}` : e.message });
    });
    return () => { stopped = true; stream?.getTracks().forEach((t) => t.stop()); void lock?.release(); };
  }, [on, ready, kind]);

  // ---- single photo ----
  const readPhoto = async (f: File) => {
    setOn(false); setPhoto(URL.createObjectURL(f)); setStatus({ tone: 'busy', text: 'Getting the dart detector ready. The first time can take a minute…' });
    try {
      await ready(); setStatus({ tone: 'busy', text: 'Reading the photo…' });
      const seen = await detector.look(await createImageBitmap(f), true), n = seen.added.length;
      if (overlay.current) { draw(overlay.current, seen); focus(zoom.current!, seen); }
      if (!seen.pose) return setStatus({ tone: 'warn', text: 'No complete board in this photo. Try one with the whole board in it.' });
      seen.added.forEach((d) => live.current.onHit(d.hit));
      setStatus(n ? { tone: 'ok', text: `Found ${n} ${n === 1 ? 'dart' : 'darts'}. Tap a dart above to correct it.` } : { tone: 'warn', text: 'Found the board, but no darts in it.' });
    } catch (e) { setStatus({ tone: 'warn', text: (e as Error).message }); }
  };
  useEffect(() => () => { if (photo) URL.revokeObjectURL(photo); }, [photo]);

  return (
    <div className="camera">
      <div className={`camera-picture${on || photo ? '' : ' off'}`}>
        <div ref={zoom} className="camera-zoom">
        <video ref={video} playsInline muted hidden={!on} />
        {photo && <img src={photo} alt="Your dartboard" />}
        <canvas ref={overlay} hidden={!on && !photo} />
        </div>
        {!on && !photo && (
          <div className="camera-start">
            <button type="button" className="primary" onClick={() => { setOn(true); setStatus({ tone: 'busy', text: 'Starting the camera…' }); }}>Start camera</button>
          </div>
        )}
      </div>
      <p className={`camera-status ${status?.tone ?? ''}`} role="status">{load !== null && load < 1 ? `Downloading the dart detector, ${Math.round(load * 100)}%. Only needed once.` : status?.text ?? PLACE[kind]}</p>
      <div className="row">
        {!on && !photo && <Segmented label="Your board" value={kind} options={KINDS} onChange={(k) => { setKind(k); setStatus(null); }} />}
        {on && <button type="button" className="secondary" onClick={() => { detector.send({ type: 'find' }); setStatus({ tone: 'busy', text: 'Looking for the board…' }); }}>Find board</button>}
        {on && <button type="button" className="secondary" onClick={() => detector.send({ type: 'turn' })}>Turn the 20</button>}
        {(on || photo) && <button type="button" className="secondary" onClick={() => { setOn(false); setPhoto(null); setStatus(null); }}>Stop</button>}
        {!on && kind === 'steel' && <button type="button" className="secondary" disabled={!active} onClick={() => file.current!.click()}>Use a photo</button>}
        <input ref={file} type="file" accept="image/*" hidden aria-label="Photo of the board" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void readPhoto(f); }} />
      </div>
    </div>
  );
}

/** Zooms the preview to the board. */
function focus(el: HTMLElement, s: Seen) {
  if (!s.pose) { el.style.transform = ''; return; }
  const W = el.clientWidth, H = el.clientHeight, k = Math.min(W / s.width, H / s.height), ox = (W - s.width * k) / 2, oy = (H - s.height * k) / 2;
  const edge = Array.from({ length: 24 }, (_, i) => toImage(s.pose!, Math.sin((i * Math.PI) / 12) * 218, Math.cos((i * Math.PI) / 12) * 218));
  const xs = edge.map((p) => p.x * k + ox), ys = edge.map((p) => p.y * k + oy), x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  const z = Math.max(1, Math.min(5, W / (x1 - x0), H / (y1 - y0)));
  el.style.transform = `translate(${W / 2 - (z * (x0 + x1)) / 2}px, ${H / 2 - (z * (y0 + y1)) / 2}px) scale(${z})`;
}

/** Shows what the detector found, so that a wrong fit is obvious at a glance. */
function draw(c: HTMLCanvasElement, s: Seen) {
  c.width = s.width; c.height = s.height; const g = c.getContext('2d')!; g.clearRect(0, 0, c.width, c.height);
  if (!s.pose) return;
  const pose: Pose = s.pose; g.lineJoin = 'round';
  const line = (pts: { x: number; y: number }[], color: string, w: number) => { g.beginPath(); pts.forEach((p, i) => (i ? g.lineTo(p.x, p.y) : g.moveTo(p.x, p.y))); g.strokeStyle = color; g.lineWidth = w; g.stroke(); };
  const ring = (r: number, w: number) => line(Array.from({ length: 73 }, (_, i) => toImage(pose, Math.sin((i * Math.PI) / 36) * r, Math.cos((i * Math.PI) / 36) * r)), '#35e39a', w);
  ring(R.doubleOut, 4); ring(pose.rings.doubleIn, 2); ring(pose.rings.trebleOut, 2); ring(pose.rings.trebleIn, 2);
  const top = toImage(pose, 0, 196); g.fillStyle = '#35e39a'; g.font = '700 30px "Archivo Variable", sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('20', top.x, top.y);
  for (const d of s.darts) { g.beginPath(); g.arc(d.image.x, d.image.y, 13, 0, 7); g.strokeStyle = '#fff'; g.lineWidth = 7; g.stroke(); g.strokeStyle = '#e5203a'; g.lineWidth = 4; g.stroke(); }
}
