import { alpha, loadImage, PALETTE, type Painter } from "./painter";

const LOGO = "/brand/logo-256.png";

/** Arena photo under a scrim that keeps the text readable and ends in canvas. */
export async function drawArena(
  p: Painter,
  image: string | null,
  box: { x: number; y: number; w: number; h: number },
  tints: { left: string; right: string },
) {
  const { x, y, w, h } = box;
  const picture = image ? await loadImage(image) : null;
  const { ctx } = p;
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();
  if (picture) p.cover(picture, x, y, w, h);
  else drawPitch(p, box);
  p.glow(x, y + h, w * 0.85, tints.left, picture ? 0.5 : 0.35);
  p.glow(x + w, y + h * 0.15, w * 0.7, tints.right, picture ? 0.28 : 0.18);
  p.rect(
    x,
    y,
    w,
    h,
    p.verticalGradient(y, y + h, [
      [0, alpha(PALETTE.canvas, 0.82)],
      [0.22, alpha(PALETTE.canvas, 0.35)],
      [0.5, alpha(PALETTE.canvas, 0.5)],
      [0.82, alpha(PALETTE.canvas, 0.9)],
      [1, PALETTE.canvas],
    ]),
  );
  ctx.restore();
}

/** Rocket League pitch lines, used when there is no arena photo to show. */
export function drawPitch(
  p: Painter,
  { x, y, w, h }: { x: number; y: number; w: number; h: number },
) {
  const { ctx } = p;
  const cx = x + w * 0.5;
  const cy = y + h * 0.42;
  const radius = Math.min(w, h) * 0.24;
  const halfW = w * 0.62;
  const halfH = h * 0.62;
  const cut = w * 0.16;
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();
  ctx.strokeStyle = "rgba(255,255,255,0.06)";
  ctx.lineWidth = Math.max(2, w * 0.0035);
  ctx.beginPath();
  ctx.moveTo(cx - halfW + cut, cy - halfH);
  ctx.lineTo(cx + halfW - cut, cy - halfH);
  ctx.lineTo(cx + halfW, cy - halfH + cut);
  ctx.lineTo(cx + halfW, cy + halfH - cut);
  ctx.lineTo(cx + halfW - cut, cy + halfH);
  ctx.lineTo(cx - halfW + cut, cy + halfH);
  ctx.lineTo(cx - halfW, cy + halfH - cut);
  ctx.lineTo(cx - halfW, cy - halfH + cut);
  ctx.closePath();
  ctx.moveTo(cx - halfW, cy);
  ctx.lineTo(cx + halfW, cy);
  ctx.moveTo(cx + radius, cy);
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();
}

/** Logo and name on the left, date on the right. */
export async function drawBrand(p: Painter, x: number, y: number, w: number, u: number, date: string) {
  const size = 56 * u;
  const logo = await loadImage(LOGO);
  let textX = x;
  if (logo) {
    const { ctx } = p;
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(x, y, size, size, 14 * u);
    ctx.clip();
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(logo, x, y, size, size);
    ctx.restore();
    textX += size + 18 * u;
  }
  const mid = y + size / 2;
  p.text("RL Stats", textX, mid, { size: 32 * u, weight: 600, baseline: "middle" });
  p.text(date, x + w, mid, {
    size: 28 * u,
    color: PALETTE.soft,
    align: "right",
    baseline: "middle",
    maxWidth: w * 0.62,
    minSize: 20 * u,
  });
}
