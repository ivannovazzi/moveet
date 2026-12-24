import { useState, useEffect, useRef } from "react";
import client from "@/utils/client";
import type { ClockState, TimeOfDay } from "@/types";

function getTimeOfDay(hour: number): TimeOfDay {
  if (hour >= 7 && hour < 9) return "morning_rush";
  if (hour >= 17 && hour < 19) return "evening_rush";
  if (hour >= 22 || hour < 5) return "night";
  return "midday";
}

const DEFAULT_CLOCK: ClockState = {
  currentTime: new Date().toISOString(),
  speedMultiplier: 1,
  hour: 7,
  timeOfDay: "morning_rush",
};

/** The simulated clock, counted on locally between the simulator's updates. */
export function useClock(running: boolean) {
  const [clock, setClock] = useState<ClockState>(DEFAULT_CLOCK);
  const clockRef = useRef(clock);
  clockRef.current = clock;

  const hasReceivedWsUpdate = useRef(false);

  useEffect(() => {
    const handler = (state: ClockState) => {
      hasReceivedWsUpdate.current = true;
      setClock(state);
    };
    client.onClock(handler);

    return () => {
      client.offClock(handler);
    };
  }, []);

  // On mount, and again when the run stops or starts: nothing is broadcast for
  // that, and the local count is only an estimate of where it stopped.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `running` is the trigger, not an input.
  useEffect(() => {
    let current = true;
    hasReceivedWsUpdate.current = false;
    client.getClock().then((res) => {
      if (current && res.data && !hasReceivedWsUpdate.current) setClock(res.data);
    });
    return () => {
      current = false;
    };
  }, [running]);

  // Local tick — advance currentTime and derive hour/timeOfDay every real second,
  // while simulated time passes at all: the tempo of a paused run is zero.
  useEffect(() => {
    if (!running) return;
    const id = setInterval(() => {
      setClock((prev) => {
        const nextTime = new Date(
          new Date(prev.currentTime).getTime() + prev.speedMultiplier * 1000
        );
        const hour = nextTime.getHours();
        return {
          ...prev,
          currentTime: nextTime.toISOString(),
          hour,
          timeOfDay: getTimeOfDay(hour),
        };
      });
    }, 1000);
    return () => clearInterval(id);
  }, [running]);

  async function setSpeedMultiplier(value: number) {
    const res = await client.setClock({ speedMultiplier: value });
    if (res.data) setClock(res.data);
  }

  async function setTime(isoString: string) {
    const res = await client.setClock({ setTime: isoString });
    if (res.data) setClock(res.data);
  }

  return { clock, setSpeedMultiplier, setTime };
}
