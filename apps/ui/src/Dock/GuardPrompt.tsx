import { WarningTriangle } from "@/components/Icons";
import type { PendingModeChange } from "@/hooks/useModeGuard";
import { RailButton, RailLabel } from "./DockBarKit";

export interface GuardPromptProps {
  pending: PendingModeChange;
  onConfirm: () => void;
  onDismiss: () => void;
}

/**
 * Asks before a mode switch throws away in-flight map work. Rendered in the work
 * dock, on top of the rail that was describing the work — so the question
 * appears exactly where the thing being discarded was reported.
 */
export default function GuardPrompt({ pending, onConfirm, onDismiss }: GuardPromptProps) {
  return (
    <div
      role="alertdialog"
      aria-label={pending.label ? `Confirm ${pending.label.toLowerCase()}` : "Confirm discard"}
      // The global shortcuts stand down while this is up, so it answers Escape
      // itself: keep.
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        e.stopPropagation();
        onDismiss();
      }}
      className="flex min-h-[2.625rem] min-w-0 flex-wrap items-center gap-2.5 pl-2.5 pr-0.5"
    >
      <span className="flex shrink-0 items-center gap-1.5 text-status-warn [&_svg]:size-[15px]">
        <WarningTriangle />
        <RailLabel>{pending.label ?? "Discard"}</RailLabel>
      </span>
      <span className="line-clamp-2 min-w-0 max-w-[280px] shrink text-meta leading-snug text-foreground">
        Discard {pending.loses}?
      </span>
      <RailButton variant="quiet" onClick={onDismiss} autoFocus>
        Keep
      </RailButton>
      <RailButton variant="danger" onClick={onConfirm}>
        {pending.label ?? "Discard"}
      </RailButton>
    </div>
  );
}
