// Env actions as a mutation keyed by copy, so rows can show in-flight requests (useMutationState) while they run.
import { useMutation } from "@tanstack/react-query";
import { type EnvActionBody, postEnvAction } from "@/actions";
import { type EnvView, queryClient } from "@/api";
import { useProject } from "@/project";
import { fail, ok } from "@/notify";
import type { DotState } from "@/shell/StatusDot";

export function useEnvAction(copy: string) {
  const project = useProject();
  return useMutation<string, Error, EnvActionBody>({
    mutationKey: ["env", project, copy],
    mutationFn: (body) => postEnvAction(project, copy, body),
    onSuccess: (text) => ok(text),
    onError: (e) => fail(e.message),
    onSettled: () => void queryClient.invalidateQueries(),
  });
}

/** failed if any service failed; else starting if any is starting/stopping; else running if all run; else stopped. */
export function aggregate(e: EnvView): DotState {
  if (e.services.some((s) => s.phase === "failed")) return "failed";
  if (e.services.some((s) => s.phase === "starting" || s.phase === "stopping")) return "starting";
  if (e.services.length > 0 && e.services.every((s) => s.phase === "running")) return "running";
  return "stopped";
}

export const sourceText = (e: EnvView): string => (e.source ? `${e.source.label}@${e.source.commit}${e.source.dirty ? "+dirty" : ""}` : "");

/** `log` search value → copy-relative target. */
export function parseLog(log: string): { kind: "service" | "task"; name: string } {
  return log.startsWith("task:") ? { kind: "task", name: log.slice(5) } : { kind: "service", name: log };
}
