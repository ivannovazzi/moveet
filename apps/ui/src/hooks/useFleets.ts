import { useCallback, useState } from "react";
import client from "../utils/client";
import { runMutation } from "../utils/runMutation";
import type { Fleet } from "../types";
import { useSnapshot } from "./useSnapshot";

export interface UseFleets {
  fleets: Fleet[];
  createFleet: (name: string) => Promise<void>;
  deleteFleet: (id: string) => Promise<void>;
  assignVehicle: (fleetId: string, vehicleIds: string[]) => Promise<void>;
  unassignVehicle: (fleetId: string, vehicleId: string) => Promise<void>;
  hiddenFleetIds: Set<string>;
  toggleFleetVisibility: (fleetId: string) => void;
  error: string | null;
}

export function useFleets(): UseFleets {
  const [fleets, setFleets] = useState<Fleet[]>([]);
  const [hiddenFleetIds, setHiddenFleetIds] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);

  useSnapshot({
    fetch: client.getFleets,
    warning: "useFleets: failed to fetch fleets",
    receive: ({ data, error }) => {
      setError(error ?? null);
      if (data) setFleets(data);
    },
    listen: () => {
      const createdHandler = (fleet: Fleet) => {
        setFleets((prev) => [...prev, fleet]);
      };

      const deletedHandler = ({ id }: { id: string }) => {
        setFleets((prev) => prev.filter((f) => f.id !== id));
        setHiddenFleetIds((prev) => {
          const next = new Set(prev);
          next.delete(id);
          return next;
        });
      };

      const assignedHandler = ({
        fleetId,
        vehicleIds,
      }: {
        fleetId: string | null;
        vehicleIds: string[];
      }) => {
        const vehicleIdSet = new Set(vehicleIds);
        setFleets((prev) =>
          prev.map((f) => {
            const filtered = f.vehicleIds.filter((vid) => !vehicleIdSet.has(vid));
            if (f.id === fleetId) {
              return { ...f, vehicleIds: [...filtered, ...vehicleIds] };
            }
            return { ...f, vehicleIds: filtered };
          })
        );
      };

      client.onFleetCreated(createdHandler);
      client.onFleetDeleted(deletedHandler);
      client.onFleetAssigned(assignedHandler);

      return () => {
        client.offFleetCreated(createdHandler);
        client.offFleetDeleted(deletedHandler);
        client.offFleetAssigned(assignedHandler);
      };
    },
  });

  const createFleet = useCallback(async (name: string) => {
    await runMutation("useFleets: createFleet", setError, () => client.createFleet(name));
  }, []);

  const deleteFleet = useCallback(async (id: string) => {
    await runMutation("useFleets: deleteFleet", setError, () => client.deleteFleet(id));
  }, []);

  const assignVehicle = useCallback(async (fleetId: string, vehicleIds: string[]) => {
    await runMutation("useFleets: assignVehicle", setError, () =>
      client.assignVehicles(fleetId, vehicleIds)
    );
  }, []);

  const unassignVehicle = useCallback(async (fleetId: string, vehicleId: string) => {
    await runMutation("useFleets: unassignVehicle", setError, () =>
      client.unassignVehicles(fleetId, [vehicleId])
    );
  }, []);

  const toggleFleetVisibility = useCallback((fleetId: string) => {
    setHiddenFleetIds((prev) => {
      const next = new Set(prev);
      if (next.has(fleetId)) next.delete(fleetId);
      else next.add(fleetId);
      return next;
    });
  }, []);

  return {
    fleets,
    createFleet,
    deleteFleet,
    assignVehicle,
    unassignVehicle,
    hiddenFleetIds,
    toggleFleetVisibility,
    error,
  };
}
