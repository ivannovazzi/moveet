# Changelog

## [0.3.1](https://github.com/ivannovazzi/moveet/compare/v0.3.0...v0.3.1) (2026-12-28)


### Features

* **adapter:** add Redis Streams, RabbitMQ, NATS and PostgreSQL sinks ([#427](https://github.com/ivannovazzi/moveet/issues/427)) ([091c8db](https://github.com/ivannovazzi/moveet/commit/091c8db17a5155866fc0ce15b4745b1071928d2a))
* give roads their real height and vehicles an altitude ([#428](https://github.com/ivannovazzi/moveet/issues/428)) ([c5ddcc9](https://github.com/ivannovazzi/moveet/commit/c5ddcc98edf4b3ada3cc62f8e74edc74e291cb46))
* live traffic lights on the map, in 3D and as timer markers ([#424](https://github.com/ivannovazzi/moveet/issues/424)) ([4e26cc4](https://github.com/ivannovazzi/moveet/commit/4e26cc488ce3ecb35b31f445ac37cc7a1ef3b7e9))
* **simulator:** search routes with a contraction hierarchy ([#432](https://github.com/ivannovazzi/moveet/issues/432)) ([a919f75](https://github.com/ivannovazzi/moveet/commit/a919f75aad342c5a0e9c77a179b30e1a4bbb52be))
* **ui:** draw the density hexagons in our own shaders ([#437](https://github.com/ivannovazzi/moveet/issues/437)) ([1447f2a](https://github.com/ivannovazzi/moveet/commit/1447f2ac3e3e59e3e5a8650072094c1c10826066))
* **ui:** show where traffic builds up in the heatmap ([#436](https://github.com/ivannovazzi/moveet/issues/436)) ([470df09](https://github.com/ivannovazzi/moveet/commit/470df09b6e73ff5d7a288462e75f9136203f4f39))
* **ui:** soften the dashboard with a new palette, rounder shapes and a dot grid ([#423](https://github.com/ivannovazzi/moveet/issues/423)) ([c0220fd](https://github.com/ivannovazzi/moveet/commit/c0220fdab03f53ff725439e5003ca49548439d93))


### Bug Fixes

* **adapter:** keep the vehicle type through realism and replay ([#434](https://github.com/ivannovazzi/moveet/issues/434)) ([e705cb6](https://github.com/ivannovazzi/moveet/commit/e705cb6195fee2d8ca903dc72ad68135cac19b51))
* **ui:** let the heatmap follow jammed main roads ([#438](https://github.com/ivannovazzi/moveet/issues/438)) ([0e12613](https://github.com/ivannovazzi/moveet/commit/0e12613e61e8975d58d6969a2433eb981fd04406))
* **ui:** write street names along their roads and keep them in place ([#426](https://github.com/ivannovazzi/moveet/issues/426)) ([f77adf2](https://github.com/ivannovazzi/moveet/commit/f77adf2cf0e6966d38f28182e98de836a95267f8))


### Performance Improvements

* **simulator:** keep lanes as linked queues and incidents on the road ([#442](https://github.com/ivannovazzi/moveet/issues/442)) ([194e520](https://github.com/ivannovazzi/moveet/commit/194e52051f9b5c4a0b69935cd58b9e43aa0b4067))
* **simulator:** keep the prices of a route only where the vehicle is ([#443](https://github.com/ivannovazzi/moveet/issues/443)) ([ed674ec](https://github.com/ivannovazzi/moveet/commit/ed674ec19a7d66b0edd0b0eac0c86da0821dd7ee))
* **simulator:** let the list of visited roads grow as needed ([#441](https://github.com/ivannovazzi/moveet/issues/441)) ([db629f5](https://github.com/ivannovazzi/moveet/commit/db629f5c1a7e7e80070e4a19fa6c73956676dc5a))
* **simulator:** load a map once and share it with the pathfinding workers ([#433](https://github.com/ivannovazzi/moveet/issues/433)) ([7e5c9fe](https://github.com/ivannovazzi/moveet/commit/7e5c9fe23269f2c300b51f4370270c9c2a35e621))
* **simulator:** plan routes with 8 landmarks and make the worker count a setting ([#429](https://github.com/ivannovazzi/moveet/issues/429)) ([8ebad69](https://github.com/ivannovazzi/moveet/commit/8ebad692440463459b1150e52de1c9100b440ca3))
* **simulator:** price routes and find the place on them faster ([#439](https://github.com/ivannovazzi/moveet/issues/439)) ([197f383](https://github.com/ivannovazzi/moveet/commit/197f38378514eac6a58722cd2150f35d723a5f2b))
* **simulator:** work out lane positions with less work and garbage ([#440](https://github.com/ivannovazzi/moveet/issues/440)) ([a3d1e98](https://github.com/ivannovazzi/moveet/commit/a3d1e98420714263300d09c24ca030f2b1a1126c))

## [0.3.0](https://github.com/ivannovazzi/moveet/compare/v0.2.1...v0.3.0) (2026-12-25)


### ⚠ BREAKING CHANGES

* **simulator:** GET /directions returns every route with empty edges unless the request has edges=true.

### Features

* **adapter:** add an mqtt sink and fix sink recovery ([#363](https://github.com/ivannovazzi/moveet/issues/363)) ([6ea5880](https://github.com/ivannovazzi/moveet/commit/6ea588031fba54abc8b59742c2a8e86cb2dc99d9))
* **adapter:** filter roster items on the rest source ([#344](https://github.com/ivannovazzi/moveet/issues/344)) ([9d4bc74](https://github.com/ivannovazzi/moveet/commit/9d4bc7456d0087d9b8ba24c7a71ef7b15eeddef4))
* add a scenario test lab to the ui ([#365](https://github.com/ivannovazzi/moveet/issues/365)) ([9876661](https://github.com/ivannovazzi/moveet/commit/9876661635a314035028fd26c15f35249b705c3f))
* add an agent skill for the moveet command line ([#373](https://github.com/ivannovazzi/moveet/issues/373)) ([21b2fd2](https://github.com/ivannovazzi/moveet/commit/21b2fd26540a07e43ff80f76053ac8fd803d0694))
* add water and parks to existing maps, accept documented Geofabrik paths ([#399](https://github.com/ivannovazzi/moveet/issues/399)) ([9042b4a](https://github.com/ivannovazzi/moveet/commit/9042b4a94fdfa5570f69ea0712032b053f7de7a0))
* clearer operations panels and realistic job etas ([#381](https://github.com/ivannovazzi/moveet/issues/381)) ([7345ff8](https://github.com/ivannovazzi/moveet/commit/7345ff8bf60617b43eaa8e9987b317f9d2d84fab))
* draw and stream 10,000 vehicles ([#372](https://github.com/ivannovazzi/moveet/issues/372)) ([8b9b1c4](https://github.com/ivannovazzi/moveet/commit/8b9b1c4bcf4963393630e4abf79be4fa671be9c6))
* draw vehicles in their lanes, on the side their country drives on ([#400](https://github.com/ivannovazzi/moveet/issues/400)) ([eb666a9](https://github.com/ivannovazzi/moveet/commit/eb666a903dff0f6e11cfde86ef2b58759f73295e))
* draw water, parks and land use under the roads ([#397](https://github.com/ivannovazzi/moveet/issues/397)) ([ad176b2](https://github.com/ivannovazzi/moveet/commit/ad176b2b6ad6e649c75854478adad3f5cf1e63e2))
* run scenarios in any ci with a cli, action and image ([#362](https://github.com/ivannovazzi/moveet/issues/362)) ([11ce11a](https://github.com/ivannovazzi/moveet/commit/11ce11a51cac2f6ee485053b3ff20021eed3a4a0))
* say when no route can be planned ([#396](https://github.com/ivannovazzi/moveet/issues/396)) ([c56cf89](https://github.com/ivannovazzi/moveet/commit/c56cf8930bb90ffa019ba323bf2d3a631c8fa987))
* say why a vehicle stands still ([#409](https://github.com/ivannovazzi/moveet/issues/409)) ([7374bdd](https://github.com/ivannovazzi/moveet/commit/7374bddeeb6121f9f07d10b5ac5156b42ec92309))
* secure defaults for the simulator and adapter, and a green audit ([#364](https://github.com/ivannovazzi/moveet/issues/364)) ([798bc18](https://github.com/ivannovazzi/moveet/commit/798bc180d1c6ffe2537684f6702c69a4031f6a2c))
* show the traffic of the road, not of single vehicles ([#388](https://github.com/ivannovazzi/moveet/issues/388)) ([fa954b4](https://github.com/ivannovazzi/moveet/commit/fa954b49e45e63cd65764e5d92b21286fefa9278))
* **simulator:** add a realistic traffic model ([#374](https://github.com/ivannovazzi/moveet/issues/374)) ([cd4e316](https://github.com/ivannovazzi/moveet/commit/cd4e3169b59873a785d620f5c162d6f19d760bc9))
* **simulator:** blood pathfinding kernel in webassembly ([#367](https://github.com/ivannovazzi/moveet/issues/367)) ([fc82548](https://github.com/ivannovazzi/moveet/commit/fc8254825ec0bfad9b2ba3f3042c6aca192eb18e))
* **simulator:** bring your own dispatcher ([#370](https://github.com/ivannovazzi/moveet/issues/370)) ([a81fe4f](https://github.com/ivannovazzi/moveet/commit/a81fe4f47bc6d9aed2c8bf75f890c57cd3510494))
* **simulator:** composable conditions, start points and parking ([#360](https://github.com/ivannovazzi/moveet/issues/360)) ([841fbe5](https://github.com/ivannovazzi/moveet/commit/841fbe53164b2231af2fab94bc892fe33628eeeb))
* **simulator:** leave the edges out of GET /directions by default ([#411](https://github.com/ivannovazzi/moveet/issues/411)) ([fe3c931](https://github.com/ivannovazzi/moveet/commit/fe3c931c7e020bf055e85731b6217038e400b084))
* **simulator:** make the delivery day demanding in realistic traffic ([#375](https://github.com/ivannovazzi/moveet/issues/375)) ([b8e8bc1](https://github.com/ivannovazzi/moveet/commit/b8e8bc1748233859fbb8a6a390fde130a55cda19))
* start, repeat and compare scenario runs from the console ([#378](https://github.com/ivannovazzi/moveet/issues/378)) ([3446ae4](https://github.com/ivannovazzi/moveet/commit/3446ae49493b92543e6014924bff852ba110b7bf))
* **ui:** conditions, start points and relocation controls ([#361](https://github.com/ivannovazzi/moveet/issues/361)) ([fb3f553](https://github.com/ivannovazzi/moveet/commit/fb3f553de097e9176e96ccd2ad5f580a9d3e6d3a))
* **ui:** give the map its room back on a phone ([#391](https://github.com/ivannovazzi/moveet/issues/391)) ([3403c99](https://github.com/ivannovazzi/moveet/commit/3403c9900aeb971123f31d25389cb55246e7670f))
* **ui:** give the map proper light, vehicles, buildings and roads ([#393](https://github.com/ivannovazzi/moveet/issues/393)) ([eddf3fb](https://github.com/ivannovazzi/moveet/commit/eddf3fb60dc9de2b2a0e7b0106b29e88a080cb1c))
* **ui:** make the shell reflow, recover and work from the keyboard ([#382](https://github.com/ivannovazzi/moveet/issues/382)) ([09ddfa0](https://github.com/ivannovazzi/moveet/commit/09ddfa0e8141e9f32e26a48489f27e4c5ed58e0d))
* **ui:** one type scale, one row, one toolbar across the interface ([#387](https://github.com/ivannovazzi/moveet/issues/387)) ([074819c](https://github.com/ivannovazzi/moveet/commit/074819cd27cae4dcfe850c5091f1a125b9b25ce6))
* **ui:** pick dispatch vehicles on the map, follow a vehicle, show simulated times ([#406](https://github.com/ivannovazzi/moveet/issues/406)) ([af7c70e](https://github.com/ivannovazzi/moveet/commit/af7c70e21cdb025f696409be325dfb8e07323b20))
* **ui:** redraw roads, vehicles, signals and legends on the map ([#380](https://github.com/ivannovazzi/moveet/issues/380)) ([701e31a](https://github.com/ivannovazzi/moveet/commit/701e31a1af07fa6c84aca2752821e7e4532a0feb))


### Bug Fixes

* benchmark exit codes, vehicle types, network prepare and readme commands ([#376](https://github.com/ivannovazzi/moveet/issues/376)) ([35f1f94](https://github.com/ivannovazzi/moveet/commit/35f1f94bae6545b53ba517dd90164b0f300412b4))
* close the road that was clicked, and show the routes of a dispatch ([#392](https://github.com/ivannovazzi/moveet/issues/392)) ([17ef6d7](https://github.com/ivannovazzi/moveet/commit/17ef6d71af1348e214aa688a2829dfb4d6f0164c))
* keep every vehicle moving, on the map and in the list ([#389](https://github.com/ivannovazzi/moveet/issues/389)) ([44db1c3](https://github.com/ivannovazzi/moveet/commit/44db1c384e90cf92df9a44b35a10b5e9d2cef9ad))
* keep vehicle names through a replay and old zones off a new map ([#384](https://github.com/ivannovazzi/moveet/issues/384)) ([756cde9](https://github.com/ivannovazzi/moveet/commit/756cde92d7e1cd58e9589a22726b89bdff6e6809))
* measure route efficiency in time ([#412](https://github.com/ivannovazzi/moveet/issues/412)) ([b05251a](https://github.com/ivannovazzi/moveet/commit/b05251a0615e6c79c042df43b0049f0cdfa939c6))
* placement clicks in heat zones, map switch leftovers, offline vehicles and stuck hover ([#395](https://github.com/ivannovazzi/moveet/issues/395)) ([7bd28c4](https://github.com/ivannovazzi/moveet/commit/7bd28c430b94915d6cc5f2828e647edeeb694766))
* say when the simulator restarted and resume the run after a replay ([#386](https://github.com/ivannovazzi/moveet/issues/386)) ([c5a0a8e](https://github.com/ivannovazzi/moveet/commit/c5a0a8e24b9e0cbf0ccdb8d16559964f0155b30f))
* show signal queues and closures in the traffic colours ([#403](https://github.com/ivannovazzi/moveet/issues/403)) ([e38e37b](https://github.com/ivannovazzi/moveet/commit/e38e37b09d146e67dcb3ff20ce287148ee3f01b6))
* **simulator:** do not move a vehicle that turned round in a dead end ([#404](https://github.com/ivannovazzi/moveet/issues/404)) ([c91a900](https://github.com/ivannovazzi/moveet/commit/c91a900a540893c778d8ea2205697376100611d5))
* **simulator:** draw vehicles in a queue beside and behind each other ([#417](https://github.com/ivannovazzi/moveet/issues/417)) ([18cf5c5](https://github.com/ivannovazzi/moveet/commit/18cf5c5701c0933f6dcd7f9b7e1973ffc9845651))
* **simulator:** give vehicles at the kerb a place of their own ([#402](https://github.com/ivannovazzi/moveet/issues/402)) ([29123f6](https://github.com/ivannovazzi/moveet/commit/29123f6a650ba3a7b672a64228c60530c98793c9))
* **simulator:** keep the fleet on roads it can leave ([#368](https://github.com/ivannovazzi/moveet/issues/368)) ([1f1a7f7](https://github.com/ivannovazzi/moveet/commit/1f1a7f75ae15037141674a7af25bbf78d965db0c))
* **simulator:** keep vehicles on a route at high clock speeds ([#408](https://github.com/ivannovazzi/moveet/issues/408)) ([951df06](https://github.com/ivannovazzi/moveet/commit/951df06ab42b637858d95be396a8a5d259cc1bd5))
* **simulator:** make vehicles wait at a closed one-way road ([#415](https://github.com/ivannovazzi/moveet/issues/415)) ([79d03b6](https://github.com/ivannovazzi/moveet/commit/79d03b6954170ec062536db32ea9f5d50ad6c127))
* **simulator:** record and replay very large fleets ([#401](https://github.com/ivannovazzi/moveet/issues/401)) ([974ebc7](https://github.com/ivannovazzi/moveet/commit/974ebc752ae0f2d1895c351802241597304c7671))
* **simulator:** run live and headless on one simulated-time core ([#366](https://github.com/ivannovazzi/moveet/issues/366)) ([29fa505](https://github.com/ivannovazzi/moveet/commit/29fa5057324b999eabcb38e86ef9294fa7a3b8ad))
* **simulator:** share the wire form of a road between all routes over it ([#398](https://github.com/ivannovazzi/moveet/issues/398)) ([93859de](https://github.com/ivannovazzi/moveet/commit/93859de5851362189128c57619d114079e085fef))
* true figures at every speed for geofences, analytics, clock and health ([#394](https://github.com/ivannovazzi/moveet/issues/394)) ([3bb29cf](https://github.com/ivannovazzi/moveet/commit/3bb29cf8b3dc02e7d7595db958f2ff2c22ce7bf9))
* **ui:** correct vehicle statuses and keep the keyboard focus ([#385](https://github.com/ivannovazzi/moveet/issues/385)) ([9bd2e53](https://github.com/ivannovazzi/moveet/commit/9bd2e539c0487f90a87bd53cd07a575733239b79))
* **ui:** draw heat zones and move corners with a finger ([#414](https://github.com/ivannovazzi/moveet/issues/414)) ([2dcc7eb](https://github.com/ivannovazzi/moveet/commit/2dcc7eb05e163029798ba20a10962181be20198e))
* **ui:** keep a followed vehicle in sight and its route attached to it ([#418](https://github.com/ivannovazzi/moveet/issues/418)) ([38ed8a7](https://github.com/ivannovazzi/moveet/commit/38ed8a7f0ec9b9c9cd2bd2a797b47c2bc27747a0))
* **ui:** keep the tooltip, geofences and heat zone hints true to the map ([#413](https://github.com/ivannovazzi/moveet/issues/413)) ([7641927](https://github.com/ivannovazzi/moveet/commit/76419277a4f353c527528a70256fdd270d489b28))
* **ui:** keep trails behind their vehicle and vehicles steady at high clock speeds ([#390](https://github.com/ivannovazzi/moveet/issues/390)) ([d068f64](https://github.com/ivannovazzi/moveet/commit/d068f64c5ee192062bed9880a4769c82a9d352d9))
* **ui:** keep vehicles out of the traffic colours and name them ([#405](https://github.com/ivannovazzi/moveet/issues/405)) ([070922c](https://github.com/ivannovazzi/moveet/commit/070922c20e364947ffc453e9b4cf487af91f00ae))
* **ui:** let planned dispatch stops follow the pointer ([#416](https://github.com/ivannovazzi/moveet/issues/416)) ([6fe6e3a](https://github.com/ivannovazzi/moveet/commit/6fe6e3a40e174f6d4ac5ad91657724880b41b2a6))
* **ui:** make green and water visible, and fit the map keys on small screens ([#410](https://github.com/ivannovazzi/moveet/issues/410)) ([a337f50](https://github.com/ivannovazzi/moveet/commit/a337f5062a5a4821d3a655cd6eba4acc7bd6c677))
* **ui:** map camera, right-click menu, sending and selection ([#377](https://github.com/ivannovazzi/moveet/issues/377)) ([19799f1](https://github.com/ivannovazzi/moveet/commit/19799f10312c47178656b8fb312e2aa412104109))
* **ui:** replay status, live distance in directions, fleet tab after dispatch ([#407](https://github.com/ivannovazzi/moveet/issues/407)) ([64ae68f](https://github.com/ivannovazzi/moveet/commit/64ae68fd4578f2e121157a319c4672935aaee85e))


### Performance Improvements

* **ui:** load less, render less, and recover after a simulator restart ([#379](https://github.com/ivannovazzi/moveet/issues/379)) ([29b8929](https://github.com/ivannovazzi/moveet/commit/29b892997a4406e0c0fbb64121ae2e43554a1a8d))
* **ui:** show the app before the map and the panels have loaded ([#383](https://github.com/ivannovazzi/moveet/issues/383)) ([00c5da3](https://github.com/ivannovazzi/moveet/commit/00c5da3afdf362b4dd4fc515f38789f3eaa05ebb))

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
