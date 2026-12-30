import { useCallback, useEffect, useRef, useState } from 'react';
import { R, type Hit } from '../game/board.ts';
import { detector, type Seen } from '../vision/detector.ts';
import { LONGEST } from '../vision/frame.ts';
import { fromBoard, toImage, type Pose } from '../vision/geometry.ts';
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
  magnetic: 'Prop your phone up to one side, with the whole board in the picture and the 20 at the top. Start with an empty board. Small movements are fine.',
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
    const say = (tone: Status['tone'], text: string) => !stopped && setStatus((s) => (s?.text === text ? s : { tone, text }));

    (async () => {
      if (!navigator.mediaDevices) throw new Error('The camera only works on a secure (https) page.');
      stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } } });
      if (stopped) return stream.getTracks().forEach((t) => t.stop());
      v.srcObject = stream; await v.play();
      lock = await (navigator as unknown as { wakeLock?: { request(t: 'screen'): Promise<{ release(): Promise<void> }> } }).wakeLock?.request('screen').catch(() => null) ?? null;
      say('busy', 'Getting the dart detector ready. The first time can take a minute…'); await ready();
      if (stopped) return;
      detector.send({ type: 'open', kind }); say('busy', 'Looking for the board…');

      // The frame is shown together with what was found in it, so the overlay cannot lag behind the picture.
      const held = document.createElement('canvas'), g = held.getContext('2d')!, view: View = { x: 0, y: 0, k: 0, lost: 0 };
      let missing = 0;
      while (!stopped) {
        await nextFrame(v);
        if (document.hidden || v.readyState < 2 || !v.videoWidth) { await wait(100); continue; }
        const k = Math.min(1, LONGEST / Math.max(v.videoWidth, v.videoHeight)), w = Math.round(v.videoWidth * k), h = Math.round(v.videoHeight * k);
        if (held.width !== w || held.height !== h) { held.width = w; held.height = h; }
        g.drawImage(v, 0, 0, w, h);
        const seen = await detector.frame(await createImageBitmap(held), live.current.active);
        if (stopped) return;
        show(overlay.current!, held, seen, view);
        seen.added.forEach((d) => live.current.onHit(d.hit));
        if (seen.cleared) live.current.onCleared();
        missing = seen.state === 'missing' ? missing + 1 : 0;
        const thrown = seen.darts.length;
        if (!live.current.active) continue;
        if (seen.state === 'finding') say('busy', 'Looking for the board…');
        else if (seen.state === 'missing') { if (missing > 5) say('warn', 'Can’t see the whole board. Move the phone back or turn on a light.'); }
        else if (seen.state === 'lost') say('warn', 'Lost the board. Point the phone back at it.');
        else if (seen.state === 'darts') say('warn', 'Take all darts out of the board to begin.');
        else if (seen.state === 'pulling') say('busy', 'Pull all your darts to go on.');
        else if (seen.state === 'disturbed') say('busy', 'Waiting for a clear view of the board…');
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
      const seen = await detector.photo(await createImageBitmap(f)), n = seen.added.length;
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
        <video ref={video} playsInline muted hidden={!on} className="behind" />
        {photo && <img src={photo} alt="Your dartboard" />}
        <canvas ref={overlay} hidden={!on && !photo} className={on ? 'live' : ''} />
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

/** Zooms the photo to the board. */
function focus(el: HTMLElement, s: Seen) {
  if (!s.pose) { el.style.transform = ''; return; }
  const W = el.clientWidth, H = el.clientHeight, k = Math.min(W / s.width, H / s.height), b = bounds(s.pose);
  const z = Math.max(1, Math.min(5, W / k / (b.x1 - b.x0), H / k / (b.y1 - b.y0))), x = (W - s.width * k) / 2 + ((b.x0 + b.x1) / 2) * k, y = (H - s.height * k) / 2 + ((b.y0 + b.y1) / 2) * k;
  el.style.transform = `translate(${W / 2 - z * x}px, ${H / 2 - z * y}px) scale(${z})`;
}

/** What part of the picture is on screen: its centre and the zoom. */
interface View { x: number; y: number; k: number; lost: number }

/** Draws the frame so that the board stays in the same place on screen, however the phone moves. */
function show(c: HTMLCanvasElement, frame: HTMLCanvasElement, s: Seen, v: View) {
  const dpr = Math.min(2, devicePixelRatio || 1), W = Math.round(c.clientWidth * dpr), H = Math.round(c.clientHeight * dpr); if (!W || !H) return;
  if (c.width !== W || c.height !== H) { c.width = W; c.height = H; }
  const whole = Math.min(W / s.width, H / s.height);
  if (s.pose) {
    const b = bounds(s.pose), k = Math.max(whole, Math.min(whole * 6, W / (b.x1 - b.x0), H / (b.y1 - b.y0)));
    // The centre is followed exactly; the zoom slowly, so that it does not pump.
    v.x = (b.x0 + b.x1) / 2; v.y = (b.y0 + b.y1) / 2; v.k = v.k ? v.k + (k - v.k) * 0.15 : k; v.lost = 0;
  } else if (!v.k || ++v.lost > 25) { v.x = s.width / 2; v.y = s.height / 2; v.k = whole; }
  const g = c.getContext('2d')!; g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, W, H);
  g.setTransform(v.k, 0, 0, v.k, W / 2 - v.k * v.x, H / 2 - v.k * v.y); g.drawImage(frame, 0, 0);
  if (s.pose) mark(g, s.pose, s, dpr / v.k);
}

function bounds(pose: Pose) {
  const edge = Array.from({ length: 24 }, (_, i) => toImage(pose, Math.sin((i * Math.PI) / 12) * 218, Math.cos((i * Math.PI) / 12) * 218)), xs = edge.map((p) => p.x), ys = edge.map((p) => p.y);
  return { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
}

function draw(c: HTMLCanvasElement, s: Seen) {
  c.width = s.width; c.height = s.height; if (s.pose) mark(c.getContext('2d')!, s.pose, s, Math.max(s.width, s.height) / 800);
}

/** Shows what the detector found, so that a wrong fit is obvious at a glance. `px` is one screen pixel. */
function mark(g: CanvasRenderingContext2D, pose: Pose, s: Seen, px: number) {
  g.lineJoin = 'round';
  const line = (pts: { x: number; y: number }[], w: number) => { g.beginPath(); pts.forEach((p, i) => (i ? g.lineTo(p.x, p.y) : g.moveTo(p.x, p.y))); g.strokeStyle = '#35e39a'; g.lineWidth = w * px; g.stroke(); };
  const at = (r: number, deg: number) => toImage(pose, Math.sin((deg * Math.PI) / 180) * r, Math.cos((deg * Math.PI) / 180) * r);
  const ring = (r: number, w: number) => line(Array.from({ length: 73 }, (_, i) => at(r, i * 5)), w);
  g.globalAlpha = 0.55; for (let i = 0; i < 20; i++) line([at(20, i * 18 + 9), at(R.doubleOut, i * 18 + 9)], 1);
  ring(pose.rings.doubleIn, 1); ring(pose.rings.trebleOut, 1); ring(pose.rings.trebleIn, 1); g.globalAlpha = 1; ring(R.doubleOut, 2.5);
  const top = toImage(pose, 0, 196); g.fillStyle = '#35e39a'; g.font = `700 ${16 * px}px "Archivo Variable", sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('20', top.x, top.y);
  for (const d of s.darts) { const p = fromBoard(pose, d.hit.x, d.hit.y); g.beginPath(); g.arc(p.x, p.y, 6 * px, 0, 7); g.strokeStyle = '#fff'; g.lineWidth = 4 * px; g.stroke(); g.strokeStyle = '#e5203a'; g.lineWidth = 2.5 * px; g.stroke(); }
}

/** The next new picture of the camera. */
function nextFrame(v: HTMLVideoElement): Promise<unknown> {
  return Promise.race([new Promise((r) => ('requestVideoFrameCallback' in v ? v.requestVideoFrameCallback(r) : setTimeout(r, 33))), wait(250)]);
}
