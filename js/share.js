// Share card: a 1080x1350 PNG with the route colored by lean and the key numbers.
import { leanColor, fmt, LAT, LON } from './analysis.js';

export async function shareCard(ride, sum, corners) {
  const W = 1080, H = 1350;
  const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
  const g = cv.getContext('2d');
  g.fillStyle = '#f3f3f0'; g.fillRect(0, 0, W, H);
  const font = (w, s, it = '') => `${it} ${w} ${s}px Dash, "Arial Narrow", sans-serif`;

  try { await document.fonts.load('800 40px Dash'); await document.fonts.load('italic 800 40px Dash'); } catch {}
  // header
  g.fillStyle = '#d6001c'; g.font = font(800, 48, 'italic'); g.fillText('LEAN', 70, 100);
  g.fillStyle = '#6b6b66'; g.font = font(600, 40);
  g.fillText(new Date(ride.start).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }), 70, 150);

  // route panel
  const box = { x: 70, y: 190, w: W - 140, h: 620 };
  g.fillStyle = '#e4e4df'; roundRect(g, box.x, box.y, box.w, box.h, 36); g.fill();
  const tr = ride.track.filter((p) => p[4] < 40);
  if (tr.length > 1) {
    let a = 90, b = -90, c = 180, d = -180;
    for (const p of tr) { a = Math.min(a, p[LAT]); b = Math.max(b, p[LAT]); c = Math.min(c, p[LON]); d = Math.max(d, p[LON]); }
    const k = Math.cos(((a + b) / 2) * Math.PI / 180), sw = (d - c) * k || 1e-6, sh = b - a || 1e-6, pad = 60;
    const sc = Math.min((box.w - 2 * pad) / sw, (box.h - 2 * pad) / sh);
    const ox = box.x + (box.w - sw * sc) / 2, oy = box.y + (box.h - sh * sc) / 2;
    const P = (p) => [ox + (p[LON] - c) * k * sc, oy + (b - p[LAT]) * sc];
    g.lineCap = 'round'; g.lineJoin = 'round';
    g.strokeStyle = '#000'; g.lineWidth = 18; g.beginPath(); tr.forEach((p, i) => { const [x, y] = P(p); i ? g.lineTo(x, y) : g.moveTo(x, y); }); g.stroke();
    g.lineWidth = 11;
    for (let i = 1; i < tr.length; i++) { const [x0, y0] = P(tr[i - 1]), [x1, y1] = P(tr[i]); g.strokeStyle = leanColor(tr[i][5]); g.beginPath(); g.moveTo(x0, y0); g.lineTo(x1, y1); g.stroke(); }
    const [sx, sy] = P(tr[0]); g.fillStyle = '#0b0b0b'; g.beginPath(); g.arc(sx, sy, 14, 0, 7); g.fill();
    // mark the deepest corner
    const best = corners.slice().sort((x, y) => y.peak - x.peak)[0];
    if (best && best.lat != null) {
      const [bx, by] = P([0, best.lat, best.lon]);
      g.strokeStyle = '#d6001c'; g.lineWidth = 5; g.beginPath(); g.arc(bx, by, 26, 0, 7); g.stroke();
      g.fillStyle = '#d6001c'; g.font = font(800, 40, 'italic'); g.fillText(`${Math.round(best.peak)}°`, bx + 36, by + 12);
    }
  }

  // big lean numbers
  const y0 = 900;
  g.font = font(700, 36); g.fillStyle = '#6b6b66';
  g.fillText('MAX LEAN LEFT', 70, y0); g.textAlign = 'right'; g.fillText('MAX LEAN RIGHT', W - 70, y0); g.textAlign = 'left';
  g.font = font(800, 190);
  g.fillStyle = '#0b0b0b'; g.fillText(`${Math.round(sum.maxLeanL)}°`, 62, y0 + 175);
  g.textAlign = 'right'; g.fillStyle = '#d6001c'; g.fillText(`${Math.round(sum.maxLeanR)}°`, W - 62, y0 + 175); g.textAlign = 'left';

  // stats row
  const stats = [['KM', fmt.km(sum.distance)], ['AVG KM/H', String(fmt.kmh(sum.avgSpeed))], ['TIME', fmt.dur(sum.moving)], ['CORNERS', String(corners.length)]];
  const cw = (W - 140) / 4;
  stats.forEach(([k, v], i) => {
    const x = 70 + i * cw;
    g.fillStyle = '#6b6b66'; g.font = font(700, 32); g.fillText(k, x, 1170);
    g.fillStyle = '#0b0b0b'; g.font = font(800, 76); g.fillText(v, x, 1240);
  });
  if (ride.demo) { g.fillStyle = '#6b6b66'; g.font = font(600, 30); g.fillText('Simulated demo ride', 70, 1300); }
  return new Promise((res) => cv.toBlob(res, 'image/png'));
}

function roundRect(g, x, y, w, h, r) {
  g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath();
}
