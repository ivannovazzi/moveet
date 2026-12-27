import { useId, useState } from "react";
import client from "@/utils/client";
import { toast } from "@/lib/toast";
import { slugify } from "@/lib/scenarioRuns";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { ApiResponse, ScenarioFile } from "@/types";
import SaveScenarioDialog from "./SaveScenarioDialog";

/** Turns one recording into a scenario file: the trips and incidents in it, on a timeline. */
export default function RecordingToScenario({ fileName }: { fileName: string }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const base = fileName.replace(/\.ndjson$/, "");

  const save = async (target: string, overwrite: boolean): Promise<ApiResponse<ScenarioFile>> => {
    const converted = await client.convertRecording({
      file: fileName,
      name: name.trim() || base,
      description: description.trim() || undefined,
    });
    if (!converted.data) return { data: undefined, error: converted.error };
    return client.saveScenarioFile(target, converted.data, overwrite);
  };

  return (
    <>
      <Button
        variant="outline"
        size="xs"
        onClick={() => setOpen(true)}
        aria-label={`Save recording ${fileName} as a scenario`}
      >
        Save as scenario
      </Button>
      {open && (
        <SaveScenarioDialog
          title="Save as scenario"
          description="Keeps the trips and incidents of this recording as a timeline. Vehicles are not spawned: it drives those already there, by id."
          suggestedName={slugify(base)}
          onSave={save}
          onSaved={(file) => {
            setOpen(false);
            const events = file.eventCount ?? 0;
            toast.success(`Saved ${file.fileName} with ${events} event${events === 1 ? "" : "s"}`);
          }}
          onClose={() => setOpen(false)}
        >
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${id}-name`} className="text-meta text-muted-foreground">
              Scenario name
            </Label>
            <Input
              id={`${id}-name`}
              value={name}
              placeholder={base}
              onChange={(e) => setName(e.target.value)}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${id}-description`} className="text-meta text-muted-foreground">
              Description (optional)
            </Label>
            <Input
              id={`${id}-description`}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </div>
        </SaveScenarioDialog>
      )}
    </>
  );
}
