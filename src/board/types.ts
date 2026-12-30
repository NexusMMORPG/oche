import type { Hit, Point } from '../game/board.ts';
import type { Target } from '../game/engine.ts';

export interface PlacedDart { hit: Hit; color: string }

export interface BoardProps {
  darts: PlacedDart[];
  targets: Target[];
  /** Hands out the controls once the board is on the page. */
  onReady?: (view: BoardView) => void;
  /** Lets the player turn the 3D board by dragging. */
  orbit?: boolean;
  /** 3D: move in to look at the finished turn. */
  inspect?: boolean;
}

/** What the match screen needs from a board, whichever way it is drawn. */
export interface BoardView {
  element: HTMLElement;
  /** Screen position to board mm, or null when it is off the board plane. */
  toBoard(clientX: number, clientY: number): Point | null;
  setReticle(p: Point | null): void;
  /** Throws a dart and resolves when it has landed. */
  fly(hit: Hit, color: string): Promise<void>;
}

export const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
