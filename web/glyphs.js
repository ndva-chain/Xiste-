// The same script as in the film: one byte, one sign.
export function drawGlyph(c, byte, x, y, s) {
  const a = x + s * 0.2;
  const b = x + s * 0.8;
  const t = y + s * 0.18;
  const d = y + s * 0.82;
  const mx = x + s / 2;
  const my = y + s / 2;
  const strokes = [[a, t, a, d], [b, t, b, d], [a, t, b, t], [a, d, b, d], [a, my, b, my], null, [a, t, b, d], [mx, t, mx, d]];
  c.lineWidth = Math.max(1.2, s * 0.07);
  c.lineCap = "square";
  c.beginPath();
  strokes.forEach((l, bit) => {
    if (!(byte & (1 << bit))) return;
    if (l) {
      c.moveTo(l[0], l[1]);
      c.lineTo(l[2], l[3]);
    } else {
      c.moveTo(mx + s * 0.17, my);
      c.arc(mx, my, s * 0.17, 0, Math.PI * 2);
    }
  });
  c.stroke();
}
