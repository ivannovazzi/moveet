import type { ClientDeps } from "./types";
import type { ApiResponse, ClockState, TrafficChanges, TrafficSnapshot, WeatherDTO } from "@/types";
import type { SignalsDTO, SignalUpdate } from "@moveet/shared-types";
import type { AnalyticsSnapshot, AnalyticsSummary, FleetAnalytics } from "@/hooks/analyticsStore";

/** Simulation clock, traffic congestion, weather, and analytics queries/streams. */
export class TelemetrySegment {
  constructor(private deps: ClientDeps) {
    this.getClock = this.getClock.bind(this);
    this.setClock = this.setClock.bind(this);
    this.onClock = this.onClock.bind(this);
    this.offClock = this.offClock.bind(this);
    this.getTraffic = this.getTraffic.bind(this);
    this.onTraffic = this.onTraffic.bind(this);
    this.offTraffic = this.offTraffic.bind(this);
    this.getSignals = this.getSignals.bind(this);
    this.onSignals = this.onSignals.bind(this);
    this.offSignals = this.offSignals.bind(this);
    this.getWeather = this.getWeather.bind(this);
    this.onWeather = this.onWeather.bind(this);
    this.offWeather = this.offWeather.bind(this);
    this.onAnalytics = this.onAnalytics.bind(this);
    this.offAnalytics = this.offAnalytics.bind(this);
    this.getAnalyticsSummary = this.getAnalyticsSummary.bind(this);
    this.getFleetAnalytics = this.getFleetAnalytics.bind(this);
    this.resetAnalytics = this.resetAnalytics.bind(this);
  }

  // ─── Simulation Clock ──────────────────────────────────────────

  async getClock(): Promise<ApiResponse<ClockState>> {
    return this.deps.http.get<ClockState>("/clock");
  }

  async setClock(params: {
    speedMultiplier?: number;
    setTime?: string;
  }): Promise<ApiResponse<ClockState>> {
    return this.deps.http.post<typeof params, ClockState>("/clock", params);
  }

  onClock(handler: (state: ClockState) => void): void {
    this.deps.ws.on("clock", handler);
  }

  offClock(handler?: (state: ClockState) => void): void {
    this.deps.ws.off("clock", handler);
  }

  // ─── Traffic Congestion ──────────────────────────────────────────

  async getTraffic(): Promise<ApiResponse<TrafficSnapshot>> {
    return this.deps.http.get<TrafficSnapshot>("/traffic");
  }

  onTraffic(handler: (data: TrafficChanges) => void): void {
    this.deps.ws.on("traffic", handler);
  }

  offTraffic(handler?: (data: TrafficChanges) => void): void {
    this.deps.ws.off("traffic", handler);
  }

  // ─── Traffic signals ─────────────────────────────────────────────

  async getSignals(): Promise<ApiResponse<SignalsDTO>> {
    return this.deps.http.get<SignalsDTO>("/traffic/signals");
  }

  /** Changes only, and only while the subscribe filter has `signals: true`. */
  onSignals(handler: (data: SignalUpdate[]) => void): void {
    this.deps.ws.on("signals", handler);
  }

  offSignals(handler?: (data: SignalUpdate[]) => void): void {
    this.deps.ws.off("signals", handler);
  }

  // ─── Weather ──────────────────────────────────────────────────────
  // The global speed factor behind every ETA on screen. Always available: the
  // simulator constructs its WeatherManager unconditionally and reports a
  // clear/1.0 state when polling is off, so the UI never has to branch on
  // whether the feature is enabled.

  async getWeather(): Promise<ApiResponse<WeatherDTO>> {
    return this.deps.http.get<WeatherDTO>("/weather");
  }

  onWeather(handler: (data: WeatherDTO) => void): void {
    this.deps.ws.on("weather", handler);
  }

  offWeather(handler?: (data: WeatherDTO) => void): void {
    this.deps.ws.off("weather", handler);
  }

  // ─── Analytics ────────────────────────────────────────────────────

  onAnalytics(handler: (data: AnalyticsSnapshot) => void): void {
    this.deps.ws.on("analytics", handler);
  }

  offAnalytics(handler?: (data: AnalyticsSnapshot) => void): void {
    this.deps.ws.off("analytics", handler);
  }

  async getAnalyticsSummary(): Promise<ApiResponse<AnalyticsSummary>> {
    return this.deps.http.get<AnalyticsSummary>("/analytics/summary");
  }

  async getFleetAnalytics(id: string): Promise<ApiResponse<FleetAnalytics>> {
    return this.deps.http.get<FleetAnalytics>(`/analytics/fleet/${id}`);
  }

  async resetAnalytics(): Promise<ApiResponse<{ ok: true }>> {
    return this.deps.http.post<undefined, { ok: true }>("/analytics/reset");
  }
}
