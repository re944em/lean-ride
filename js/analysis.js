// Ride statistics, corner detection and helpers. Pure functions.
// ride.track:   [t, lat, lon, speed m/s, accuracy m, lean deg]   (one per GPS fix)
// ride.samples: [t, lean deg, speed m/s, along g, lat g, kinematic ref, accel ref] (10 Hz)

export const T = 0, LAT = 1, LON = 2, SPD = 3, ACC = 4, LEAN = 5;
export const S_T = 0, S_LEAN = 1, S_SPD = 2, S_ALONG = 3, S_LAT = 4;

export function haversine(lat1, lon1, lat2, lon2) {
  const R = 6371000, r = Math.PI / 180;
  const dLat = (lat2 - lat1) * r, dLon = (lon2 - lon1) * r;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

// Incremental distance that ignores GPS jitter while stopped and wild jumps.
export function stepDistance(prev, p) {
  if (!prev) return 0;
  if (p[ACC] > 35) return 0;
  const d = haversine(prev[LAT], prev[LON], p[LAT], p[LON]);
  const dt = Math.max(0.5, p[T] - prev[T]);
  if (d / dt > 90) return 0; // > 324 km/h: a glitch
  if (p[SPD] != null && p[SPD] < 0.8 && d < Math.max(6, p[ACC])) return 0; // standing still: GPS wobble
  return d;
}

export function leanColor(deg) {
  const a = Math.min(55, Math.abs(deg));
  // calm teal -> yellow -> orange -> hot red
  const stops = [[0, [64, 196, 190]], [15, [150, 220, 90]], [28, [250, 210, 40]], [40, [255, 128, 30]], [50, [240, 40, 60]], [55, [220, 30, 120]]];
  for (let i = 1; i < stops.length; i++) {
    if (a <= stops[i][0]) {
      const [a0, c0] = stops[i - 1], [a1, c1] = stops[i];
      const k = (a - a0) / (a1 - a0);
      return `rgb(${c0.map((c, j) => Math.round(c + (c1[j] - c) * k)).join(',')})`;
    }
  }
  return 'rgb(220,30,120)';
}

function interpTrack(track, t) {
  if (!track.length) return null;
  let lo = 0, hi = track.length - 1;
  if (t <= track[0][T]) return track[0];
  if (t >= track[hi][T]) return track[hi];
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (track[m][T] <= t) lo = m; else hi = m; }
  const a = track[lo], b = track[hi], k = (t - a[T]) / (b[T] - a[T] || 1);
  return [t, a[LAT] + (b[LAT] - a[LAT]) * k, a[LON] + (b[LON] - a[LON]) * k, a[SPD] + (b[SPD] - a[SPD]) * k, a[ACC], a[LEAN]];
}
export { interpTrack };

export function sampleAt(samples, t) {
  let lo = 0, hi = samples.length - 1;
  if (hi < 0) return null;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (samples[m][S_T] <= t) lo = m; else hi = m; }
  return samples[lo];
}

// Corners: stretches where |lean| stays above 8 deg on one side, peaking >= 15 deg.
export function findCorners(samples, track) {
  const out = [];
  const ON = 8, PEAK = 15;
  let i = 0;
  while (i < samples.length) {
    const s = samples[i];
    if (Math.abs(s[S_LEAN]) < ON) { i++; continue; }
    const side = Math.sign(s[S_LEAN]);
    let j = i, peak = 0, peakIdx = i, minSpd = Infinity;
    while (j < samples.length && Math.sign(samples[j][S_LEAN]) === side && Math.abs(samples[j][S_LEAN]) >= ON - 2) {
      const a = Math.abs(samples[j][S_LEAN]);
      if (a > peak) { peak = a; peakIdx = j; }
      minSpd = Math.min(minSpd, samples[j][S_SPD]);
      j++;
    }
    const dur = samples[Math.min(j, samples.length - 1)][S_T] - s[S_T];
    if (peak >= PEAK && dur >= 1) {
      // hardest braking in the 6 s before the corner
      let brake = 0;
      for (let k = i; k >= 0 && samples[k][S_T] > s[S_T] - 6; k--) brake = Math.min(brake, samples[k][S_ALONG]);
      const pk = samples[peakIdx];
      const loc = interpTrack(track, pk[S_T]);
      out.push({
        n: out.length + 1, side: side > 0 ? 'R' : 'L', peak, tStart: s[S_T], tPeak: pk[S_T],
        tEnd: samples[Math.min(j, samples.length - 1)][S_T], dur,
        entry: s[S_SPD], min: minSpd, exit: samples[Math.min(j, samples.length - 1)][S_SPD],
        brakeG: -brake, lat: loc?.[LAT], lon: loc?.[LON],
      });
    }
    i = j + 1;
  }
  return out;
}

// Douglas-Peucker-ish thinning by keeping every n-th point (cheap and good enough for thumbnails)
function thin(track, max) {
  if (track.length <= max) return track;
  const step = track.length / max, out = [];
  for (let k = 0; k < max; k++) out.push(track[Math.floor(k * step)]);
  out.push(track[track.length - 1]);
  return out;
}

export function summarize(ride) {
  const tr = ride.track, sm = ride.samples;
  let dist = 0, moving = 0, maxSpd = 0;
  for (let k = 1; k < tr.length; k++) {
    const d = stepDistance(tr[k - 1], tr[k]);
    dist += d;
    const dt = tr[k][T] - tr[k - 1][T];
    if (tr[k][SPD] > 1.5 && dt < 10) moving += dt;
    if (tr[k][ACC] < 30) maxSpd = Math.max(maxSpd, tr[k][SPD] || 0);
  }
  let maxL = 0, maxR = 0, timeL = 0, timeR = 0, sumL = 0, sumR = 0, maxBrake = 0, maxAccel = 0;
  for (let k = 1; k < sm.length; k++) {
    const l = sm[k][S_LEAN], dt = Math.min(0.5, sm[k][S_T] - sm[k - 1][S_T]);
    if (l > maxR) maxR = l;
    if (-l > maxL) maxL = -l;
    if (l > 10) { timeR += dt; sumR += l * dt; }
    if (l < -10) { timeL += dt; sumL += -l * dt; }
    if (sm[k][S_SPD] > 2) { maxBrake = Math.min(maxBrake, sm[k][S_ALONG]); maxAccel = Math.max(maxAccel, sm[k][S_ALONG]); }
  }
  const corners = findCorners(sm, tr);
  const duration = (ride.end - ride.start) / 1000;
  return {
    id: ride.id, start: ride.start, end: ride.end, demo: !!ride.demo, name: ride.name || '',
    distance: dist, duration, moving, avgSpeed: moving > 0 ? dist / moving : 0, maxSpeed: maxSpd,
    maxLeanL: maxL, maxLeanR: maxR,
    balance: { timeL, timeR, avgL: timeL ? sumL / timeL : 0, avgR: timeR ? sumR / timeR : 0, cornersL: corners.filter((c) => c.side === 'L').length, cornersR: corners.filter((c) => c.side === 'R').length },
    maxBrakeG: -maxBrake, maxAccelG: maxAccel,
    corners: corners.length,
    thumb: thin(tr.filter((p) => p[ACC] < 40), 160).map((p) => [p[LAT], p[LON], p[LEAN]]),
  };
}

export const fmt = {
  km: (m) => (m / 1000).toFixed(m < 10000 ? 2 : 1),
  kmh: (ms) => Math.round(ms * 3.6),
  dur(s) {
    s = Math.round(s); const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60;
    return h ? `${h}:${String(m).padStart(2, '0')}:${String(x).padStart(2, '0')}` : `${m}:${String(x).padStart(2, '0')}`;
  },
  date: (ms) => new Date(ms).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' }),
  time: (ms) => new Date(ms).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }),
};

export function toGPX(ride) {
  const pts = ride.track.map((p) => `<trkpt lat="${p[LAT].toFixed(7)}" lon="${p[LON].toFixed(7)}"><time>${new Date(ride.start + p[T] * 1000).toISOString()}</time><extensions><speed>${(p[SPD] || 0).toFixed(2)}</speed><lean>${(p[LEAN] || 0).toFixed(1)}</lean></extensions></trkpt>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="Lean" xmlns="http://www.topografix.com/GPX/1/1"><trk><name>Ride ${new Date(ride.start).toISOString()}</name><trkseg>\n${pts}\n</trkseg></trk></gpx>`;
}

export function toCSV(ride) {
  const head = 't_s,lean_deg,speed_ms,along_g,lat_g,kinematic_ref_deg,accel_ref_deg';
  return head + '\n' + ride.samples.map((s) => s.map((x) => (typeof x === 'number' ? +x.toFixed(3) : '')).join(',')).join('\n');
}
