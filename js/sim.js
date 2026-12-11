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
} = {}) {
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
