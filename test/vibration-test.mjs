// Engine + road vibration: calibrate (engine off or idling), ride road 395, stop at a light.
const F = await import('../js/fusion.js');
const { simulate, makeMount } = await import('../js/sim.js');
const { ROAD_395 } = await import('../js/road395.js');
const { calibrateUpright, calibrateRock, LeanEstimator } = F;
let fail = false;
function run(name, o) {
  const st = { a: [], g: [] }, rk = []; let est = null, cal, calErr = '';
  const m = { ride: [0, 0, 0], stop: [0, 0, 0] };
  for (const s of simulate({ path: ROAD_395, stopSec: 20, ...o })) {
    if (s.phase === 'still') { st.a.push(s.acc); st.g.push(s.gyro); continue; }
    if (s.phase === 'rock') { rk.push(s); continue; }
    if (!est) {
      cal = calibrateUpright(st.a, st.g);
      const r = calibrateRock(cal, rk);
      if (r.error) calErr = r.error; else { cal = r; const q = r.quality; if (Math.abs(q.rockGyroDeg - q.rockAccDeg) > Math.max(4, q.rockAccDeg * 0.5)) calErr = `gyro/acc disagree ${q.rockGyroDeg.toFixed(1)} vs ${q.rockAccDeg.toFixed(1)}`; }
      est = new LeanEstimator(structuredClone(cal));
    }
    if (s.gps) est.setSpeed(s.gps.speed, s.t, 5, s.gps.heading);
    const ol = est.update(s.acc, s.gyro, s.t).lean;
    const e = ol - s.truth.lean, k = m[s.phase === 'ride' ? 'ride' : 'stop'];
    k[0] += e * e; k[1]++; k[2] = Math.max(k[2], Math.abs(e));
  }
  if (Math.sqrt(m.ride[0] / m.ride[1]) > 3 || Math.sqrt(m.stop[0] / m.stop[1]) > 1.5 || calErr) fail = true;
  const f = (k) => `RMS ${Math.sqrt(k[0] / k[1]).toFixed(1)} max ${k[2].toFixed(1)}`;
  console.log(name.padEnd(34), 'ride', f(m.ride), '| stopped', f(m.stop), '| spread', cal.quality.spread.toFixed(1), 'twist', (cal.quality.twistDeg ?? NaN).toFixed(0), calErr && ('| CAL: ' + calErr));
}
for (const amp of [1, 3, 5]) {
  run(`vib x${amp}, calibrated engine off`, { vibAmp: amp, engine: false, seed: 3 });
  run(`vib x${amp}, calibrated engine idling`, { vibAmp: amp, engine: true, seed: 4 });
}
console.log(fail ? 'FAIL' : 'PASS: lean within 3 deg RMS riding and 1.5 deg RMS stopped, up to harsh vibration');
if (fail) process.exitCode = 1;
