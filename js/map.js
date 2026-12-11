// Map helpers on MapLibre GL + OpenFreeMap vector tiles (free, no API key).
// Vector tiles stay sharp at any zoom, the map rotates and tilts natively,
// and Hebrew/Arabic street names render correctly via the RTL plugin.
export const styleUrl = (name) => `https://tiles.openfreemap.org/styles/${name || 'positron'}`;
let rtlSet = false;

export function makeMap(container, opts = {}, style = 'positron') {
  if (!rtlSet) {
    rtlSet = true;
    try { maplibregl.setRTLTextPlugin(new URL('vendor/maplibre/mapbox-gl-rtl-text.js', location.href).href, true); } catch {}
  }
  const map = new maplibregl.Map({
    container, style: styleUrl(style), attributionControl: { compact: true },
    fadeDuration: 0, maxPitch: 60, ...opts,
  });
  map.__style = style || 'positron';
  // Light grey style: give land a cooler, slightly darker tone so the map stands
  // apart from the off-white dash panel next to it.
  map.on('style.load', () => {
    if (map.__style !== 'positron') return;
    try { if (map.getLayer('background')) map.setPaintProperty('background', 'background-color', '#dfe2e6'); } catch {}
  });
  // If the chosen style ever fails to load, fall back to the standard one.
  let fell = false;
  map.on('error', (e) => {
    if (!fell && !map.isStyleLoaded() && /style/i.test(String(e?.error?.message || ''))) { fell = true; map.__style = 'liberty'; map.setStyle(styleUrl('liberty')); }
  });
  return map;
}

// Run fn once the style is ready (now, or when it loads).
export function whenReady(map, fn) {
  if (map.isStyleLoaded()) fn(); else map.once('load', fn);
}

// Route made of short segments, each colored by its lean angle.
export function addRouteLayer(map, id, width = 5) {
  map.addSource(id, { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  map.addLayer({ id: id + '-casing', type: 'line', source: id, layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#000', 'line-width': width + 3, 'line-opacity': 0.6 } });
  map.addLayer({ id, type: 'line', source: id, layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': ['get', 'c'], 'line-width': width } });
}

export function segFeature(a, b, color) {
  return { type: 'Feature', properties: { c: color }, geometry: { type: 'LineString', coordinates: [a, b] } };
}

export function setMapStyle(map, name) { map.__style = name; map.setStyle(styleUrl(name)); }
