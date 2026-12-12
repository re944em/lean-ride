import { LeanEstimator, calibrateUpright, calibrateRock, v3, DEG } from './fusion.js';
import { SensorHub, Awake } from './sensors.js';
import { db } from './db.js';
import { summarize, stepDistance, leanColor, fmt } from './analysis.js';
import { routeSVG } from './charts.js';
import { openRide } from './rideview.js';
import { ROAD_395 } from './road395.js';
import { makeMap, addGradientRoute, setGradientRoute, lineFractions, styleUrl, setMapStyle } from './map.js';

const VERSION = '0.8.0';
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ---------------- persistent settings ----------------
const store = {
  get(k, d) { try { const v = localStorage.getItem('lean.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('lean.' + k, JSON.stringify(v)); } catch {} },
};
const opts = Object.assign({ course: true, debug: false, awake: true, swap: false, mapstyle: 'positron', smooth: 'normal' }, store.get('opts', {}));
const SMOOTH_TAU = { low: 0.1, normal: 0.25, high: 0.5 };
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
  live.disp += (lean - live.disp) * Math.min(1, dt / (SMOOTH_TAU[opts.smooth] || 0.25)); // display + max smoothing (setting)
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
    // no Doppler speed from the phone: estimate from movement, but ignore
    // position wobble smaller than the GPS accuracy (indoors it can be 30+ m)
    const d = haversineFix(lastFix, p);
    const dt = p.t - lastFix.t;
    speed = p.accuracy <= 20 && dt > 0.3 && d > Math.max(5, p.accuracy) ? d / dt : 0;
  }
  if (p.heading != null && (speed ?? 0) > 2.5) live.heading = p.heading;
  else if (lastFix && (speed ?? 0) > 2.5 && haversineFix(lastFix, p) > 4) live.heading = bearing(lastFix, p);
  live.speed = speed ?? 0;
  if (est) est.setSpeed(live.speed, p.t, p.accuracy, p.heading);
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
let lmap = null, mapZoom = store.get('zoom', 16), trail = [], trailPrev = null, trailDirty = false;
function initMap() {
  const last = store.get('lastPos', [32.0853, 34.7818]);
  lmap = makeMap('livemap', { center: [last[1], last[0]], zoom: mapZoom, pitch: opts.course ? 40 : 0, interactive: false, attributionControl: false }, opts.mapstyle);
  // (re)add the ride trail whenever a map style finishes loading
  lmap.on('style.load', () => { if (!lmap.getSource('trail')) addGradientRoute(lmap, 'trail', 6); trailDirty = true; });
  new ResizeObserver(() => { lmap.resize(); if (lastFix) mapFollow(lastFix, true); }).observe($('mapwrap'));
  const zoom = (d) => { mapZoom = Math.max(11, Math.min(19, mapZoom + d)); store.set('zoom', mapZoom); if (lastFix) mapFollow(lastFix, true); else lmap.zoomTo(mapZoom); };
  $('z-in').onclick = () => zoom(1);
  $('z-out').onclick = () => zoom(-1);
  // push trail updates at most once a second
  setInterval(() => {
    if (!trailDirty || !lmap.getSource('trail')) return;
    trailDirty = false;
    const { frac } = lineFractions(trail.map((q) => q[0]));
    setGradientRoute(lmap, 'trail', trail.map((q) => q[0]), trail.map((q, i) => [frac[i], leanColor(q[1])]));
  }, 1000);
}
let savePosT = 0;
function mapFollow(p, instant = false) {
  if (!lmap) return;
  const H = $('mapwrap').clientHeight;
  const head = opts.course ? (live.heading ?? 0) : 0;
  $('rider').firstChild.style.transform = `rotate(${opts.course ? 0 : (live.heading ?? 0)}deg)`;
  // padding pushes the rider into the lower part of the map so the road ahead shows
  lmap.easeTo({
    center: [p.lon, p.lat], bearing: head, zoom: mapZoom, pitch: opts.course ? 40 : 0,
    padding: { top: Math.round(H * 0.44), bottom: 0, left: 0, right: 0 },
    duration: instant ? 0 : 950, easing: (t) => t,
  });
  if (!demo && performance.now() - savePosT > 30000) { savePosT = performance.now(); store.set('lastPos', [p.lat, p.lon]); }
}
// live trail: the last ~10 minutes, drawn as one line with a smooth colour blend
function trailAdd(p, lean) {
  trail.push([[p.lon, p.lat], lean]);
  if (trail.length > 600) trail.splice(0, trail.length - 600);
  trailDirty = true; trailPrev = p;
}
function trailClear() { trail = []; trailPrev = null; trailDirty = true; }

// ---------------- gauge (tachometer style) ----------------
const GX = 160, GY = 172, GR = 150, GMAX = 64, RED = 45;
const gp = (a, r = GR) => [GX + r * Math.sin(a * Math.PI / 180), GY - r * Math.cos(a * Math.PI / 180)];
function arc(a0, a1, r = GR) {
  const [x0, y0] = gp(a0, r), [x1, y1] = gp(a1, r);
  return `M${x0.toFixed(1)},${y0.toFixed(1)} A${r},${r} 0 0 ${a1 > a0 ? 1 : 0} ${x1.toFixed(1)},${y1.toFixed(1)}`;
}
function initGauge() {
  let t = `<path d="${arc(-GMAX, GMAX)}" fill="none" stroke="#0b0b0b" stroke-width="2"/>`;
  for (const sgn of [-1, 1]) t += `<path d="${arc(sgn * RED, sgn * GMAX, GR - 5)}" fill="none" stroke="#d6001c" stroke-width="7"/>`;
  for (let a = -60; a <= 60; a += 2) {
    const major = a % 10 === 0, red = Math.abs(a) >= RED;
    const [x0, y0] = gp(a, GR - 1), [x1, y1] = gp(a, GR - (major ? 16 : 8));
    t += `<line x1="${x0.toFixed(1)}" y1="${y0.toFixed(1)}" x2="${x1.toFixed(1)}" y2="${y1.toFixed(1)}" stroke="${red ? '#d6001c' : '#0b0b0b'}" stroke-width="${major ? 3 : 1.4}"/>`;
    if (major) { const [tx, ty] = gp(a, GR - 30); t += `<text x="${tx.toFixed(1)}" y="${(ty + 6).toFixed(1)}" text-anchor="middle"${red ? ' style="fill:#d6001c"' : ''}>${Math.abs(a)}</text>`; }
  }
  $('g-ticks').innerHTML = t;
  $('g-maxL').setAttribute('fill', '#d6001c'); $('g-maxR').setAttribute('fill', '#d6001c');
}
function drawGauge(lean, maxL, maxR) {
  const a = Math.max(-GMAX, Math.min(GMAX, lean));
  const f = $('g-fill');
  f.setAttribute('d', Math.abs(a) < 0.5 ? '' : arc(0, a, GR - 48));
  f.setAttribute('stroke', Math.abs(a) >= RED ? '#d6001c' : '#0b0b0b');
  const ml = Math.min(GMAX, maxL), mr = Math.min(GMAX, maxR);
  const pl = gp(-ml, GR + 12), pr = gp(mr, GR + 12);
  $('g-maxL').setAttribute('transform', `translate(${pl[0]},${pl[1]}) rotate(${-ml + 180})`);
  $('g-maxR').setAttribute('transform', `translate(${pr[0]},${pr[1]}) rotate(${mr + 180})`);
  $('g-maxL').style.opacity = ml > 1 ? 1 : 0; $('g-maxR').style.opacity = mr > 1 ? 1 : 0;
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
  const side = L <= -1 ? 'LEFT' : L >= 1 ? 'RIGHT' : '';
  const sideEl = $('lean-side');
  if (sideEl.dataset.v !== side) { sideEl.dataset.v = side; sideEl.textContent = side; sideEl.style.visibility = side ? 'visible' : 'hidden'; }
  drawGauge(live.disp, maxL, maxR);
  if (frame % 10) return;
  const now = new Date(); $('clock').textContent = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  $('max-l').textContent = Math.round(maxL) + '°';
  $('max-r').textContent = Math.round(maxR) + '°';
  if (rec) {
    $('s-avg').textContent = rec.moving > 5 ? fmt.kmh(rec.dist / rec.moving) : '0';
    $('s-km').textContent = fmt.km(rec.dist);
    $('s-time').textContent = fmt.dur(rec.demo ? live.lastT - rec.t0 : (Date.now() - rec.start) / 1000);
  }
  // chips
  const gAge = (performance.now() - live.gpsT) / 1000;
  if (live.gps && gAge < 5) setChip('c-gps', `GPS ${Math.round(live.gps.accuracy)}m`, live.gps.accuracy < 15 ? 'ok' : 'warn');
  else if (sensorsStarted || demo) setChip('c-gps', 'GPS …', 'warn');
  const mAge = (performance.now() - hub.lastMotion) / 1000;
  // only shown when something is wrong
  const sensBad = !(live.motionSeen && mAge < 1) && sensorsStarted;
  if (sensBad) setChip('c-sens', 'No motion data', 'bad');
  $('c-sens').hidden = !sensBad;
  const c = demo ? activeCal : cal;
  if (!c) setChip('c-cal', 'Not calibrated', 'bad');
  else setChip('c-cal', c.fwdSource === 'guess' ? 'Learning mount' : 'Cal OK', c.fwdSource === 'guess' ? 'warn' : 'ok');
  $('c-rec').hidden = !rec; $('c-demo').hidden = !demo;
  if (demo) $('btn-enable').hidden = true;
  if (opts.debug && est) {
    const o = est.out;
    $('debug').textContent = `lean   ${o.lean.toFixed(1)}\ngps×yaw ${o.kin.toFixed(1)}\ngravity ${o.acc.toFixed(1)}\ngyro fix r${(est.rollBias * 57.3).toFixed(1)} y${(est.yawBias * 57.3).toFixed(1)}°/s\nroll/s ${o.rollRate.toFixed(0)}  yaw/s ${o.yawRate.toFixed(0)}\nspeed  ${(live.speed * 3.6).toFixed(0)} km/h\nlong g ${o.alongG.toFixed(2)}  lat g ${o.latG.toFixed(2)}`;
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
  trailClear();
  $('btn-start').hidden = true; $('btn-stop').hidden = false;
  if (opts.awake) awake.on();
  if (!isDemo) {
    db.persist();
    // autosave the ride in progress, so closing the app or a crash loses at most a few seconds
    rec.saver = setInterval(saveLiveNow, 10000);
  }
}
function saveLiveNow() { if (rec && !rec.demo) db.saveLive(stripRec(rec)).catch(() => {}); }
addEventListener('pagehide', saveLiveNow);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') saveLiveNow(); });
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
  resetStats();
  if (r.demo) return; // demo rides are never saved
  const ride = { ...stripRec(r) };
  if (ride.samples.length < 20) { toast('Ride too short, not saved'); db.clearLive(); return; }
  const sum = summarize(ride);
  await db.saveRide(ride, sum);
  await db.clearLive();
  toast(`Saved: ${fmt.km(sum.distance)} km, max lean ${Math.round(sum.maxLeanL)}° L / ${Math.round(sum.maxLeanR)}° R`, 4000);
  renderRides();
}

function resetStats() {
  $('s-avg').textContent = '0'; $('s-km').textContent = '0.00'; $('s-time').textContent = '0:00';
  $('max-l').textContent = '0°'; $('max-r').textContent = '0°';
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
function stopDemoIfAny() {
  if (!demo) return;
  hub.stopDemo(); demo = null; est = null;
  // clear everything the demo left on screen and go back to the real position
  Object.assign(live, { lean: 0, disp: 0, gps: null, gpsT: 0, speed: 0, heading: null });
  lastFix = null; trailClear(); resetStats();
  $('rider').firstChild.style.transform = '';
  const p = store.get('lastPos', null);
  if (lmap && p) lmap.jumpTo({ center: [p[1], p[0]], bearing: 0 });
  if (cal) makeEstimator(cal);
  if (sensorsStarted) { sensorsStarted = false; startSensors(false); }
}
function startDemo(fast) {
  if (rec) { toast('Stop the current ride first'); return; }
  showView('v-ride');
  sensorsStarted = false;
  demo = { phase: '', still: { acc: [], gyro: [] }, rock: [], fast };
  est = null; activeCal = null; trailClear(); lastFix = null;
  toast('Demo on road 395 by Ramat Raziel: calibrating first…', 5000);
  hub.startDemo({ path: ROAD_395, vibAmp: 3, engine: true, speedup: fast ? 4 : 1 }, (ph) => {
    demo.phase = ph;
    if (ph === 'ride') {
      let c = calibrateUpright(demo.still.acc, demo.still.gyro);
      const c2 = calibrateRock(c, demo.rock);
      if (!c2.error) c = c2;
      makeEstimator(c);
      startRide(true);
      toast(`Demo calibrated: mount twist ${c.quality.twistDeg?.toFixed(0) ?? '?'}°. Riding…`);
    }
    if (ph === 'end') { stopRide().then(() => { stopDemoIfAny(); toast('Demo finished. Demo rides are not saved.'); }); }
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
  document.body.classList.toggle('on-ride', id === 'v-ride');
  document.querySelectorAll('.view').forEach((v) => v.classList.toggle('on', v.id === id));
  document.querySelectorAll('.tabs button[data-v]').forEach((b) => b.classList.toggle('on', b.dataset.v === id));
  if (id === 'v-rides') renderRides();
  if (id === 'v-settings') { renderCal(); renderLive(); }
  if (id === 'v-ride' && lmap) setTimeout(() => { lmap.resize(); if (lastFix) mapFollow(lastFix, true); }, 50);
}
document.querySelectorAll('.tabs button[data-v]').forEach((b) => (b.onclick = () => showView(b.dataset.v)));

// ---------------- rides list ----------------
async function renderRides() {
  let list = [];
  try { list = await db.listSummaries(); } catch { $('ride-list').innerHTML = '<p class="empty">Storage is not available in this browser mode.</p>'; return; }
  const real = list.filter((s) => !s.demo);
  const tot = real.reduce((a, s) => a + s.distance, 0);
  const best = real.reduce((a, s) => Math.max(a, s.maxLeanL, s.maxLeanR), 0);
  $('totals').textContent = real.length ? `${real.length} ride${real.length === 1 ? '' : 's'} · ${fmt.km(tot)} km · best lean ${Math.round(best)}°` : list.length ? 'Only demo rides so far' : '';
  if (!list.length) { $('ride-list').innerHTML = '<div class="empty">No rides yet.<br>Tap the red record button on the Ride screen to record one.</div>'; return; }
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
$('o-mapstyle').value = opts.mapstyle;
$('o-smooth').value = opts.smooth;
$('o-smooth').onchange = (e) => { opts.smooth = e.target.value; store.set('opts', opts); };
$('o-mapstyle').onchange = (e) => { opts.mapstyle = e.target.value; store.set('opts', opts); if (lmap) setMapStyle(lmap, opts.mapstyle); };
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
  wiz(`<div class="wt"><div class="stepn">Step 1 of 2</div><h2>Hold the bike upright</h2>
    <p>Phone in its mount. Sit on the bike, feet down, and hold it straight up, not on the side stand.</p>
    <p class="muted">Then tap the button and stay still for 2 seconds. Engine off is best; idling is fine.</p></div>
    <div class="wa">${err ? `<p class="err">${esc(err)}</p>` : ''}
    <button id="k1" class="primary big">Zero lean now</button></div>`);
  $('k1').onclick = () => {
    const acc = [], gyro = []; const t0 = performance.now();
    wiz(`<div class="wt"><div class="stepn">Step 1 of 2</div><h2>Keep still…</h2></div><div class="wa"><div class="bigtxt" id="kc">2.0</div></div>`);
    calSink = (a, g) => { acc.push(a); gyro.push(g); };
    const tm = setInterval(() => {
      const left = 2 - (performance.now() - t0) / 1000;
      const kc = $('kc'); if (kc) kc.textContent = Math.max(0, left).toFixed(1);
      if (left > 0) return;
      clearInterval(tm); calSink = null;
      if (acc.length < 30) return step1('Not enough sensor data arrived. Is motion access allowed?');
      const c = calibrateUpright(acc, gyro);
      if (c.quality.spread > 2) return step1('Too much movement. Hold the bike as still as you can and try again.');
      if (Math.abs(c.quality.gMag - 9.81) > 1) return step1('Readings look odd. Make sure the bike is not moving and try again.');
      // keep a learned forward direction if the mount has not moved much
      if (cal && cal.fwdSource !== 'guess' && v3.dot(cal.up, c.up) > Math.cos(4 / DEG)) { c.fwd = cal.fwd; c.fwdSource = cal.fwdSource; c.gyroSign = cal.gyroSign; c.gyroScale = cal.gyroScale; c.quality = { ...cal.quality, ...c.quality }; }
      saveCal(c);
      step2();
    }, 100);
  };
}
function step2(err = '') {
  wiz(`<div class="wt"><div class="stepn">Step 2 of 2</div><h2>Rock the bike</h2>
    <p>Tap start, then lean the bike gently to the <b>left</b> (about a hand’s width), then to the <b>right</b>, then back upright.</p>
    <p class="muted">This measures how the phone is twisted in its mount.</p></div>
    <div class="wa">${err ? `<p class="err">${esc(err)}</p>` : ''}
    <button id="k2" class="primary big">Start</button>
    <button id="k2s" class="big">Skip, learn it while riding</button></div>`);
  $('k2s').onclick = () => done('Zeroed. The mount direction will be learned in the first minute of riding: ride straight, accelerate and brake normally.');
  $('k2').onclick = () => {
    const samples = []; const t0 = performance.now();
    wiz(`<div class="wt"><div class="stepn">Step 2 of 2</div><h2>Lean left, then right</h2>
      <div class="seen"><span id="kl">Left</span><span id="kr">Right</span></div></div>
      <div class="wa"><div class="tilt"><i id="kt"></i><span style="left:0">left</span><span style="right:0">right</span></div>
      <button id="k2d" class="big">Done</button></div>`);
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
      const side = ph >= 2 ? 1 : -1; // after coming back from the left lean, any tilt is the right lean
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
  wiz(`<div class="wt"><div class="stepn">All set</div><h2>Calibrated</h2><p>${esc(msg)}</p><p class="muted">Lean should now read 0° with the bike upright. It is saved for future rides.</p></div><div class="wa"><button id="k3" class="primary big">Finish</button></div>`);
  $('k3').onclick = () => { $('calib').hidden = true; renderCal(); showView('v-ride'); };
}
function saveCal(c) { cal = c; store.set('cal', c); makeEstimator(c); }

// ---------------- boot ----------------
async function recoverLive() {
  try {
    const r = await db.getLive();
    if (r && !r.demo && r.samples && r.samples.length > 20) {
      r.name = 'Recovered ride';
      await db.saveRide(r, summarize(r));
      toast('An unfinished ride was recovered and saved', 4000);
    }
    await db.clearLive();
  } catch {}
}

// iOS home-screen apps sometimes report a viewport shorter than the screen,
// which leaves a dead band at the bottom. Size the app from the screen instead.
function fitHeight() {
  const standalone = navigator.standalone || matchMedia('(display-mode: standalone)').matches;
  let h = innerHeight;
  if (standalone && screen.height) {
    const land = matchMedia('(orientation: landscape)').matches;
    const sh = land ? Math.min(screen.width, screen.height) : Math.max(screen.width, screen.height);
    if (sh > h && sh - h < 140) h = sh;
  }
  document.documentElement.style.setProperty('--apph', h + 'px');
}
fitHeight();
addEventListener('resize', fitHeight);
addEventListener('orientationchange', () => setTimeout(fitHeight, 300));

function boot() {
  $('ver').textContent = `Lean prototype v${VERSION}`;
  document.body.classList.add('on-ride');
  initGauge(); drawGauge(0, 0, 0);
  try { initMap(); } catch (e) { console.warn('map failed', e); }
  loop();
  recoverLive();
  (async () => {
    await db.persist();
    if (await db.persisted()) $('store-status').textContent = 'Storage is marked permanent, so iOS will not clear it to free up space.';
    // demo rides are no longer kept; remove ones saved by earlier versions
    try { for (const s of await db.listSummaries()) if (s.demo) await db.deleteRide(s.id); } catch {}
  })();
  // Android/desktop: sensors can start without a tap. iOS: show a button.
  if (SensorHub.needsPermission()) $('btn-enable').hidden = false;
  else startSensors(false);
  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
  if (location.hash === '#demo') startDemo(true);
}
boot();
