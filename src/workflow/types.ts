export interface Comment {
  by: string;
  /** Instance of `by` when its role runs several sessions. */
  byInstance?: number;
  at: string;
  text: string;
  to: string[];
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
