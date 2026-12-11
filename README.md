# Lean — motorcycle lean angle and ride logger (prototype)

A home-screen web app (PWA) for iPhone. No build step: plain HTML, CSS and JavaScript modules.

## What it does
- **Ride tab**: live lean gauge, max lean left/right, average moving speed, distance, ride time, course-up live map.
- **Rides tab**: saved rides with route thumbnails. Each ride has a lean-colored replay map, lean timeline, lean-vs-speed scatter, acceleration/braking g chart, left/right balance, per-corner table (peak lean, entry/slowest/exit speed, braking), share card PNG, GPX and CSV export.
- **Settings tab**: two-step lean calibration (saved), live sensor readout, display options, demo ride, backup/restore.

All rides stay on the phone (IndexedDB). The app works offline after the first load; map tiles are cached as they are viewed.

## How lean is estimated (`js/fusion.js`)
1. **Zero** (bike upright and still, 2 s): averages the accelerometer to get "up" in phone coordinates, the gyro bias, and the platform's accelerometer sign (iOS reports the opposite sign to the W3C spec; the app infers it from the mount instead of assuming).
2. **Rock** (lean left, then right, at standstill): the axis the phone rotates about *is* the bike's roll axis, which gives the mount twist without riding. The same movement checks the gyro's sign and units against gravity. If skipped, the forward axis is learned on the ride from straight-line acceleration and braking, and the gyro sign is cross-checked in corners.
3. **Live**: a complementary filter. The gyro roll rate is integrated for fast, vibration-free response; it is pulled (time constant 2 s) toward the kinematic lean `atan(v · yawRate / g)` from GPS speed and gyro yaw rate at speed, and toward the gravity tilt near standstill. The accelerometer alone reads near 0° in a steady corner, which is why it is not used at speed.

## Testing
`node test/sim-test.mjs` runs simulated rides (iOS and Android sign conventions, twisted mounts, engine vibration, 1 Hz noisy GPS) through the real fusion code and checks the estimate against the true lean.
Current result: about 0.2–0.3° RMS and under 1° worst case on the simulated rides; an accelerometer-only estimate is off by up to 27° on the same data.
The simulator assumes a thin-tire bike and ideal sensors apart from noise, bias and vibration, so real-ride accuracy has to be confirmed on the road.

## Files
`index.html`, `css/app.css`, `js/` (main, fusion, sensors, sim, db, analysis, charts, rideview, share), `sw.js` (offline), `manifest.webmanifest`, `icons/`, `vendor/maplibre/` (MapLibre GL, BSD-3), `fonts/` (Barlow Condensed, SIL OFL). Map: OpenFreeMap vector tiles, © OpenStreetMap contributors.
