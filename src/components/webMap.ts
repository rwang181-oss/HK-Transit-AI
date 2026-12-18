import type * as Leaflet from 'leaflet';

// Load the bundled stylesheet in parallel with the map code on first use.
export function ensureMapStyles() {
  if (typeof document === 'undefined' || document.getElementById('hk-transit-map-css')) return;
  const link = document.createElement('link');
  link.id = 'hk-transit-map-css';
  link.rel = 'stylesheet';
  link.href = '/HK-Transit-AI/data/journey/leaflet/leaflet.css';
  link.onerror = () => link.remove();
  document.head.appendChild(link);
}

// Only request tiles for the live viewport. Let the browser retain them according
// to the server's cache headers. Zoom 20 scales the provider's level-19 tiles.
export function addStreetTiles(L: typeof Leaflet, map: Leaflet.Map, reportError: (failed: boolean) => void) {
  const layer = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    minZoom: 10,
    maxNativeZoom: 19,
    maxZoom: 20,
    detectRetina: false,
    updateWhenIdle: false,
    updateInterval: 160,
    updateWhenZooming: false,
    keepBuffer: 2,
    attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a>',
  });
  let loaded = 0;
  let failed = 0;
  layer.on('loading', () => { loaded = 0; failed = 0; });
  layer.on('tileload', () => {
    if (++loaded === 1) reportError(false);
  });
  layer.on('tileerror', () => { failed++; });
  layer.on('load', () => { if (failed > 0 && !loaded) reportError(true); });
  layer.addTo(map);
  return () => {
    reportError(false);
    layer.redraw();
  };
}
