/**
 * For layers painted flat on the ground, on top of each other in layer order.
 *
 * They all lie at height 0. In a tilted view two of them, such as a line and
 * its casing, come out at depths that differ only by rounding, and the one
 * beneath shows through in stripes. Not writing depth leaves nothing to fight
 * over, while buildings and vehicles, which do write it, still hide what is
 * behind them.
 */
export const FLAT_ON_GROUND = { parameters: { depthWriteEnabled: false } } as const;
