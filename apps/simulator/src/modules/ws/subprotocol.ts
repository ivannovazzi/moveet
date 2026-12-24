import { BINARY_VEHICLES_PROTOCOL } from "@moveet/shared-types";

/**
 * `handleProtocols` for every WebSocket server that runs a `ClientFanout`.
 *
 * A client that lists the binary vehicle protocol gets it. Any other offer is
 * answered the way `ws` does by default, with the first protocol listed,
 * because a browser fails the connection when none of its offers is accepted.
 * Clients that offer nothing never get here and stay on JSON.
 */
export function selectSubprotocol(offered: Set<string>): string | false {
  if (offered.has(BINARY_VEHICLES_PROTOCOL)) return BINARY_VEHICLES_PROTOCOL;
  return offered.values().next().value ?? false;
}
