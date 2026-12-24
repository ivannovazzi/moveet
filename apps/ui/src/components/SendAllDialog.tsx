import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

export interface SendAllDialogProps {
  /** How many vehicles would move, or null while there is nothing to confirm. */
  count: number | null;
  sending: boolean;
  onConfirm: () => void;
  onClose: () => void;
}

/**
 * Confirms sending the whole fleet to one point. A dialog, because it replaces
 * every route in the simulation and nothing can put them back.
 */
export default function SendAllDialog({ count, sending, onConfirm, onClose }: SendAllDialogProps) {
  if (count === null) return null;
  const vehicles = `${count.toLocaleString("en-US")} vehicles`;

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-[25rem]">
        <DialogHeader>
          <DialogTitle>Send all {vehicles} here?</DialogTitle>
          <DialogDescription>
            Every vehicle drops its current route and drives to this one point. This cannot be
            undone.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button type="button" size="sm" variant="outline" onClick={onClose}>
            {sending ? "Close" : "Cancel"}
          </Button>
          <Button type="button" size="sm" onClick={onConfirm} disabled={sending}>
            {sending ? "Sending…" : `Send ${vehicles}`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
