import { useId, useState, type FormEvent, type ReactNode } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { mono } from "@/Dock/DockPanelKit";
import { cn } from "@/lib/utils";
import type { ApiResponse, ScenarioFile } from "@/types";

export interface SaveScenarioDialogProps {
  title: string;
  description: string;
  /** File name to start from, without `.json`. */
  suggestedName: string;
  /** Fields above the file name. */
  children?: ReactNode;
  onSave: (fileName: string, overwrite: boolean) => Promise<ApiResponse<ScenarioFile>>;
  onSaved: (file: ScenarioFile) => void;
  onClose: () => void;
}

/**
 * Asks for a file name and saves. The simulator refuses to replace a file on
 * its own; that refusal turns the save button into an explicit "Replace", for
 * that name only.
 */
export default function SaveScenarioDialog({
  title,
  description,
  suggestedName,
  children,
  onSave,
  onSaved,
  onClose,
}: SaveScenarioDialogProps) {
  const id = useId();
  const [fileName, setFileName] = useState(suggestedName);
  const [taken, setTaken] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const replacing = taken !== null && taken === fileName.trim();

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    // The dialog is a portal; its submit still bubbles through the React tree.
    event.stopPropagation();
    const name = fileName.trim();
    if (!name || saving) return;
    setSaving(true);
    setError(null);
    const res = await onSave(name, replacing);
    setSaving(false);
    if (res.data) {
      onSaved(res.data);
      return;
    }
    setTaken(res.status === 409 ? name : null);
    setError(res.error ?? "Could not save the scenario");
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="w-[clamp(280px,90vw,400px)] gap-0 p-0">
        <DialogHeader className="border-b border-border px-4 py-3">
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription className="text-meta">{description}</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="flex flex-col gap-3 px-4 py-3">
          {children}
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${id}-file`} className="text-meta text-muted-foreground">
              File name
            </Label>
            <div className="flex items-center gap-1.5">
              <Input
                id={`${id}-file`}
                value={fileName}
                onChange={(e) => setFileName(e.target.value)}
                aria-invalid={error !== null}
                aria-describedby={error ? `${id}-error` : undefined}
                required
              />
              <span className={cn(mono, "text-meta text-muted-foreground")}>.json</span>
            </div>
          </div>
          {error && (
            <p id={`${id}-error`} role="alert" className="text-meta text-status-error">
              {error}
              {replacing && ". Save again to replace it, or choose another name."}
            </p>
          )}
          <DialogFooter className="border-t border-border pt-3">
            <Button variant="outline" size="sm" type="button" onClick={onClose}>
              Cancel
            </Button>
            <Button
              size="sm"
              type="submit"
              variant={replacing ? "destructive" : "default"}
              disabled={!fileName.trim() || saving}
            >
              {saving ? "Saving…" : replacing ? "Replace" : "Save"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
