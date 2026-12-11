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
  // Spread check: was the phone actually still?
  let spread = 0;
  for (const a of accSamples) spread = Math.max(spread, v3.len(v3.sub(a, m)));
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
  // smooth the accelerometer (moving average of ~0.15 s) to beat noise
  const W = 5;
  const sm = samples.map((_, i) => {
    const a = [0, 0, 0]; let n = 0;
    for (let k = Math.max(0, i - W); k <= Math.min(samples.length - 1, i + W); k++) { a[0] += samples[k].acc[0]; a[1] += samples[k].acc[1]; a[2] += samples[k].acc[2]; n++; }
    return v3.mul(v3.norm(a), cal.s);
  });
  const crosses = [];
  let firstIdx = -1;
  for (let i = 0; i < sm.length; i++) {
    const c = v3.cross(u0, sm[i]);
    if (v3.len(c) > Math.sin(2 * RAD)) crosses.push(c);
    if (firstIdx < 0 && v3.len(c) > Math.sin(3 * RAD)) firstIdx = i;
  }
  if (crosses.length < 10 || firstIdx < 0) return { error: 'The bike did not lean enough. Lean it about 5 to 10 degrees each way.' };
  let axis = principalAxis(crosses);
  // Find the peak of the first excursion (the LEFT lean).
  const sgn0 = Math.sign(v3.dot(v3.cross(u0, sm[firstIdx]), axis));
  let peak = firstIdx, peakMag = 0;
  for (let i = firstIdx; i < sm.length; i++) {
    const d = v3.dot(v3.cross(u0, sm[i]), axis) * sgn0;
    if (d > peakMag) { peakMag = d; peak = i; }
    else if (d < 0) break; // crossed back through upright
  }
  const cPeak = v3.cross(u0, sm[peak]);
  // Leaning LEFT makes up x upNow point along +forward.
  if (v3.dot(cPeak, axis) < 0) axis = v3.mul(axis, -1);
  const fwd = v3.norm(v3.perp(axis, u0));
  const accAngle = Math.asin(Math.min(1, peakMag)) * DEG;

  // Gyro: integrate raw roll rate up to the peak. Left lean = negative roll.
  let gInt = 0;
  for (let i = 1; i <= peak; i++) {
    const dt = samples[i].t - samples[i - 1].t;
    gInt += v3.dot(v3.sub(samples[i].gyro, cal.gyroBias), fwd) * dt;
  }
  const gyroSign = gInt < 0 ? 1 : -1;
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
  setSpeed(v, t, accuracy = 0) {
    if (v == null || !(v >= 0)) return;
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

    // 1. predict
    const p = v3.dot(w, this.fwd);
    this.phi += p * dt;

    // 2. references
    const sp = Math.sin(this.phi), cp = Math.cos(this.phi);
    const uW = v3.add(v3.mul(this.left, sp), v3.mul(this.up, cp)); // world up in device frame
    const yaw = v3.dot(w, uW); // + = turning left
    this.yawLP += (yaw - this.yawLP) * Math.min(1, dt / this.tauYaw);

    const accLean = this._accLean(a);
    this.accLeanLP += (accLean - this.accLeanLP) * Math.min(1, dt / 0.15);

    // The gravity tilt is only trustworthy when the phone is not being swung:
    // a quick roll moves the phone sideways (it sits high above the roll axis),
    // and that sideways push looks like a big tilt the other way. So after any
    // fast rotation or jolt, wait until things have been calm for 0.4 s.
    const jolt = v3.len(w) > 0.3 || Math.abs(v3.len(a) - G) > 0.6;
    this.calmSince = jolt ? t : (this.calmSince ?? t);
    const calm = t - this.calmSince > 0.4;
    const v = this.speedAt(t);
    let ref, tau;
    const kin = v == null ? 0 : clamp(Math.atan((v * -this.yawLP) / G), MAXLEAN);
    this.kinLP = kin;
    if (v == null) {
      // No fresh GPS speed. iPhones often stop sending fixes while standing still,
      // so this is usually "parked". If the accelerometer reads plain gravity
      // (no cornering or braking force), trust its tilt quickly; otherwise
      // (e.g. GPS lost mid-corner in a tunnel) hold the gyro with a slow pull.
      const quiet = calm && Math.abs(v3.len(a) - G) < 0.35;
      ref = this.accLeanLP; tau = quiet ? 0.35 : 20;
    } else {
      const wgt = Math.min(1, Math.max(0, (v - 2) / 4)); // 0 below 2 m/s, 1 above 6 m/s
      ref = wgt * kin + (1 - wgt) * this.accLeanLP;
      tau = wgt * this.tauSpeed + (1 - wgt) * (calm ? this.tauStill : 20);
    }
    this.phi += (clamp(ref, MAXLEAN) - this.phi) * Math.min(1, dt / tau);
    this.phi = clamp(this.phi, MAXLEAN); // no motorcycle leans past this; stops runaway numbers

    // 3. gyro bias tracking while truly still
    // Only when the phone has been completely still for 2 s, so a slow tilt is
    // never mistaken for sensor drift.
    const still = (v == null || v < 0.3) && Math.abs(v3.len(a) - G) < 0.3 && v3.len(w) < 0.02;
    this.stillSince = still ? (this.stillSince ?? t) : null;
    if (still && t - this.stillSince > 2) {
      const k = Math.min(1, dt / 20);
      c.gyroBias = v3.add(c.gyroBias, v3.mul(v3.sub(gyro, c.gyroBias), k));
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
