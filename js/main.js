import { LeanEstimator, calibrateUpright, calibrateRock, v3, DEG } from './fusion.js';
import { SensorHub, Awake } from './sensors.js';
import { db } from './db.js';
import { summarize, stepDistance, leanColor, fmt } from './analysis.js';
import { routeSVG } from './charts.js';
import { openRide } from './rideview.js';

const VERSION = '0.1.0';
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ---------------- persistent settings ----------------
const store = {
  get(k, d) { try { const v = localStorage.getItem('lean.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('lean.' + k, JSON.stringify(v)); } catch {} },
};
const opts = Object.assign({ course: true, debug: false, awake: true, swap: false }, store.get('opts', {}));
let cal = store.get('cal', null); // real calibration (never overwritten by the demo)

export function toast(msg, ms = 2600) {
  const t = $('toast'); t.textContent = msg; t.classList.add('on');
  clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove('on'), ms);
}

// ---------------- state ----------------
const hub = new SensorHub();
const awake = new Awake();
let est = null; // LeanEstimator
let activeCal = null; // cal in use (real or demo)
let demo = null; // {phase, still:{acc,gyro}, rock:[], fast}
const live = { lean: 0, disp: 0, lastT: 0, gps: null, gpsT: 0, speed: 0, heading: null, motionSeen: false, raw: null };
let rec = null; // ride being recorded
let lastFix = null;
let calSink = null; // wizard collector (acc, gyro, t)

function makeEstimator(c) {
  activeCal = structuredClone(c);
  est = new LeanEstimator(activeCal, {
    onCalChange: (nc, why) => {
      activeCal = nc;
      if (!demo && cal) { cal = { ...cal, fwd: nc.fwd, fwdSource: nc.fwdSource, gyroSign: nc.gyroSign }; store.set('cal', cal); }
      toast(why === 'forward' ? 'Learned the bike’s forward direction from your riding' : 'Corrected gyro direction from your riding');
    },
  });
}
if (cal) makeEstimator(cal);

// ---------------- sensor wiring ----------------
hub.onMotion = (acc, gyro, t) => {
  live.motionSeen = true;
  live.raw = { acc, gyro };
  if (calSink) calSink(acc, gyro, t);
  if (demo) demoMotion(acc, gyro, t);
  if (!est) return;
  const o = est.update(acc, gyro, t);
  const lean = opts.swap ? -o.lean : o.lean;
  const dt = Math.min(0.2, Math.max(0, t - live.lastT)); live.lastT = t;
  live.lean = lean;
  live.disp += (lean - live.disp) * Math.min(1, dt / 0.12); // display + max smoothing (vibration)
  if (rec) {
    const L = live.disp;
    if (L > rec.maxR) rec.maxR = L;
    if (-L > rec.maxL) rec.maxL = -L;
    if (t - rec.lastS >= 0.1) {
      rec.lastS = t;
      const sp = est.speedAt(t) ?? 0;
      rec.samples.push([+(t - rec.t0).toFixed(2), +L.toFixed(1), +sp.toFixed(2), +o.alongG.toFixed(3), +((opts.swap ? -1 : 1) * o.latG).toFixed(3), +((opts.swap ? -1 : 1) * o.kin).toFixed(1), +((opts.swap ? -1 : 1) * o.acc).toFixed(1)]);
    }
  }
};

hub.onGps = (p) => {
  live.gps = p; live.gpsT = performance.now();
  // speed: use the phone's own Doppler speed, else derive from positions
  let speed = p.speed;
  if (speed == null && lastFix) {
    const d = haversineFix(lastFix, p);
    const dt = p.t - lastFix.t; speed = dt > 0.3 ? d / dt : 0;
  }
  if (p.heading != null && (speed ?? 0) > 2.5) live.heading = p.heading;
  else if (lastFix && (speed ?? 0) > 2.5 && haversineFix(lastFix, p) > 4) live.heading = bearing(lastFix, p);
  live.speed = speed ?? 0;
  if (est) est.setSpeed(live.speed, p.t);
  if (rec) {
    const pt = [+(p.t - rec.t0).toFixed(2), +p.lat.toFixed(7), +p.lon.toFixed(7), +live.speed.toFixed(2), Math.round(p.accuracy), +live.disp.toFixed(1)];
    const prev = rec.track[rec.track.length - 1];
    rec.dist += stepDistance(prev, pt);
    if (prev && pt[3] > 1.5 && pt[0] - prev[0] < 10) rec.moving += pt[0] - prev[0];
    rec.track.push(pt);
    trailAdd(p, live.disp);
  }
  lastFix = p;
  mapFollow(p);
};
hub.onGpsError = (e) => { if (e.code === 1) { setChip('c-gps', 'GPS denied', 'bad'); toast('Location is off for this app. Turn it on in iPhone Settings > Privacy > Location Services > Safari Websites.', 6000); } };

function haversineFix(a, b) { const R = 6371000, r = Math.PI / 180; const x = Math.sin((b.lat - a.lat) * r / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin((b.lon - a.lon) * r / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(x)); }
function bearing(a, b) { const r = Math.PI / 180; const y = Math.sin((b.lon - a.lon) * r) * Math.cos(b.lat * r); const x = Math.cos(a.lat * r) * Math.sin(b.lat * r) - Math.sin(a.lat * r) * Math.cos(b.lat * r) * Math.cos((b.lon - a.lon) * r); return (Math.atan2(y, x) / r + 360) % 360; }

let sensorsStarted = false;
async function startSensors(fromTap) {
  if (sensorsStarted) return true;
  try {
    if (SensorHub.needsPermission()) {
      if (!fromTap) return false;
      await hub.requestPermission();
    }
    hub.startMotion(); hub.startGps();
    sensorsStarted = true;
    $('btn-enable').hidden = true;
    setTimeout(() => { if (!live.motionSeen && !demo) { setChip('c-sens', 'No motion data', 'bad'); } }, 2500);
    return true;
  } catch (e) {
    toast(e.message || 'Could not start sensors', 6000);
    return false;
  }
}

// ---------------- live map ----------------
let lmap = null, tiles = null, rotAcc = 0, rotPrev = 0, trailLayer = null, trailPrev = null, mapZoom = 16;
const TILE_URL = 'https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png';
const ATTR = '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> © <a href="https://carto.com/attributions">CARTO</a>';
function initMap() {
  const wrap = $('mapwrap'), el = $('livemap');
  sizeMap();
  lmap = L.map(el, { zoomControl: false, attributionControl: true, dragging: false, touchZoom: false, scrollWheelZoom: false, doubleClickZoom: false, boxZoom: false, keyboard: false, fadeAnimation: false, zoomSnap: 1 });
  tiles = L.tileLayer(TILE_URL, { attribution: ATTR, maxZoom: 19, subdomains: 'abcd', keepBuffer: 4 }).addTo(lmap);
  trailLayer = L.layerGroup().addTo(lmap);
  const last = store.get('lastPos', [32.0853, 34.7818]);
  lmap.setView(last, mapZoom);
  new ResizeObserver(() => { sizeMap(); lmap.invalidateSize(false); if (lastFix) mapFollow(lastFix, true); }).observe(wrap);
  $('z-in').onclick = () => { mapZoom = Math.min(18, mapZoom + 1); lmap.setZoom(mapZoom, { animate: false }); if (lastFix) mapFollow(lastFix, true); };
  $('z-out').onclick = () => { mapZoom = Math.max(12, mapZoom - 1); lmap.setZoom(mapZoom, { animate: false }); if (lastFix) mapFollow(lastFix, true); };
}
function sizeMap() {
  const wrap = $('mapwrap'), el = $('livemap');
  const W = wrap.clientWidth, H = wrap.clientHeight, S = Math.ceil(Math.hypot(W, H)) + 40;
  Object.assign(el.style, { width: S + 'px', height: S + 'px', left: (W - S) / 2 + 'px', top: (H - S) / 2 + 'px' });
}
let savePosT = 0;
function mapFollow(p, instant = false) {
  if (!lmap) return;
  const H = $('mapwrap').clientHeight;
  const head = opts.course ? (live.heading ?? 0) : 0;
  // keep rotation continuous (no spin from 359 -> 1)
  let d = head - rotPrev; d = ((d + 540) % 360) - 180; rotAcc += d; rotPrev = head;
  $('livemap').style.transform = `rotate(${-rotAcc}deg)`;
  $('rider').firstChild.style.transform = `rotate(${opts.course ? 0 : (live.heading ?? 0)}deg)`;
  const off = H * 0.22, r = head * Math.PI / 180;
  const z = lmap.getZoom();
  const P = lmap.project([p.lat, p.lon], z);
  const C = lmap.unproject(P.add(L.point(off * Math.sin(r), -off * Math.cos(r))), z);
  lmap.setView(C, z, instant ? { animate: false } : { animate: true, pan: { duration: 0.9, easeLinearity: 1 } });
  if (performance.now() - savePosT > 30000) { savePosT = performance.now(); store.set('lastPos', [p.lat, p.lon]); }
}
function trailAdd(p, lean) {
  if (trailPrev) L.polyline([[trailPrev.lat, trailPrev.lon], [p.lat, p.lon]], { color: leanColor(lean), weight: 5, opacity: 0.9, interactive: false }).addTo(trailLayer);
  trailPrev = p;
}

// ---------------- gauge ----------------
const GX = 160, GY = 164, GR = 140, GMAX = 64;
const gp = (a, r = GR) => [GX + r * Math.sin(a * Math.PI / 180), GY - r * Math.cos(a * Math.PI / 180)];
function arc(a0, a1, r = GR) {
  const [x0, y0] = gp(a0, r), [x1, y1] = gp(a1, r);
  return `M${x0.toFixed(1)},${y0.toFixed(1)} A${r},${r} 0 0 ${a1 > a0 ? 1 : 0} ${x1.toFixed(1)},${y1.toFixed(1)}`;
}
function initGauge() {
  $('g-track').setAttribute('d', arc(-GMAX, GMAX));
  let t = '';
  for (let a = -60; a <= 60; a += 10) {
    const [x0, y0] = gp(a, GR + 10), [x1, y1] = gp(a, GR + (a % 30 ? 15 : 20));
    t += `<line x1="${x0}" y1="${y0}" x2="${x1}" y2="${y1}" stroke="${a % 30 ? '#39424d' : '#7d8894'}" stroke-width="${a % 30 ? 2 : 3}"/>`;
    if (a && a % 30 === 0) { const [tx, ty] = gp(a, GR + 30); t += `<text x="${tx}" y="${ty + 4}" fill="#7d8894" font-size="12" font-weight="700" text-anchor="middle">${Math.abs(a)}</text>`; }
  }
  $('g-ticks').innerHTML = t;
}
function drawGauge(lean, maxL, maxR) {
  const a = Math.max(-GMAX, Math.min(GMAX, lean));
  const f = $('g-fill');
  if (Math.abs(a) < 0.5) f.setAttribute('d', ''); else f.setAttribute('d', arc(0, a));
  f.setAttribute('stroke', leanColor(lean));
  const pl = gp(-Math.min(GMAX, maxL), GR - 12), pr = gp(Math.min(GMAX, maxR), GR - 12);
  $('g-maxL').setAttribute('transform', `translate(${pl[0]},${pl[1]}) rotate(${-Math.min(GMAX, maxL) + 180})`);
  $('g-maxR').setAttribute('transform', `translate(${pr[0]},${pr[1]}) rotate(${Math.min(GMAX, maxR) + 180})`);
}

// ---------------- UI loop ----------------
function setChip(id, text, cls) { const c = $(id); c.textContent = text; c.className = 'chip ' + (cls || ''); }
let frame = 0;
function loop() {
  requestAnimationFrame(loop);
  if (++frame % 2) return; // ~30 fps is plenty
  const L = Math.round(live.disp);
  const maxL = rec ? rec.maxL : 0, maxR = rec ? rec.maxR : 0;
  $('lean-num').textContent = Math.abs(L);
  $('lean-side').textContent = L <= -1 ? 'LEFT' : L >= 1 ? 'RIGHT' : ' ';
  drawGauge(live.disp, maxL, maxR);
  if (frame % 10) return;
  $('max-l').textContent = Math.round(maxL) + '°';
  $('max-r').textContent = Math.round(maxR) + '°';
  if (rec) {
    $('s-avg').textContent = rec.moving > 5 ? fmt.kmh(rec.dist / rec.moving) : '0';
    $('s-km').textContent = fmt.km(rec.dist);
    $('s-time').textContent = fmt.dur(rec.demo ? live.lastT - rec.t0 : (Date.now() - rec.start) / 1000);
  }
  // chips
  const gAge = (performance.now() - live.gpsT) / 1000;
  if (live.gps && gAge < 5) setChip('c-gps', `GPS ±${Math.round(live.gps.accuracy)} m`, live.gps.accuracy < 15 ? 'ok' : 'warn');
  else if (sensorsStarted || demo) setChip('c-gps', 'GPS searching…', 'warn');
  const mAge = (performance.now() - hub.lastMotion) / 1000;
  if (live.motionSeen && mAge < 1) setChip('c-sens', `Sensors ${Math.round(hub.rate)} Hz`, 'ok');
  else if (sensorsStarted) setChip('c-sens', 'No motion data', 'bad');
  const c = demo ? activeCal : cal;
  if (!c) setChip('c-cal', 'Not calibrated', 'bad');
  else setChip('c-cal', c.fwdSource === 'rock' ? 'Calibrated' : c.fwdSource === 'ride' ? 'Calibrated (learned)' : 'Zeroed, direction pending', c.fwdSource === 'guess' ? 'warn' : 'ok');
  $('c-rec').hidden = !rec; $('c-demo').hidden = !demo;
  if (demo) $('btn-enable').hidden = true;
  if (opts.debug && est) {
    const o = est.out;
    $('debug').textContent = `lean   ${o.lean.toFixed(1)}\ngps×yaw ${o.kin.toFixed(1)}\ngravity ${o.acc.toFixed(1)}\nroll/s ${o.rollRate.toFixed(0)}  yaw/s ${o.yawRate.toFixed(0)}\nspeed  ${(live.speed * 3.6).toFixed(0)} km/h\nlong g ${o.alongG.toFixed(2)}  lat g ${o.latG.toFixed(2)}`;
  }
  $('debug').hidden = !opts.debug || !est;
  if (frame % 30 === 0 && $('v-settings').classList.contains('on')) renderLive();
}

// ---------------- recording ----------------
async function startRide(isDemo = false) {
  if (!isDemo) {
    const ok = await startSensors(true);
    if (!ok) return;
    if (!cal) { toast('Calibrate first: Settings > Calibrate lean', 4000); showView('v-settings'); return; }
    if (!est) makeEstimator(cal);
  }
  const t0 = live.lastT || performance.now() / 1000;
  rec = { id: 'r' + Date.now(), start: Date.now(), t0, lastS: 0, track: [], samples: [], dist: 0, moving: 0, maxL: 0, maxR: 0, demo: isDemo, gaps: [], calInfo: { fwdSource: activeCal?.fwdSource } };
  trailLayer?.clearLayers(); trailPrev = null;
  $('btn-start').hidden = true; $('btn-stop').hidden = false;
  if (opts.awake) awake.on();
  db.persist();
  rec.saver = setInterval(() => rec && db.saveLive(stripRec(rec)).catch(() => {}), 20000);
}
function stripRec(r) {
  const { saver, lastS, t0, ...x } = r;
  const lastT = r.samples.length ? r.samples[r.samples.length - 1][0] : 0;
  return { ...x, end: r.demo ? r.start + lastT * 1000 : Date.now() };
}

async function stopRide() {
  if (!rec) return;
  const r = rec; rec = null;
  clearInterval(r.saver);
  $('btn-start').hidden = false; $('btn-stop').hidden = true;
  awake.off();
  const ride = { ...stripRec(r) };
  if (ride.samples.length < 20) { toast('Ride too short, not saved'); db.clearLive(); return; }
  const sum = summarize(ride);
  await db.saveRide(ride, sum);
  await db.clearLive();
  toast(`Saved: ${fmt.km(sum.distance)} km, max lean ${Math.round(sum.maxLeanL)}° L / ${Math.round(sum.maxLeanR)}° R`, 4000);
  renderRides();
}

// hold-to-stop so a bump can't end the ride
(() => {
  const b = $('btn-stop'); let tm = null;
  const down = (e) => { e.preventDefault(); b.classList.add('holding'); tm = setTimeout(() => { b.classList.remove('holding'); stopDemoIfAny(); stopRide(); }, 1200); };
  const up = () => { clearTimeout(tm); b.classList.remove('holding'); };
  b.addEventListener('pointerdown', down); b.addEventListener('pointerup', up); b.addEventListener('pointerleave', up); b.addEventListener('pointercancel', up);
})();
$('btn-start').onclick = () => startRide(false);
$('btn-enable').onclick = () => startSensors(true);

document.addEventListener('visibilitychange', () => {
  if (!rec) return;
  if (document.visibilityState === 'hidden') rec.hiddenAt = Date.now();
  else if (rec.hiddenAt) { rec.gaps.push([rec.hiddenAt, Date.now()]); rec.hiddenAt = null; $('bg-warn').hidden = false; setTimeout(() => ($('bg-warn').hidden = true), 8000); }
});

// ---------------- demo ----------------
function stopDemoIfAny() { if (demo) { hub.stopDemo(); demo = null; est = null; if (cal) makeEstimator(cal); if (sensorsStarted) { sensorsStarted = false; startSensors(false); } } }
function startDemo(fast) {
  if (rec) { toast('Stop the current ride first'); return; }
  showView('v-ride');
  sensorsStarted = false;
  demo = { phase: '', still: { acc: [], gyro: [] }, rock: [], fast };
  est = null; activeCal = null; trailLayer?.clearLayers(); trailPrev = null; lastFix = null;
  const start = store.get('lastPos', [32.0853, 34.7818]);
  toast('Demo: calibrating (bike upright, then rocked left and right)…', 5000);
  hub.startDemo({ start: { lat: start[0], lon: start[1] }, speedup: fast ? 4 : 1 }, (ph) => {
    demo.phase = ph;
    if (ph === 'ride') {
      let c = calibrateUpright(demo.still.acc, demo.still.gyro);
      const c2 = calibrateRock(c, demo.rock);
      if (!c2.error) c = c2;
      makeEstimator(c);
      startRide(true);
      toast(`Demo calibrated: mount twist ${c.quality.twistDeg?.toFixed(0) ?? '?'}°. Riding…`);
    }
    if (ph === 'end') { stopRide().then(() => { stopDemoIfAny(); toast('Demo ride saved. Open the Rides tab.'); }); }
  });
}
function demoMotion(acc, gyro, t) {
  if (demo.phase === 'still') { demo.still.acc.push(acc); demo.still.gyro.push(gyro); }
  if (demo.phase === 'rock') demo.rock.push({ t, acc, gyro });
}
$('btn-demo').onclick = () => startDemo(false);
$('btn-demo-fast').onclick = () => startDemo(true);

// ---------------- tabs ----------------
function showView(id) {
  document.querySelectorAll('.view').forEach((v) => v.classList.toggle('on', v.id === id));
  document.querySelectorAll('.tabs button').forEach((b) => b.classList.toggle('on', b.dataset.v === id));
  if (id === 'v-rides') renderRides();
  if (id === 'v-settings') { renderCal(); renderLive(); }
  if (id === 'v-ride' && lmap) setTimeout(() => { lmap.invalidateSize(false); if (lastFix) mapFollow(lastFix, true); }, 50);
}
document.querySelectorAll('.tabs button').forEach((b) => (b.onclick = () => showView(b.dataset.v)));

// ---------------- rides list ----------------
async function renderRides() {
  let list = [];
  try { list = await db.listSummaries(); } catch { $('ride-list').innerHTML = '<p class="empty">Storage is not available in this browser mode.</p>'; return; }
  const real = list.filter((s) => !s.demo);
  const tot = real.reduce((a, s) => a + s.distance, 0);
  const best = real.reduce((a, s) => Math.max(a, s.maxLeanL, s.maxLeanR), 0);
  $('totals').textContent = real.length ? `${real.length} ride${real.length === 1 ? '' : 's'} · ${fmt.km(tot)} km · best lean ${Math.round(best)}°` : list.length ? 'Only demo rides so far' : '';
  if (!list.length) { $('ride-list').innerHTML = '<div class="empty">No rides yet.<br>Tap <b>Start ride</b> on the Ride tab, or run a demo ride from Settings.</div>'; return; }
  $('ride-list').innerHTML = list.map((s) => `
    <button class="ride" data-id="${esc(s.id)}">
      <div class="th">${routeSVG(s.thumb, 104, 80, 3)}</div>
      <div>
        <h3>${esc(s.name || fmt.date(s.start))} <span>${esc(fmt.time(s.start))}</span>${s.demo ? '<span class="tag">demo</span>' : ''}</h3>
        <div class="kv">
          <div><small>Distance</small><b>${fmt.km(s.distance)} km</b></div>
          <div><small>Avg speed</small><b>${fmt.kmh(s.avgSpeed)}</b></div>
          <div><small>Time</small><b>${fmt.dur(s.duration)}</b></div>
          <div><small>Max left</small><b style="color:var(--left)">${Math.round(s.maxLeanL)}°</b></div>
          <div><small>Max right</small><b style="color:var(--right)">${Math.round(s.maxLeanR)}°</b></div>
          <div><small>Corners</small><b>${s.corners}</b></div>
        </div>
      </div>
    </button>`).join('');
  $('ride-list').querySelectorAll('.ride').forEach((b) => (b.onclick = () => openRide(b.dataset.id, { onChange: renderRides, toast })));
}

// ---------------- settings ----------------
function renderCal() {
  if (!cal) { $('cal-status').textContent = 'Not calibrated yet.'; return; }
  const q = cal.quality || {};
  const how = cal.fwdSource === 'rock' ? 'zeroed and mount direction measured' : cal.fwdSource === 'ride' ? 'zeroed; mount direction learned while riding' : 'zeroed; mount direction will be learned on your next ride';
  $('cal-status').innerHTML = `Calibrated ${esc(new Date(cal.ts).toLocaleString())}: ${how}.` +
    (q.twistDeg != null ? `<br>Mount twist ${q.twistDeg.toFixed(0)}°. Gyro check: ${q.rockAccDeg.toFixed(1)}° by gravity vs ${q.rockGyroDeg.toFixed(1)}° by gyro.` : '');
}
function renderLive() {
  const el = $('live');
  if (!live.raw) { el.innerHTML = 'No sensor data yet. <button id="live-on">Turn on sensors</button>'; const b = $('live-on'); if (b) b.onclick = () => startSensors(true); return; }
  const o = est?.out;
  const a = live.raw.acc, g = live.raw.gyro;
  el.textContent = `lean        ${o ? o.lean.toFixed(1) + '°' : 'needs calibration'}\n` +
    (o ? `gps × yaw   ${o.kin.toFixed(1)}°\ngravity     ${o.acc.toFixed(1)}°\n` : '') +
    `accel       ${a.map((x) => x.toFixed(2)).join('  ')}\ngyro        ${g.map((x) => (x ?? 0).toFixed(1)).join('  ')}\nrate        ${Math.round(hub.rate)} Hz\n` +
    `gps         ${live.gps ? `±${Math.round(live.gps.accuracy)} m, ${(live.speed * 3.6).toFixed(0)} km/h` : 'none yet'}\nscreen lock ${'wakeLock' in navigator ? (awake.active ? 'held' : 'available') : 'not supported'}`;
}
for (const [id, key] of [['o-course', 'course'], ['o-debug', 'debug'], ['o-awake', 'awake'], ['o-swap', 'swap']]) {
  const el = $(id); el.checked = !!opts[key];
  el.onchange = () => { opts[key] = el.checked; store.set('opts', opts); if (key === 'course' && lastFix) mapFollow(lastFix, true); };
}
$('btn-backup').onclick = async () => {
  const rides = await db.allRides();
  const blob = new Blob([JSON.stringify({ app: 'lean', version: VERSION, rides })], { type: 'application/json' });
  shareOrDownload(blob, `lean-backup-${new Date().toISOString().slice(0, 10)}.json`);
};
$('in-restore').onchange = async (e) => {
  const f = e.target.files[0]; if (!f) return;
  try {
    const data = JSON.parse(await f.text());
    let n = 0;
    for (const r of data.rides || []) { if (r && r.id && r.track && r.samples) { await db.saveRide(r, summarize(r)); n++; } }
    toast(`Restored ${n} ride${n === 1 ? '' : 's'}`);
  } catch { toast('That file is not a Lean backup'); }
  e.target.value = '';
};
let wipeArm = 0;
$('btn-wipe').onclick = async () => {
  if (Date.now() - wipeArm > 3000) { wipeArm = Date.now(); $('btn-wipe').textContent = 'Tap again to delete everything'; setTimeout(() => ($('btn-wipe').textContent = 'Delete all rides'), 3000); return; }
  for (const s of await db.listSummaries()) await db.deleteRide(s.id);
  $('btn-wipe').textContent = 'Delete all rides'; toast('All rides deleted'); renderRides();
};

export async function shareOrDownload(blob, name) {
  const file = new File([blob], name, { type: blob.type });
  try {
    if (navigator.canShare && navigator.canShare({ files: [file] })) { await navigator.share({ files: [file], title: name }); return; }
  } catch (e) { if (e.name === 'AbortError') return; }
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}

// ---------------- calibration wizard ----------------
function wiz(html) { $('k-body').innerHTML = html; }
$('k-close').onclick = () => { calSink = null; $('calib').hidden = true; renderCal(); };
$('btn-cal').onclick = async () => {
  if (rec) { toast('Stop the ride before calibrating'); return; }
  if (demo) stopDemoIfAny();
  const ok = await startSensors(true);
  if (!ok) return;
  $('calib').hidden = false;
  step1();
};
function step1(err = '') {
  wiz(`<div class="stepn">STEP 1 OF 2</div><h2>Hold the bike upright</h2>
    <p>Phone in its mount. Sit on the bike, feet down, and hold it straight up, not on the side stand.</p>
    <p class="muted">Then tap the button and stay still for 2 seconds.</p>
    ${err ? `<p class="err">${esc(err)}</p>` : ''}
    <button id="k1" class="primary big">Zero lean now</button>`);
  $('k1').onclick = () => {
    const acc = [], gyro = []; const t0 = performance.now();
    wiz(`<div class="stepn">STEP 1 OF 2</div><h2>Keep still…</h2><div class="bigtxt" id="kc">2.0</div>`);
    calSink = (a, g) => { acc.push(a); gyro.push(g); };
    const tm = setInterval(() => {
      const left = 2 - (performance.now() - t0) / 1000;
      const kc = $('kc'); if (kc) kc.textContent = Math.max(0, left).toFixed(1);
      if (left > 0) return;
      clearInterval(tm); calSink = null;
      if (acc.length < 30) return step1('Not enough sensor data arrived. Is motion access allowed?');
      const c = calibrateUpright(acc, gyro);
      if (c.quality.spread > 1.5) return step1('Too much movement. Hold the bike as still as you can and try again.');
      if (Math.abs(c.quality.gMag - 9.81) > 1) return step1('Readings look odd. Make sure the bike is not moving and try again.');
      // keep a learned forward direction if the mount has not moved much
      if (cal && cal.fwdSource !== 'guess' && v3.dot(cal.up, c.up) > Math.cos(4 / DEG)) { c.fwd = cal.fwd; c.fwdSource = cal.fwdSource; c.gyroSign = cal.gyroSign; c.gyroScale = cal.gyroScale; c.quality = { ...cal.quality, ...c.quality }; }
      saveCal(c);
      step2();
    }, 100);
  };
}
function step2(err = '') {
  wiz(`<div class="stepn">STEP 2 OF 2</div><h2>Rock the bike</h2>
    <p>Tap start, then lean the bike gently to the <b>LEFT</b> (about a hand’s width), then to the <b>RIGHT</b>, then back upright.</p>
    <p class="muted">This measures how the phone is twisted in its mount.</p>
    ${err ? `<p class="err">${esc(err)}</p>` : ''}
    <button id="k2" class="primary big">Start</button>
    <button id="k2s">Skip: learn it on my next ride</button>`);
  $('k2s').onclick = () => done('Zeroed. The mount direction will be learned in the first minute of riding: ride straight, accelerate and brake normally.');
  $('k2').onclick = () => {
    const samples = []; const t0 = performance.now();
    wiz(`<div class="stepn">STEP 2 OF 2</div><h2>Lean left, then right</h2>
      <div class="tilt"><i id="kt"></i><span style="left:0">left</span><span style="right:0">right</span></div>
      <div class="seen"><span id="kl">Left</span><span id="kr">Right</span></div>
      <button id="k2d" class="big">Done</button>`);
    let ph = 0; // 0 wait, 1 leaning left, 2 back up, 3 leaning right, 4 back up
    calSink = (a, g, t) => {
      samples.push({ t, acc: a, gyro: g });
      const u = v3.mul(v3.norm(a), cal.s);
      const ang = Math.asin(Math.min(1, v3.len(v3.cross(cal.up, u)))) * DEG;
      if (ph === 0 && ang > 4) ph = 1;
      else if (ph === 1 && ang < 1.5) ph = 2;
      else if (ph === 2 && ang > 4) ph = 3;
      else if (ph === 3 && ang < 1.5) ph = 4;
      const kt = $('kt'); if (!kt) return;
      const side = ph >= 3 ? 1 : -1;
      kt.style.left = (50 + Math.max(-45, Math.min(45, side * ang * 4))) + '%';
      $('kl').className = ph >= 1 ? 'y' : ''; $('kr').className = ph >= 3 ? 'y' : '';
      if (ph === 4) setTimeout(finish, 300);
      if (performance.now() - t0 > 15000) finish();
    };
    let fin = false;
    const finish = () => {
      if (fin) return; fin = true; calSink = null;
      const r = calibrateRock(cal, samples);
      if (r.error) return step2(r.error);
      if (Math.abs(r.quality.rockGyroDeg - r.quality.rockAccDeg) > Math.max(4, r.quality.rockAccDeg * 0.5)) return step2('Gyro and gravity disagreed. Lean a little slower and keep your body still on the bike.');
      saveCal(r);
      done(`Done. Mount twist ${r.quality.twistDeg.toFixed(0)}°, gyro check ${r.quality.rockGyroDeg.toFixed(1)}° vs ${r.quality.rockAccDeg.toFixed(1)}°.`);
    };
    $('k2d').onclick = finish;
  };
}
function done(msg) {
  wiz(`<h2>Calibrated</h2><p>${esc(msg)}</p><p class="muted">Lean should now read 0° with the bike upright. It is saved for future rides.</p><button id="k3" class="primary big">Finish</button>`);
  $('k3').onclick = () => { $('calib').hidden = true; renderCal(); showView('v-ride'); };
}
function saveCal(c) { cal = c; store.set('cal', c); makeEstimator(c); }

// ---------------- boot ----------------
async function recoverLive() {
  try {
    const r = await db.getLive();
    if (r && r.samples && r.samples.length > 20) {
      r.name = 'Recovered ride';
      await db.saveRide(r, summarize(r));
      toast('An unfinished ride was recovered and saved', 4000);
    }
    await db.clearLive();
  } catch {}
}

function boot() {
  $('ver').textContent = `Lean prototype v${VERSION}`;
  initGauge(); drawGauge(0, 0, 0);
  try { initMap(); } catch (e) { console.warn('map failed', e); }
  loop();
  recoverLive();
  // Android/desktop: sensors can start without a tap. iOS: show a button.
  if (SensorHub.needsPermission()) $('btn-enable').hidden = false;
  else startSensors(false);
  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
  if (location.hash === '#demo') startDemo(true);
}
boot();
