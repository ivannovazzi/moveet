import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

/** The platform's own select, dressed like every other field. */
export function NativeSelect({ className, ...props }: ComponentProps<"select">) {
  return (
    <select
      className={cn(
        "select-chevron h-7 min-w-0 rounded-md border border-input bg-field pl-2 pr-7 text-meta text-foreground",
        "transition-colors duration-fast ease-standard hover:border-foreground/25 focus-ring",
        "disabled:cursor-not-allowed disabled:opacity-50",
        className
      )}
      {...props}
    />
  );
}
