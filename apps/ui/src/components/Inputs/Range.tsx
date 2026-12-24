import { useId, type ReactNode } from "react";
import { Slider } from "@/components/ui/slider";
import { Label } from "@/components/ui/label";

interface RangeProps {
  label?: string;
  value: number;
  min?: number;
  max?: number;
  step?: number;
  /** How the value reads, with its unit. Default: the bare number. */
  format?: (value: number) => string;
  /** One line on what the value does. */
  help?: ReactNode;
  onChange: (value: number) => void;
}

export function Range({
  label,
  value,
  min = 0,
  max = 100,
  step = 1,
  format = String,
  help,
  onChange,
}: RangeProps) {
  const helpId = useId();
  return (
    <div className="flex w-full flex-col">
      <div className="mb-1.5 flex items-baseline justify-between">
        {label && <Label className="text-label font-normal text-foreground">{label}</Label>}
        <span className="min-w-[2.5ch] text-right text-label font-semibold tabular-nums text-foreground">
          {format(value)}
        </span>
      </div>
      <Slider
        value={[value]}
        min={min}
        max={max}
        step={step}
        aria-label={label}
        aria-describedby={help ? helpId : undefined}
        onValueChange={([v]) => onChange(v)}
      />
      {help ? (
        <p id={helpId} className="mt-1.5 text-meta text-muted-foreground">
          {help}
        </p>
      ) : null}
    </div>
  );
}
