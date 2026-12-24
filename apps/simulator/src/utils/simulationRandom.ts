import { randomUUID } from "crypto";
import { fmix32, hashSeed, mulberry32, rng, type Rng } from "./rng";

/**
 * The random numbers of ONE simulation, as named streams.
 *
 * Each consumer draws from its own stream (`movement`, `ids`, ...), so adding a
 * draw in one place does not shift every other sequence of the run, and two
 * simulations in one process never share a sequence. A new feature should take
 * a new stream name.
 *
 * Without a seed every stream is the process-wide ambient source
 * (`Math.random` unless a test installs another), i.e. not reproducible.
 */
export class SimulationRandom {
  private readonly streams = new Map<string, Rng>();

  constructor(public readonly seed?: number) {}

  /** The stream called `name`: the same object every time. */
  stream(name: string): Rng {
    let stream = this.streams.get(name);
    if (!stream) {
      stream =
        this.seed === undefined ? { next: rng } : mulberry32(fmix32(hashSeed(this.seed, name)));
      this.streams.set(name, stream);
    }
    return stream;
  }

  /** A UUID: random without a seed, drawn from the `ids` stream with one. */
  uuid = (): string => {
    if (this.seed === undefined) return randomUUID();
    const ids = this.stream("ids");
    let hex = "";
    for (let i = 0; i < 32; i++) {
      let digit = Math.floor(ids.next() * 16);
      if (i === 12) digit = 4;
      else if (i === 16) digit = (digit & 0x3) | 0x8;
      hex += digit.toString(16);
    }
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  };
}
