// Desktop check of the lean math against simulated rides with known true lean.
// Run: node test/sim-test.mjs
import { calibrateUpright, calibrateRock, LeanEstimator } from '../js/fusion.js';
import { simulate, makeMount, DEMO_ROUTE } from '../js/sim.js';

function run(name, opts) {
  const still = { acc: [], gyro: [] }, rock = [];
  let est = null, cal = null;
  const errs = []; let maxErr = 0; let peakTrue = 0, peakEst = 0, peakTrueL = 0, peakEstL = 0;
  for (const s of simulate(opts)) {
    if (s.phase === 'still') { still.acc.push(s.acc); still.gyro.push(s.gyro); continue; }
    if (s.phase === 'rock') { rock.push({ t: s.t, acc: s.acc, gyro: s.gyro }); continue; }
    if (!est) {
      cal = calibrateUpright(still.acc, still.gyro);
      if (rock.length && !opts.skipRock) {
        const c2 = calibrateRock(cal, rock);
        if (c2.error) throw new Error(c2.error);
        cal = c2;
      }
      est = new LeanEstimator(structuredClone(cal), { onCalChange: (c, why) => console.log(`   [${name}] estimator updated ${why} after`, (est.lastT - 7).toFixed(0), 's of riding') });
    }
    if (s.gps) est.setSpeed(s.gps.speed, s.t);
    const o = est.update(s.acc, s.gyro, s.t);
    if (s.phase === 'ride' && s.truth.dist > 400) {
      const e = o.lean - s.truth.lean; errs.push(e); maxErr = Math.max(maxErr, Math.abs(e));
    }
    peakTrue = Math.max(peakTrue, s.truth.lean); peakEst = Math.max(peakEst, o.lean);
    peakTrueL = Math.min(peakTrueL, s.truth.lean); peakEstL = Math.min(peakEstL, o.lean);
  }
  const rms = Math.sqrt(errs.reduce((a, e) => a + e * e, 0) / errs.length);
  const q = cal.quality;
  console.log(`${name}\n   accel sign learned ${cal.s}, gyro sign ${cal.gyroSign}, forward from ${cal.fwdSource}` +
    (q.rockAccDeg ? `, rock ${q.rockAccDeg.toFixed(1)} deg by accel vs ${q.rockGyroDeg.toFixed(1)} by gyro` : ''));
  console.log(`   RMS error ${rms.toFixed(2)} deg, max ${maxErr.toFixed(2)} deg` +
    ` | peak right true ${peakTrue.toFixed(1)} est ${peakEst.toFixed(1)} | peak left true ${(-peakTrueL).toFixed(1)} est ${(-peakEstL).toFixed(1)}`);
  return { rms, maxErr, peakR: peakEst - peakTrue, peakL: peakEstL - peakTrueL };
}

const results = [
  run('A. iOS-style signs, twisted mount, full calibration', {}),
  run('B. Android-style signs, rad/s gyro, other mount', { accSign: 1, gyroUnits: 'rad', mount: makeMount({ tiltBackDeg: 10, twistDeg: -20, rollDeg: -6 }), seed: 3 }),
  run('C. Calibration step 2 skipped (forward guessed, learned on ride)', { skipRock: true, laps: 2, seed: 11 }),
  run('E. Step 2 skipped, Android signs, mount twisted 35 deg', { skipRock: true, accSign: 1, mount: makeMount({ twistDeg: 35 }), laps: 2, seed: 5 }),
  run('D. No noise or vibration (math only)', { noise: false, vib: false }),
];
// Accelerometer-only lean for comparison (what naive apps do)
{
  let still = [], est;
  let worst = 0;
  for (const s of simulate({})) {
    if (s.phase === 'still') { still.push(s.acc); continue; }
    if (!est) est = calibrateUpright(still, [[0, 0, 0]]);
    if (s.phase === 'ride') {
      const a = s.acc.map((x) => x * est.s);
      const up = est.up; const n = Math.hypot(...a);
      const ang = Math.acos(Math.min(1, (a[0] * up[0] + a[1] * up[1] + a[2] * up[2]) / n)) * 57.3;
      worst = Math.max(worst, Math.abs(s.truth.lean) - ang);
    }
  }
  console.log(`Accelerometer-only (naive) underestimates peak lean by up to ${worst.toFixed(0)} deg in the same ride.`);
}
const bad = results.filter((r) => r.rms > 2 || Math.abs(r.peakR) > 3 || Math.abs(r.peakL) > 3);
console.log(bad.length ? `FAIL: ${bad.length} scenario(s) outside target` : 'PASS: all scenarios within +/-2 deg RMS and +/-3 deg on peaks');
process.exit(bad.length ? 1 : 0);
