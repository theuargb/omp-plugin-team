// Board client: owner actions shared by the views and the command palette (same payloads and messages everywhere).
import { useSyncExternalStore } from "react";
import { api, type EnvActionResponse, type RunRecord } from "./api.ts";
import { act } from "./notify.ts";

export const NO_TMUX = "needs tmux on the hub's PATH";

export const startSession = (role: string, instance: number, fresh: boolean) =>
  act(async () => (await api<{ detail: string }>("POST", "sessions/start", { role, instance, fresh })).detail);

const control = (path: "stop" | "interrupt" | "restart", role: string, instance: number) =>
  act(async () => (await api<{ detail: string }>("POST", `sessions/${path}`, { role, instance })).detail);
export const stopSession = (role: string, instance: number) => control("stop", role, instance);
export const interruptSession = (role: string, instance: number) => control("interrupt", role, instance);
export const restartSession = (role: string, instance: number) => control("restart", role, instance);
export const startAllSessions = () => act(async () => (await api<{ detail: string }>("POST", "sessions/start-all", {})).detail);
export const stopAllSessions = () => act(async () => (await api<{ detail: string }>("POST", "sessions/stop-all", {})).detail);

export interface EnvActionBody {
  action: string;
  service?: string;
  task?: string;
}

export const postEnvAction = async (copy: string, body: EnvActionBody) =>
  (await api<EnvActionResponse>("POST", "env/action", { env: copy, wait: 0, ...body })).text;

export const envAction = (copy: string, body: EnvActionBody) => act(() => postEnvAction(copy, body));

export const runSchedule = (id: string) =>
  act(async () => {
    const out = await api<{ run: RunRecord }>("POST", `schedules/${encodeURIComponent(id)}/run`, {});
    return `${out.run.outcome}: ${out.run.detail}`;
  });

// "New card" dialog state, opened from the Cards toolbar, the `c` key and the palette.
let newCardOpen = false;
const subs = new Set<() => void>();
export function setNewCardOpen(open: boolean): void {
  newCardOpen = open;
  for (const s of subs) s();
}
export function useNewCardOpen(): boolean {
  return useSyncExternalStore(
    (cb) => (subs.add(cb), () => void subs.delete(cb)),
    () => newCardOpen,
  );
}
