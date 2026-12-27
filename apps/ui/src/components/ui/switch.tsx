"use client";

import type * as React from "react";
import { Switch as SwitchPrimitive } from "radix-ui";

import { cn } from "@/lib/utils";

function Switch({
  className,
  size = "default",
  ...props
}: React.ComponentProps<typeof SwitchPrimitive.Root> & {
  size?: "sm" | "default";
}) {
  return (
    <SwitchPrimitive.Root
      data-slot="switch"
      data-size={size}
      className={cn(
        "peer group/switch inline-flex shrink-0 items-center rounded-full border border-transparent p-0.5 transition-colors duration-fast ease-standard focus-ring disabled:cursor-not-allowed disabled:opacity-50 phone:relative phone:after:absolute phone:after:-inset-x-2 phone:after:-inset-y-3.5 data-[size=default]:h-[1.125rem] data-[size=default]:w-8 data-[size=sm]:h-3.5 data-[size=sm]:w-6 data-[state=checked]:fill-accent data-[state=unchecked]:border-input data-[state=unchecked]:bg-field",
        className
      )}
      {...props}
    >
      <SwitchPrimitive.Thumb
        data-slot="switch-thumb"
        className={cn(
          "pointer-events-none block h-full rounded-full transition-[translate,background-color] duration-fast ease-standard group-data-[size=default]/switch:w-3.5 group-data-[size=sm]/switch:w-2.5 data-[state=checked]:translate-x-full data-[state=checked]:bg-white data-[state=unchecked]:translate-x-0 data-[state=unchecked]:bg-muted-foreground"
        )}
      />
    </SwitchPrimitive.Root>
  );
}

export { Switch };
