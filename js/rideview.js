// Ride detail: replay map with lean-colored route, charts, corners, balance, share.
import { db } from './db.js';
import { summarize, findCorners, leanColor, fmt, interpTrack, sampleAt, toGPX, toCSV, LAT, LON } from './analysis.js';
import { leanTimeline, leanVsSpeed, gForce } from './charts.js';
import { shareCard } from './share.js';
import { makeMap, whenReady, addGradientRoute, setGradientRoute, lineFractions } from './map.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
let map = null, playing = null, cur = null;

export async function openRide(id, { onChange, toast }) {
  const ride = await db.getRide(id);
  if (!ride) { toast('Ride not found'); return; }
  const sum = summarize(ride);
  const corners = findCorners(ride.samples, ride.track);
  cur = { ride, sum, corners, t: 0 };
  $('detail').hidden = false;
  $('d-title').textContent = `${fmt.date(ride.start)} · ${fmt.time(ride.start)}`;
  const b = sum.balance;
  const balMax = Math.max(1, b.timeL, b.timeR);
  const t1 = ride.samples.length ? ride.samples[ride.samples.length - 1][0] : 0;
  $('d-body').innerHTML = `
    ${ride.demo ? '<p class="cap">Simulated demo ride.</p>' : ''}
    <div class="grid4">
      <div><small>Distance</small><b>${fmt.km(sum.distance)} km</b></div>
      <div><small>Riding time</small><b>${fmt.dur(sum.moving)}</b></div>
      <div><small>Avg speed</small><b>${fmt.kmh(sum.avgSpeed)} km/h</b></div>
      <div><small>Top speed</small><b>${fmt.kmh(sum.maxSpeed)} km/h</b></div>
      <div><small>Max lean left</small><b style="color:var(--left)">${Math.round(sum.maxLeanL)}°</b></div>
      <div><small>Max lean right</small><b style="color:var(--right)">${Math.round(sum.maxLeanR)}°</b></div>
      <div><small>Corners</small><b>${corners.length}</b></div>
      <div><small>Hardest brake</small><b>${sum.maxBrakeG.toFixed(2)} g</b></div>
    </div>

    <div id="dmap" class="dmap"></div>
    <div class="readout"><div><small>Lean</small><b id="r-lean">0°</b></div><div><small>Speed</small><b id="r-spd">0</b></div><div><small>Accel / brake</small><b id="r-g">0.00</b></div><div><small>Time</small><b id="r-t">0:00</b></div></div>
    <div class="replay">
      <button id="r-play" aria-label="Play">▶</button>
      <input id="r-pos" type="range" min="0" max="${t1.toFixed(1)}" step="0.1" value="0" aria-label="Replay position">
      <select id="r-rate" aria-label="Replay speed"><option value="5">5×</option><option value="15" selected>15×</option><option value="60">60×</option></select>
    </div>

    <h3 class="sec">Lean through the ride</h3>
    <p class="cap">Colored bars are lean (right up, left down). The black line is speed. Tap to jump.</p>
    <canvas id="ch-lean" class="ch tall"></canvas>

    <h3 class="sec">Lean vs speed</h3>
    <canvas id="ch-scatter" class="ch tall"></canvas>

    <h3 class="sec">Acceleration and braking</h3>
    <p class="cap">Estimated from the phone’s accelerometer, not from the bike’s controls.</p>
    <canvas id="ch-g" class="ch"></canvas>

    <h3 class="sec">Left vs right</h3>
    <div class="bal">
      ${balRow('Time leaned over 10°', b.timeL, b.timeR, balMax, fmt.dur(b.timeL), fmt.dur(b.timeR))}
      ${balRow('Average lean in corners', b.avgL, b.avgR, 50, Math.round(b.avgL) + '°', Math.round(b.avgR) + '°')}
      ${balRow('Max lean', sum.maxLeanL, sum.maxLeanR, 55, Math.round(sum.maxLeanL) + '°', Math.round(sum.maxLeanR) + '°')}
      ${balRow('Corners', b.cornersL, b.cornersR, Math.max(1, b.cornersL, b.cornersR), b.cornersL, b.cornersR)}
    </div>

    <h3 class="sec">Corners</h3>
    ${corners.length ? `<p class="cap">Speeds in km/h. Tap a corner to see it on the map.</p>
    <table class="corners"><thead><tr><th>#</th><th>Peak</th><th>Entry</th><th>Slowest</th><th>Exit</th><th>Brake</th></tr></thead><tbody>
    ${corners.map((c) => `<tr data-t="${c.tStart}" data-n="${c.n}"><td>${c.n} <span class="${c.side}">${c.side}</span></td><td><b>${Math.round(c.peak)}°</b></td><td>${fmt.kmh(c.entry)}</td><td>${fmt.kmh(c.min)}</td><td>${fmt.kmh(c.exit)}</td><td>${c.brakeG.toFixed(2)}g</td></tr>`).join('')}
    </tbody></table>` : '<p class="cap">No corners above 15° lean in this ride.</p>'}

    <h3 class="sec">Share and export</h3>
    <div class="actions"><button id="a-share" class="primary">Share</button><button id="a-gpx">GPX</button><button id="a-csv">Data CSV</button></div>
    <button id="a-del" class="danger">Delete this ride</button>`;

  // map
  if (map) { map.remove(); map = null; }
  const tr = ride.track.filter((p) => p[4] < 40);
  let ms = 'positron'; try { ms = JSON.parse(localStorage.getItem('lean.opts') || '{}').mapstyle || ms; } catch {}
  map = makeMap('dmap', { center: tr.length ? [tr[0][LON], tr[0][LAT]] : [34.78, 32.08], zoom: 13, dragRotate: false, pitchWithRotate: false }, ms);
  map.touchZoomRotate.disableRotation();
  const m = map;
  whenReady(m, () => {
    addGradientRoute(m, 'route', 5);
    // colour stops every few metres from the 10 Hz lean samples, so the colour
    // flows smoothly along the road instead of changing once per GPS point
    const coords = tr.map((p) => [p[LON], p[LAT]]);
    const { frac, dist, total } = lineFractions(coords);
    const stops = [];
    if (tr.length > 1) {
      const step = Math.max(5, total / 900);
      let j = 0;
      for (let d = 0; d <= total; d += step) {
        while (j < dist.length - 2 && dist[j + 1] < d) j++;
        const seg = dist[j + 1] - dist[j];
        const k = seg > 0 ? (d - dist[j]) / seg : 0;
        const t = tr[j][0] + (tr[j + 1][0] - tr[j][0]) * k;
        const s = sampleAt(ride.samples, t);
        stops.push([d / total, leanColor(s ? s[1] : tr[j][5])]);
      }
    }
    setGradientRoute(m, 'route', coords, stops);
  });
  if (tr.length > 1) {
    const b = new maplibregl.LngLatBounds();
    for (const p of tr) b.extend([p[LON], p[LAT]]);
    map.fitBounds(b, { padding: 30, duration: 0 });
  }
  for (const c of corners) if (c.lat != null) {
    const el = document.createElement('div'); el.className = 'cnum'; el.textContent = String(c.n);
    el.onclick = () => seek(c.tStart, true);
    new maplibregl.Marker({ element: el }).setLngLat([c.lon, c.lat]).addTo(map);
  }
  const dotEl = document.createElement('div'); dotEl.className = 'dot';
  cur.dot = new maplibregl.Marker({ element: dotEl }).setLngLat(tr.length ? [tr[0][LON], tr[0][LAT]] : [0, 0]).addTo(map);

  const draw = () => {
    leanTimeline($('ch-lean'), ride.samples, cur.t);
    gForce($('ch-g'), ride.samples, cur.t);
  };
  leanVsSpeed($('ch-scatter'), ride.samples);
  draw();
  cur.draw = draw;

  $('ch-lean').onclick = (e) => {
    const r = e.target.getBoundingClientRect();
    const k = (e.clientX - r.left - 34) / (r.width - 68);
    seek(Math.max(0, Math.min(1, k)) * t1, true);
  };
  $('r-pos').oninput = (e) => seek(+e.target.value, false);
  $('r-play').onclick = () => (playing ? pause() : play());
  $('d-body').querySelectorAll('.corners tr[data-t]').forEach((row) => (row.onclick = () => {
    $('d-body').querySelectorAll('.corners tr').forEach((x) => x.classList.remove('sel'));
    row.classList.add('sel'); seek(+row.dataset.t, true);
    $('dmap').scrollIntoView({ behavior: 'smooth', block: 'center' });
  }));
  $('a-gpx').onclick = () => share(new Blob([toGPX(ride)], { type: 'application/gpx+xml' }), `ride-${new Date(ride.start).toISOString().slice(0, 10)}.gpx`);
  $('a-csv').onclick = () => share(new Blob([toCSV(ride)], { type: 'text/csv' }), `ride-${new Date(ride.start).toISOString().slice(0, 10)}.csv`);
  $('a-share').onclick = async () => { const blob = await shareCard(ride, sum, corners); share(blob, `ride-${new Date(ride.start).toISOString().slice(0, 10)}.png`); };
  let arm = 0;
  $('a-del').onclick = async () => {
    if (Date.now() - arm > 3000) { arm = Date.now(); $('a-del').textContent = 'Tap again to delete'; return; }
    await db.deleteRide(ride.id); close(); onChange && onChange(); toast('Ride deleted');
  };
  seek(0, false);
}

function balRow(label, l, r, max, lt, rt) {
  return `<div class="balrow"><div class="lv">${lt}</div><div class="lab">${label}</div><div class="rv">${rt}</div></div>
  <div class="balrow"><div class="bar l"><i style="width:${Math.min(100, (l / max) * 100).toFixed(0)}%"></i></div><div class="lab"></div><div class="bar r"><i style="width:${Math.min(100, (r / max) * 100).toFixed(0)}%"></i></div></div>`;
}

function seek(t, follow) {
  if (!cur) return;
  cur.t = t;
  const p = interpTrack(cur.ride.track, t), s = sampleAt(cur.ride.samples, t);
  if (p) { cur.dot.setLngLat([p[LON], p[LAT]]); if (follow) map.panTo([p[LON], p[LAT]]); }
  if (s) {
    $('r-lean').textContent = `${Math.abs(Math.round(s[1]))}°${s[1] <= -1 ? 'L' : s[1] >= 1 ? 'R' : ''}`;
    $('r-lean').style.color = leanColor(s[1]);
    $('r-spd').textContent = fmt.kmh(s[2]);
    $('r-g').textContent = (s[3] >= 0 ? '+' : '') + s[3].toFixed(2);
  }
  $('r-t').textContent = fmt.dur(t);
  $('r-pos').value = t;
  cur.draw && cur.draw();
}

function play() {
  $('r-play').textContent = '❚❚';
  let last = performance.now();
  const end = +$('r-pos').max;
  if (cur.t >= end) cur.t = 0;
  playing = setInterval(() => {
    const now = performance.now();
    const t = cur.t + ((now - last) / 1000) * +$('r-rate').value; last = now;
    if (t >= end) { seek(end, true); pause(); return; }
    seek(t, false);
    const p = interpTrack(cur.ride.track, t);
    if (p && !insetContains(map, p[LON], p[LAT])) map.panTo([p[LON], p[LAT]]);
  }, 66);
}
function insetContains(m, lon, lat) {
  const b = m.getBounds(), dx = (b.getEast() - b.getWest()) * 0.2, dy = (b.getNorth() - b.getSouth()) * 0.2;
  return lon > b.getWest() + dx && lon < b.getEast() - dx && lat > b.getSouth() + dy && lat < b.getNorth() - dy;
}
function pause() { clearInterval(playing); playing = null; const b = $('r-play'); if (b) b.textContent = '▶'; }
function close() { pause(); $('detail').hidden = true; if (map) { map.remove(); map = null; } cur = null; }
$('d-back').onclick = close;

async function share(blob, name) {
  const { shareOrDownload } = await import('./main.js');
  shareOrDownload(blob, name);
}
