# @moveet/network

CLI pipeline that downloads OSM road data from Geofabrik, extracts a city bounding box, filters to driveable road classes, and exports a GeoJSON file ready for the simulator.

> **Note:** this is an internal monorepo tool — it is not published to any registry (`"private": true`) and its version is bumped independently of the monorepo release (it is not managed by release-please).

## Prerequisites

### osmium-tool

[osmium-tool](https://osmcode.org/osmium-tool/) is the backbone of the pipeline. It handles three of the four steps: extracting a bounding box from a country PBF, filtering by road class, and exporting to GeoJSON. You must have it installed locally — Docker is no longer used.

```bash
# macOS
brew install osmium-tool

# Ubuntu / Debian
sudo apt install osmium-tool

# Verify
osmium version   # should print 1.x.x
```

**Minimum version: 1.14.** The pipeline uses `osmium extract`, `osmium tags-filter`, and `osmium export`.

> **Note on the `~` regex operator.** osmium ≥ 1.16 silently matches nothing when a tags-filter expression uses the `~` regex operator (e.g. `w/highway~"^primary$"`). This pipeline works around that by issuing one `w/highway=<class>` expression per road class instead of a single regex. If you run osmium commands manually, prefer `=` over `~`.

## Quick start

```bash
npx tsx apps/network/src/cli.ts prepare cairo
```

Run this and every command below from the monorepo root: output paths are relative to the current directory.

This runs the full pipeline and writes the result to `apps/simulator/data/network.geojson`. The simulator imports that file into its map library on first start (when the library is empty); to add it to an existing library, copy it to `apps/simulator/data/maps/<id>/network.geojson` and activate it with `POST /maps/<id>/activate`.

## Built-in regions

| Region key    | City                |
| ------------- | ------------------- |
| `nairobi`     | Nairobi, Kenya      |
| `cairo`       | Cairo, Egypt        |
| `lagos`       | Lagos, Nigeria      |
| `london`      | London, UK          |
| `berlin`      | Berlin, Germany     |
| `paris`       | Paris, France       |
| `mumbai`      | Mumbai, India       |
| `jakarta`     | Jakarta, Indonesia  |
| `mexico-city` | Mexico City, Mexico |
| `new-york`    | New York, USA       |

```bash
npx tsx apps/network/src/cli.ts prepare nairobi
npx tsx apps/network/src/cli.ts prepare new-york
```

## Custom bounding box

```bash
npx tsx apps/network/src/cli.ts prepare \
  --geofabrik africa/kenya \
  --bbox 36.70,-1.35,36.95,-1.20 \
  --output apps/simulator/data/network.geojson
```

`--bbox` format: `west,south,east,north` (decimal degrees).
`--geofabrik` is the Geofabrik path, e.g. `europe/germany`, `north-america/us/new-york`.

## Custom output path

```bash
npx tsx apps/network/src/cli.ts prepare cairo --output /tmp/cairo.geojson
```

## Pipeline steps

The `prepare` command chains seven steps. You can also run them individually:

```bash
# 1. Download country PBF (cached by ETag, MD5-verified)
npx tsx apps/network/src/cli.ts download --region cairo

# 2. Extract city bounding box
npx tsx apps/network/src/cli.ts extract \
  --input apps/network/.cache/africa-egypt-latest.osm.pbf \
  --output apps/network/.cache/cairo.osm.pbf \
  --bbox 31.1,29.9,31.7,30.2

# 3. Filter to driveable road classes
npx tsx apps/network/src/cli.ts filter \
  --input apps/network/.cache/cairo.osm.pbf \
  --output apps/network/.cache/cairo-roads.osm.pbf

# 4. Export to GeoJSON
npx tsx apps/network/src/cli.ts export \
  --input apps/network/.cache/cairo-roads.osm.pbf \
  --output apps/simulator/data/network.geojson \
  --region cairo

# 5. Prune disconnected components (keeps largest)
npx tsx apps/network/src/cli.ts prune --input apps/simulator/data/network.geojson

# 6. Validate topology
npx tsx apps/network/src/cli.ts validate --input apps/simulator/data/network.geojson

# 7. Add road heights
npx tsx apps/network/src/cli.ts heights --input apps/simulator/data/network.geojson
```

## As a library

The same steps are exported for programs that build maps themselves: `buildMap()` from `@moveet/network/pipeline` runs download, extract, filter, export, prune, validate, road heights, land use and (optionally) building tiles into one output directory, reporting `{ step, progress, bytesDownloaded?, totalBytes? }` as it goes, and `presetRegions()` from `@moveet/network/regions` returns `regions.json`. The simulator uses them for `POST /maps`, running `buildMap()` in a child process because every osmium step is synchronous.

## Road heights

OpenStreetMap has almost no heights, so they come from [Copernicus GLO-30](https://dataspace.copernicus.eu/explore-data/data-collections/copernicus-contributing-missions/collections-description/COP-DEM), an elevation model with a point about every 30 m. The `heights` step writes the height above sea level (EGM2008), to 0.1 m, as the third number of every road coordinate. Maps without it keep working; their vehicles just have no altitude.

- Only the parts of the model under the roads are downloaded, from its [public bucket](https://copernicus-dem-30m.s3.amazonaws.com/readme.html) and without an account: 5 MB for a city. They stay in `elevation/` of the cache directory, which is kept under 256 MB.
- The model shows the surface, with buildings and trees. Heights are therefore smoothed along the roads over about 30 m, and what stands above a road counts less than what lies below it. Bridges and tunnels get a straight line between their ends.
- On a map of Bergamo, 99% of the 24,000 road points are within 10 m of the region's own 5 m terrain model and half of them within 1.5 m. Narrow streets between tall houses are the weak spot: in the old town they come out about 4 m too high, and some 10 m or more. Before smoothing 1.2% of the road length was steeper than 20%, after it 0.05%.
- When the model cannot be reached or does not cover the area, `prepare` and the simulator's builds go on without heights and say so. A few countries are not in the public model.

To add heights to a network made earlier, run the `heights` command on its file, then restart the simulator if that map is in use.

The licence asks for this notice wherever the heights are shown or passed on: "produced using Copernicus WorldDEM-30 © DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH 2014-2018 provided under COPERNICUS by the European Union and ESA; all rights reserved". It also asks to state that the organisations in charge of the Copernicus programme by law or by delegation do not incur any liability for any use of the Copernicus WorldDEM-30. The dashboard credits the model on maps that have heights, and maps built by the simulator carry the notice in their `meta.json`.

## Water, parks and land use (optional)

The UI draws the ground under the roads: water, parks, woods, business areas and airfields. Maps that the simulator builds have it, and one it built earlier can get it from the Maps panel or with `POST /maps/:id/land`. For a network made with `prepare`, generate it separately:

```bash
# Reuses the cached country download
npx tsx apps/network/src/cli.ts land nairobi
```

This writes `apps/simulator/data/land.geojson` (gitignored like `network.geojson`), which is imported together with `network.geojson` into the simulator's map library, or can be copied to `apps/simulator/data/maps/<id>/land.geojson`. The simulator serves the active map's file at `GET /land`, and a map without one keeps a plain ground. The file is a GeoJSON collection cut to the bounding box, simplified to about a metre, in the order to draw it. The sea is missing, because OpenStreetMap maps it as a coastline and not as an area.

## 3D buildings (optional)

The UI can draw OSM building footprints as extruded 3D blocks (the Buildings key in the map's layer rail, off by default). The data is not produced by `prepare`; generate it separately when you want it:

```bash
# Reuses the cached country download and bbox extract
npx tsx apps/network/src/cli.ts buildings nairobi
```

This writes `apps/simulator/data/buildings/` (gitignored like `network.geojson`): an `index.json` plus one JSON file per z14 Web Mercator tile. It is imported together with `network.geojson` into the simulator's map library (or copy it to `apps/simulator/data/maps/<id>/buildings/`), and the simulator serves the active map's tiles at `GET /buildings` and `GET /buildings/:z/:x/:y`. Without it the endpoint answers 404 and the UI's Buildings key reports that no data is available.

Each tile is a flat, delta-encoded number array (coordinates in 1e-6 degree units, outer rings only), so the browser only fetches and parses the tiles in view at zoom 14 and above. Height is the `height` tag, else `building:levels` x 3 m, else a per-type default (7 m for plain `building=yes`). OSM height tags are sparse: for Nairobi about 0.2% of buildings carry `height` and 0.7% `building:levels`, so most blocks use the default.

Nairobi measured 623,773 buildings (157 MB as raw GeoJSON) and 28 MB of tiles in 274 files (11 MB gzipped, largest tile 1.2 MB / 28.8k buildings).

## Caching

Downloaded PBF files are stored in `apps/network/.cache/` and reused on subsequent runs (compared by ETag). Use `--force` to re-download even when a cached file exists.

## Checksum verification

After each download the file is verified against the MD5 checksum Geofabrik publishes next to every extract (the same URL with `.md5` appended). On a digest mismatch the suspect file is deleted and the download fails, so a corrupted or tampered artifact is never cached or reused. A missing or unreachable checksum is a soft failure: the pipeline warns and continues, so a transient network blip or a region without a published checksum does not block the run. The ETag is only recorded after verification succeeds.

## Road classes included

`motorway`, `motorway_link`, `trunk`, `trunk_link`, `primary`, `primary_link`, `secondary`, `secondary_link`, `tertiary`, `tertiary_link`, `unclassified`, `residential`, `living_street`, plus `junction=roundabout`.

## Turn restrictions

`osmium export` writes only geometries, so `type=restriction` relations would never reach the GeoJSON. The `export` step extracts them separately (`osmium tags-filter r/type=restriction` + `osmium cat -f opl`) and appends one Point feature per restriction at its via node, with the relation's tags plus `from`/`to` way ids. Ways are exported with their OSM id (`@id`) so the simulator can match them and ban the turn. Via-way restrictions and relations with more than one from/to way are skipped (the export logs the counts). Networks generated before this change carry no restrictions and still load; regenerate to pick them up.

## Pruning

The `prune` step removes all features not connected to the largest component. Real-world city exports always include small disconnected fragments at bounding-box boundaries (e.g. Cairo had 1,130 components before pruning). Pruning runs automatically in the `prepare` pipeline before validation.

```bash
npx tsx apps/network/src/cli.ts prune --input network.geojson
npx tsx apps/network/src/cli.ts prune --input network.geojson --output pruned.geojson
```

## Validation thresholds

The `validate` command passes when:

- ≥ 95% of nodes are in the largest connected component
- < 5% of nodes are isolated (degree 0)
