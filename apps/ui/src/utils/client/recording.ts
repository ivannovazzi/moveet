import type { ClientDeps } from "./types";
import type {
  ApiResponse,
  RecordingFile,
  RecordingMetadata,
  RecordingStatus,
  ReplayStatus,
  GenerateRecordingRequest,
  GenerateAcceptedResponse,
  GenerateStatus,
} from "@/types";
import type {
  GenerateProgressPayload,
  GenerateCompletePayload,
  GenerateErrorPayload,
  RecordingErrorPayload,
} from "../wsTypes";

/**
 * A listed recording with the file name everything here goes by. Simulators up
 * to 0.2.1 left it out when they listed from their database.
 */
function withFileName(file: RecordingFile): RecordingFile[] {
  const fileName = file.fileName ?? file.filePath?.split("/").pop();
  if (!fileName) return [];
  return [{ ...file, fileName, modifiedAt: file.modifiedAt ?? file.createdAt }];
}

/** Recording capture, replay transport controls, and historical generation. */
export class RecordingSegment {
  constructor(private deps: ClientDeps) {
    this.startRecording = this.startRecording.bind(this);
    this.stopRecording = this.stopRecording.bind(this);
    this.getRecordingStatus = this.getRecordingStatus.bind(this);
    this.getRecordings = this.getRecordings.bind(this);
    this.startReplay = this.startReplay.bind(this);
    this.pauseReplay = this.pauseReplay.bind(this);
    this.resumeReplay = this.resumeReplay.bind(this);
    this.stopReplay = this.stopReplay.bind(this);
    this.seekReplay = this.seekReplay.bind(this);
    this.setReplaySpeed = this.setReplaySpeed.bind(this);
    this.getReplayStatus = this.getReplayStatus.bind(this);
    this.onReplayStatus = this.onReplayStatus.bind(this);
    this.offReplayStatus = this.offReplayStatus.bind(this);
    this.generateRecording = this.generateRecording.bind(this);
    this.getGenerateStatus = this.getGenerateStatus.bind(this);
    this.onGenerateProgress = this.onGenerateProgress.bind(this);
    this.offGenerateProgress = this.offGenerateProgress.bind(this);
    this.onGenerateComplete = this.onGenerateComplete.bind(this);
    this.offGenerateComplete = this.offGenerateComplete.bind(this);
    this.onGenerateError = this.onGenerateError.bind(this);
    this.offGenerateError = this.offGenerateError.bind(this);
    this.onRecordingError = this.onRecordingError.bind(this);
    this.offRecordingError = this.offRecordingError.bind(this);
  }

  async startRecording(): Promise<ApiResponse<{ status: string; filePath: string }>> {
    return this.deps.http.post("/recording/start");
  }

  async stopRecording(): Promise<ApiResponse<RecordingMetadata>> {
    return this.deps.http.post("/recording/stop");
  }

  async getRecordingStatus(): Promise<ApiResponse<RecordingStatus>> {
    return this.deps.http.get<RecordingStatus>("/recording/status");
  }

  async getRecordings(): Promise<ApiResponse<RecordingFile[]>> {
    const res = await this.deps.http.get<RecordingFile[]>("/recordings");
    return res.data ? { ...res, data: res.data.flatMap(withFileName) } : res;
  }

  async startReplay(file: string, speed?: number): Promise<ApiResponse<{ status: string }>> {
    return this.deps.http.post("/replay/start", { file, speed });
  }

  async pauseReplay(): Promise<ApiResponse<void>> {
    return this.deps.http.post("/replay/pause");
  }

  async resumeReplay(): Promise<ApiResponse<void>> {
    return this.deps.http.post("/replay/resume");
  }

  async stopReplay(): Promise<ApiResponse<void>> {
    return this.deps.http.post("/replay/stop");
  }

  async seekReplay(timestamp: number): Promise<ApiResponse<void>> {
    return this.deps.http.post("/replay/seek", { timestamp });
  }

  async setReplaySpeed(speed: number): Promise<ApiResponse<void>> {
    return this.deps.http.post("/replay/speed", { speed });
  }

  async getReplayStatus(): Promise<ApiResponse<ReplayStatus>> {
    return this.deps.http.get<ReplayStatus>("/replay/status");
  }

  onReplayStatus(handler: (data: ReplayStatus) => void): void {
    this.deps.ws.on("replay:status", handler);
  }

  offReplayStatus(handler?: (data: ReplayStatus) => void): void {
    this.deps.ws.off("replay:status", handler);
  }

  async generateRecording(
    body: GenerateRecordingRequest
  ): Promise<ApiResponse<GenerateAcceptedResponse>> {
    return this.deps.http.post<GenerateRecordingRequest, GenerateAcceptedResponse>(
      "/recording/generate",
      body
    );
  }

  async getGenerateStatus(): Promise<ApiResponse<GenerateStatus>> {
    return this.deps.http.get<GenerateStatus>("/recording/generate/status");
  }

  onGenerateProgress(handler: (data: GenerateProgressPayload) => void): void {
    this.deps.ws.on("generate:progress", handler);
  }

  offGenerateProgress(handler?: (data: GenerateProgressPayload) => void): void {
    this.deps.ws.off("generate:progress", handler);
  }

  onGenerateComplete(handler: (data: GenerateCompletePayload) => void): void {
    this.deps.ws.on("generate:complete", handler);
  }

  offGenerateComplete(handler?: (data: GenerateCompletePayload) => void): void {
    this.deps.ws.off("generate:complete", handler);
  }

  onGenerateError(handler: (data: GenerateErrorPayload) => void): void {
    this.deps.ws.on("generate:error", handler);
  }

  offGenerateError(handler?: (data: GenerateErrorPayload) => void): void {
    this.deps.ws.off("generate:error", handler);
  }

  onRecordingError(handler: (data: RecordingErrorPayload) => void): void {
    this.deps.ws.on("recording:error", handler);
  }

  offRecordingError(handler?: (data: RecordingErrorPayload) => void): void {
    this.deps.ws.off("recording:error", handler);
  }
}
