import type { ApiResponse } from "@/types";

/**
 * Runs one change on the simulator for a hook that shows its last error: drops
 * the previous one, then keeps and logs the new one, whether the simulator
 * refused or the call threw. Never throws, so the caller only has to look at
 * the answer. `name` is the hook and what it was doing, for the log.
 */
export async function runMutation<T>(
  name: string,
  setError: (error: string | null) => void,
  call: () => Promise<ApiResponse<T>>
): Promise<ApiResponse<T>> {
  setError(null);
  let res: ApiResponse<T>;
  try {
    res = await call();
  } catch (e) {
    res = { data: undefined, error: e instanceof Error ? e.message : "Unknown error" };
  }
  if (res.error) {
    setError(res.error);
    console.warn(`${name} failed`, res.error);
  }
  return res;
}
