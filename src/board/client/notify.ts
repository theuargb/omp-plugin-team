// Board client: owner actions. Each runs, reports its outcome as a toast and refreshes every query.
import { toast } from "@/components/ui/toast";
import { queryClient } from "./api.ts";

export function ok(message: string): void {
  toast.add({ title: message, type: "success" });
}

export function fail(message: string): void {
  toast.add({ title: message, type: "error", timeout: 8000 });
}

/** Runs an action: a returned string is shown as success, a thrown error as failure. Resolves true on success. */
export async function act(run: () => Promise<string | void>): Promise<boolean> {
  try {
    const message = await run();
    if (message) ok(message);
    return true;
  } catch (error) {
    fail((error as Error).message);
    return false;
  } finally {
    void queryClient.invalidateQueries();
  }
}
