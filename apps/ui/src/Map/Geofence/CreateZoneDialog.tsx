import { useState } from "react";
import type { CreateGeoFenceRequest, GeoFenceType } from "@moveet/shared-types";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { NativeSelect } from "@/components/Inputs";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { GEOFENCE_COLORS } from "./geofenceColors";
import { isSelfIntersecting } from "./polygonValidation";

interface CreateZoneDialogProps {
  polygon: [number, number][] | null;
  onSubmit: (req: CreateGeoFenceRequest) => void;
  onClose: () => void;
}

const FENCE_TYPES: GeoFenceType[] = ["restricted", "delivery", "monitoring"];

export default function CreateZoneDialog({ polygon, onSubmit, onClose }: CreateZoneDialogProps) {
  const [name, setName] = useState("");
  const [type, setType] = useState<GeoFenceType>("monitoring");
  /** Empty while the geofence has the colour of its type. */
  const [ownColor, setOwnColor] = useState("");
  const color = ownColor || GEOFENCE_COLORS[type];
  const [validationError, setValidationError] = useState<string | null>(null);

  if (polygon === null) return null;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setValidationError(null);

    if (!name.trim()) return;

    if (polygon.length < 3) {
      setValidationError("A geofence needs at least 3 points.");
      return;
    }

    if (isSelfIntersecting(polygon)) {
      setValidationError("The outline must not cross itself.");
      return;
    }

    const req: CreateGeoFenceRequest = {
      name: name.trim(),
      type,
      polygon,
      color,
    };
    onSubmit(req);
    setName("");
    setType("monitoring");
    setOwnColor("");
    setValidationError(null);
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        aria-label="Create geofence"
        aria-describedby={undefined}
        className="sm:max-w-[22.5rem]"
      >
        <DialogHeader>
          <DialogTitle>Create geofence</DialogTitle>
          <p className="text-meta text-muted-foreground">{polygon.length} points drawn</p>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="flex flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="zone-name">
              Name <span className="text-status-error">*</span>
            </Label>
            <Input
              id="zone-name"
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="text-muted-foreground"
              placeholder="Geofence name"
              required
              autoFocus
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="zone-type">Type</Label>
            <NativeSelect
              id="zone-type"
              className="h-8 w-full"
              value={type}
              onChange={(e) => setType(e.target.value as GeoFenceType)}
            >
              {FENCE_TYPES.map((t) => (
                <option key={t} value={t} className="bg-popover text-popover-foreground">
                  {t.charAt(0).toUpperCase() + t.slice(1)}
                </option>
              ))}
            </NativeSelect>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="zone-color">Colour</Label>
            <div className="flex items-center gap-3">
              <input
                id="zone-color"
                type="color"
                className="h-8 w-9 cursor-pointer rounded-md border border-input bg-field p-0.5 focus-ring"
                value={color}
                onChange={(e) => setOwnColor(e.target.value)}
              />
              {ownColor && (
                <button
                  type="button"
                  className="cursor-pointer rounded-sm text-meta text-muted-foreground underline-offset-2 focus-ring hover:text-foreground hover:underline"
                  onClick={() => setOwnColor("")}
                >
                  Use default
                </button>
              )}
            </div>
          </div>
          {validationError && (
            <p className="text-meta text-status-error" role="alert">
              {validationError}
            </p>
          )}
          <DialogFooter>
            <Button type="button" size="sm" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" size="sm" disabled={!name.trim()}>
              Create geofence
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
