import { useEffect, useState } from 'react';
import type { GameEvent, MatchConfig } from '../game/engine.ts';

export type InputMode = 'throw' | 'score' | 'camera';
export type ViewMode = '3d' | '2d';
export interface SavedMatch { config: MatchConfig; events: GameEvent[] }

export const COLORS = ['#c9283a', '#1f6fd1', '#e0a21b', '#0f8a5c', '#8a4fd0', '#e06a2b'];

/** State that survives a reload. Falls back to memory when storage is blocked. */
export function useStored<T>(key: string, initial: T) {
  const [value, set] = useState<T>(() => {
    try { const raw = localStorage.getItem(key); return raw ? (JSON.parse(raw) as T) : initial; } catch { return initial; }
  });
  useEffect(() => { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* private mode */ } }, [key, value]);
  return [value, set] as const;
}
