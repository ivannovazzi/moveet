import { isFocusReturning } from "@/lib/focusReturn";
import { createContext, useContext, type ReactNode } from "react";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "./tooltip";

/** Long enough not to flash while the pointer crosses a row of keys. */
const DELAY_MS = 150;

const HasProvider = createContext(false);

/**
 * One provider for the app, so that moving from one key to the next opens the
 * next tooltip at once instead of waiting out the delay again.
 */
export function TipProvider({ children }: { children: ReactNode }) {
  return (
    <HasProvider value={true}>
      <TooltipProvider delayDuration={DELAY_MS}>{children}</TooltipProvider>
    </HasProvider>
  );
}

export interface TipProps {
  /** Without one there is no tooltip, for a key whose reason stands beside it. */
  label?: string;
  /** The keyboard shortcut that does the same, as printed on the key. */
  keys?: string;
  side?: "top" | "right" | "bottom" | "left";
  /** The control itself: one element that takes a ref and pointer events. */
  children: React.ReactElement;
}

/**
 * The name of an icon-only key, on hover and on focus.
 *
 * In place of the `title` attribute, which takes the browser about a second to
 * show, never shows for the keyboard, and cannot be styled. The control still
 * needs its own `aria-label`: this is a description, not a name.
 */
export function Tip({ label, keys, side = "top", children }: TipProps) {
  const tip = (
    <Tooltip>
      <TooltipTrigger
        asChild
        // Focus handed back to a key is not somebody asking what the key does,
        // and an open tooltip would take the next Escape for itself.
        onFocus={(e) => {
          if (isFocusReturning()) e.preventDefault();
        }}
      >
        {children}
      </TooltipTrigger>
      {label && (
        <TooltipContent
          side={side}
          sideOffset={8}
          collisionPadding={12}
          aria-label={keys ? `${label} (${keys})` : label}
          // A label, not a surface: the pointer goes through it to the map.
          className="pointer-events-none px-2 py-1"
        >
          <span className="flex items-center gap-2 whitespace-nowrap">
            {label}
            {keys && (
              <kbd className="rounded border border-border bg-foreground/[0.04] px-1 py-px font-sans text-micro font-medium text-muted-foreground">
                {keys}
              </kbd>
            )}
          </span>
        </TooltipContent>
      )}
    </Tooltip>
  );
  // A component rendered on its own (a test, a story) still gets its tooltip.
  return useContext(HasProvider) ? tip : <TipProvider>{tip}</TipProvider>;
}
