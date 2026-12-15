// Owner notifications: desktop (notify-send) and/or a configured shell command; the last ones are kept for the board.
import { basename } from "node:path";
import type { CompiledConfig } from "../config/schema.ts";
import { isoNow } from "../shared/time.ts";

export type NoticeKind = "owner-ping" | "schedule" | "stuck" | "env" | "wake";

export interface Notice {
  at: string;
  kind: NoticeKind;
  title: string;
  text: string;
}

const KEEP = 50;

export class Notifier {
  private notices: Notice[] = [];

  constructor(
    private readonly root: string,
    private readonly config: () => CompiledConfig | undefined,
  ) {}

  /** Fire and forget: never throws, never waits. */
  send(kind: NoticeKind, title: string, text: string): void {
    const full = `omp-team · ${basename(this.root)}: ${title}`;
    this.notices.unshift({ at: isoNow(), kind, title: full, text });
    this.notices.length = Math.min(this.notices.length, KEEP);
    const notify = this.config()?.notify;
    if (!notify) return;
    try {
      if (notify.desktop && Bun.which("notify-send")) {
        Bun.spawn(["notify-send", "--app-name=omp-team", full, text], { stdout: "ignore", stderr: "ignore" });
      }
      if (notify.command) {
        const child = Bun.spawn(["bash", "-c", notify.command], {
          cwd: this.root,
          env: { ...process.env, OMP_TEAM_NOTICE_KIND: kind, OMP_TEAM_NOTICE_TITLE: full, OMP_TEAM_NOTICE_TEXT: text },
          stdout: "ignore",
          stderr: "pipe",
        });
        void child.exited.then(async (code) => {
          if (code !== 0) console.error(isoNow(), "notify command failed:", (await new Response(child.stderr).text()).trim());
        });
      }
    } catch (error) {
      console.error(isoNow(), "notify failed:", (error as Error).message);
    }
  }

  recent(): Notice[] {
    return this.notices;
  }
}
