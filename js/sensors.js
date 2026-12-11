// Sensor sources. The real one listens to the phone; the demo one replays the
// simulator in real time. Both call the same listeners, so the rest of the app
// cannot tell them apart.
import { simulate } from './sim.js';

export class SensorHub {
  constructor() {
    this.onMotion = null; // (acc, gyro, t)
    this.onGps = null; // ({lat, lon, speed, heading, accuracy, t})
    this.onGpsError = null;
    this.motionOn = false; this.gpsOn = false; this.demo = false;
    this.lastMotion = 0; this.rate = 0; this._cnt = 0; this._rateT = 0;
    this._watch = null; this._timer = null;
    this._handler = (e) => this._motion(e);
  }

  static needsPermission() {
    return typeof DeviceMotionEvent !== 'undefined' && typeof DeviceMotionEvent.requestPermission === 'function';
  }

  // Must be called from a tap on iOS.
  async requestPermission() {
    if (SensorHub.needsPermission()) {
      const r = await DeviceMotionEvent.requestPermission();
      if (r !== 'granted') throw new Error('Motion permission was denied. In iPhone Settings > Apps > Safari, allow Motion & Orientation Access, then try again.');
    }
    return true;
  }

  startMotion() {
    if (this.motionOn || this.demo) return;
    window.addEventListener('devicemotion', this._handler);
    this.motionOn = true;
  }

  _motion(e) {
    const a = e.accelerationIncludingGravity, r = e.rotationRate;
    if (!a || a.x == null || !r || r.alpha == null) return;
    this._tick(e.timeStamp / 1000);
    this.onMotion && this.onMotion([a.x, a.y, a.z], [r.beta, r.gamma, r.alpha], e.timeStamp / 1000);
  }

  _tick(t) {
    this.lastMotion = performance.now();
    this._cnt++;
    if (t - this._rateT > 2) { this.rate = this._cnt / (t - this._rateT); this._cnt = 0; this._rateT = t; }
  }

  startGps() {
    if (this.gpsOn || this.demo || !navigator.geolocation) return;
    this._watch = navigator.geolocation.watchPosition((p) => {
      const c = p.coords;
      this.onGps && this.onGps({
        lat: c.latitude, lon: c.longitude, accuracy: c.accuracy,
        speed: c.speed != null && c.speed >= 0 ? c.speed : null,
        heading: c.heading != null && c.heading >= 0 && !Number.isNaN(c.heading) ? c.heading : null,
        t: performance.now() / 1000, wall: p.timestamp,
      });
    }, (err) => this.onGpsError && this.onGpsError(err), { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 });
    this.gpsOn = true;
  }

  stop() {
    window.removeEventListener('devicemotion', this._handler);
    if (this._watch != null) navigator.geolocation.clearWatch(this._watch);
    this._watch = null; this.motionOn = false; this.gpsOn = false;
    this.stopDemo();
  }

  // Demo: replay a simulated ride (including the calibration phases) in real time.
  startDemo(opts = {}, onPhase) {
    this.stop();
    this.demo = true;
    const k = opts.speedup || 1;
    const gen = simulate({ ...opts, hz: 60 });
    let simT0 = null, wall0 = performance.now() / 1000, done = false, phase = '';
    let pending = gen.next();
    this._timer = setInterval(() => {
      const now = performance.now() / 1000;
      while (!pending.done) {
        const s = pending.value;
        if (simT0 == null) simT0 = s.t;
        if ((s.t - simT0) / k > now - wall0) break;
        const t = wall0 + (s.t - simT0); // sensor time stays physical; only playback is faster
        if (s.phase !== phase) { phase = s.phase; onPhase && onPhase(phase); }
        this._tick(t);
        this.onMotion && this.onMotion(s.acc, s.gyro, t);
        if (s.gps) this.onGps && this.onGps({ ...s.gps, t, wall: Date.now() });
        pending = gen.next();
      }
      if (pending.done && !done) { done = true; onPhase && onPhase('end'); }
    }, 20);
  }

  stopDemo() {
    if (this._timer) clearInterval(this._timer);
    this._timer = null; this.demo = false;
  }
}

// Screen wake lock with automatic re-acquire when the app comes back.
export class Awake {
  constructor() { this.want = false; this.lock = null; document.addEventListener('visibilitychange', () => this._re()); }
  async on() { this.want = true; await this._get(); }
  async off() { this.want = false; try { await this.lock?.release(); } catch {} this.lock = null; }
  get active() { return !!this.lock && !this.lock.released; }
  async _get() {
    if (!('wakeLock' in navigator) || this.active) return;
    try { this.lock = await navigator.wakeLock.request('screen'); } catch { this.lock = null; }
  }
  _re() { if (this.want && document.visibilityState === 'visible') this._get(); }
}
