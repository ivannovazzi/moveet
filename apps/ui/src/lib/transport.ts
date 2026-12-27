import client from "@/utils/client";
import { toast, toErrorMessage } from "@/lib/toast";
import { failureText } from "@/utils/request";
import type { StartOptions } from "@/types";

/**
 * The run's transport, as the dock's keys, the keyboard and the command palette
 * all press it: the call, and a toast with how it went. One copy, so the three
 * cannot describe the same action differently.
 */

/** Awaits an `ApiResponse`-returning client call and toasts the outcome. */
export async function runWithToast(
  action: () => Promise<{ error?: string } | unknown>,
  { success, failure }: { success?: string; failure: string }
): Promise<boolean> {
  try {
    const res = (await action()) as { error?: string; unconfirmed?: boolean } | undefined;
    if (res && typeof res === "object" && "error" in res && res.error) {
      toast.error(failureText(`${failure}: `, res));
      return false;
    }
    if (success) toast.success(success);
    return true;
  } catch (err) {
    toast.error(toErrorMessage(err, failure));
    return false;
  }
}

export const startSimulation = (options: StartOptions) =>
  runWithToast(() => client.start(options), {
    success: "Simulation started",
    failure: "Failed to start simulation",
  });

export const pauseSimulation = () =>
  runWithToast(() => client.stop(), {
    success: "Simulation paused",
    failure: "Failed to pause simulation",
  });

/** Discards the run. Go through `useResetRequest`, which asks first. */
export const resetSimulation = () =>
  runWithToast(() => client.reset(), {
    success: "Simulation reset",
    failure: "Failed to reset simulation",
  });
