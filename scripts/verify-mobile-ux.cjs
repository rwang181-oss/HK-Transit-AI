#!/usr/bin/env node
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const failures = [];
const expect = (condition, message) => { if (!condition) failures.push(message); };

const home = read('app/(tabs)/index.tsx');
const result = read('app/journey/result.tsx');
const map = read('src/components/TransitMap.tsx');
const streetTiles = read('src/components/webMap.ts');
const html = read('app/+html.tsx');
const layout = read('app/_layout.tsx');
const providerIndex = read('src/journey/providers/index.ts');
const kmbApi = read('src/services/kmbAPI.ts');
const versionMonitor = read('src/utils/versionMonitor.ts');
const mapPickerPath = path.join(root, 'app/journey/map-picker.tsx');

expect(!home.includes('setTimeout(() => void loadData()'), 'home typing must not schedule loadData or build the transit graph');
expect(!home.includes('<TransitMap'), 'home must not embed the interactive map');
expect(!home.includes('showMap'), 'home must not keep the old inline-map toggle state');
expect(!home.includes("t('home.cityLabel')"), 'home must not render the redundant cityLabel / 為香港而設 copy');
expect(!home.includes('routeDataReady'), 'home must not render route-data-ready status copy');
expect(home.includes('map-picker'), 'home must navigate to the dedicated map picker');
expect(home.includes('styles.fixedAction'), 'home must keep the primary journey action outside the scroll area');
expect(home.indexOf('styles.fixedAction') > home.lastIndexOf('</ScrollView>'), 'fixed journey action must appear after the ScrollView');
expect(!home.includes('heroSubtitle'), 'home must not render the verbose marketing subtitle');
expect(!home.includes('promiseRow'), 'home must not render the three promotional promise cards');
expect(providerIndex.includes('Promise.allSettled'), 'static provider imports must degrade independently');
expect(kmbApi.includes('resolveKmbTopology'), 'KMB API must use layered local-first topology resolution');
expect(kmbApi.includes('kmbSnapshot'), 'KMB API must keep the bundled topology fallback');
expect(versionMonitor.includes("'visibilitychange'"), 'version monitor must check when the page becomes visible');
expect(versionMonitor.includes("'pageshow'"), 'version monitor must check on Safari pageshow');
expect(versionMonitor.includes("'focus'"), 'version monitor must check when the page regains focus');
expect(versionMonitor.includes("'online'"), 'version monitor must check when connectivity returns');
expect(versionMonitor.includes('buildVersionReloadUrl'), 'version monitor must navigate with a build cache-buster');
expect(fs.existsSync(mapPickerPath), 'fullscreen journey map picker must exist');
if (fs.existsSync(mapPickerPath)) {
  const picker = read('app/journey/map-picker.tsx');
  expect(picker.includes("import('leaflet')"), 'map picker must lazy-load Leaflet');
  expect(picker.includes("map.on('moveend'"), 'map picker must update selection only when map movement ends');
  expect(picker.includes('addStreetTiles(') && picker.includes('openstreetmap.org/copyright'), 'map picker must use the shared street map with attribution');
  expect(!picker.includes("map.on('move',"), 'map picker must not update React state on every map move frame');
}
expect(layout.includes('journey/map-picker'), 'root layout must register the fullscreen map picker route');
expect(!result.includes('await loadData()'), 'result page must not build the legacy graph before first results');
expect(!result.includes("useJourneyStore.getState().plan("), 'result page must use progressive planner');
expect(result.includes('betterResultsAvailable') || result.includes('pendingImprovedOptions'), 'result page must expose pending refined results');
expect(result.includes('NavigationModal'), 'journey result must present live navigation in a modal');
expect(result.includes('showRouteMap'), 'journey result map must be optional');
expect(result.includes('{showRouteMap && selected ?') && result.includes('<JourneyOptionCard') && /\[limit,\s*setLimit\] = useState\(5\)/.test(result), 'map starts collapsed and journey list defaults to 5 rows');
expect(map.includes('addStreetTiles('), 'result map must use the shared street map');
expect(streetTiles.includes('https://tile.openstreetmap.org/{z}/{x}/{y}.png') &&
  streetTiles.includes('openstreetmap.org/copyright'), 'the shared street map must use the attributed OpenStreetMap service');
expect(html.includes('width=device-width'), 'web HTML must declare a mobile viewport');
expect(html.includes('viewport-fit=cover'), 'web HTML must support iOS safe areas');

if (failures.length) {
  console.error('Mobile UX verification failed:');
  for (const failure of failures) console.error(`- ${failure}`);
  process.exit(1);
}
console.log('Mobile UX verification passed.');
