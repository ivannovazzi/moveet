import { useState, useEffect, useCallback } from "react";
import client from "@/utils/client";
import { toast } from "@/lib/toast";
import { loadFailure } from "@/lib/scenarioRuns";
import type { RecordingFile, RecordingMetadata } from "@/types";
import { useReconnect } from "./useReconnect";

export function useRecording() {
  const [isRecording, setIsRecording] = useState(false);
  const [recordings, setRecordings] = useState<RecordingFile[]>([]);
  const [error, setError] = useState<string | null>(null);
  /** Why the list may be missing or out of date, in words for the user. */
  const [listError, setListError] = useState<string | null>(null);

  const refreshRecordings = useCallback(async () => {
    try {
      const res = await client.getRecordings();
      setListError(res.data ? null : loadFailure("recordings", res));
      if (res.error) {
        setError(res.error);
        console.warn("useRecording: refreshRecordings failed", res.error);
        return;
      }
      if (res.data) setRecordings(res.data);
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Unknown error";
      setError(msg);
      console.warn("useRecording: refreshRecordings failed", msg);
    }
  }, []);

  // A recording ends with the simulator that writes it, and may have been
  // started before this page was opened.
  const refresh = useCallback(() => {
    void refreshRecordings();
    void client.getRecordingStatus().then(({ data }) => {
      if (data) setIsRecording(data.recording);
    });
  }, [refreshRecordings]);

  useEffect(refresh, [refresh]);
  useReconnect(refresh);

  // The simulator ended it, for want of disk space for example.
  useEffect(() => {
    const onError = ({ error }: { error: string }) => {
      setIsRecording(false);
      setError(error);
      toast.error(error);
      void refreshRecordings();
    };
    client.onRecordingError(onError);
    return () => client.offRecordingError(onError);
  }, [refreshRecordings]);

  const startRecording = useCallback(async () => {
    setError(null);
    try {
      const res = await client.startRecording();
      if (res.error) {
        setError(res.error);
        console.warn("useRecording: startRecording failed", res.error);
        toast.error(`Failed to start recording: ${res.error}`);
        return;
      }
      if (res.data) {
        setIsRecording(true);
        toast.success("Recording started");
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Unknown error";
      setError(msg);
      console.warn("useRecording: startRecording failed", msg);
      toast.error(`Failed to start recording: ${msg}`);
    }
  }, []);

  const stopRecording = useCallback(async (): Promise<RecordingMetadata | undefined> => {
    setError(null);
    try {
      const res = await client.stopRecording();
      if (res.error) {
        setError(res.error);
        console.warn("useRecording: stopRecording failed", res.error);
        toast.error(`Failed to stop recording: ${res.error}`);
        setIsRecording(false);
        return undefined;
      }
      setIsRecording(false);
      await refreshRecordings();
      toast.success("Recording saved");
      return res.data;
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Unknown error";
      setError(msg);
      console.warn("useRecording: stopRecording failed", msg);
      toast.error(`Failed to stop recording: ${msg}`);
      setIsRecording(false);
      return undefined;
    }
  }, [refreshRecordings]);

  return {
    isRecording,
    recordings,
    startRecording,
    stopRecording,
    refreshRecordings,
    error,
    listError,
  };
}
