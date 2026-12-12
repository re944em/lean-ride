// Lean-angle math. Pure functions and classes, no DOM, so it runs in Node tests too.
//
// Frames
//   device frame: the phone's own x/y/z axes, as DeviceMotionEvent reports them.
//   bike frame:   f = forward, l = left, u = up (when the bike is upright).
// Conventions
//   lean (phi) is positive when the bike leans RIGHT, negative when it leans LEFT.
//   "specific force" a = what an accelerometer measures under the W3C convention:
//   at rest it points UP with 9.81 m/s^2. iOS reports the opposite sign; we learn
//   that sign (cal.s) instead of trusting the platform.

export const G = 9.80665;
export const DEG = 180 / Math.PI;
export const RAD = Math.PI / 180;
const MAXLEAN = 75 * Math.PI / 180;
const clamp = (x, m) => Math.max(-m, Math.min(m, x));

export const v3 = {
  add: (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]],
  sub: (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]],
  mul: (a, k) => [a[0] * k, a[1] * k, a[2] * k],
  dot: (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
  cross: (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]],
  len: (a) => Math.hypot(a[0], a[1], a[2]),
  norm: (a) => { const n = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / n, a[1] / n, a[2] / n]; },
  // component of a perpendicular to unit vector u
  perp: (a, u) => { const d = a[0] * u[0] + a[1] * u[1] + a[2] * u[2]; return [a[0] - d * u[0], a[1] - d * u[1], a[2] - d * u[2]]; },
};

const mean = (arr) => {
  const s = [0, 0, 0];
  for (const a of arr) { s[0] += a[0]; s[1] += a[1]; s[2] += a[2]; }
  return v3.mul(s, 1 / Math.max(1, arr.length));
};

// Centred moving average over +-w samples (beats engine / road vibration).
function smoothVecs(arr, w) {
  const out = new Array(arr.length);
  const s = [0, 0, 0]; let lo = 0, hi = -1;
  for (let i = 0; i < arr.length; i++) {
    const a = Math.max(0, i - w), b = Math.min(arr.length - 1, i + w);
    while (hi < b) { hi++; s[0] += arr[hi][0]; s[1] += arr[hi][1]; s[2] += arr[hi][2]; }
    while (lo < a) { s[0] -= arr[lo][0]; s[1] -= arr[lo][1]; s[2] -= arr[lo][2]; lo++; }
    out[i] = v3.mul(s, 1 / (hi - lo + 1));
  }
  return out;
}

// Principal direction of a set of vectors (axis of a line, sign arbitrary).
function principalAxis(vecs) {
  const M = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (const c of vecs) for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) M[i][j] += c[i] * c[j];
  let x = [1, 0.3, 0.2];
  for (let k = 0; k < 60; k++) {
    x = v3.norm([v3.dot(M[0], x), v3.dot(M[1], x), v3.dot(M[2], x)]);
  }
  return x;
}

// Guess a forward axis when we have nothing better: a phone on a handlebar mount
// faces the rider, so the screen normal (+z) points backwards.
export function guessForward(up) {
  let f = v3.perp([0, 0, -1], up);
  if (v3.len(f) < 0.3) f = v3.perp([0, 1, 0], up);
  return v3.norm(f);
}

export function isIOS() {
  return typeof navigator !== 'undefined' && /iPhone|iPad|iPod/.test(navigator.userAgent || '');
}

// ---------------------------------------------------------------------------
// Calibration
// Step 1 ("zero"): bike upright and still for ~2 s. Gives up vector, accel sign,
//          gyro bias.
// Step 2 ("rock"): rider leans the bike gently LEFT, then RIGHT. The axis the
//          bike rotates about IS the bike's roll (forward) axis, so this gives
//          the mount twist without riding. It also checks the gyro's sign and units.
// If step 2 is skipped, forward is guessed and refined on the ride from
// straight-line acceleration and braking.
// ---------------------------------------------------------------------------

export function calibrateUpright(accSamples, gyroSamples) {
  const m = mean(accSamples);
  const mag = v3.len(m);
  // Spread check: was the bike actually held still? Measured on a 0.3 s
  // average so engine vibration (fast, zero-mean) doesn't count as movement.
  let spread = 0;
  for (const a of smoothVecs(accSamples, 9)) spread = Math.max(spread, v3.len(v3.sub(a, m)));
  const mh = v3.norm(m);
  // The rider must be able to read the screen, so true "up" has a positive
  // component on the screen's top edge (+y) and/or its face (+z).
  const hint = mh[1] + mh[2];
  let s;
  if (Math.abs(hint) > 0.25) s = hint > 0 ? 1 : -1;
  else s = isIOS() ? -1 : 1;
  const up = v3.mul(mh, s);
  const gyroBias = mean(gyroSamples);
  return {
    s, up, gyroBias,
    fwd: guessForward(up), fwdSource: 'guess',
    gyroSign: 1, gyroScale: RAD, // raw deg/s by spec
    quality: { gMag: mag, spread },
    ts: Date.now(),
  };
}

// rock: arrays of {t, acc:[x,y,z], gyro:[x,y,z]} recorded while the rider
// leans left first, then right. Returns updated calibration or {error}.
export function calibrateRock(cal, samples) {
  if (!samples.length) return { error: 'No motion data was recorded.' };
  const u0 = cal.up;
  // smooth the accelerometer hard (two passes of a ~0.4 s average): rocking the
  // bike is slow, engine and road vibration are fast
  const sm = smoothVecs(smoothVecs(samples.map((x) => x.acc), 12), 12).map((a) => v3.mul(v3.norm(a), cal.s));
  const cs = sm.map((u) => v3.cross(u0, u));
  const mags = cs.map((c) => v3.len(c));
  const maxMag = Math.max(...mags);
  if (maxMag < Math.sin(3 * RAD)) return { error: 'The bike did not lean enough. Lean it about 5 to 10 degrees each way.' };
  // Roll axis from the big tilts only, so a small nod or wobble can't skew it.
  const crosses = cs.filter((c, i) => mags[i] > Math.max(Math.sin(2.5 * RAD), 0.4 * maxMag));
  if (crosses.length < 10) return { error: 'The bike did not lean enough. Lean it about 5 to 10 degrees each way.' };
  let axis = principalAxis(crosses);
  // Left or right is decided by the first BIG lean along that axis (the rider
  // leans left first). Small movements before it, like a nod, are ignored.
  let proj = cs.map((c) => v3.dot(c, axis));
  // A hand or a rider swaying the phone sideways looks to the accelerometer
  // like a tilt. The gyro doesn't see sway, so blend it in: fit how the gyro's
  // roll rate maps onto the tilt (sign and units unknown), then follow the gyro
  // over short times and the accelerometer only over long ones.
  if (samples.every((x) => x.gyro && x.gyro.every(Number.isFinite))) {
    const ax = v3.norm(v3.perp(axis, u0));
    const gs = smoothVecs(smoothVecs(samples.map((x) => v3.sub(x.gyro, cal.gyroBias)), 12), 12).map((g) => v3.dot(g, ax));
    let sxy = 0, sxx = 0;
    for (let i = 1; i < proj.length; i++) {
      const dt = samples[i].t - samples[i - 1].t; if (!(dt > 0 && dt < 0.25)) continue;
      const x = gs[i] * dt; sxy += x * (proj[i] - proj[i - 1]); sxx += x * x;
    }
    if (sxx > 0) {
      const k = sxy / sxx, f = [proj[0]];
      for (let i = 1; i < proj.length; i++) {
        const dt = samples[i].t - samples[i - 1].t, ok = dt > 0 && dt < 0.25;
        const v = f[i - 1] + (ok ? k * gs[i] * dt : 0);
        f.push(v + (proj[i] - v) * Math.min(1, ok ? dt / 2 : 1));
      }
      proj = f;
    }
  }
  const big = Math.max(Math.sin(3 * RAD), 0.35 * Math.max(...proj.map(Math.abs)));
  const firstIdx = proj.findIndex((d) => Math.abs(d) > big);
  if (proj[firstIdx] < 0) { axis = v3.mul(axis, -1); proj = proj.map((d) => -d); }
  // peak of that first (left) lean
  let peak = firstIdx, peakMag = proj[firstIdx];
  for (let i = firstIdx; i < proj.length && proj[i] > 0; i++) if (proj[i] > peakMag) { peakMag = proj[i]; peak = i; }
  // It must also have leaned the other way (right) afterwards, or the recording
  // is incomplete and left/right can't be trusted.
  const rightMax = -Math.min(0, ...proj.slice(peak));
  if (rightMax < Math.max(Math.sin(2.5 * RAD), 0.3 * peakMag)) return { error: 'Lean left first, then right, then back to upright, about 10 degrees each way.' };
  const fwd = v3.norm(v3.perp(axis, u0));
  const accAngle = Math.asin(Math.min(1, peakMag)) * DEG;

  // Gyro: integrate raw roll rate up to the peak. Left lean = negative roll.
  let gInt = 0;
  for (let i = 1; i <= peak; i++) {
    const dt = samples[i].t - samples[i - 1].t;
    gInt += v3.dot(v3.sub(samples[i].gyro, cal.gyroBias), fwd) * dt;
  }
  // Sign check over the WHOLE recording: the gyro roll rate must move with the
  // (smoothed) tilt angle's rate. Uses every sample, so one shaky moment can't flip it.
  const tilt = sm.map((u) => Math.asin(Math.max(-1, Math.min(1, v3.dot(v3.cross(u0, u), axis)))));
  let corr = 0;
  for (let i = 1; i < sm.length; i++) {
    const dt = samples[i].t - samples[i - 1].t; if (!(dt > 0)) continue;
    corr += v3.dot(v3.sub(samples[i].gyro, cal.gyroBias), fwd) * (tilt[i] - tilt[i - 1]);
  }
  // leaning left raises tilt (up x upNow along +forward) while roll is negative
  const gyroSign = corr !== 0 ? (corr > 0 ? -1 : 1) : (gInt < 0 ? 1 : -1);
  // Units: spec says deg/s; some browsers have reported rad/s.
  const ratio = accAngle / Math.max(1e-6, Math.abs(gInt));
  const gyroScale = ratio > 35 && ratio < 85 ? 1 : RAD; // only if clearly rad/s (57x)
  const gyroAngle = Math.abs(gInt) * (gyroScale === 1 ? DEG : 1);
  return {
    ...cal, fwd, fwdSource: 'rock', gyroSign, gyroScale,
    quality: { ...cal.quality, rockAccDeg: accAngle, rockGyroDeg: gyroAngle, twistDeg: Math.acos(Math.max(-1, Math.min(1, v3.dot(fwd, guessForward(u0))))) * DEG },
    ts: Date.now(),
  };
}

// Live guide for the rock step: a smooth, SIGNED tilt for the on-screen slider
// and the left -> right -> back progress. The side is fixed by the direction
// of the first lean (which the rider is told is LEFT), so a slow return can
// never flip the reading to the wrong side.
export class RockTracker {
  constructor(cal) { this.cal = cal; this.u = cal.up.slice(); this.aL1 = null; this.aL2 = null; this.wL1 = [0, 0, 0]; this.wL2 = [0, 0, 0]; this.score = 0; this.dir = null; this.peak = 0; this.phase = 0; this.t4 = null; this.lastT = null; this.signed = 0; }
  // Gravity direction tracked with the gyro (smooth, instant) and pulled slowly
  // to the low-passed accelerometer (no drift, no vibration). Gyro sign
  // conventions differ between phones, so the sign is checked continuously
  // against how the (smoothed) gravity direction actually moves.
  push(acc, gyro, t) {
    const aN = v3.norm(v3.mul(acc, this.cal.s));
    const dt = this.lastT == null ? 0 : Math.max(0, Math.min(0.1, t - this.lastT)); this.lastT = t;
    if (!this.aL1) { this.aL1 = this.cal.up.slice(); this.aL2 = this.cal.up.slice(); }
    const kL = Math.min(1, dt / 0.15);
    const lp = (y, x) => { y[0] += (x[0] - y[0]) * kL; y[1] += (x[1] - y[1]) * kL; y[2] += (x[2] - y[2]) * kL; };
    const aPrev = this.aL2.slice();
    lp(this.aL1, aN); lp(this.aL2, this.aL1);
    const hasG = gyro && gyro.every(Number.isFinite);
    if (hasG) {
      const w = v3.mul(v3.sub(gyro, this.cal.gyroBias || [0, 0, 0]), this.cal.gyroScale || RAD);
      lp(this.wL1, w); lp(this.wL2, this.wL1);
      // with the right sign, gravity moves as du/dt = -w x u
      this.score += v3.dot(v3.sub(this.aL2, aPrev), v3.mul(v3.cross(this.wL2, this.aL2), -dt));
      const sg = this.score >= 0 ? 1 : -1;
      const pred = v3.sub(this.u, v3.mul(v3.cross(w, this.u), sg * dt));
      this.u = v3.norm(v3.add(pred, v3.mul(v3.sub(v3.norm(this.aL2), pred), Math.min(1, dt / 1.5))));
    } else {
      this.u = v3.norm(this.aL2);
    }
    const c = v3.cross(this.cal.up, this.u);
    const ang = Math.asin(Math.min(1, v3.len(c))) * DEG;
    // The first clear lean is LEFT. Its direction is taken at its deepest point,
    // and a small movement that goes back before reaching 5 degrees (a nod, a
    // wobble) is forgotten instead of being taken as the left lean.
    if (this.phase <= 1 && ang > 4 && ang > this.peak) { this.peak = ang; this.dir = v3.norm(c); this.phase = 1; }
    if (this.phase === 1 && ang < 2 && this.peak < 5) { this.phase = 0; this.dir = null; this.peak = 0; }
    const signed = this.dir ? -Math.asin(Math.max(-1, Math.min(1, v3.dot(c, this.dir)))) * DEG : -ang;
    this.signed = signed;
    if (this.phase === 1 && this.peak >= 5 && signed > -0.4 * this.peak) this.phase = 2;
    else if (this.phase === 2 && signed > 4) this.phase = 3;
    else if (this.phase === 3 && signed < 1.5) { this.phase = 4; this.t4 = t; }
    else if (this.phase === 4 && signed > 3) { this.phase = 3; this.t4 = null; }
    const done = this.phase === 4 && t - this.t4 > 0.6;
    return { signed, phase: this.phase, done };
  }
}

// ---------------------------------------------------------------------------
// Live estimator: complementary filter.
//   predict: integrate gyro roll rate (fast, no vibration lag, but drifts)
//   correct toward a reference:
//     at speed:    kinematic lean  atan(v * yawRate / g)   (GPS speed x gyro yaw)
//     near stop:   gravity tilt from the accelerometer
// The accelerometer alone reads ~0 in a steady corner (the bike leans exactly
// along the resultant force), which is why it is only trusted near standstill.
// ---------------------------------------------------------------------------

export class LeanEstimator {
  constructor(cal, opts = {}) {
    this.tauSpeed = opts.tauSpeed ?? 2.0; // s, pull toward kinematic ref at speed
    this.tauStill = opts.tauStill ?? 0.3; // s, pull toward gravity at standstill
    this.tauYaw = opts.tauYaw ?? 0.06;
    this.setCal(cal);
    this.phi = 0;
    this.rollBias = 0; this.yawBias = 0; this.yawInt = 0; this.hdgPrev = null; this.hdgPrevT = -1e9;
    this.aF1 = null; this.aF = null; this.wF1 = [0, 0, 0]; this.wF = [0, 0, 0];
    this.yawLP = 0; this.accLeanLP = 0; this.alongLP = 0; this.latLP = 0; this.kinLP = 0;
    this.v = 0; this.vT = -1e9; this.vPrev = 0; this.vPrevT = -1e9; this.dvdt = 0;
    this.lastT = null;
    this.fwdAcc = [0, 0, 0]; this.fwdN = 0;
    this.signVote = 0; this.signFlipped = false;
    this.onCalChange = opts.onCalChange || null;
    this.out = { lean: 0, kin: 0, acc: 0, alongG: 0, latG: 0, yawRate: 0, rollRate: 0 };
  }

  setCal(cal) {
    this.cal = cal;
    this.up = cal.up;
    this.fwd = v3.norm(v3.perp(cal.fwd, cal.up));
    this.left = v3.cross(this.up, this.fwd);
  }

  // GPS speed in m/s, t in seconds
  setSpeed(v, t, accuracy = 0, heading = null) {
    if (v == null || !(v >= 0)) return;
    // Yaw-gyro offset from GPS: over each second the gyro's turn must match the
    // change in GPS course. Strong vibration can shift a phone gyro's zero by a
    // few deg/s, which would otherwise bias the lean in every corner.
    const hOk = heading != null && Number.isFinite(heading) && heading >= 0 && accuracy <= 15 && v > 6;
    if (hOk && this.hdgPrev != null && t - this.hdgPrevT > 0.5 && t - this.hdgPrevT < 2.5) {
      const dtf = t - this.hdgPrevT;
      let dH = heading - this.hdgPrev; dH = ((dH + 540) % 360) - 180; // clockwise, deg
      const gpsYaw = -dH * RAD / dtf, gyroYaw = this.yawInt / dtf; // + = left
      const e = gyroYaw - gpsYaw;
      if (Math.abs(e) < 0.35) this.yawBias = clamp(this.yawBias + 0.06 * e, 0.12);
    }
    if (hOk) { this.hdgPrev = heading; this.hdgPrevT = t; this.yawInt = 0; } else { this.hdgPrev = null; }
    // A poor fix (indoors, under a roof) can report a made-up speed. Multiplied
    // by the phone's turning rate that would invent a big lean, so treat a
    // poor fix as "no speed" instead.
    if (accuracy > 25 || v > 90) return;
    if (t - this.vT > 0.3) {
      const dt = t - this.vT;
      if (dt < 4) this.dvdt = this.dvdt * 0.5 + 0.5 * ((v - this.v) / dt);
      else this.dvdt = 0;
    }
    this.v = v; this.vT = t;
  }

  speedAt(t) {
    // stale GPS -> treat as unknown (no kinematic correction)
    return t - this.vT < 3 ? this.v : null;
  }

  // acc: accelerationIncludingGravity [x,y,z] m/s^2 (raw, platform sign)
  // gyro: rotationRate [beta, gamma, alpha] = about device [x, y, z], raw units
  update(acc, gyro, t) {
    const c = this.cal;
    if (this.lastT == null) { this.lastT = t; this.phi = this._accLean(v3.mul(acc, c.s)); this.accLeanLP = this.phi; }
    let dt = t - this.lastT; this.lastT = t;
    if (!(dt > 0) || dt > 0.25) dt = 0; // bad or repeated timestamp: don't integrate a guess

    const w = v3.mul(v3.sub(gyro, c.gyroBias), c.gyroSign * c.gyroScale); // rad/s, device
    const a = v3.mul(acc, c.s); // specific force, W3C sign
    // Vibration filters. The engine and the road shake the mount far faster
    // than a bike can lean, so everything except the gyro integration (which
    // averages vibration out by itself) uses low-passed signals:
    //   accelerometer: two-pole ~1.6 Hz   gyro: two-pole ~4 Hz
    if (!this.aF) { this.aF1 = a.slice(); this.aF = a.slice(); }
    const lp = (y, x, tau) => { const k = Math.min(1, dt / tau); y[0] += (x[0] - y[0]) * k; y[1] += (x[1] - y[1]) * k; y[2] += (x[2] - y[2]) * k; };
    lp(this.aF1, a, 0.1); lp(this.aF, this.aF1, 0.1);
    lp(this.wF1, w, 0.04); lp(this.wF, this.wF1, 0.04);
    const aF = this.aF, wF = this.wF;

    // 1. predict (minus the roll-gyro offset learned while riding)
    const p = v3.dot(w, this.fwd) - this.rollBias;
    this.phi += p * dt;

    // 2. references
    const sp = Math.sin(this.phi), cp = Math.cos(this.phi);
    const uW = v3.add(v3.mul(this.left, sp), v3.mul(this.up, cp)); // world up in device frame
    this.yawLP = v3.dot(wF, uW) - this.yawBias; // + = turning left
    this.yawInt += (v3.dot(w, uW) - this.yawBias) * dt;

    const accLean = this._accLean(aF);
    this.accLeanLP += (accLean - this.accLeanLP) * Math.min(1, dt / 0.15);

    // The gravity tilt is only trustworthy when the phone is not being swung:
    // a quick roll moves the phone sideways (it sits high above the roll axis),
    // and that sideways push looks like a big tilt the other way. So after any
    // fast rotation or jolt, wait until things have been calm for 0.4 s.
    const jolt = v3.len(wF) > 0.3 || Math.abs(v3.len(aF) - G) > 0.6;
    this.calmSince = jolt ? t : (this.calmSince ?? t);
    const calm = t - this.calmSince > 0.4;
    const v = this.speedAt(t);
    let tau, wgt;
    const kin = v == null ? 0 : clamp(Math.atan((v * -this.yawLP) / G), MAXLEAN);
    this.kinLP = kin;
    // The gravity tilt comes through the vibration filters, so it lags. Compare it
    // with the lean passed through the same filters, so the lag cancels out and a
    // slow tilt isn't mistaken for an error.
    if (this.pF1 == null) { this.pF1 = this.pF2 = this.pF3 = this.phi; }
    const k1 = Math.min(1, dt / 0.1), k3 = Math.min(1, dt / 0.15);
    this.pF1 += (this.phi - this.pF1) * k1; this.pF2 += (this.pF1 - this.pF2) * k1; this.pF3 += (this.pF2 - this.pF3) * k3;
    const errAcc = clamp(this.accLeanLP, MAXLEAN) - this.pF3;
    if (v == null) {
      // No fresh GPS speed. iPhones often stop sending fixes while standing still,
      // so this is usually "parked". If the accelerometer reads plain gravity
      // (no cornering or braking force), trust its tilt quickly; otherwise
      // (e.g. GPS lost mid-corner in a tunnel) hold the gyro with a slow pull.
      const quiet = calm && Math.abs(v3.len(aF) - G) < 0.35;
      wgt = 0; tau = quiet ? 0.35 : 20;
    } else {
      wgt = Math.min(1, Math.max(0, (v - 2) / 4)); // 0 below 2 m/s, 1 above 6 m/s
      tau = wgt * this.tauSpeed + (1 - wgt) * (calm ? this.tauStill : 20);
    }
    const err = wgt * (kin - this.phi) + (1 - wgt) * errAcc;
    const dphi = err * Math.min(1, dt / tau);
    this.phi += dphi; this.pF1 += dphi; this.pF2 += dphi; this.pF3 += dphi; // keep the filtered copy in step
    // integral part: a lasting pull in one direction means the roll gyro reads
    // off zero; learn that offset slowly (critically damped with tau)
    if (v != null && v > 6) this.rollBias = clamp(this.rollBias - err * dt / (4 * tau * tau), 0.1);
    this.phi = clamp(this.phi, MAXLEAN); // no motorcycle leans past this; stops runaway numbers

    // 3. gyro bias tracking while truly still
    // Only when the phone has been completely still for 2 s, so a slow tilt is
    // never mistaken for sensor drift.
    const still = (v == null || v < 0.3) && Math.abs(v3.len(aF) - G) < 0.3 && v3.len(wF) < 0.05;
    this.stillSince = still ? (this.stillSince ?? t) : null;
    if (still && t - this.stillSince > 2) {
      const k = Math.min(1, dt / 15);
      c.gyroBias = v3.add(c.gyroBias, v3.mul(v3.sub(gyro, c.gyroBias), k));
      // the full bias vector now covers what the ride-time offsets were tracking
      this.rollBias *= 1 - k; this.yawBias *= 1 - k;
    }

    // 4. accelerations (g units). Remove gravity using the current lean.
    const aLin = v3.sub(a, v3.mul(uW, G));
    const along = v3.dot(aLin, this.fwd) / G;
    this.alongLP += (along - this.alongLP) * Math.min(1, dt / 0.25);
    const lat = v == null ? 0 : (v * -this.yawLP) / G; // world lateral g, + = to the right
    this.latLP = lat;

    // 5. learn forward from straight-line accel/brake if we only guessed it
    if (c.fwdSource === 'guess' && v != null && v > 5 && Math.abs(this.dvdt) > 1.0 &&
        Math.abs(this.yawLP) < 4 * RAD && Math.abs(this.phi) < 6 * RAD) {
      const h = v3.perp(v3.sub(a, v3.mul(this.up, G)), this.up);
      this.fwdAcc = v3.add(this.fwdAcc, v3.mul(h, Math.sign(this.dvdt)));
      this.fwdN++;
      if (this.fwdN > 150 && v3.len(this.fwdAcc) / this.fwdN > 0.6) {
        const nc = { ...c, fwd: v3.norm(v3.perp(this.fwdAcc, this.up)), fwdSource: 'ride' };
        this.setCal(nc);
        this.onCalChange && this.onCalChange(nc, 'forward');
      }
    }

    // 6. gyro sign sanity check (only if the rock step did not verify it):
    // in corners the gyro roll and the GPS/yaw reference must agree in sign.
    if (c.fwdSource !== 'rock' && !this.signFlipped && v != null && v > 8 && Math.abs(kin) > 15 * RAD) {
      this.signVote += Math.sign(kin) * Math.sign(this.phi) * dt;
      if (this.signVote < -4) {
        const nc = { ...this.cal, gyroSign: -this.cal.gyroSign };
        this.setCal(nc); this.phi = kin; this.signFlipped = true; this.signVote = 0;
        this.onCalChange && this.onCalChange(nc, 'gyroSign');
      }
      if (this.signVote > 8) this.signFlipped = true; // confirmed, stop checking
    }

    const o = this.out;
    o.lean = this.phi * DEG; o.kin = this.kinLP * DEG; o.acc = this.accLeanLP * DEG;
    o.alongG = this.alongLP; o.latG = this.latLP; o.yawRate = this.yawLP * DEG; o.rollRate = p * DEG;
    o.t = t;
    return o;
  }

  // lean from the direction of the measured force, relative to calibrated up
  _accLean(a) {
    const ay = v3.dot(a, this.left), az = v3.dot(a, this.up);
    // leaning right moves apparent up toward the bike's left
    return Math.atan2(ay, az);
  }
}
