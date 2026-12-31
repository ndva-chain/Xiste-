// One point cloud, several shapes. Each point keeps its identity while the shape changes,
// so a letter really folds into the envelope it becomes. Used by the site and by the film.
const COLS = 150;
const ROWS = 96;
export const COUNT = COLS * ROWS;
const { PI, sin, cos, abs, min, max, floor, sqrt } = Math;
const TAU = PI * 2;

const hash = (n) => {
  const x = sin(n * 127.1 + 311.7) * 43758.5453;
  return x - floor(x);
};
const clamp = (x) => max(0, min(1, x));
export const ease = (x) => {
  const t = clamp(x);
  return t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
};

const W = 1.5;
const H = 1.9;

// Every shape: (u, v, i, t, out) -> out = [x, y, z, light]
const SHAPES = {
  // A written page, breathing slightly.
  letter(u, v, _i, t, o) {
    const x = (u - 0.5) * W;
    const y = (v - 0.5) * H;
    const line = floor(v * 16);
    const inLine = v * 16 - line;
    const width = 0.5 + 0.38 * hash(line * 3.3);
    const word = hash(line * 71 + floor(u * 19)) > 0.16;
    const ink = line > 1 && line < 14 && inLine > 0.3 && inLine < 0.66 && u > 0.12 && u < 0.12 + 0.76 * width && word;
    o[0] = x;
    o[1] = y;
    o[2] = 0.1 * sin(x * 2.2 + t * 0.9) * cos(y * 1.4 - t * 0.6);
    o[3] = ink ? 1 : 0.24;
  },
  // The page folded in three, seen half way.
  fold(u, v, i, t, o) {
    SHAPES.letter(u, v, i, 0, o);
    const a = 1.05 + 0.06 * sin(t);
    const third = H / 3;
    const y = v * H;
    const p = min(2, floor(y / third));
    const r = y - p * third;
    const h = third * cos(a);
    const d = third * sin(a);
    o[1] = (p - 1) * h + (r / third) * h - h / 2;
    o[2] = (p % 2 ? 1 - r / third : r / third) * d - d / 2;
  },
  // Closed envelope. The first rows of the page become its flap.
  envelope(u, v, _i, _t, o) {
    const w = 2.05;
    const h = 1.32;
    if (v < 0.34) {
      const k = v / 0.34;
      o[0] = (u - 0.5) * w * (1 - k);
      o[1] = -h / 2 + k * h * 0.6;
      o[2] = 0.07;
      o[3] = k > 0.955 || u < 0.012 || u > 0.988 ? 1 : 0.24;
    } else {
      const k = (v - 0.34) / 0.66;
      o[0] = (u - 0.5) * w;
      o[1] = (k - 0.5) * h;
      o[2] = 0;
      const seam = abs(abs(u - 0.5) * 2 - (1 - k) * 1.6);
      o[3] = k < 0.02 || k > 0.98 || u < 0.012 || u > 0.988 ? 1 : k > 0.42 && seam < 0.03 ? 0.75 : 0.16;
    }
  },
  // A key: ring, shaft, teeth.
  key(u, v, i, _t, o) {
    const a = v * TAU;
    if (u < 0.52) {
      const b = (u / 0.52) * TAU;
      const r = 0.52 + 0.13 * cos(a);
      o[0] = -0.72 + r * cos(b);
      o[1] = r * sin(b);
      o[2] = 0.13 * sin(a);
    } else if (u < 0.86) {
      const k = (u - 0.52) / 0.34;
      o[0] = -0.12 + k * 1.35;
      o[1] = 0.1 * cos(a);
      o[2] = 0.1 * sin(a);
    } else {
      const n = u < 0.93 ? 0 : 1;
      const k = (u - 0.86 - n * 0.07) / 0.07;
      const q = v * 4;
      const e = floor(q);
      const f = q - e;
      const X = [f - 0.5, 0.5, 0.5 - f, -0.5][e];
      const Z = [-0.5, f - 0.5, 0.5, 0.5 - f][e];
      o[0] = 0.82 + n * 0.32 + X * 0.15;
      o[1] = 0.08 + k * (n ? 0.42 : 0.3);
      o[2] = Z * 0.15;
    }
    o[3] = 0.34 + 0.5 * hash(i);
  },
  // A coin with a milled edge.
  coin(u, v, _i, _t, o) {
    const a = u * TAU;
    if (v < 0.3) {
      o[0] = 0.92 * cos(a);
      o[1] = 0.92 * sin(a);
      o[2] = (v / 0.3 - 0.5) * 0.2;
      o[3] = floor(u * 75) % 2 ? 0.9 : 0.25;
    } else {
      const side = v < 0.65 ? 1 : -1;
      const k = v < 0.65 ? (v - 0.3) / 0.35 : (v - 0.65) / 0.35;
      const r = 0.92 * sqrt(k);
      o[0] = r * cos(a);
      o[1] = r * sin(a);
      o[2] = side * 0.1;
      const x = o[0] * side;
      const y = o[1];
      const flap = abs(y + 0.3 - (0.48 - abs(x)) * 0.75) < 0.035 && abs(x) < 0.48;
      const box = max(abs(x) / 0.48, abs(y) / 0.32);
      o[3] = (box > 0.92 && box < 1.02) || flap ? 1 : abs(r - 0.76) < 0.02 ? 0.9 : 0.14;
    }
  },
};

const A = [0, 0, 0, 0];
const B = [0, 0, 0, 0];

/**
 * state: { from, to, mix 0..1, noise 0..1, seal 0..1, yaw, pitch, scale, cx, cy, fade, bytes? }
 * With `bytes`, the noise is drawn from real ciphertext.
 */
export function drawForm(ctx, w, h, t, s) {
  const unit = min(w, h) * (s.scale ?? 0.36);
  const cx = s.cx ?? w / 2;
  const cy = s.cy ?? h / 2;
  const sy = sin(s.yaw);
  const cY = cos(s.yaw);
  const sp = sin(s.pitch);
  const cp = cos(s.pitch);
  const f1 = SHAPES[s.from];
  const f2 = SHAPES[s.to ?? s.from];
  const m = s.mix ?? 0;
  const dot = max(1, unit / 215);
  const tick = floor(t * 12);
  const levels = [[], [], [], [], [], [], [], []];
  for (let r = 0, i = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++, i++) {
      const u = c / (COLS - 1);
      const v = r / (ROWS - 1);
      f1(u, v, i, t, A);
      if (m > 0) {
        // Points leave one after the other, along the page.
        const k = ease(m * 1.5 - 0.5 * (0.6 * v + 0.4 * hash(i * 1.7)));
        f2(u, v, i, t, B);
        const lift = sin(k * PI) * 0.16;
        for (let j = 0; j < 4; j++) A[j] += (B[j] - A[j]) * k;
        A[2] += lift * (hash(i * 9.1) - 0.3);
      }
      let light = A[3];
      if (s.noise > 0) {
        const b = s.bytes ? s.bytes[(13 + i) % s.bytes.length] / 255 : hash(i + tick * 17.3);
        const n = s.noise * (hash(i * 5.3) < s.noise ? 1 : 0);
        light += ((b > 0.62 ? 1 : 0.05) - light) * n;
        A[2] += n * (b - 0.5) * 0.09;
      }
      const x = A[0] * cY + A[2] * sy;
      const z = A[2] * cY - A[0] * sy;
      const y = A[1] * cp - z * sp;
      const d = z * cp + A[1] * sp;
      const p = 3.6 / (3.6 - d);
      const a = clamp(light * (1.15 + d * 0.5)) * (s.fade ?? 1);
      if (a > 0.03) levels[min(7, floor(a * 8))].push(cx + x * p * unit, cy + y * p * unit, dot * p * (light > 0.7 ? 1.35 : 1));
    }
  }
  ctx.fillStyle = "#f2f1ec";
  levels.forEach((pts, n) => {
    ctx.globalAlpha = (n + 0.7) / 8;
    for (let k = 0; k < pts.length; k += 3) ctx.fillRect(pts[k], pts[k + 1], pts[k + 2], pts[k + 2]);
  });
  if (s.seal > 0) {
    const p = 3.6 / (3.6 - 0.09);
    const yy = -1.32 / 2 + 1.32 * 0.6;
    const x = 0.09 * sy;
    const z = 0.09 * cY;
    const r = unit * 0.15 * (1 + (1 - ease(s.seal)) * 1.6);
    ctx.globalAlpha = ease(s.seal) * (s.fade ?? 1);
    ctx.save();
    ctx.translate(cx + x * p * unit, cy + (yy * cp - z * sp) * p * unit);
    ctx.transform(cY, 0, sy * sp, cp, 0, 0);
    ctx.fillStyle = "#e0322b";
    ctx.beginPath();
    for (let k = 0; k <= 48; k++) {
      const g = (k / 48) * TAU;
      const q = r * (1 + 0.05 * sin(g * 5 + 1) + 0.03 * sin(g * 8));
      ctx.lineTo(q * cos(g), q * sin(g));
    }
    ctx.fill();
    ctx.strokeStyle = "#0a0a0b";
    ctx.lineWidth = r * 0.1;
    ctx.lineJoin = "round";
    ctx.strokeRect(-r * 0.5, -r * 0.34, r, r * 0.68);
    ctx.beginPath();
    ctx.moveTo(-r * 0.5, -r * 0.34);
    ctx.lineTo(0, r * 0.08);
    ctx.lineTo(r * 0.5, -r * 0.34);
    ctx.stroke();
    ctx.restore();
  }
  ctx.globalAlpha = 1;
}
