import { cn } from "@/lib/utils";
import { useLayerNames } from "@/hooks/useLayerNames";

/**
 * The mark in the map's top left corner, at the head of the column the layer and
 * camera keys stand in and as wide as they are.
 *
 * It gives way first: to the bare mark where the band gets tight, and to nothing
 * where the search bar needs the whole width. The page's heading is said once, in
 * `App`, so this is a picture.
 */
export default function Identity() {
  const [named] = useLayerNames();
  return (
    <div
      aria-hidden
      className={cn(
        "flex h-10 w-10 items-center justify-center gap-2 rounded-surface border border-border bg-card sheen shadow-elevated",
        "@max-[44rem]/shell:hidden",
        named && "@min-[64rem]/shell:w-40 @min-[64rem]/shell:justify-start @min-[64rem]/shell:px-3"
      )}
    >
      <img src={`${import.meta.env.BASE_URL}moveet.svg`} alt="" className="size-5 shrink-0" />
      {named && (
        <span className="text-label font-semibold tracking-[-0.01em] text-foreground @max-[64rem]/shell:hidden">
          Moveet
        </span>
      )}
    </div>
  );
}
