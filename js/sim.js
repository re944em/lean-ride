// Ride simulator: produces raw phone sensor data (as an iPhone on a twisted
// handlebar mount would report it) plus the TRUE lean, so the fusion can be
// checked against ground truth. Used by the Node test and by the in-app demo.
import { G, RAD, v3 } from './fusion.js';

function rotAxis(axis, ang) { // rotation matrix (rows) about unit axis
  const [x, y, z] = v3.norm(axis), c = Math.cos(ang), s = Math.sin(ang), C = 1 - c;
  return [[c + x * x * C, x * y * C - z * s, x * z * C + y * s],
          [y * x * C + z * s, c + y * y * C, y * z * C - x * s],
          [z * x * C - y * s, z * y * C + x * s, c + z * z * C]];
}
const mv = (M, v) => [v3.dot(M[0], v), v3.dot(M[1], v), v3.dot(M[2], v)];
const mT = (M) => [[M[0][0], M[1][0], M[2][0]], [M[0][1], M[1][1], M[2][1]], [M[0][2], M[1][2], M[2][2]]];

// Simple seeded RNG so tests are repeatable
function rng(seed) { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; }
function gauss(r) { return Math.sqrt(-2 * Math.log(r() + 1e-12)) * Math.cos(2 * Math.PI * r()); }

// Mount: columns are device x,y,z expressed in the bike frame (f, l, u).
export function makeMount({ tiltBackDeg = 30, twistDeg = 12, rollDeg = 4 } = {}) {
  const tb = tiltBackDeg * RAD;
  let y = [Math.sin(tb), 0, Math.cos(tb)]; // top of screen: up, slightly forward
  let z = [-Math.cos(tb), 0, Math.sin(tb)]; // screen faces the rider
  const Rt = rotAxis([0, 0, 1], twistDeg * RAD), Rr = rotAxis([1, 0, 0], rollDeg * RAD);
  y = mv(Rr, mv(Rt, y)); z = mv(Rr, mv(Rt, z));
  const x = v3.cross(y, z);
  // device-from-bike: rows are device axes in bike coords
  return [x, y, z];
}

// Route: list of segments {len (m), R (m, + = left turn, 0 = straight), v (target m/s)}
export const DEMO_ROUTE = [
  { len: 250, R: 0, v: 22 }, { len: 120, R: 60, v: 17 }, { len: 150, R: 0, v: 24 },
  { len: 140, R: -55, v: 16 }, { len: 80, R: 0, v: 20 }, { len: 110, R: 45, v: 14 },
  { len: 60, R: -70, v: 18 }, { len: 300, R: 0, v: 27 }, { len: 160, R: -90, v: 21 },
  { len: 100, R: 0, v: 18 }, { len: 90, R: 35, v: 12 }, { len: 250, R: 0, v: 25 },
  { len: 180, R: 120, v: 23 }, { len: 120, R: -40, v: 13 }, { len: 400, R: 0, v: 26 },
  { len: 130, R: 55, v: 16 }, { len: 130, R: -55, v: 16 }, { len: 300, R: 0, v: 22 },
];

// Generator yielding samples at `hz`. Each sample:
//  {t, acc, gyro, gps?:{lat,lon,speed,heading,accuracy}, truth:{lean, v, x, y}}
// Phases: 'still' (upright), 'rock' (lean left then right), 'ride', 'stop'.
export function* simulate({
  hz = 60, mount = makeMount(), accSign = -1 /* iOS */, gyroUnits = 'deg',
  noise = true, vib = true, seed = 7, route = DEMO_ROUTE, laps = 1,
  start = { lat: 32.0853, lon: 34.7818 }, stillSec = 3, rockSec = 4, rock = true,
  gyroBias = [0.4, -0.3, 0.25], // deg/s
  path = null, // optional real road: [[lat, lon], ...]; overrides route and start
} = {}) {
  if (path) { yield* simulatePath({ hz, mount, accSign, gyroUnits, noise, vib, seed, path, stillSec, rockSec, rock, gyroBias }); return; }
  const r = rng(seed);
  const dt = 1 / hz;
  let t = 0, x = 0, y = 0, psi = Math.PI / 2, v = 0, phi = 0, phiPrev = 0;
  let nextGps = 0;
  const segs = [];
  for (let k = 0; k < laps; k++) segs.push(...route);
  const totalLen = segs.reduce((a, s) => a + s.len, 0);
  const segAt = (d) => { let acc = 0; for (const s of segs) { if (d < acc + s.len) return { s, off: d - acc }; acc += s.len; } return null; };
  let dist = 0;
  const gScale = gyroUnits === 'deg' ? 180 / Math.PI : 1;
  const Mdb = mount; // device-from-bike

  function sensors(phiNow, phiDot, psiDot, aFwd) {
    const sp = Math.sin(phiNow), cp = Math.cos(phiNow);
    // specific force in bike frame
    const fb = [aFwd, v * psiDot * cp + G * sp, -v * psiDot * sp + G * cp];
    const wb = [phiDot, psiDot * sp, psiDot * cp];
    let acc = v3.mul(mv(Mdb, fb), accSign);
    let gyro = v3.add(v3.mul(mv(Mdb, wb), gScale), gyroBias.map((b) => b * (gScale === 1 ? RAD : 1)));
    if (noise) {
      acc = acc.map((a) => a + gauss(r) * 0.08);
      gyro = gyro.map((g) => g + gauss(r) * 0.4 * (gScale === 1 ? RAD : 1));
    }
    if (vib && v > 0.5) {
      // engine vibration aliased into the 60 Hz stream
      const f1 = 2 * Math.PI * 11.3 * t, f2 = 2 * Math.PI * 23.7 * t;
      acc = acc.map((a, i) => a + 2.2 * Math.sin(f1 + i) + 1.0 * Math.sin(f2 + 2 * i));
      gyro = gyro.map((g, i) => g + (3 * Math.sin(f1 + 3 * i) + 1.5 * Math.sin(f2 + i)) * (gScale === 1 ? RAD : 1));
    }
    return { acc, gyro };
  }

  const toLatLon = () => ({
    lat: start.lat + (y / 6371000) * (180 / Math.PI),
    lon: start.lon + (x / (6371000 * Math.cos(start.lat * RAD))) * (180 / Math.PI),
  });

  // Phase 1: still
  for (; t < stillSec; t += dt) {
    const s = sensors(0, 0, 0, 0);
    const out = { t, ...s, phase: 'still', truth: { lean: 0, v: 0 } };
    if (t >= nextGps) { out.gps = { ...toLatLon(), speed: 0, heading: null, accuracy: 5 }; nextGps += 1; }
    yield out;
  }
  // Phase 2: rock left (negative) then right
  if (rock) {
    const t0 = t;
    for (; t < t0 + rockSec; t += dt) {
      const u = (t - t0) / rockSec;
      const amp = 8 * RAD;
      const ph = -amp * Math.sin(2 * Math.PI * u);
      const phd = -amp * 2 * Math.PI / rockSec * Math.cos(2 * Math.PI * u);
      const s = sensors(ph, phd, 0, 0);
      const out = { t, ...s, phase: 'rock', truth: { lean: ph / RAD, v: 0 } };
      if (t >= nextGps) { out.gps = { ...toLatLon(), speed: 0, heading: null, accuracy: 5 }; nextGps += 1; }
      yield out;
    }
  }
  // Phase 3: ride
  const rideStart = t;
  phiPrev = 0;
  let psiDotPrev = 0;
  while (dist < totalLen) {
    const cur = segAt(dist);
    const seg = cur.s;
    // look ahead 60 m for braking into slower segments
    const ahead = segAt(Math.min(totalLen - 1, dist + 60));
    const target = Math.min(seg.v, ahead ? ahead.s.v + (60 - 0) * 0.08 : seg.v);
    let aF = Math.max(-6, Math.min(3, (target - v) * 0.8));
    if (dist > totalLen - 80) aF = -Math.min(5, v * v / (2 * Math.max(5, totalLen - dist)) + 0.3);
    v = Math.max(0, v + aF * dt);
    if (dist < 2 && v < 0.5) v = 0.5;
    // curvature with 25 m transition into/out of arcs so lean is continuous
    const kSeg = seg.R ? 1 / seg.R : 0;
    const w = Math.min(1, cur.off / 25, (seg.len - cur.off) / 25);
    let kappa = kSeg * Math.max(0, w);
    // blend with the previous/next segment edges
    const psiDot = v * kappa;
    const psiDotS = psiDotPrev + (psiDot - psiDotPrev) * Math.min(1, dt / 0.25);
    psiDotPrev = psiDotS;
    phi = Math.atan(-v * psiDotS / G);
    const phiDot = (phi - phiPrev) / dt; phiPrev = phi;
    psi += psiDotS * dt;
    x += v * Math.cos(psi) * dt; y += v * Math.sin(psi) * dt;
    dist += v * dt;
    const s = sensors(phi, phiDot, psiDotS, aF);
    const out = { t, ...s, phase: 'ride', truth: { lean: phi / RAD, v, dist } };
    if (t >= nextGps) {
      const ll = toLatLon();
      const pn = noise ? 2.5 : 0;
      out.gps = {
        lat: ll.lat + (gauss(r) * pn) / 111320, lon: ll.lon + (gauss(r) * pn) / (111320 * Math.cos(start.lat * RAD)),
        speed: Math.max(0, v + (noise ? gauss(r) * 0.25 : 0)),
        heading: ((90 - psi / RAD) % 360 + 360) % 360, accuracy: 5,
      };
      nextGps += 1;
    }
    yield out;
    t += dt;
    if (t - rideStart > 3600) break;
  }
  // Phase 4: stopped
  const t1 = t;
  for (; t < t1 + 3; t += dt) {
    const s = sensors(0, 0, 0, 0);
    const out = { t, ...s, phase: 'stop', truth: { lean: 0, v: 0 } };
    if (t >= nextGps) { out.gps = { ...toLatLon(), speed: 0, heading: null, accuracy: 5 }; nextGps += 1; }
    yield out;
  }
}

// Turn a road polyline into a smooth drivable track: position, heading and
// curvature every metre, plus a speed profile a rider would use (slower in
// tight bends, braking before them, gentle acceleration out).
export function buildTrack(path, { vmax = 22, aLat = 4.6, aAcc = 2.2, aBrake = 3.5 } = {}) {
  const lat0 = path[0][0], lon0 = path[0][1], R = 6371000, c0 = Math.cos(lat0 * RAD);
  const P = path.map(([la, lo]) => [(lo - lon0) * RAD * R * c0, (la - lat0) * RAD * R]);
  // resample every 1 m
  const pts = [P[0]]; let carry = 0;
  for (let i = 1; i < P.length; i++) {
    const [x0, y0] = P[i - 1], [x1, y1] = P[i]; const L = Math.hypot(x1 - x0, y1 - y0);
    for (let d = 1 - carry; d <= L; d += 1) pts.push([x0 + (x1 - x0) * d / L, y0 + (y1 - y0) * d / L]);
    carry = (carry + L) % 1;
  }
  const smooth = (arr, w) => arr.map((_, i) => { let sx = 0, sy = 0, n = 0; for (let j = Math.max(0, i - w); j <= Math.min(arr.length - 1, i + w); j++) { sx += arr[j][0]; sy += arr[j][1]; n++; } return [sx / n, sy / n]; });
  let sm = smooth(smooth(pts, 6), 6);
  const n = sm.length;
  const psi = new Array(n);
  for (let i = 0; i < n; i++) { const a = sm[Math.max(0, i - 1)], b = sm[Math.min(n - 1, i + 1)]; psi[i] = Math.atan2(b[1] - a[1], b[0] - a[0]); }
  for (let i = 1; i < n; i++) { while (psi[i] - psi[i - 1] > Math.PI) psi[i] -= 2 * Math.PI; while (psi[i] - psi[i - 1] < -Math.PI) psi[i] += 2 * Math.PI; }
  const kap = psi.map((_, i) => { const a = Math.max(0, i - 3), b = Math.min(n - 1, i + 3); return (psi[b] - psi[a]) / Math.max(1, b - a); });
  const kS = kap.map((_, i) => { let s = 0, m = 0; for (let j = Math.max(0, i - 5); j <= Math.min(n - 1, i + 5); j++) { s += kap[j]; m++; } return s / m; });
  const v = kS.map((k) => Math.min(vmax, Math.sqrt(aLat / Math.max(1e-4, Math.abs(k)))));
  v[0] = 0; v[n - 1] = 0;
  for (let i = 1; i < n; i++) v[i] = Math.min(v[i], Math.sqrt(v[i - 1] ** 2 + 2 * aAcc));
  for (let i = n - 2; i >= 0; i--) v[i] = Math.min(v[i], Math.sqrt(v[i + 1] ** 2 + 2 * aBrake));
  return { lat0, lon0, c0, x: sm.map((p) => p[0]), y: sm.map((p) => p[1]), psi, kappa: kS, v, length: n - 1 };
}

function* simulatePath({ hz, mount, accSign, gyroUnits, noise, vib, seed, path, stillSec, rockSec, rock, gyroBias }) {
  const tr = buildTrack(path);
  const at = (arr, s) => { const i = Math.max(0, Math.min(tr.length - 1, Math.floor(s))), f = Math.max(0, Math.min(1, s - i)); return arr[i] + (arr[Math.min(tr.length, i + 1)] - arr[i]) * f; };
  const R = 6371000;
  const ll = (s) => ({ lat: tr.lat0 + at(tr.y, s) / R / RAD, lon: tr.lon0 + at(tr.x, s) / (R * tr.c0) / RAD });
  // reuse the generic generator for the still and rock phases at the road start
  const head = simulate({ hz, mount, accSign, gyroUnits, noise, vib, seed, route: [], start: ll(0), stillSec, rockSec, rock, gyroBias });
  let t = 0;
  for (const s of head) { if (s.phase === 'stop') break; t = s.t; yield s; }
  // ride along the road, reusing the same sensor model
  const r = rng(seed + 1), dt = 1 / hz, gScale = gyroUnits === 'deg' ? 180 / Math.PI : 1;
  let s = 0, v = 0, phiPrev = 0, psiDotPrev = 0, nextGps = Math.ceil(t), t0 = t + dt;
  t = t0;
  const sensors = (phiNow, phiDot, psiDot, aFwd) => {
    const sp = Math.sin(phiNow), cp = Math.cos(phiNow);
    const fb = [aFwd, v * psiDot * cp + G * sp, -v * psiDot * sp + G * cp];
    const wb = [phiDot, psiDot * sp, psiDot * cp];
    let acc = v3.mul(mv(mount, fb), accSign);
    let gyro = v3.add(v3.mul(mv(mount, wb), gScale), gyroBias.map((b) => b * (gScale === 1 ? RAD : 1)));
    if (noise) { acc = acc.map((a) => a + gauss(r) * 0.08); gyro = gyro.map((g) => g + gauss(r) * 0.4 * (gScale === 1 ? RAD : 1)); }
    if (vib && v > 0.5) {
      const f1 = 2 * Math.PI * 11.3 * t, f2 = 2 * Math.PI * 23.7 * t;
      acc = acc.map((a, i) => a + 2.2 * Math.sin(f1 + i) + 1.0 * Math.sin(f2 + 2 * i));
      gyro = gyro.map((g, i) => g + (3 * Math.sin(f1 + 3 * i) + 1.5 * Math.sin(f2 + i)) * (gScale === 1 ? RAD : 1));
    }
    return { acc, gyro };
  };
  while (s < tr.length - 0.5 && t - t0 < 1800) {
    const vt = Math.max(1.2, at(tr.v, s + v * 0.3)); // profile speed slightly ahead
    const aF = Math.max(-5, Math.min(3, (vt - v) * 1.2));
    v = Math.max(0.5, v + aF * dt);
    if (s > tr.length - 15) v = Math.max(0.5, Math.min(v, Math.sqrt(2 * 3 * Math.max(0, tr.length - s))));
    const psiDot = v * at(tr.kappa, s);
    const psiDotS = psiDotPrev + (psiDot - psiDotPrev) * Math.min(1, dt / 0.15); psiDotPrev = psiDotS;
    const phi = Math.atan(-v * psiDotS / G); const phiDot = (phi - phiPrev) / dt; phiPrev = phi;
    s += v * dt;
    const sn = sensors(phi, phiDot, psiDotS, aF);
    const out = { t, ...sn, phase: 'ride', truth: { lean: phi / RAD, v, dist: s } };
    if (t >= nextGps) {
      const p = ll(s), pn = noise ? 1.2 : 0, psi = at(tr.psi, s);
      out.gps = { lat: p.lat + (gauss(r) * pn) / 111320, lon: p.lon + (gauss(r) * pn) / (111320 * tr.c0), speed: Math.max(0, v + (noise ? gauss(r) * 0.25 : 0)), heading: ((90 - psi / RAD) % 360 + 360) % 360, accuracy: 5 };
      nextGps += 1;
    }
    yield out;
    t += dt;
  }
  v = 0;
  const end = ll(tr.length), t1 = t;
  for (; t < t1 + 3; t += dt) {
    const sn = sensors(0, 0, 0, 0);
    const out = { t, ...sn, phase: 'stop', truth: { lean: 0, v: 0 } };
    if (t >= nextGps) { out.gps = { ...end, speed: 0, heading: null, accuracy: 5 }; nextGps += 1; }
    yield out;
  }
}
