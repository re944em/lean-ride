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

// One continuous line whose colour blends smoothly along its length.
// coords: [[lon, lat], ...]; stops: [[fraction 0..1, colour], ...] (increasing).
export function addGradientRoute(map, id, width = 5) {
  map.addSource(id, { type: 'geojson', lineMetrics: true, data: { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: [] } } });
  map.addLayer({ id: id + '-casing', type: 'line', source: id, layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#000', 'line-width': width + 3, 'line-opacity': 0.55 } });
  map.addLayer({ id, type: 'line', source: id, layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-width': width, 'line-gradient': ['interpolate', ['linear'], ['line-progress'], 0, '#008c82', 1, '#008c82'] } });
}
export function setGradientRoute(map, id, coords, stops) {
  const src = map.getSource(id); if (!src) return;
  src.setData({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: coords.length > 1 ? coords : [] } });
  const e = ['interpolate', ['linear'], ['line-progress']];
  let last = -1;
  for (const [f, c] of stops) { if (f > last + 1e-6 && f <= 1) { e.push(f, c); last = f; } }
  if (e.length < 7) { const c = stops.length ? stops[stops.length - 1][1] : '#008c82'; e.splice(3, e.length, 0, c, 1, c); }
  else if (last < 1) e.push(1, e[e.length - 1]);
  try { map.setPaintProperty(id, 'line-gradient', e); } catch {}
}
// cumulative fractions along a [[lon, lat], ...] line
export function lineFractions(coords) {
  const R = 6371000, r = Math.PI / 180; const d = [0];
  for (let i = 1; i < coords.length; i++) {
    const [lo1, la1] = coords[i - 1], [lo2, la2] = coords[i];
    const x = (lo2 - lo1) * r * Math.cos((la1 + la2) / 2 * r), y = (la2 - la1) * r;
    d.push(d[i - 1] + Math.hypot(x, y) * R);
  }
  const L = d[d.length - 1] || 1;
  return { frac: d.map((v) => v / L), dist: d, total: L };
}

export function segFeature(a, b, color) {
  return { type: 'Feature', properties: { c: color }, geometry: { type: 'LineString', coordinates: [a, b] } };
}

export function setMapStyle(map, name) { map.__style = name; map.setStyle(styleUrl(name)); }
