import type { ClientDeps } from "./types";
import type { ApiResponse } from "@/types";
import type {
  ConditionDTO,
  ConditionSpec,
  Position,
  StartPoint,
  VehicleDTO,
} from "@moveet/shared-types";

/** Body of `POST /vehicles/:id/relocate`. Positions are `[lat, lng]`. */
export interface RelocateRequest {
  position: Position;
  heading?: number;
  destination?: Position;
}

/** `GET` / `PUT /start-points` envelope. */
export interface StartPointsBody {
  startPoints: StartPoint[];
}

/**
 * Conditions (composable, time-bounded fault layers and parking), start points
 * and runtime relocation.
 *
 * The condition list is authoritative on the simulator: scenarios, the
 * `CONDITIONS` env var and other operators change it too, and conditions
 * expire on their own. Every change is pushed whole on the `conditions`
 * channel, so a client never has to reconcile its own writes.
 */
export class ConditionSegment {
  constructor(private deps: ClientDeps) {
    this.getConditions = this.getConditions.bind(this);
    this.createCondition = this.createCondition.bind(this);
    this.removeCondition = this.removeCondition.bind(this);
    this.clearConditions = this.clearConditions.bind(this);
    this.getStartPoints = this.getStartPoints.bind(this);
    this.setStartPoints = this.setStartPoints.bind(this);
    this.relocateVehicle = this.relocateVehicle.bind(this);
    this.onConditions = this.onConditions.bind(this);
    this.offConditions = this.offConditions.bind(this);
  }

  async getConditions(): Promise<ApiResponse<ConditionDTO[]>> {
    return this.deps.http.get<ConditionDTO[]>("/conditions");
  }

  /** 201 with the condition as held; 409 on a duplicate id or at the 1000 cap. */
  async createCondition(spec: ConditionSpec): Promise<ApiResponse<ConditionDTO>> {
    return this.deps.http.post<ConditionSpec, ConditionDTO>("/conditions", spec);
  }

  /** Ends one condition now. For a park condition this resumes its vehicles. */
  async removeCondition(id: string): Promise<ApiResponse<void>> {
    return this.deps.http.delete<void>(`/conditions/${encodeURIComponent(id)}`);
  }

  async clearConditions(): Promise<ApiResponse<{ removed: number }>> {
    return this.deps.http.delete<{ removed: number }>("/conditions");
  }

  async getStartPoints(): Promise<ApiResponse<StartPointsBody>> {
    return this.deps.http.get<StartPointsBody>("/start-points");
  }

  /**
   * Replaces the whole list. Applies to vehicles placed from now on (the next
   * reset, a scenario spawn); 400 names every point outside the road network.
   */
  async setStartPoints(startPoints: StartPoint[]): Promise<ApiResponse<StartPointsBody>> {
    return this.deps.http.put<StartPointsBody, StartPointsBody>("/start-points", {
      startPoints,
    });
  }

  /**
   * Moves a vehicle that is already on the map. 409 while it is on a job, 400
   * outside the road network; `status` on the response tells them apart.
   */
  async relocateVehicle(
    vehicleId: string,
    body: RelocateRequest
  ): Promise<ApiResponse<VehicleDTO>> {
    return this.deps.http.post<RelocateRequest, VehicleDTO>(
      `/vehicles/${encodeURIComponent(vehicleId)}/relocate`,
      body
    );
  }

  onConditions(handler: (conditions: ConditionDTO[]) => void): void {
    this.deps.ws.on("conditions", handler);
  }

  offConditions(handler?: (conditions: ConditionDTO[]) => void): void {
    this.deps.ws.off("conditions", handler);
  }
}
