export interface Comment {
  by: string;
  /** Instance of `by` when its role runs several sessions. */
  byInstance?: number;
  at: string;
  text: string;
  to: string[];
}

/** One line of a card's checklist. */
export interface ChecklistItem {
  id: number;
  text: string;
  /** To implement: agents build only ticked items. */
  todo: boolean;
  done: boolean;
  /** Role that added it, or `owner`. */
  by: string;
  /** The owner set `todo` himself; an unticked item without it waits for his decision. */
  owner?: true;
}

export interface Card {
  id: string;
  title: string;
  /** The folder (fs tracker); never stored in the file. */
  status: string;
  severity?: string;
  by: string;
  at: string;
  note?: string;
  assignee?: string;
  flow?: string;
  comments?: Comment[];
  checklist?: ChecklistItem[];
  /** When the card first entered `checklist.doing`. */
  startedAt?: string;
  /** Last instance of each role that set a status (multi-instance routing). */
  actors?: Record<string, number>;
  [field: string]: unknown;
}

/** Who acts: a bound session's role and instance, or the human (`owner`, instance 0). */
export interface Actor {
  role: string;
  instance: number;
}

export class WorkflowError extends Error {}
