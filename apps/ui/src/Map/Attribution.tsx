import { HEIGHTS_ATTRIBUTION } from "@moveet/shared-types";

/**
 * Data credits for the map.
 *
 * The road network and POIs come from OpenStreetMap extracts, and the ODbL
 * requires a visible credit wherever that data is shown. Another source (a
 * buildings dataset, say) is credited by appending one entry to `CREDITS`.
 * A map drawn from other sources (the New map picker's world map) passes its
 * own credits and wording.
 */
export interface Credit {
  /** Stable key for the entry. */
  id: string;
  label: string;
  /** Stands for the label where the map is too small for it. */
  short?: string;
  href: string;
}

export const CREDITS: readonly Credit[] = [
  {
    id: "osm",
    label: "OpenStreetMap",
    short: "OSM",
    href: "https://www.openstreetmap.org/copyright",
  },
];

/** The elevation model's page, with its licence. */
const HEIGHTS_SOURCE =
  "https://dataspace.copernicus.eu/explore-data/data-collections/copernicus-contributing-missions/collections-description/COP-DEM";

const LINK =
  "pointer-events-auto underline-offset-2 hover:text-foreground hover:underline focus-visible:text-foreground focus-visible:underline";

export interface AttributionProps {
  credits?: readonly Credit[];
  /** Text before the credits (default "© "). */
  prefix?: string;
  /** Text after the credits (default " contributors"). */
  suffix?: string;
  /** Credits the source of the road heights as well, for a map that has them. */
  heights?: boolean;
}

export default function Attribution({
  credits = CREDITS,
  prefix = "© ",
  suffix = " contributors",
  heights = false,
}: AttributionProps) {
  if (credits.length === 0) return null;

  return (
    <div
      data-testid="map-attribution"
      // Click-through box: only the links take the pointer, so the map stays
      // draggable right up to the text.
      className="pointer-events-none whitespace-nowrap rounded-surface border border-border bg-card px-2 py-0.5 text-micro text-muted-foreground shadow-elevated"
    >
      {prefix}
      {credits.map((credit, i) => (
        <span key={credit.id}>
          {i > 0 && ", "}
          <a href={credit.href} target="_blank" rel="noopener noreferrer" className={LINK}>
            {credit.short ? (
              <>
                <span className="map-squat:map-narrow:sr-only">{credit.label}</span>
                <span
                  aria-hidden
                  data-short={credit.short}
                  className="hidden before:content-[attr(data-short)] map-squat:map-narrow:inline"
                />
              </>
            ) : (
              credit.label
            )}
          </a>
        </span>
      ))}
      {/* In a low and narrow map the whole line reached over the zoom keys. */}
      <span className="map-squat:map-narrow:sr-only">
        {suffix}
        {heights && (
          <>
            {". Heights: "}
            <a
              href={HEIGHTS_SOURCE}
              title={HEIGHTS_ATTRIBUTION}
              target="_blank"
              rel="noopener noreferrer"
              className={LINK}
            >
              Copernicus DEM
            </a>
          </>
        )}
      </span>
    </div>
  );
}
