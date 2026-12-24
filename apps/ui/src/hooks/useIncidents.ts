import { useCallback, useEffect, useState } from "react";
import client from "@/utils/client";
import { loadAndResync } from "@/utils/loadAndResync";
import {
  DEFAULT_INCIDENT_SETTINGS,
  durationFor,
  hasSeverity,
  type IncidentSettings,
} from "@/lib/incidents";
import { toast, toErrorMessage } from "@/lib/toast";
import type { IncidentDTO, IncidentType } from "@/types";

export interface UseIncidents {
  incidents: IncidentDTO[];
  createRandom: () => Promise<void>;
  remove: (id: string) => Promise<void>;
  /** Places one with the current `settings`. A refusal is a toast: the operator looks at the map. */
  createAtPosition: (lat: number, lng: number, type: IncidentType) => Promise<void>;
  settings: IncidentSettings;
  setSettings: (settings: IncidentSettings) => void;
  error: string | null;
  /** Reads the list again, and drops the error when that works. */
  retry: () => Promise<void>;
}

export function useIncidents(): UseIncidents {
  const [incidents, setIncidents] = useState<IncidentDTO[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [settings, setSettings] = useState(DEFAULT_INCIDENT_SETTINGS);

  const load = useCallback(async () => {
    try {
      const res = await client.getIncidents();
      setError(res.error ?? null);
      if (res.data) setIncidents(res.data);
      if (res.error) console.warn("useIncidents: failed to fetch incidents", res.error);
      return !res.error;
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Unknown error";
      setError(msg);
      console.warn("useIncidents: failed to fetch incidents", msg);
      return false;
    }
  }, []);

  useEffect(() => {
    const stopResync = loadAndResync(load);

    const createdHandler = (incident: IncidentDTO) => {
      // Seeking in a replay announces again what was open at that moment.
      setIncidents((prev) => [...prev.filter((inc) => inc.id !== incident.id), incident]);
    };

    const clearedHandler = ({ id }: { id: string }) => {
      setIncidents((prev) => prev.filter((inc) => inc.id !== id));
    };

    client.onIncidentCreated(createdHandler);
    client.onIncidentCleared(clearedHandler);

    return () => {
      stopResync();
      client.offIncidentCreated(createdHandler);
      client.offIncidentCleared(clearedHandler);
    };
  }, [load]);

  const createRandom = useCallback(async () => {
    setError(null);
    try {
      const res = await client.createRandomIncident();
      if (res.error) {
        setError(res.error);
        console.warn("useIncidents: createRandom failed", res.error);
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Unknown error";
      setError(msg);
      console.warn("useIncidents: createRandom failed", msg);
    }
  }, []);

  const remove = useCallback(async (id: string) => {
    setError(null);
    try {
      const res = await client.removeIncident(id);
      if (res.error) {
        setError(res.error);
        console.warn("useIncidents: remove failed", res.error);
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Unknown error";
      setError(msg);
      console.warn("useIncidents: remove failed", msg);
    }
  }, []);

  const createAtPosition = useCallback(
    async (lat: number, lng: number, type: IncidentType) => {
      try {
        const res = await client.createIncidentAtPosition(lat, lng, type, {
          duration: durationFor(type, settings),
          ...(hasSeverity(type) && { severity: settings.severity }),
        });
        if (res.error) toast.error(res.error);
      } catch (e) {
        toast.error(toErrorMessage(e, "The incident could not be created"));
      }
    },
    [settings]
  );

  const retry = useCallback(async () => void (await load()), [load]);

  return {
    incidents,
    createRandom,
    remove,
    createAtPosition,
    settings,
    setSettings,
    error,
    retry,
  };
}
