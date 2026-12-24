import { useCallback, useEffect, useState } from "react";
import client from "@/utils/client";
import type { IncidentDTO, IncidentType } from "@/types";

export interface UseIncidents {
  incidents: IncidentDTO[];
  createRandom: () => Promise<void>;
  remove: (id: string) => Promise<void>;
  createAtPosition: (lat: number, lng: number, type: IncidentType) => Promise<void>;
  error: string | null;
  /** Reads the list again, and drops the error when that works. */
  retry: () => Promise<void>;
}

export function useIncidents(): UseIncidents {
  const [incidents, setIncidents] = useState<IncidentDTO[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    client
      .getIncidents()
      .then((res) => {
        if (res.error) {
          setError(res.error);
          console.warn("useIncidents: failed to fetch incidents", res.error);
          return;
        }
        if (res.data) setIncidents(res.data);
      })
      .catch((e) => {
        const msg = e instanceof Error ? e.message : "Unknown error";
        setError(msg);
        console.warn("useIncidents: failed to fetch incidents", msg);
      });

    const createdHandler = (incident: IncidentDTO) => {
      setIncidents((prev) => [...prev, incident]);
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
  }, []);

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

  const createAtPosition = useCallback(async (lat: number, lng: number, type: IncidentType) => {
    setError(null);
    try {
      const res = await client.createIncidentAtPosition(lat, lng, type);
      if (res.error) {
        setError(res.error);
        console.warn("useIncidents: createAtPosition failed", res.error);
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Unknown error";
      setError(msg);
      console.warn("useIncidents: createAtPosition failed", msg);
    }
  }, []);

  const retry = useCallback(async () => {
    const res = await client.getIncidents();
    setError(res.error ?? null);
    if (res.data) setIncidents(res.data);
  }, []);

  // An error stays until something works again, and a new connection is the
  // moment to find out.
  useEffect(() => {
    if (error === null) return;
    client.onConnect(retry);
    return () => client.offConnect(retry);
  }, [error, retry]);

  return { incidents, createRandom, remove, createAtPosition, error, retry };
}
