# Changelog

## [0.2.2](https://github.com/ivannovazzi/moveet/compare/v0.2.1...v0.2.2) (2026-12-03)


### Features

* **adapter:** filter roster items on the rest source ([#344](https://github.com/ivannovazzi/moveet/issues/344)) ([9d4bc74](https://github.com/ivannovazzi/moveet/commit/9d4bc7456d0087d9b8ba24c7a71ef7b15eeddef4))
* **simulator:** composable conditions, start points and parking ([#360](https://github.com/ivannovazzi/moveet/issues/360)) ([841fbe5](https://github.com/ivannovazzi/moveet/commit/841fbe53164b2231af2fab94bc892fe33628eeeb))
* **ui:** conditions, start points and relocation controls ([#361](https://github.com/ivannovazzi/moveet/issues/361)) ([fb3f553](https://github.com/ivannovazzi/moveet/commit/fb3f553de097e9176e96ccd2ad5f580a9d3e6d3a))

## [0.2.1](https://github.com/ivannovazzi/moveet/compare/v0.2.0...v0.2.1) (2026-10-12)


### Bug Fixes

* **ci:** build release images natively per arch instead of under QEMU ([#342](https://github.com/ivannovazzi/moveet/issues/342)) ([2c5b8d7](https://github.com/ivannovazzi/moveet/commit/2c5b8d7f46b4953f2c2721ed7cc08770843a099f))

## [0.2.0](https://github.com/ivannovazzi/moveet/compare/v0.1.2...v0.2.0) (2026-10-11)


### ⚠ BREAKING CHANGES

* **simulator:** GEOJSON_PATH and BUILDINGS_DIR are removed. Use MAPS_DIR and the /maps API; an existing data/network.geojson is imported on first start.

### Features

* optional 3D extruded buildings from OSM footprints ([#329](https://github.com/ivannovazzi/moveet/issues/329)) ([5c4ee47](https://github.com/ivannovazzi/moveet/commit/5c4ee4764956b378503ce839fe521d765fbd5e1b))
* **simulator:** build maps at runtime from Geofabrik with osmium ([#333](https://github.com/ivannovazzi/moveet/issues/333)) ([1443a2a](https://github.com/ivannovazzi/moveet/commit/1443a2a8d72fec789d87a75d3eac00cb138a4d86))
* **simulator:** more accurate ETAs from OSM road data, turns, learned speeds and weather ([#311](https://github.com/ivannovazzi/moveet/issues/311)) ([bbddf6d](https://github.com/ivannovazzi/moveet/commit/bbddf6d9ea780a0d17daf9ab316ee1209938e229))
* **simulator:** runtime map library with hot swap ([#331](https://github.com/ivannovazzi/moveet/issues/331)) ([1a94484](https://github.com/ivannovazzi/moveet/commit/1a94484c5512bba3557ea8423bac75326761b6e6))
* **ui:** draw, type and fine-tune the new map area on the picker ([#337](https://github.com/ivannovazzi/moveet/issues/337)) ([43ff8a9](https://github.com/ivannovazzi/moveet/commit/43ff8a9e77b3ac17cb0692b5c30fe74f1e2c0656))
* **ui:** flat map ground without the hexagon lattice and bloom ([#339](https://github.com/ivannovazzi/moveet/issues/339)) ([5aa743c](https://github.com/ivannovazzi/moveet/commit/5aa743cd13cb99d80e3e4c1a6c1ed1ba3e2b0de5))
* **ui:** geo-anchor the map ground so it pans and zooms with the map ([#314](https://github.com/ivannovazzi/moveet/issues/314)) ([2c8d572](https://github.com/ivannovazzi/moveet/commit/2c8d5722e72ee891970f0c3ac9d945c5e006e83c))
* **ui:** maps panel for the map library and new map builds ([#335](https://github.com/ivannovazzi/moveet/issues/335)) ([4b9098e](https://github.com/ivannovazzi/moveet/commit/4b9098e476dd897e7bd622bfd7f719ffce666523))
* **ui:** render vehicles as 3D meshes on the deck.gl map ([#312](https://github.com/ivannovazzi/moveet/issues/312)) ([3d4202e](https://github.com/ivannovazzi/moveet/commit/3d4202e79980c3de063a4e70c839c1a81691a805))
* **ui:** show 3D vehicles only when the camera is pitched and close ([#327](https://github.com/ivannovazzi/moveet/issues/327)) ([a60ecf4](https://github.com/ivannovazzi/moveet/commit/a60ecf4d43dc19859999ca00d060a20e5130888e))
* **ui:** slanted two-tone M logo as the favicon and README mark ([#340](https://github.com/ivannovazzi/moveet/issues/340)) ([af0d570](https://github.com/ivannovazzi/moveet/commit/af0d570c6e49744f8676913690c4ec5fbc8b27e4))


### Bug Fixes

* **deps:** patch advisories failing the security audit ([#328](https://github.com/ivannovazzi/moveet/issues/328)) ([910cc0a](https://github.com/ivannovazzi/moveet/commit/910cc0aee75179b92c9b8defc85dbfd445b81e9a))
* **network:** link the country pbf by absolute path so local map builds work ([#338](https://github.com/ivannovazzi/moveet/issues/338)) ([d026850](https://github.com/ivannovazzi/moveet/commit/d02685097e02876bb83f29ae20c34a93e510417a))
* **ui:** credit OpenStreetMap contributors on the map ([#326](https://github.com/ivannovazzi/moveet/issues/326)) ([16f23cb](https://github.com/ivannovazzi/moveet/commit/16f23cbdcab53f3859a183ac0c58346e09ae191c))
* **ui:** pick the exact map area on a world picker ([#336](https://github.com/ivannovazzi/moveet/issues/336)) ([a2cf058](https://github.com/ivannovazzi/moveet/commit/a2cf058d05267f97087602394dd1922cd4afd008))
* **ui:** smooth the camera when selecting a vehicle ([#325](https://github.com/ivannovazzi/moveet/issues/325)) ([95de18a](https://github.com/ivannovazzi/moveet/commit/95de18a32232cb48e631f0e1a096f81e06311035))


### Performance Improvements

* **simulator:** build the map switch graph off the main thread ([#332](https://github.com/ivannovazzi/moveet/issues/332)) ([c32cab1](https://github.com/ivannovazzi/moveet/commit/c32cab148e2f974645817d088239b211aad75d40))
* **simulator:** snap control nodes with a grid instead of a full node scan ([#330](https://github.com/ivannovazzi/moveet/issues/330)) ([8a61cd1](https://github.com/ivannovazzi/moveet/commit/8a61cd198bb425496a40d0fd1e6688111d3ea1e4))

## [0.1.2](https://github.com/ivannovazzi/moveet/compare/v0.1.1...v0.1.2) (2026-09-15)

0.1.1 was tagged but its container images never published, so this release carries every change from 0.1.1 as well as the fix that gets the images out.


### Features

* add useTrailLength hook for managing breadcrumb trail capacity with localStorage ([b5a220f](https://github.com/ivannovazzi/moveet/commit/b5a220f88b708130f0d3f7a08ceb914679065b05))
* add VehicleTypeKey component with vehicle type filtering functionality ([b5a220f](https://github.com/ivannovazzi/moveet/commit/b5a220f88b708130f0d3f7a08ceb914679065b05))
* create VisibilityRail component to manage layer visibility and vehicle type filters ([b5a220f](https://github.com/ivannovazzi/moveet/commit/b5a220f88b708130f0d3f7a08ceb914679065b05))
* implement visibilityLayers module to define map visibility layers ([b5a220f](https://github.com/ivannovazzi/moveet/commit/b5a220f88b708130f0d3f7a08ceb914679065b05))
* landmark A* heuristic, session timeline, analytics bucketing ([#231](https://github.com/ivannovazzi/moveet/issues/231)) ([2c2520b](https://github.com/ivannovazzi/moveet/commit/2c2520b5aa327143fa34c7afe3c32ab2fff9a7f2))
* **simulator:** check API specs against the code in CI ([#283](https://github.com/ivannovazzi/moveet/issues/283)) ([58c96ed](https://github.com/ivannovazzi/moveet/commit/58c96ed27a4bc3364f5cdbd4d20a03216508399f))
* **simulator:** device-level fault injection ([#237](https://github.com/ivannovazzi/moveet/issues/237)) ([6e7b2f9](https://github.com/ivannovazzi/moveet/commit/6e7b2f980fada81fd2b562e373e797fbb001856e))
* **simulator:** record geofence crossings so replay keeps them ([#282](https://github.com/ivannovazzi/moveet/issues/282)) ([426eaee](https://github.com/ivannovazzi/moveet/commit/426eaeefb12fbdee4ef68edfd4d37693fe27e2b7))
* **simulator:** scenario-as-code with assertions, graded headlessly ([#251](https://github.com/ivannovazzi/moveet/issues/251)) ([aa3e0d7](https://github.com/ivannovazzi/moveet/commit/aa3e0d74f091f27e2eb95fe36c84055ad196f3dd))
* trip/job dispatch lifecycle model ([#235](https://github.com/ivannovazzi/moveet/issues/235)) ([0af0639](https://github.com/ivannovazzi/moveet/commit/0af0639c68254688e16c1a1f71c7bc4412192f78))
* **ui:** a shell grid, so chrome can no longer overlap ([#309](https://github.com/ivannovazzi/moveet/issues/309)) ([9efd9d2](https://github.com/ivannovazzi/moveet/commit/9efd9d295e484517ac2481a32b9b824ae5d36e22))
* **ui:** align the dock, search and map furniture into one shell ([#293](https://github.com/ivannovazzi/moveet/issues/293)) ([95c8669](https://github.com/ivannovazzi/moveet/commit/95c86693ac460ada38ba93c551e648964e1159b3))
* **ui:** coherent map layer rendering, labels, modes and legends ([#292](https://github.com/ivannovazzi/moveet/issues/292)) ([af78bb2](https://github.com/ivannovazzi/moveet/commit/af78bb295a689874ef2e2c5d0027ed7546a3915a))
* **ui:** let the camera lean back ([#306](https://github.com/ivannovazzi/moveet/issues/306)) ([3ce3f16](https://github.com/ivannovazzi/moveet/commit/3ce3f163986aa298d99ec9cfb96a605b164a8d0c))
* **ui:** lift the map ground out of near-black (fleetsim-all-7gtf) ([#241](https://github.com/ivannovazzi/moveet/issues/241)) ([dca481c](https://github.com/ivannovazzi/moveet/commit/dca481c8d7e48679a0659cb1f651a2d21b03b681))
* **ui:** migrate the vehicle list to react-window 2 ([#288](https://github.com/ivannovazzi/moveet/issues/288)) ([3040605](https://github.com/ivannovazzi/moveet/commit/30406050f9ca161c2d9419e2c2d534166003c171))
* **ui:** one motion rule, and surfaces that animate away ([#309](https://github.com/ivannovazzi/moveet/issues/309)) ([9efd9d2](https://github.com/ivannovazzi/moveet/commit/9efd9d295e484517ac2481a32b9b824ae5d36e22))
* **ui:** per-segment traffic overlay and a clearer selected route ([#291](https://github.com/ivannovazzi/moveet/issues/291)) ([a51163d](https://github.com/ivannovazzi/moveet/commit/a51163d897ba54bb48242ff75f3ed10b35a68fe3))
* **ui:** state-adaptive dock, unified map-mode model, dynamic sections ([#240](https://github.com/ivannovazzi/moveet/issues/240)) ([b5a220f](https://github.com/ivannovazzi/moveet/commit/b5a220f88b708130f0d3f7a08ceb914679065b05))
* **ui:** the config panels become a docked console ([#309](https://github.com/ivannovazzi/moveet/issues/309)) ([9efd9d2](https://github.com/ivannovazzi/moveet/commit/9efd9d295e484517ac2481a32b9b824ae5d36e22))
* **ui:** the inspector becomes the console's Inspect view ([#309](https://github.com/ivannovazzi/moveet/issues/309)) ([9efd9d2](https://github.com/ivannovazzi/moveet/commit/9efd9d295e484517ac2481a32b9b824ae5d36e22))
* **ui:** the left edge becomes one column of keys ([#309](https://github.com/ivannovazzi/moveet/issues/309)) ([9efd9d2](https://github.com/ivannovazzi/moveet/commit/9efd9d295e484517ac2481a32b9b824ae5d36e22))
* **ui:** the session timeline becomes a log in Monitor ([#309](https://github.com/ivannovazzi/moveet/issues/309)) ([9efd9d2](https://github.com/ivannovazzi/moveet/commit/9efd9d295e484517ac2481a32b9b824ae5d36e22))
* **ui:** unified interaction modes, one Escape dispatcher, shared ModeBanner (fleetsim-all-biut) ([#238](https://github.com/ivannovazzi/moveet/issues/238)) ([d009599](https://github.com/ivannovazzi/moveet/commit/d009599b2d8c58cdcf344d9d92b702b65ce9fe41))
* wire jobs + device faults into the UI, and fix the job lifecycle they ride on ([#239](https://github.com/ivannovazzi/moveet/issues/239)) ([0c706ff](https://github.com/ivannovazzi/moveet/commit/0c706ff35b0a1318c38ed28b3ac5e424de84badf))


### Bug Fixes

* publish images again: drop the stale flatted override, skip node-gyp in Docker ([#308](https://github.com/ivannovazzi/moveet/issues/308)) ([baa8cc4](https://github.com/ivannovazzi/moveet/commit/baa8cc4e7679237dbb56f5cd8c5604fdfe1a3f08))
* dispatch on true positions, bucketed analytics fetch, landmarks env through zod ([#242](https://github.com/ivannovazzi/moveet/issues/242)) ([dda06a8](https://github.com/ivannovazzi/moveet/commit/dda06a862a72e1ba17bcb0c3cc284b1438176b9b))
* **simulator:** close the ephemeral-port race in supertest route tests ([#284](https://github.com/ivannovazzi/moveet/issues/284)) ([60de5cf](https://github.com/ivannovazzi/moveet/commit/60de5cf84b510424a2873fa9ca635884164c431b))
* **ui:** centre the map on the network, not on Nairobi ([#305](https://github.com/ivannovazzi/moveet/issues/305)) ([8752f3e](https://github.com/ivannovazzi/moveet/commit/8752f3e0def00f40fc1434782a1f35ac3ec531e2))
* **ui:** the empty Inspect view renders nothing at all ([#309](https://github.com/ivannovazzi/moveet/issues/309)) ([9efd9d2](https://github.com/ivannovazzi/moveet/commit/9efd9d295e484517ac2481a32b9b824ae5d36e22))

## [0.1.1](https://github.com/ivannovazzi/moveet/compare/v0.1.0...v0.1.1) (2026-09-15)


### Features

* add useTrailLength hook for managing breadcrumb trail capacity with localStorage ([b5a220f](https://github.com/ivannovazzi/moveet/commit/b5a220f88b708130f0d3f7a08ceb914679065b05))
* add VehicleTypeKey component with vehicle type filtering functionality ([b5a220f](https://github.com/ivannovazzi/moveet/commit/b5a220f88b708130f0d3f7a08ceb914679065b05))
* create VisibilityRail component to manage layer visibility and vehicle type filters ([b5a220f](https://github.com/ivannovazzi/moveet/commit/b5a220f88b708130f0d3f7a08ceb914679065b05))
* implement visibilityLayers module to define map visibility layers ([b5a220f](https://github.com/ivannovazzi/moveet/commit/b5a220f88b708130f0d3f7a08ceb914679065b05))
* landmark A* heuristic, session timeline, analytics bucketing ([#231](https://github.com/ivannovazzi/moveet/issues/231)) ([2c2520b](https://github.com/ivannovazzi/moveet/commit/2c2520b5aa327143fa34c7afe3c32ab2fff9a7f2))
* **simulator:** check API specs against the code in CI ([#283](https://github.com/ivannovazzi/moveet/issues/283)) ([58c96ed](https://github.com/ivannovazzi/moveet/commit/58c96ed27a4bc3364f5cdbd4d20a03216508399f))
* **simulator:** device-level fault injection ([#237](https://github.com/ivannovazzi/moveet/issues/237)) ([6e7b2f9](https://github.com/ivannovazzi/moveet/commit/6e7b2f980fada81fd2b562e373e797fbb001856e))
* **simulator:** record geofence crossings so replay keeps them ([#282](https://github.com/ivannovazzi/moveet/issues/282)) ([426eaee](https://github.com/ivannovazzi/moveet/commit/426eaeefb12fbdee4ef68edfd4d37693fe27e2b7))
* **simulator:** scenario-as-code with assertions, graded headlessly ([#251](https://github.com/ivannovazzi/moveet/issues/251)) ([aa3e0d7](https://github.com/ivannovazzi/moveet/commit/aa3e0d74f091f27e2eb95fe36c84055ad196f3dd))
* trip/job dispatch lifecycle model ([#235](https://github.com/ivannovazzi/moveet/issues/235)) ([0af0639](https://github.com/ivannovazzi/moveet/commit/0af0639c68254688e16c1a1f71c7bc4412192f78))
* **ui:** a shell grid, so chrome can no longer overlap ([#309](https://github.com/ivannovazzi/moveet/issues/309)) ([9efd9d2](https://github.com/ivannovazzi/moveet/commit/9efd9d295e484517ac2481a32b9b824ae5d36e22))
* **ui:** align the dock, search and map furniture into one shell ([#293](https://github.com/ivannovazzi/moveet/issues/293)) ([95c8669](https://github.com/ivannovazzi/moveet/commit/95c86693ac460ada38ba93c551e648964e1159b3))
* **ui:** coherent map layer rendering, labels, modes and legends ([#292](https://github.com/ivannovazzi/moveet/issues/292)) ([af78bb2](https://github.com/ivannovazzi/moveet/commit/af78bb295a689874ef2e2c5d0027ed7546a3915a))
* **ui:** let the camera lean back ([#306](https://github.com/ivannovazzi/moveet/issues/306)) ([3ce3f16](https://github.com/ivannovazzi/moveet/commit/3ce3f163986aa298d99ec9cfb96a605b164a8d0c))
* **ui:** lift the map ground out of near-black (fleetsim-all-7gtf) ([#241](https://github.com/ivannovazzi/moveet/issues/241)) ([dca481c](https://github.com/ivannovazzi/moveet/commit/dca481c8d7e48679a0659cb1f651a2d21b03b681))
* **ui:** migrate the vehicle list to react-window 2 ([#288](https://github.com/ivannovazzi/moveet/issues/288)) ([3040605](https://github.com/ivannovazzi/moveet/commit/30406050f9ca161c2d9419e2c2d534166003c171))
* **ui:** one motion rule, and surfaces that animate away ([#309](https://github.com/ivannovazzi/moveet/issues/309)) ([9efd9d2](https://github.com/ivannovazzi/moveet/commit/9efd9d295e484517ac2481a32b9b824ae5d36e22))
* **ui:** per-segment traffic overlay and a clearer selected route ([#291](https://github.com/ivannovazzi/moveet/issues/291)) ([a51163d](https://github.com/ivannovazzi/moveet/commit/a51163d897ba54bb48242ff75f3ed10b35a68fe3))
* **ui:** state-adaptive dock, unified map-mode model, dynamic sections ([#240](https://github.com/ivannovazzi/moveet/issues/240)) ([b5a220f](https://github.com/ivannovazzi/moveet/commit/b5a220f88b708130f0d3f7a08ceb914679065b05))
* **ui:** the config panels become a docked console ([#309](https://github.com/ivannovazzi/moveet/issues/309)) ([9efd9d2](https://github.com/ivannovazzi/moveet/commit/9efd9d295e484517ac2481a32b9b824ae5d36e22))
* **ui:** the inspector becomes the console's Inspect view ([#309](https://github.com/ivannovazzi/moveet/issues/309)) ([9efd9d2](https://github.com/ivannovazzi/moveet/commit/9efd9d295e484517ac2481a32b9b824ae5d36e22))
* **ui:** the left edge becomes one column of keys ([#309](https://github.com/ivannovazzi/moveet/issues/309)) ([9efd9d2](https://github.com/ivannovazzi/moveet/commit/9efd9d295e484517ac2481a32b9b824ae5d36e22))
* **ui:** the session timeline becomes a log in Monitor ([#309](https://github.com/ivannovazzi/moveet/issues/309)) ([9efd9d2](https://github.com/ivannovazzi/moveet/commit/9efd9d295e484517ac2481a32b9b824ae5d36e22))
* **ui:** unified interaction modes, one Escape dispatcher, shared ModeBanner (fleetsim-all-biut) ([#238](https://github.com/ivannovazzi/moveet/issues/238)) ([d009599](https://github.com/ivannovazzi/moveet/commit/d009599b2d8c58cdcf344d9d92b702b65ce9fe41))
* wire jobs + device faults into the UI, and fix the job lifecycle they ride on ([#239](https://github.com/ivannovazzi/moveet/issues/239)) ([0c706ff](https://github.com/ivannovazzi/moveet/commit/0c706ff35b0a1318c38ed28b3ac5e424de84badf))


### Bug Fixes

* dispatch on true positions, bucketed analytics fetch, landmarks env through zod ([#242](https://github.com/ivannovazzi/moveet/issues/242)) ([dda06a8](https://github.com/ivannovazzi/moveet/commit/dda06a862a72e1ba17bcb0c3cc284b1438176b9b))
* **simulator:** close the ephemeral-port race in supertest route tests ([#284](https://github.com/ivannovazzi/moveet/issues/284)) ([60de5cf](https://github.com/ivannovazzi/moveet/commit/60de5cf84b510424a2873fa9ca635884164c431b))
* **ui:** centre the map on the network, not on Nairobi ([#305](https://github.com/ivannovazzi/moveet/issues/305)) ([8752f3e](https://github.com/ivannovazzi/moveet/commit/8752f3e0def00f40fc1434782a1f35ac3ec531e2))
* **ui:** the empty Inspect view renders nothing at all ([#309](https://github.com/ivannovazzi/moveet/issues/309)) ([9efd9d2](https://github.com/ivannovazzi/moveet/commit/9efd9d295e484517ac2481a32b9b824ae5d36e22))

## [0.1.0](https://github.com/ivannovazzi/moveet/compare/v0.0.10...v0.1.0) (2026-07-25)


### ⚠ BREAKING CHANGES

* the adapter's per-sink circuit breaker is enabled by default. A sink that throws on five consecutive publishes is skipped until it recovers, instead of being retried on every publish. Partial failures never trip it. With the outbox disabled a skipped publish is still counted as a drop, so this makes existing at-most-once loss visible rather than introducing new loss.
* malformed adapter plugin configuration now refuses to start the service. Fail-soft on an unreachable backend is unchanged and deliberate; what was wrong is that a typo'd plugin type or a missing required field produced a silently skipped plugin, leaving a stack that booted looking healthy and emitted nothing. Unknown configuration keys remain warnings only, so an undocumented key cannot break a working deployment.

### Features

* command palette, analytics charts, density view, replay keyframes, sink outbox ([#230](https://github.com/ivannovazzi/moveet/issues/230)) ([cc029ed](https://github.com/ivannovazzi/moveet/commit/cc029edc73d6276b3584dd006fe7cf84ca5133c8))
* stale-bundle reload prompt, time-of-day heat zones, adapter config validation ([#227](https://github.com/ivannovazzi/moveet/issues/227)) ([86a8d64](https://github.com/ivannovazzi/moveet/commit/86a8d64e295ea539aeeeb721c77c87d432f68d5c))

## [0.0.10](https://github.com/ivannovazzi/moveet/compare/v0.0.9...v0.0.10) (2026-07-10)


### Features

* enforce cross-service contract, add observability, and decouple the broadcaster ([#179](https://github.com/ivannovazzi/moveet/issues/179)) ([fb49627](https://github.com/ivannovazzi/moveet/commit/fb49627ff1bd8d7306a89321f6ea2a55568cbccb))
* **heatzones:** draw and control heatzones manually ([#214](https://github.com/ivannovazzi/moveet/issues/214)) ([a4bdf2b](https://github.com/ivannovazzi/moveet/commit/a4bdf2b47bfe650b48407b8d18587bb882afdcf0))
* **ui:** improve POI visibility with prominent markers and name labels ([#209](https://github.com/ivannovazzi/moveet/issues/209)) ([03e0bd0](https://github.com/ivannovazzi/moveet/commit/03e0bd015ab8d8cdbe2c28043403a68ef41a2bee))
* **ui:** professional map interaction, overlay, and visual polish pass ([#196](https://github.com/ivannovazzi/moveet/issues/196)) ([923a276](https://github.com/ivannovazzi/moveet/commit/923a276a4b5d4e298450bb5399308f264b0bf795))
* **ui:** redesign controls into a bottom dock with one morphing panel ([#210](https://github.com/ivannovazzi/moveet/issues/210)) ([8c89aad](https://github.com/ivannovazzi/moveet/commit/8c89aad5c6a67cefad07a26a8438618ad9b2851c))
* **ui:** salvage [#197](https://github.com/ivannovazzi/moveet/issues/197) Phase-2 interaction quality onto the dock ([#211](https://github.com/ivannovazzi/moveet/issues/211)) ([b427f3a](https://github.com/ivannovazzi/moveet/commit/b427f3afd54759084788497c6ce252c1ce1fe338))
* **ui:** turn-by-turn directions in the vehicle inspector + map highlight ([#212](https://github.com/ivannovazzi/moveet/issues/212)) ([d9a0eaa](https://github.com/ivannovazzi/moveet/commit/d9a0eaad92e84b4c45643611402421890dae8b11))


### Bug Fixes

* **simulator:** adapter/routing health metrics, game loop interval fix ([#194](https://github.com/ivannovazzi/moveet/issues/194)) ([624c9d9](https://github.com/ivannovazzi/moveet/commit/624c9d9af28711b839911299437489c309e3c349))
* **ui:** per-vehicle direction memo, Set-based fleet lookup (c8m7, 8zj9) ([#192](https://github.com/ivannovazzi/moveet/issues/192)) ([156b92b](https://github.com/ivannovazzi/moveet/commit/156b92bbc5f0032b1633bfe63865c59fae4bcb56))
* **ui:** snap vehicles to position after idle/reposition instead of gliding (fleetsim-all-bx68) ([#177](https://github.com/ivannovazzi/moveet/issues/177)) ([52b3a81](https://github.com/ivannovazzi/moveet/commit/52b3a81d9d513acb73bdc28c95ec8928e934602d))
* **ui:** snappier map zoom controls + zoom-out limit ([#213](https://github.com/ivannovazzi/moveet/issues/213)) ([e9ac98c](https://github.com/ivannovazzi/moveet/commit/e9ac98c6bff619961aa625e0283c89a9b6621e2b))
* **ui:** vehicleStore trail leak + VehiclesLayer hot-path allocs ([#193](https://github.com/ivannovazzi/moveet/issues/193)) ([b73c2fc](https://github.com/ivannovazzi/moveet/commit/b73c2fcb5d90f2e02fcf8a49a4fe4fea7caa9dda))


### Performance Improvements

* virtualize vehicle list, centralize sim config, document ws scaling ([#195](https://github.com/ivannovazzi/moveet/issues/195)) ([c41603c](https://github.com/ivannovazzi/moveet/commit/c41603c163d6133c1e80e9cd59f86a07469aef47))

## [0.0.9](https://github.com/ivannovazzi/moveet/compare/v0.0.8...v0.0.9) (2026-06-23)


### Bug Fixes

* **ci:** build release images from workspace-aware root Dockerfile ([#174](https://github.com/ivannovazzi/moveet/issues/174)) ([543ead9](https://github.com/ivannovazzi/moveet/commit/543ead948ab5ed16535e94a83d453343a6b7ac0f))

## [0.0.8](https://github.com/ivannovazzi/moveet/compare/v0.0.7...v0.0.8) (2026-06-13)


### Features

* **adapter:** emit trajectory-engine telemetry from redpanda sink ([#141](https://github.com/ivannovazzi/moveet/issues/141)) ([136288e](https://github.com/ivannovazzi/moveet/commit/136288e5ac5d4f43245e14d5cb1b5e57251b2c08))
* emit real GPS device IDs from generated/recorded simulations ([#146](https://github.com/ivannovazzi/moveet/issues/146)) ([5d71fb3](https://github.com/ivannovazzi/moveet/commit/5d71fb30f01edc1400bee1b603ffb9bafd4d1479))
* telemetry realism engine (GPS noise, dropouts, cadence jitter) ([#142](https://github.com/ivannovazzi/moveet/issues/142)) ([cbcbdf1](https://github.com/ivannovazzi/moveet/commit/cbcbdf1f3cf5d55e9ff2ca83a6100c219fd2f7e3))
* UI-driven historical telemetry generation and replay through sinks ([#143](https://github.com/ivannovazzi/moveet/issues/143)) ([3b8ee4e](https://github.com/ivannovazzi/moveet/commit/3b8ee4eddc17eb7cb871dbbf99cc9e358b1da771))
* **ui:** inline waypoint editing on dispatch map ([#131](https://github.com/ivannovazzi/moveet/issues/131)) ([7ec844c](https://github.com/ivannovazzi/moveet/commit/7ec844c3154e64069ef8325b09321d6b9e8b9c2d))
* **ui:** migrate to Tailwind v4 + shadcn/ui with professional dark glass theme ([#156](https://github.com/ivannovazzi/moveet/issues/156)) ([4d1e0b8](https://github.com/ivannovazzi/moveet/commit/4d1e0b864e9be2fe2e553c6a1be2b71e97cfd5c4))


### Bug Fixes

* address all high and medium audit findings (51 items across simulator, adapter, ui, monorepo) ([#164](https://github.com/ivannovazzi/moveet/issues/164)) ([2df9862](https://github.com/ivannovazzi/moveet/commit/2df9862758e9f719d7ae66ef7421b87e9d93a236))
* critical + high audit findings across sim/ui/adapter ([#139](https://github.com/ivannovazzi/moveet/issues/139)) ([38f0ce1](https://github.com/ivannovazzi/moveet/commit/38f0ce1ab7441a6e76892309ce4f3bbc5fccdda0))
* **shared-types:** make AVRO schema redpanda-sink config, fix ESM load under plain node ([#165](https://github.com/ivannovazzi/moveet/issues/165)) ([b41926c](https://github.com/ivannovazzi/moveet/commit/b41926c486a99a4d985e16bb3a5f77c3361b7794))
* **ui:** route path rendering + geofence draw UX ([#130](https://github.com/ivannovazzi/moveet/issues/130)) ([d165266](https://github.com/ivannovazzi/moveet/commit/d16526604f5f27022ae5f8e567b25adf24b8107e))

## [0.0.7](https://github.com/ivannovazzi/moveet/compare/v0.0.6...v0.0.7) (2026-03-24)


### Features

* **network:** preserve POIs, traffic signals, turn restrictions & multilingual search ([#90](https://github.com/ivannovazzi/moveet/issues/90)) ([eed417b](https://github.com/ivannovazzi/moveet/commit/eed417b501afcf53a20ac8373716f94cda7ecfe4))
* Scenario Engine — scripted simulation events ([#84](https://github.com/ivannovazzi/moveet/issues/84)) ([2438e92](https://github.com/ivannovazzi/moveet/commit/2438e923a55a58a9d204d5bfa2f1103cecd72c7e))
* **simulator:** openapi spec with scalar API reference (fleetsim-all-xbc) ([#82](https://github.com/ivannovazzi/moveet/issues/82)) ([0c72834](https://github.com/ivannovazzi/moveet/commit/0c72834bc04249ea3dd921a9356ec18d57f10c4c))
* ui loading transitions, fetch retry, adapter CORS & vehicle type propagation ([#95](https://github.com/ivannovazzi/moveet/issues/95)) ([4331f4e](https://github.com/ivannovazzi/moveet/commit/4331f4eb20aeaa38838a14134b833666faaa2c34))
* ws subscribe filters & state persistence (fleetsim-all-p21o) ([#89](https://github.com/ivannovazzi/moveet/issues/89)) ([bab74d6](https://github.com/ivannovazzi/moveet/commit/bab74d6e7eee23acedbe750fb9f086c728e9ad4f))
* **ws:** centralize subscribe filter with vehicle type + debounce (fleetsim-all-hpo.4) ([#83](https://github.com/ivannovazzi/moveet/issues/83)) ([7dad83c](https://github.com/ivannovazzi/moveet/commit/7dad83c03ddab1109f88a289d93986748977b5f3))
* **ws:** subscribe filter — UI sends subscribe on fleet toggle (fleetsim-all-hpo.4) ([#79](https://github.com/ivannovazzi/moveet/issues/79)) ([15ca67f](https://github.com/ivannovazzi/moveet/commit/15ca67f7059177ebe2eecd4c9870376cfaad93f0))


### Bug Fixes

* codebase quality audit — 26 issues across all apps ([#94](https://github.com/ivannovazzi/moveet/issues/94)) ([4840958](https://github.com/ivannovazzi/moveet/commit/484095876d633e03b414e44b2fe3eccb505e90b7))
* geofence events, trail visibility, fleet assignment + event naming ([#87](https://github.com/ivannovazzi/moveet/issues/87)) ([ab2d37d](https://github.com/ivannovazzi/moveet/commit/ab2d37d461e0d9f3643c44fb9021b81189500744))
* **simulator:** use weighted vehicle type distribution in default mode ([#93](https://github.com/ivannovazzi/moveet/issues/93)) ([3c5f178](https://github.com/ivannovazzi/moveet/commit/3c5f17835bf64e6693df08fdbcad6a4487a48685))
* **ui:** add --legacy-peer-deps to Docker build ([#91](https://github.com/ivannovazzi/moveet/issues/91)) ([79213cc](https://github.com/ivannovazzi/moveet/commit/79213ccceae053a5a911a5bc4c4b6bcdb9ea6976))
* **ui:** comprehensive UI/UX audit — 16 issues across reliability, consistency, and accessibility ([#88](https://github.com/ivannovazzi/moveet/issues/88)) ([b298e69](https://github.com/ivannovazzi/moveet/commit/b298e691cc9f7a1a8a864db3441edceb72838227))
* **ui:** resolve geofence draw offset, add confirm button, move draw zone control to panel ([#78](https://github.com/ivannovazzi/moveet/issues/78)) ([74ae7c3](https://github.com/ivannovazzi/moveet/commit/74ae7c384d120225d4f9bfcf063519a993a97078))
* vehicle trails, adapter timeouts, and missing tests ([#96](https://github.com/ivannovazzi/moveet/issues/96)) ([fa5449f](https://github.com/ivannovazzi/moveet/commit/fa5449f192a9b46bb15495f43311f7dfdf32d26d))


### Performance Improvements

* **network:** Deck.gl, improved network ([#92](https://github.com/ivannovazzi/moveet/issues/92)) ([d2b31e3](https://github.com/ivannovazzi/moveet/commit/d2b31e370fc945d9df9fd16b9f2ee35ad0964cd0))
* optimize pathfinding hot paths in simulator ([#109](https://github.com/ivannovazzi/moveet/issues/109)) ([10e2b10](https://github.com/ivannovazzi/moveet/commit/10e2b10839785164d01f4a99524b7ca34ac0458c))

## [0.0.6](https://github.com/ivannovazzi/moveet/compare/v0.0.5...v0.0.6) (2026-03-19)


### Bug Fixes

* **docker:** mount network GeoJSON at runtime ([#75](https://github.com/ivannovazzi/moveet/issues/75)) ([67faeeb](https://github.com/ivannovazzi/moveet/commit/67faeeb422965f2fd84bbd6119a3c036c32ced56))

## [0.0.5](https://github.com/ivannovazzi/moveet/compare/v0.0.4...v0.0.5) (2026-03-19)


### Features

* add lint-staged to pre-commit hook for auto-formatting and linting ([#72](https://github.com/ivannovazzi/moveet/issues/72)) ([a368bf7](https://github.com/ivannovazzi/moveet/commit/a368bf7c1792d095bde38d000476be60c3efa70c))
* apps/network — OSM road network CLI pipeline ([#64](https://github.com/ivannovazzi/moveet/issues/64)) ([54f62bd](https://github.com/ivannovazzi/moveet/commit/54f62bd9118292f2dd3f58e1e6b59a6ae463c948))
* geofencing system with zone drawing and alerts (fleetsim-all-8xl) ([#63](https://github.com/ivannovazzi/moveet/issues/63)) ([800fbe3](https://github.com/ivannovazzi/moveet/commit/800fbe3b992d41488263cf8ee2ebd9eafc09d38e))
* **network:** prune disconnected components, fix city-agnostic spawning ([#73](https://github.com/ivannovazzi/moveet/issues/73)) ([0b1844d](https://github.com/ivannovazzi/moveet/commit/0b1844de09c2d0e1078dd1efdc17bd69535df7b3))
* phase 1 stability & quality improvements ([#57](https://github.com/ivannovazzi/moveet/issues/57)) ([a4ae737](https://github.com/ivannovazzi/moveet/commit/a4ae73703a27e8f0f0357e87448c73d7c807fcb8))
* **sim:** simulation realism — BPR congestion, smoothness, traffic signals, incident cache ([#69](https://github.com/ivannovazzi/moveet/issues/69)) ([7b35cad](https://github.com/ivannovazzi/moveet/commit/7b35cadfa397ade48efc5acdfe494ed1d4dbcfb9))
* time-of-day traffic patterns (fleetsim-all-pv8) ([#16](https://github.com/ivannovazzi/moveet/issues/16)) ([6073126](https://github.com/ivannovazzi/moveet/commit/60731269c64489711f589a2c1250c771dd720f2e))
* **ui:** migrate interactive components to react-aria-components ([#62](https://github.com/ivannovazzi/moveet/issues/62)) ([0aa0d07](https://github.com/ivannovazzi/moveet/commit/0aa0d0740140d8a8af985fc9a945d547aa80b7ba))
* vehicle breadcrumb trails on map ([#61](https://github.com/ivannovazzi/moveet/issues/61)) ([479046b](https://github.com/ivannovazzi/moveet/commit/479046b803b7b1c7c671de015508351025be12b5))
* vehicle types with differentiated behavior ([#18](https://github.com/ivannovazzi/moveet/issues/18)) ([6c5e6b0](https://github.com/ivannovazzi/moveet/commit/6c5e6b0699c8e75dea672eff82a542636b4847a5))
* **ws:** WebSocket subscribe filters for targeted vehicle updates ([#71](https://github.com/ivannovazzi/moveet/issues/71)) ([33887ca](https://github.com/ivannovazzi/moveet/commit/33887ca84769eaeb6651b9d80523d951b1d71f01))


### Bug Fixes

* **network:** call runCLI() so CLI actually starts ([#65](https://github.com/ivannovazzi/moveet/issues/65)) ([373209c](https://github.com/ivannovazzi/moveet/commit/373209ce1e3f677dc688936522c5e640ca2f4674))
* **network:** make the network download pipeline fully working ([#70](https://github.com/ivannovazzi/moveet/issues/70)) ([062743b](https://github.com/ivannovazzi/moveet/commit/062743ba5f47f50cb88df2050e7f2ebe92afaa9d))
* **network:** road topology bugs — epsilon dedup, oneway=-1, roundabouts, road classes ([#67](https://github.com/ivannovazzi/moveet/issues/67)) ([d1c1e58](https://github.com/ivannovazzi/moveet/commit/d1c1e5877045e8d46cfee192f11c9236a80b3736))
* **routing:** P1 routing quality — turn restrictions, heuristic, access filter, roundabouts ([#68](https://github.com/ivannovazzi/moveet/issues/68)) ([3461860](https://github.com/ivannovazzi/moveet/commit/346186029e7f654d7f2ddef5255af624cdfb0cac))
* **ui:** resolve geofence draw offset, add confirm button, move draw zone control to panel ([#74](https://github.com/ivannovazzi/moveet/issues/74)) ([48c6ccd](https://github.com/ivannovazzi/moveet/commit/48c6ccdcf91d78799ef51628b1bc0af4ecb72380))

## [0.0.4](https://github.com/ivannovazzi/moveet/compare/v0.0.3...v0.0.4) (2026-03-16)


### Features

* add fleet grouping with color-coded map display ([1afdc75](https://github.com/ivannovazzi/moveet/commit/1afdc75b39ab726d7fcfb9ee5a979ed7e80715c5))
* add FleetManager with REST + WebSocket fleet events ([ad9ee0f](https://github.com/ivannovazzi/moveet/commit/ad9ee0f4e972a10d7a7e1353a0d8a19ee7892aa1))
* dispatch ux redesign ([#8](https://github.com/ivannovazzi/moveet/issues/8)) ([c270710](https://github.com/ivannovazzi/moveet/commit/c270710f8690b672bf93e0f0972509bad9e8adbb))
* incidents/road events with dynamic A* rerouting ([#9](https://github.com/ivannovazzi/moveet/issues/9)) ([2404524](https://github.com/ivannovazzi/moveet/commit/2404524d7654bc0a58c1b627b1f308beee06b465))
* multi-stop waypoint routing with chained A* pathfinding ([#7](https://github.com/ivannovazzi/moveet/issues/7)) ([0f10659](https://github.com/ivannovazzi/moveet/commit/0f10659ee31ac8adc700b7665a61b5aecd071967))
* recording & replay for simulation sessions ([#10](https://github.com/ivannovazzi/moveet/issues/10)) ([667e9c0](https://github.com/ivannovazzi/moveet/commit/667e9c0899c7631935cd21a84805d79ea095a8fc))
* replay bottom bar, incident markers, and incident creation ([#12](https://github.com/ivannovazzi/moveet/issues/12)) ([096b94b](https://github.com/ivannovazzi/moveet/commit/096b94bccb09b81b42ac77bfd4a2b4353767cfae))
* **ui:** icon rail with multi-panel sidebar ([#13](https://github.com/ivannovazzi/moveet/issues/13)) ([2e28ea9](https://github.com/ivannovazzi/moveet/commit/2e28ea9e22dc9aaf4fc65d9c952c29f9973ea005))
* **ui:** incidents panel and recording/replay controls ([#11](https://github.com/ivannovazzi/moveet/issues/11)) ([b7106e0](https://github.com/ivannovazzi/moveet/commit/b7106e0d93e041f82e68b8231169aa3f6dd877de))
* vehicle dispatch with batch UI and perf optimizations ([#6](https://github.com/ivannovazzi/moveet/issues/6)) ([040fd61](https://github.com/ivannovazzi/moveet/commit/040fd617c6e2c864f2f6a5d999918bf2872e4b85))


### Bug Fixes

* FleetManager API calls and vehicle spawning ([#4](https://github.com/ivannovazzi/moveet/issues/4)) ([4f2ff89](https://github.com/ivannovazzi/moveet/commit/4f2ff8909034938b23a8b1b4da17c1b9ce604a77))
* guard against missing vehicle name during replay ([d214cff](https://github.com/ivannovazzi/moveet/commit/d214cff9ca9f08f68fe5da638d4fc7bcd3179c52))
* perf/scale to thousant vehicles ([#5](https://github.com/ivannovazzi/moveet/issues/5)) ([8162173](https://github.com/ivannovazzi/moveet/commit/816217378cfcb095091b9e92ea74f50a7708d5aa))
* unwrap replay vehicle events for correct WS broadcast format ([bd7ec9c](https://github.com/ivannovazzi/moveet/commit/bd7ec9c9f188401dbe025b9a61f0de46954cc67c))
* update FleetManager tests to match implementation API ([ce0da76](https://github.com/ivannovazzi/moveet/commit/ce0da76a34e0e2b730b91054ab53d40d0aac3e5c))

## [0.0.3](https://github.com/ivannovazzi/moveet/compare/v0.0.2...v0.0.3) (2026-03-10)


### Bug Fixes

* build multi-platform Docker images (amd64 + arm64) ([1011b76](https://github.com/ivannovazzi/moveet/commit/1011b769caef7ffa1f9453a83b9eb5c1723e3735))
* consolidate release and docker publish into single workflow ([0e9ac9b](https://github.com/ivannovazzi/moveet/commit/0e9ac9b220efba60570401479cbf529664753c7c))
* inline tsconfig base into each app for standalone Docker builds ([4611d67](https://github.com/ivannovazzi/moveet/commit/4611d67b38c3e72178d5fad066a8e1eca509e79d))
* use npm install in Dockerfiles for monorepo compatibility ([7582b7f](https://github.com/ivannovazzi/moveet/commit/7582b7f222ef3c5ceb093cc91d93ccb77edec2c6))

## [0.0.2](https://github.com/ivannovazzi/moveet/compare/moveet-v0.0.1...moveet-v0.0.2) (2026-03-10)


### Bug Fixes

* build multi-platform Docker images (amd64 + arm64) ([1011b76](https://github.com/ivannovazzi/moveet/commit/1011b769caef7ffa1f9453a83b9eb5c1723e3735))
* inline tsconfig base into each app for standalone Docker builds ([4611d67](https://github.com/ivannovazzi/moveet/commit/4611d67b38c3e72178d5fad066a8e1eca509e79d))
* use npm install in Dockerfiles for monorepo compatibility ([7582b7f](https://github.com/ivannovazzi/moveet/commit/7582b7f222ef3c5ceb093cc91d93ccb77edec2c6))

## 3.0.0 (2026-03-10)

### Breaking Changes

* Renamed project from FleetSim to **Moveet**
* Package scopes changed from `@fleetsim/*` to `@moveet/*`

### Features

* Redesigned control panel — narrow top bar, vehicle sidebar, simplified options
* Vehicle reset functionality and enhanced WebSocket communication
* Road network intelligence — edge metadata from GeoJSON (road type, speed limits, one-way, lanes)

### Chores

* Restructured as Turborepo monorepo under `apps/` directory
* Added GitHub Actions CI pipeline (lint, test, build)
* Added SECURITY.md and CODE_OF_CONDUCT.md
* Cleaned up adapter README — removed internal references, fixed placeholder URLs

## 2.0.0 (2025-03-08)

### Features

* Consolidated fleetsim, fleetsim-adapter, and fleetsim-ui into a Turborepo monorepo
* Shared TypeScript configuration via tsconfig.base.json
* Unified development commands via Turborepo (dev, build, lint, test)
