"use client";

import * as React from "react";
import { Command as CommandPrimitive } from "cmdk";
import { Dialog as DialogPrimitive } from "radix-ui";

import { Search } from "@/components/Icons";
import { cn } from "@/lib/utils";

function Command({ className, ...props }: React.ComponentProps<typeof CommandPrimitive>) {
  return (
    <CommandPrimitive
      data-slot="command"
      className={cn("flex w-full flex-col outline-none", className)}
      {...props}
    />
  );
}

/**
 * A palette over the whole app. The content sits inside the overlay, and a press
 * on the overlay closes on `mousedown`: closing any earlier would let the rest of
 * that press through to what is behind it.
 */
function CommandDialog({
  title,
  children,
  open,
  onOpenChange,
  ...props
}: Omit<React.ComponentProps<typeof Command>, "title"> & {
  title: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const restoreFocusRef = React.useRef<Element | null>(null);

  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay
          data-slot="command-overlay"
          className="fixed inset-0 z-[100] flex items-start justify-center bg-black/60"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) onOpenChange(false);
          }}
        >
          <DialogPrimitive.Content
            data-slot="command-dialog"
            aria-modal="true"
            aria-describedby={undefined}
            className={cn(
              "relative mt-[12vh] flex w-[min(640px,calc(100%-2rem))] flex-col overflow-hidden outline-none",
              "origin-top animate-scale-in rounded-surface border border-border surface-glass glass-frost-strong",
              "shadow-floating"
            )}
            onPointerDownOutside={(e) => e.preventDefault()}
            onOpenAutoFocus={() => {
              restoreFocusRef.current = document.activeElement;
            }}
            onCloseAutoFocus={(e) => {
              e.preventDefault();
              // What was run may have moved the focus itself, to a dialog for example.
              const lost = !document.activeElement || document.activeElement === document.body;
              if (lost && restoreFocusRef.current instanceof HTMLElement) {
                restoreFocusRef.current.focus();
              }
            }}
          >
            <DialogPrimitive.Title className="sr-only">{title}</DialogPrimitive.Title>
            <Command {...props}>{children}</Command>
          </DialogPrimitive.Content>
        </DialogPrimitive.Overlay>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

function CommandInput({
  className,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.Input>) {
  return (
    <div
      data-slot="command-input-wrapper"
      className="flex h-12 items-center gap-3 border-b border-border px-4"
    >
      <Search className="size-4 shrink-0 text-muted-foreground" />
      <CommandPrimitive.Input
        data-slot="command-input"
        className={cn(
          "h-full w-full bg-transparent text-sm text-foreground caret-accent outline-none placeholder:text-muted-foreground",
          className
        )}
        {...props}
      />
    </div>
  );
}

function CommandList({ className, ...props }: React.ComponentProps<typeof CommandPrimitive.List>) {
  return (
    <CommandPrimitive.List
      data-slot="command-list"
      className={cn("max-h-[min(420px,60vh)] overflow-y-auto p-2 outline-none", className)}
      {...props}
    />
  );
}

function CommandGroup({
  className,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.Group>) {
  return (
    <CommandPrimitive.Group
      data-slot="command-group"
      className={cn(
        "[&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:pt-2 [&_[cmdk-group-heading]]:text-meta [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:text-muted-foreground",
        className
      )}
      {...props}
    />
  );
}

function CommandItem({ className, ...props }: React.ComponentProps<typeof CommandPrimitive.Item>) {
  return (
    <CommandPrimitive.Item
      data-slot="command-item"
      className={cn(
        "group flex min-h-8 phone:min-h-10 cursor-pointer select-none items-center gap-3 rounded-md px-2 py-1.5",
        "text-foreground transition-colors duration-fast ease-standard data-[selected=true]:bg-press",
        className
      )}
      {...props}
    />
  );
}

export { Command, CommandDialog, CommandInput, CommandList, CommandGroup, CommandItem };
