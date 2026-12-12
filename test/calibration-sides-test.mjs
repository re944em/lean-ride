// Regression for 'tilting right shows left': calibrate with a hand-held rock
// (with sway, tremor, a nod before the first lean, fast rocking), then tilt the
// phone 55 degrees each way and check the side is never swapped.
// Calibrate with a hand rock (variants), then tilt the phone +-55deg in the hand
// and check the estimator shows the right side.
const { calibrateUpright, calibrateRock, RockTracker, LeanEstimator, G, RAD, DEG, v3 } = await import('/home/user/lean/js/fusion.js');
const dt = 1 / 60;
const mm = (A, B) => A.map((r) => [0,1,2].map((j) => r[0]*B[0][j] + r[1]*B[1][j] + r[2]*B[2][j]));
const rot = (ax, an) => { const [x,y,z] = v3.norm(ax), c = Math.cos(an), s = Math.sin(an), C = 1 - c; return [[c+x*x*C, x*y*C-z*s, x*z*C+y*s],[y*x*C+z*s, c+y*y*C, y*z*C-x*s],[z*x*C-y*s, z*y*C+x*s, c+z*z*C]]; };
const mT = (A) => [[A[0][0],A[1][0],A[2][0]],[A[0][1],A[1][1],A[2][1]],[A[0][2],A[1][2],A[2][2]]];
const mv = (A, v) => A.map((r) => v3.dot(r, v));
let variant, seed; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5;
function trial() {
const s0 = seed;
const tremor = 1;
// landscape phone held facing the rider, tilted back 20deg
let R = mm(rot([0,1,0], 0), mm(rot([1,0,0], 70 * RAD), rot([0,0,1], 90 * RAD)));
const FWD = [0, 1, 0], SIDE = [1, 0, 0];
const bias = [0.3, -0.2, 0.25];
let hv = [0, 0, 0];
function sample(wWorld) {
  const wDev = mv(mT(R), wWorld);
  R = mm(rot(v3.len(wWorld) ? wWorld : [1,0,0], v3.len(wWorld) * dt), R);
  hv = hv.map((x) => x * 0.97 + rnd() * 0.35 * tremor);
  const aW = v3.add([0, 0, G], hv);
  const acc = v3.mul(mv(mT(R), aW), -1).map((x) => x + rnd() * 0.15); // iOS sign
  const gyro = v3.add(v3.mul(wDev, DEG), bias).map((x) => x + rnd() * 0.8 * tremor);
  return { acc, gyro };
}
let t = 0;
const still = []; for (let i = 0; i < 150; i++) { still.push(sample([0,0,0])); t += dt; }
const cal = calibrateUpright(still.map((s) => s.acc), still.map((s) => s.gyro));
// motion helper: rotate about axis by delta degrees over dur seconds (smooth)
function* move(axis, delta, dur) {
  const n = Math.round(dur / dt); let prev = 0;
  for (let k = 1; k <= n; k++) { const u = k / n, a = delta * (0.5 - 0.5 * Math.cos(Math.PI * u)); const rate = (a - prev) / dt * RAD; prev = a;
    const tw = [rnd() * 0.06, rnd() * 0.06, rnd() * 0.06]; yield sample(v3.add(v3.mul(axis, rate), tw)); }
}
// lean RIGHT = rotate about -FWD (right side goes down when looking forward); define right as +lean
const LEAN = v3.mul(FWD, -1);
let prof;
if (variant === 'fast') prof = [[LEAN, -10, 0.6], [LEAN, 10, 0.6], [LEAN, 10, 0.6], [LEAN, -10, 0.6], [LEAN, 0, 1]];
else if (variant === 'nod') prof = [[SIDE, 6, 0.4], [SIDE, -6, 0.4], [LEAN, -10, 3], [LEAN, 10, 5], [LEAN, 10, 3], [LEAN, -10, 3], [LEAN, 0, 1.5]];
else if (variant === 'nodbig') prof = [[SIDE, 8, 0.3], [LEAN, -8, 2], [SIDE, -8, 0.5], [LEAN, 8, 3], [LEAN, 10, 3], [LEAN, -10, 3], [LEAN, 0, 1.5]];
else if (variant === 'tiny') prof = [[LEAN, -4, 2], [LEAN, 4, 2], [LEAN, 4, 2], [LEAN, -4, 2], [LEAN, 0, 1.5]];
else prof = [[LEAN, -10, 3], [LEAN, 10, 5], [LEAN, 10, 3], [LEAN, -10, 3], [LEAN, 0, 1.5]];
const samples = [];
for (const [ax, d, dur] of prof) for (const s of move(ax, d, dur)) { t += dt; samples.push({ t, ...s }); }
const rc = calibrateRock(cal, samples);
if (rc.error) return { refused: true };
// test: hold, tilt right 55 (fast 0.5 s or slow 2 s), hold 2 s, back, tilt left 55, hold, back
const est = new LeanEstimator(structuredClone(rc));
let bad = 0, badHold = 0, worst = 0, lines = [];
let truth = 0;
function run(gen, d, dur, tag) {
  const n = Math.round(dur / dt); let k = 0;
  for (const s of gen) { k++; t += dt; truth += d / n; const o = est.update(s.acc, s.gyro, t);
    if (Math.abs(truth) > 15 && Math.sign(o.lean) !== Math.sign(truth)) { bad++; if (tag === 'hold') badHold++; }
    if (tag === 'hold') worst = Math.max(worst, Math.abs(o.lean - truth));
  }
}
function hold(sec) { const n = Math.round(sec / dt); const gen = (function* () { for (let i = 0; i < n; i++) yield sample([rnd()*0.03, rnd()*0.03, rnd()*0.03]); })(); run(gen, 0, sec, 'hold'); }
hold(1);
for (const sp of [0.5, 2]) {
  run(move(LEAN, 55, sp), 55, sp); hold(2); const r1 = est.out.lean;
  run(move(LEAN, -55, sp), -55, sp); hold(1);
  run(move(LEAN, -55, sp), -55, sp); hold(2); const l1 = est.out.lean;
  run(move(LEAN, 55, sp), 55, sp); hold(1);
  lines.push(`${sp}s: right->${r1.toFixed(0)} left->${l1.toFixed(0)}`);
}
return { bad, line: `${variant} seed ${s0}: twist ${rc.quality.twistDeg.toFixed(0)} gyroSign ${rc.gyroSign} | ${lines.join(' | ')} | wrong-side samples ${bad} (hold ${badHold}) worst hold err ${worst.toFixed(1)}` };
}
let fails = 0, refused = 0, n = 0;
for (variant of ['base', 'fast', 'nod', 'nodbig']) for (let s = 1; s <= 8; s++) {
  seed = s; n++; const r = trial();
  if (r.refused) { refused++; continue; }
  if (r.bad > 0) { fails++; console.log('WRONG SIDE', r.line); }
}
console.log(`${n} hand-held calibrations: ${refused} refused (asked to redo), ${fails} with left/right swapped`);
console.log(fails === 0 && refused <= n / 4 ? 'PASS' : 'FAIL');
