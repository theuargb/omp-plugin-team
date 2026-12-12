import type { Card } from "../workflow/types.ts";

/** The task store behind the workflow: the single source of truth for cards. */
export interface Tracker {
  /** Human-readable location (shown in messages and the contract). */
  readonly location: string;
  /** Cheap change signature: equal values mean nothing changed. */
  scan(): Promise<string>;
  list(): Promise<Card[]>;
  get(id: string): Promise<Card | undefined>;
  nextId(prefix: string): Promise<string>;
  /** Writes the card in its `status`; `previousStatus` is where it was (moves). */
  write(card: Card, previousStatus?: string): Promise<void>;
}

/** A broken store (fs: a folder that is no status, a misnamed or unparsable file, one id in two folders). */
export class TrackerError extends Error {}
