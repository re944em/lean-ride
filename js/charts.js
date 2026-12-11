// Small canvas charts, drawn at the canvas's on-screen size.
import { leanColor } from './analysis.js';

function setup(cv) {
  const dpr = window.devicePixelRatio || 1;
  const w = cv.clientWidth, h = cv.clientHeight;
  cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
  const g = cv.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, h);
  g.font = '12px -apple-system, system-ui, sans-serif';
  return { g, w, h };
}
const INK = '#9aa3ad', GRID = 'rgba(255,255,255,0.08)';

// Lean over time (colored area, right up / left down) with speed as a line.
export function leanTimeline(cv, samples, cursorT = null) {
  const { g, w, h } = setup(cv);
  if (samples.length < 2) return;
  const pad = { l: 34, r: 34, t: 8, b: 18 };
  const t0 = samples[0][0], t1 = samples[samples.length - 1][0];
  let maxL = 10; let maxV = 10;
  for (const s of samples) { maxL = Math.max(maxL, Math.abs(s[1])); maxV = Math.max(maxV, s[2] * 3.6); }
  maxL = Math.ceil(maxL / 10) * 10; maxV = Math.ceil(maxV / 20) * 20;
  const X = (t) => pad.l + ((t - t0) / (t1 - t0 || 1)) * (w - pad.l - pad.r);
  const mid = pad.t + (h - pad.t - pad.b) / 2;
  const Y = (l) => mid - (l / maxL) * ((h - pad.t - pad.b) / 2);
  const YV = (v) => h - pad.b - (v / maxV) * (h - pad.t - pad.b);
  g.strokeStyle = GRID; g.fillStyle = INK; g.lineWidth = 1;
  for (const l of [-maxL, -maxL / 2, 0, maxL / 2, maxL]) {
    g.beginPath(); g.moveTo(pad.l, Y(l)); g.lineTo(w - pad.r, Y(l)); g.stroke();
    g.fillText(`${Math.abs(l)}°${l > 0 ? 'R' : l < 0 ? 'L' : ''}`, 2, Y(l) + 4);
  }
  g.textAlign = 'right'; g.fillText(`${maxV}`, w - 2, pad.t + 10); g.fillText('km/h', w - 2, pad.t + 24); g.textAlign = 'left';
  // lean bars
  const step = Math.max(1, Math.floor(samples.length / (w - pad.l - pad.r)));
  for (let k = 0; k < samples.length; k += step) {
    const s = samples[k];
    g.fillStyle = leanColor(s[1]);
    const x = X(s[0]);
    g.fillRect(x, Math.min(mid, Y(s[1])), 1.2, Math.abs(Y(s[1]) - mid) || 0.5);
  }
  g.strokeStyle = 'rgba(255,255,255,0.75)'; g.lineWidth = 1.3; g.beginPath();
  for (let k = 0; k < samples.length; k += step) { const s = samples[k]; const x = X(s[0]), y = YV(s[2] * 3.6); k ? g.lineTo(x, y) : g.moveTo(x, y); }
  g.stroke();
  if (cursorT != null) { g.strokeStyle = '#fff'; g.lineWidth = 2; g.beginPath(); g.moveTo(X(cursorT), pad.t); g.lineTo(X(cursorT), h - pad.b); g.stroke(); }
  const mins = (t1 - t0) / 60;
  g.fillStyle = INK; g.textAlign = 'center';
  const tick = mins > 60 ? 15 : mins > 20 ? 5 : mins > 6 ? 2 : 1;
  for (let m = 0; m <= mins; m += tick) g.fillText(`${m}′`, X(t0 + m * 60), h - 4);
  return { X, t0, t1, pad, w };
}

// Lean vs speed scatter: each dot a moment, colored by lean.
export function leanVsSpeed(cv, samples) {
  const { g, w, h } = setup(cv);
  const pad = { l: 34, r: 10, t: 10, b: 22 };
  let maxV = 20, maxL = 10;
  for (const s of samples) { maxV = Math.max(maxV, s[2] * 3.6); maxL = Math.max(maxL, Math.abs(s[1])); }
  maxV = Math.ceil(maxV / 20) * 20; maxL = Math.ceil(maxL / 10) * 10;
  const X = (v) => pad.l + (v / maxV) * (w - pad.l - pad.r);
  const Y = (l) => h - pad.b - (Math.abs(l) / maxL) * (h - pad.t - pad.b);
  g.strokeStyle = GRID; g.fillStyle = INK;
  for (let l = 0; l <= maxL; l += 10) { g.beginPath(); g.moveTo(pad.l, Y(l)); g.lineTo(w - pad.r, Y(l)); g.stroke(); g.fillText(`${l}°`, 4, Y(l) + 4); }
  g.textAlign = 'center';
  for (let v = 0; v <= maxV; v += maxV > 100 ? 40 : 20) g.fillText(`${v}`, X(v), h - 6);
  g.textAlign = 'right'; g.fillText('km/h', w - pad.r, h - 6);
  const step = Math.max(1, Math.floor(samples.length / 2500));
  for (let k = 0; k < samples.length; k += step) {
    const s = samples[k]; if (s[2] < 1) continue;
    g.fillStyle = s[1] >= 0 ? 'rgba(255,150,60,0.55)' : 'rgba(80,200,255,0.55)';
    g.fillRect(X(s[2] * 3.6) - 1, Y(s[1]) - 1, 2.2, 2.2);
  }
  g.textAlign = 'left'; g.fillStyle = 'rgb(80,200,255)'; g.fillText('● left', pad.l + 6, pad.t + 12);
  g.fillStyle = 'rgb(255,150,60)'; g.fillText('● right', pad.l + 56, pad.t + 12);
}

// Longitudinal g over time: acceleration up (green), braking down (red).
export function gForce(cv, samples, cursorT = null) {
  const { g, w, h } = setup(cv);
  if (samples.length < 2) return;
  const pad = { l: 34, r: 10, t: 8, b: 18 };
  const t0 = samples[0][0], t1 = samples[samples.length - 1][0];
  let m = 0.3; for (const s of samples) m = Math.max(m, Math.abs(s[3]));
  m = Math.ceil(m * 10) / 10;
  const X = (t) => pad.l + ((t - t0) / (t1 - t0 || 1)) * (w - pad.l - pad.r);
  const mid = pad.t + (h - pad.t - pad.b) / 2;
  const Y = (a) => mid - (a / m) * ((h - pad.t - pad.b) / 2);
  g.strokeStyle = GRID; g.fillStyle = INK;
  for (const a of [-m, 0, m]) { g.beginPath(); g.moveTo(pad.l, Y(a)); g.lineTo(w - pad.r, Y(a)); g.stroke(); g.fillText(`${a > 0 ? '+' : ''}${a.toFixed(1)}g`, 2, Y(a) + 4); }
  const step = Math.max(1, Math.floor(samples.length / (w - pad.l - pad.r)));
  for (let k = 0; k < samples.length; k += step) {
    const s = samples[k], a = s[3];
    g.fillStyle = a >= 0 ? 'rgba(110,220,120,0.9)' : 'rgba(255,80,80,0.9)';
    g.fillRect(X(s[0]), Math.min(mid, Y(a)), 1.2, Math.abs(Y(a) - mid) || 0.5);
  }
  if (cursorT != null) { g.strokeStyle = '#fff'; g.lineWidth = 2; g.beginPath(); g.moveTo(X(cursorT), pad.t); g.lineTo(X(cursorT), h - pad.b); g.stroke(); }
  g.fillStyle = INK; g.fillText('accelerating', pad.l + 4, pad.t + 12); g.fillText('braking', pad.l + 4, h - pad.b - 4);
}

// Route thumbnail as SVG (no map tiles needed, works offline).
export function routeSVG(thumb, w = 120, h = 90, strokeW = 3) {
  if (!thumb || thumb.length < 2) return `<svg viewBox="0 0 ${w} ${h}" width="${w}" height="${h}"></svg>`;
  let minLa = 90, maxLa = -90, minLo = 180, maxLo = -180;
  for (const [la, lo] of thumb) { minLa = Math.min(minLa, la); maxLa = Math.max(maxLa, la); minLo = Math.min(minLo, lo); maxLo = Math.max(maxLo, lo); }
  const k = Math.cos(((minLa + maxLa) / 2) * Math.PI / 180);
  const sw = (maxLo - minLo) * k || 1e-6, sh = maxLa - minLa || 1e-6;
  const pad = 8, sc = Math.min((w - 2 * pad) / sw, (h - 2 * pad) / sh);
  const ox = (w - sw * sc) / 2, oy = (h - sh * sc) / 2;
  const P = (la, lo) => [(ox + (lo - minLo) * k * sc).toFixed(1), (oy + (maxLa - la) * sc).toFixed(1)];
  let segs = '';
  for (let i = 1; i < thumb.length; i++) {
    const [x1, y1] = P(thumb[i - 1][0], thumb[i - 1][1]), [x2, y2] = P(thumb[i][0], thumb[i][1]);
    segs += `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${leanColor(thumb[i][2] || 0)}"/>`;
  }
  const [sx, sy] = P(thumb[0][0], thumb[0][1]);
  return `<svg viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" stroke-width="${strokeW}" stroke-linecap="round">${segs}<circle cx="${sx}" cy="${sy}" r="${strokeW + 1}" fill="#fff"/></svg>`;
}
