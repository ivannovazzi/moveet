import type { JsonSchema } from "@/lib/scenarioSchema";
import type { ClientDeps } from "./types";
import type {
  ApiResponse,
  RepeatableRunOptions,
  RepeatableRunStatus,
  ScenarioDocument,
  ScenarioFile,
  ScenarioLoadResponse,
  ScenarioRunList,
  ScenarioRunRecord,
  ScenarioStartChoices,
  ScenarioStartOptions,
  ScenarioValidation,
  ScenarioStatus,
  ScenarioEventPayload,
} from "@/types";

interface SaveScenarioBody {
  fileName: string;
  scenario: ScenarioDocument;
  overwrite: boolean;
}

export interface ConvertRecordingBody {
  /** Recording file name. */
  file: string;
  name?: string;
  description?: string;
}

const SCENARIO_EVENTS = [
  "scenario:event",
  "scenario:event-error",
  "scenario:started",
  "scenario:completed",
  "scenario:paused",
  "scenario:resumed",
  "scenario:stopped",
] as const;

/** Scenario discovery/load/transport plus the consolidated scenario WS event fan-in. */
export class ScenarioSegment {
  constructor(private deps: ClientDeps) {
    this.getScenarios = this.getScenarios.bind(this);
    this.loadScenario = this.loadScenario.bind(this);
    this.loadScenarioByName = this.loadScenarioByName.bind(this);
    this.getScenarioFile = this.getScenarioFile.bind(this);
    this.saveScenarioFile = this.saveScenarioFile.bind(this);
    this.convertRecording = this.convertRecording.bind(this);
    this.getScenarioSchema = this.getScenarioSchema.bind(this);
    this.validateScenario = this.validateScenario.bind(this);
    this.getScenarioRuns = this.getScenarioRuns.bind(this);
    this.getScenarioRun = this.getScenarioRun.bind(this);
    this.deleteScenarioRun = this.deleteScenarioRun.bind(this);
    this.startScenario = this.startScenario.bind(this);
    this.getStartChoices = this.getStartChoices.bind(this);
    this.getRepeatableRun = this.getRepeatableRun.bind(this);
    this.startRepeatableRun = this.startRepeatableRun.bind(this);
    this.cancelRepeatableRun = this.cancelRepeatableRun.bind(this);
    this.onRepeatableRun = this.onRepeatableRun.bind(this);
    this.pauseScenario = this.pauseScenario.bind(this);
    this.resumeScenario = this.resumeScenario.bind(this);
    this.stopScenario = this.stopScenario.bind(this);
    this.getScenarioStatus = this.getScenarioStatus.bind(this);
    this.onScenarioEvent = this.onScenarioEvent.bind(this);
  }

  async getScenarios(): Promise<ApiResponse<ScenarioFile[]>> {
    return this.deps.http.get<ScenarioFile[]>("/scenarios");
  }

  /** Loads a scenario that need not be saved in the library. */
  async loadScenario(scenario: ScenarioDocument): Promise<ApiResponse<ScenarioLoadResponse>> {
    return this.deps.http.post<ScenarioDocument, ScenarioLoadResponse>("/scenarios/load", scenario);
  }

  async loadScenarioByName(fileName: string): Promise<ApiResponse<ScenarioLoadResponse>> {
    return this.deps.http.post<undefined, ScenarioLoadResponse>(
      `/scenarios/load/${encodeURIComponent(fileName)}`
    );
  }

  async getScenarioFile(fileName: string): Promise<ApiResponse<ScenarioDocument>> {
    return this.deps.http.get<ScenarioDocument>(`/scenarios/files/${encodeURIComponent(fileName)}`);
  }

  /** Answers 409 when the file exists and `overwrite` is not set. */
  async saveScenarioFile(
    fileName: string,
    scenario: ScenarioDocument,
    overwrite = false
  ): Promise<ApiResponse<ScenarioFile>> {
    return this.deps.http.post<SaveScenarioBody, ScenarioFile>("/scenarios/files", {
      fileName,
      scenario,
      overwrite,
    });
  }

  async convertRecording(body: ConvertRecordingBody): Promise<ApiResponse<ScenarioDocument>> {
    return this.deps.http.post<ConvertRecordingBody, ScenarioDocument>("/scenarios/convert", body);
  }

  /** The scenario format, as JSON Schema. */
  async getScenarioSchema(): Promise<ApiResponse<JsonSchema>> {
    return this.deps.http.get<JsonSchema>("/scenarios/schema");
  }

  async validateScenario(scenario: ScenarioDocument): Promise<ApiResponse<ScenarioValidation>> {
    return this.deps.http.post<ScenarioDocument, ScenarioValidation>(
      "/scenarios/validate",
      scenario
    );
  }

  async getScenarioRuns(): Promise<ApiResponse<ScenarioRunList>> {
    return this.deps.http.get<ScenarioRunList>("/scenarios/runs");
  }

  async getScenarioRun(id: string): Promise<ApiResponse<ScenarioRunRecord>> {
    return this.deps.http.get<ScenarioRunRecord>(`/scenarios/runs/${encodeURIComponent(id)}`);
  }

  async deleteScenarioRun(id: string): Promise<ApiResponse<void>> {
    return this.deps.http.delete<void>(`/scenarios/runs/${encodeURIComponent(id)}`);
  }

  /** What a run can be started with. */
  async getStartChoices(): Promise<ApiResponse<ScenarioStartChoices>> {
    return this.deps.http.get<ScenarioStartChoices>("/scenarios/start-options");
  }

  /** Starts the loaded scenario in the live simulation. */
  async startScenario(options?: ScenarioStartOptions): Promise<ApiResponse<ScenarioStatus>> {
    const { http } = this.deps;
    return options
      ? http.post<ScenarioStartOptions, ScenarioStatus>("/scenarios/start", options)
      : http.post<undefined, ScenarioStatus>("/scenarios/start");
  }

  async getRepeatableRun(): Promise<ApiResponse<RepeatableRunStatus>> {
    return this.deps.http.get<RepeatableRunStatus>("/scenarios/repeatable-run");
  }

  /** Runs the loaded scenario from a seed, away from the live simulation. */
  async startRepeatableRun(
    options: RepeatableRunOptions
  ): Promise<ApiResponse<RepeatableRunStatus>> {
    return this.deps.http.post<RepeatableRunOptions, RepeatableRunStatus>(
      "/scenarios/repeatable-run",
      options
    );
  }

  async cancelRepeatableRun(): Promise<ApiResponse<RepeatableRunStatus>> {
    return this.deps.http.delete<RepeatableRunStatus>("/scenarios/repeatable-run");
  }

  async pauseScenario(): Promise<ApiResponse<ScenarioStatus>> {
    return this.deps.http.post<undefined, ScenarioStatus>("/scenarios/pause");
  }

  /** Continues a paused scenario; `startScenario` would start it over. */
  async resumeScenario(): Promise<ApiResponse<ScenarioStatus>> {
    return this.deps.http.post<undefined, ScenarioStatus>("/scenarios/resume");
  }

  async stopScenario(): Promise<ApiResponse<ScenarioStatus>> {
    return this.deps.http.post<undefined, ScenarioStatus>("/scenarios/stop");
  }

  async getScenarioStatus(): Promise<ApiResponse<ScenarioStatus>> {
    return this.deps.http.get<ScenarioStatus>("/scenarios/status");
  }

  /**
   * Fans the scenario messages into one handler. A payload does not say which
   * message it came in, so the message type is added to it as `type`.
   * Returns the way to stop listening, which leaves other listeners alone.
   */
  onScenarioEvent(handler: (data: ScenarioEventPayload) => void): () => void {
    const offs = SCENARIO_EVENTS.map((type) => {
      const listener = (data: ScenarioEventPayload) => handler({ ...data, type });
      this.deps.ws.on<ScenarioEventPayload>(type, listener);
      return () => this.deps.ws.off(type, listener);
    });
    return () => {
      for (const off of offs) off();
    };
  }

  /** Every change of the repeatable run. Returns the way to stop listening. */
  onRepeatableRun(handler: (status: RepeatableRunStatus) => void): () => void {
    this.deps.ws.on<RepeatableRunStatus>("scenario:repeatable", handler);
    return () => this.deps.ws.off("scenario:repeatable", handler);
  }
}
