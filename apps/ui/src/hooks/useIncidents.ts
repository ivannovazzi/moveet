import { useCallback, useState } from "react";
import client from "@/utils/client";
import { runMutation } from "@/utils/runMutation";
import {
  DEFAULT_INCIDENT_SETTINGS,
  durationFor,
  hasSeverity,
  type IncidentSettings,
} from "@/lib/incidents";
import { toast, toErrorMessage } from "@/lib/toast";
import type { IncidentDTO, IncidentType } from "@/types";
import { useSnapshot } from "./useSnapshot";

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

  const retry = useSnapshot({
    fetch: client.getIncidents,
    warning: "useIncidents: failed to fetch incidents",
    receive: ({ data, error }) => {
      setError(error ?? null);
      if (data) setIncidents(data);
    },
    listen: () => {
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
        client.offIncidentCreated(createdHandler);
        client.offIncidentCleared(clearedHandler);
      };
    },
  });

  const createRandom = useCallback(async () => {
    await runMutation("useIncidents: createRandom", setError, client.createRandomIncident);
  }, []);

  const remove = useCallback(async (id: string) => {
    await runMutation("useIncidents: remove", setError, () => client.removeIncident(id));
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
