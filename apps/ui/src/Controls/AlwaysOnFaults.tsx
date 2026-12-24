import { useId, useState } from "react";
import { ChevronDown } from "lucide-react";
import { cn } from "@/lib/utils";
import { countMisbehavingDevices } from "@/lib/faultPresets";
import { count } from "@/lib/plural";
import FaultsPanel, { type FaultsPanelProps } from "./FaultsPanel";

/**
 * The faults that belong to the setup, below the conditions that come and go.
 * Both pick from the same effects, so they share a view; this half stays folded
 * until it is armed, because a condition is what a test usually wants.
 */
export default function AlwaysOnFaults(props: FaultsPanelProps) {
  const { config, status } = props.faults;
  const armed = config?.enabled ?? false;
  const [chosen, setChosen] = useState<boolean | null>(null);
  const open = chosen ?? armed;
  const id = useId();
  const misbehaving = countMisbehavingDevices(config, status);

  return (
    <section className="border-t border-border-soft">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setChosen(!open)}
        className={cn(
          "flex w-full items-center gap-2 px-[15px] py-2.5 text-left text-label font-medium text-foreground",
          "transition-colors duration-fast ease-standard hover:bg-foreground/[0.035]",
          "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        )}
      >
        <ChevronDown
          aria-hidden="true"
          className={cn(
            "size-3.5 text-muted-foreground transition-transform duration-fast ease-standard",
            !open && "-rotate-90"
          )}
        />
        Always-on faults
        <span className="ml-auto text-micro font-normal text-muted-foreground">
          {!armed ? "Off" : misbehaving > 0 ? `Armed · ${count(misbehaving, "device")}` : "Armed"}
        </span>
      </button>
      {open && (
        <div id={id}>
          <p className="px-[15px] pb-2 text-meta text-muted-foreground">
            Part of the setup rather than a situation: they stay until you switch them off, and a
            condition goes on top of them.
          </p>
          <FaultsPanel {...props} />
        </div>
      )}
    </section>
  );
}
