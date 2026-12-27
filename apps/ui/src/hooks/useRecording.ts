import { useState, useCallback } from "react";
import client from "@/utils/client";
import { failureText } from "@/utils/request";
import { runMutation } from "@/utils/runMutation";
import { toast } from "@/lib/toast";
import { loadFailure } from "@/lib/scenarioRuns";
import type { RecordingFile, RecordingMetadata } from "@/types";
import { watchReconnects } from "./useReconnect";
import { useSnapshot } from "./useSnapshot";

export function useRecording() {
  const [isRecording, setIsRecording] = useState(false);
  const [recordings, setRecordings] = useState<RecordingFile[]>([]);
  const [error, setError] = useState<string | null>(null);
  /** Why the list may be missing or out of date, in words for the user. */
  const [listError, setListError] = useState<string | null>(null);

  const refreshRecordings = useSnapshot({
    fetch: client.getRecordings,
    warning: "useRecording: refreshRecordings failed",
    receive: (res) => {
      setListError(res.data ? null : loadFailure("recordings", res));
      if (res.error) setError(res.error);
      else if (res.data) setRecordings(res.data);
    },
    // The simulator ended it, for want of disk space for example.
    listen: (reload) => {
      const onError = ({ error }: { error: string }) => {
        setIsRecording(false);
        setError(error);
        toast.error(error);
        void reload();
      };
      client.onRecordingError(onError);
      return () => client.offRecordingError(onError);
    },
    // A recording ends with the simulator that writes it, and may have been
    // started before this page was opened.
    resync: (load) => {
      const refresh = () => {
        void load();
        void client.getRecordingStatus().then(({ data }) => {
          if (data) setIsRecording(data.recording);
        });
      };
      refresh();
      return watchReconnects(refresh);
    },
  });

  const startRecording = useCallback(async () => {
    const res = await runMutation("useRecording: startRecording", setError, client.startRecording);
    if (res.error) {
      toast.error(failureText("Failed to start recording: ", res));
    } else if (res.data) {
      setIsRecording(true);
      toast.success("Recording started");
    }
  }, []);

  const stopRecording = useCallback(async (): Promise<RecordingMetadata | undefined> => {
    const res = await runMutation("useRecording: stopRecording", setError, client.stopRecording);
    setIsRecording(false);
    if (res.error) {
      toast.error(failureText("Failed to stop recording: ", res));
      return undefined;
    }
    await refreshRecordings();
    toast.success("Recording saved");
    return res.data;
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
