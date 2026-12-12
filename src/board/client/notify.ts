// Board client: owner actions. Each runs, reports its outcome as a notification and refreshes every query.
import { notifications } from "@mantine/notifications";
import { queryClient } from "./api.ts";

export function ok(message: string): void {
  notifications.show({ message, color: "green" });
}

export function fail(message: string): void {
  notifications.show({ message, color: "red", autoClose: 8000 });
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
