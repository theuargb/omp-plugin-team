// Live role sessions (memory only): leases on role instances, busy state, long-poll waiters.
import { randomUUID } from "node:crypto";
import type { CompiledConfig } from "../config/schema.ts";
import type { RegisterRequest, SessionControl, SessionProblem } from "../shared/protocol.ts";
import type { PendingAsk } from "./asks.ts";
import { HttpError } from "./errors.ts";

export interface Session {
  key: string;
  sessionId: string;
  pid: number;
  role: string;
  instance: number;
  busy: boolean;
  /** When the current turn started (busy only). */
  busySince?: number;
  /** When the last turn ended, or the session registered (idle only). */
  idleSince?: number;
  /** A stuck notice was sent for the current turn. */
  stuckNotified: boolean;
  lastSeen: number;
  /** Model (`provider/id`) and thinking level the session last reported. */
  model?: string;
  effort?: string;
  /** What stopped or holds up its last turn. */
  problem?: SessionProblem;
  /** Open long polls. */
  polls: number;
  /** Owner request the next poll delivers. */
  control?: SessionControl;
  ask?: PendingAsk;
  /** When a stop was requested (set once). */
  stopAt?: number;
  waiters: Set<() => void>;
}

/** A session without an open poll that has not been seen for this long is gone. */
const STALE_MS = 60_000;

export function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

export class Sessions {
  private byKey = new Map<string, Session>();

  constructor(
    private readonly config: () => CompiledConfig,
    private readonly isAlive: (pid: number) => boolean = pidAlive,
  ) {}

  register(req: RegisterRequest): Session {
    const config = this.config();
    const limit = config.instanceLimit(req.role);
    if (!limit) throw new HttpError(404, `team: unknown role ${req.role} (roles: ${[...config.roles.keys()].join(", ")})`);
    // The same omp session registering again (hub restart, /team role) replaces its old lease.
    for (const s of this.byKey.values()) if (s.sessionId === req.sessionId) this.drop(s.key);
    const taken = new Set(this.all().filter((s) => s.role === req.role).map((s) => s.instance));
    let instance: number | undefined;
    const preferred = req.preferredInstance;
    if (preferred !== undefined && preferred >= 1 && preferred <= limit && !taken.has(preferred)) instance = preferred;
    else for (let n = 1; n <= limit && instance === undefined; n++) if (!taken.has(n)) instance = n;
    if (instance === undefined) throw new HttpError(409, `team: all ${limit} ${req.role} instances are taken`);
    const busySince = req.busySince ? Date.parse(req.busySince) : Number.NaN;
    const session: Session = {
      key: randomUUID(),
      sessionId: req.sessionId,
      pid: req.pid,
      role: req.role,
      instance,
      busy: !Number.isNaN(busySince),
      busySince: Number.isNaN(busySince) ? undefined : busySince,
      idleSince: Number.isNaN(busySince) ? Date.now() : undefined,
      stuckNotified: false,
      lastSeen: Date.now(),
      polls: 0,
      waiters: new Set(),
    };
    this.byKey.set(session.key, session);
    return session;
  }

  /** The session of `key`, refreshed; 404 when unknown (the client re-registers). */
  get(key: string | null | undefined): Session {
    const session = key ? this.byKey.get(key) : undefined;
    if (!session) throw new HttpError(404, "team: unknown session key (hub restarted?); re-register");
    session.lastSeen = Date.now();
    return session;
  }

  drop(key: string): Session | undefined {
    const session = this.byKey.get(key);
    if (!session) return undefined;
    this.byKey.delete(key);
    session.ask?.close(false);
    this.wake(session);
    return session;
  }

  all(): Session[] {
    return [...this.byKey.values()];
  }

  ofRole(role: string): Session[] {
    return this.all().filter((s) => s.role === role);
  }

  instance(role: string, instance: number | undefined): Session | undefined {
    return instance === undefined ? undefined : this.all().find((s) => s.role === role && s.instance === instance);
  }

  wake(session: Session): void {
    for (const resolve of session.waiters) resolve();
    session.waiters.clear();
  }

  /** Drops dead or silent sessions; returns them. */
  sweep(now = Date.now()): Session[] {
    const gone = this.all().filter((s) => !this.isAlive(s.pid) || (s.polls === 0 && now - s.lastSeen > STALE_MS));
    for (const s of gone) this.drop(s.key);
    return gone;
  }
}
