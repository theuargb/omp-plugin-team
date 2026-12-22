// Board client: owner actions shared by the views and the command palette (same payloads and messages everywhere).
import { useSyncExternalStore } from "react";
import { projectApi, type EnvActionResponse, type RunRecord } from "./api.ts";
import { act } from "./notify.ts";

export const NO_TMUX = "needs tmux on the hub's PATH";

export const startSession = (project: string, role: string, instance: number, fresh: boolean) =>
  act(async () => (await projectApi<{ detail: string }>(project, "POST", "sessions/start", { role, instance, fresh })).detail);

const control = (project: string, path: "stop" | "restart", role: string, instance: number) =>
  act(async () => (await projectApi<{ detail: string }>(project, "POST", `sessions/${path}`, { role, instance })).detail);
export const stopSession = (project: string, role: string, instance: number) => control(project, "stop", role, instance);
// No success message: the crew list shows the state at once.
const steer = (project: string, path: "pause" | "play", role: string, instance: number) =>
  act(async () => void (await projectApi(project, "POST", `sessions/${path}`, { role, instance })));
export const pauseSession = (project: string, role: string, instance: number) => steer(project, "pause", role, instance);
export const playSession = (project: string, role: string, instance: number) => steer(project, "play", role, instance);
export const restartSession = (project: string, role: string, instance: number) => control(project, "restart", role, instance);

export type CrewAction = "start-all" | "stop-all" | "pause-all" | "play-all";
export const crewAction = (project: string, action: CrewAction) =>
  act(async () => (await projectApi<{ detail: string }>(project, "POST", `sessions/${action}`, {})).detail);

export interface EnvActionBody {
  action: string;
  service?: string;
  task?: string;
}

export const postEnvAction = async (project: string, copy: string, body: EnvActionBody) =>
  (await projectApi<EnvActionResponse>(project, "POST", "env/action", { env: copy, wait: 0, ...body })).text;

export const envAction = (project: string, copy: string, body: EnvActionBody) => act(() => postEnvAction(project, copy, body));

export const runSchedule = (project: string, id: string) =>
  act(async () => {
    const out = await projectApi<{ run: RunRecord }>(project, "POST", `schedules/${encodeURIComponent(id)}/run`, {});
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
