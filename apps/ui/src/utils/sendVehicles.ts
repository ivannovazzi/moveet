import client from "@/utils/client";
import type { Position } from "@/types";
import { failureText } from "./request";

/** The most directions `POST /direction` takes in one request. */
const MAX_PER_REQUEST = 100;

export interface SendOutcome {
  /** Ids of the vehicles that got a route. */
  sent: string[];
  /** `unconfirmed`: nobody answered in time, so it may have got one after all. */
  failed: { vehicleId: string; error: string; unconfirmed?: true }[];
}

/**
 * Route vehicles to the road node nearest `position` (`[lng, lat]`). Never
 * throws: whatever goes wrong comes back against the vehicles it stopped.
 */
export async function sendVehicles(position: Position, vehicleIds: string[]): Promise<SendOutcome> {
  const outcome: SendOutcome = { sent: [], failed: [] };
  const fail = (ids: string[], error: string, unconfirmed?: boolean) => {
    for (const vehicleId of ids) {
      outcome.failed.push({ vehicleId, error, ...(unconfirmed && { unconfirmed }) });
    }
  };

  const node = await client.findNode(position);
  if (!node.data) {
    fail(vehicleIds, node.error ?? "No road near this point");
    return outcome;
  }
  const [lng, lat] = node.data;

  for (let i = 0; i < vehicleIds.length; i += MAX_PER_REQUEST) {
    const ids = vehicleIds.slice(i, i + MAX_PER_REQUEST);
    const response = await client.batchDirection(ids.map((id) => ({ id, lat, lng })));
    if (!response.data) {
      fail(ids, response.error ?? "No answer from the simulator", response.unconfirmed);
      continue;
    }
    for (const { vehicleId, status, error } of response.data.results) {
      if (status === "ok") outcome.sent.push(vehicleId);
      else fail([vehicleId], error ?? "No route found");
    }
  }
  return outcome;
}

/**
 * The one line that reports a send. `vehicleName` names a single vehicle; leave
 * it out for a fleet, which is counted instead.
 */
export function describeSendOutcome(
  { sent, failed }: SendOutcome,
  vehicleName: string | undefined,
  place: string
): { ok: boolean; message: string } {
  const ok = failed.length === 0;
  const reason = failed[0]?.error;
  const unconfirmed = failed[0]?.unconfirmed;
  if (vehicleName) {
    return {
      ok,
      message: ok
        ? `${vehicleName} sent to ${place}`
        : failureText(`Could not send ${vehicleName} to ${place}: `, {
            error: reason,
            unconfirmed,
          }),
    };
  }
  const count = sent.length.toLocaleString("en-US");
  if (ok) return { ok, message: `${count} vehicles sent to ${place}` };
  const total = (sent.length + failed.length).toLocaleString("en-US");
  return {
    ok,
    message: `${count} of ${total} vehicles sent to ${place}. ${failed.length.toLocaleString("en-US")} ${unconfirmed ? "not confirmed" : "failed"}: ${reason}`,
  };
}
