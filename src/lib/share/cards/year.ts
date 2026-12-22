import coverUrl from "@/assets/recap/cover.webp";
import "@/recap/recap.css";
import type { ShareOptions, YearCard } from "../model";
import { alpha, loadImage, type Painter } from "../painter";
import { drawBrand } from "../scenery";

const WHITE = "#ffffff";

/** The recap's cover: the year as big as it fits and the car flying over it. */
export async function drawYearCard(p: Painter, card: YearCard, options: ShareOptions) {
  // Accents live in another file of the font, hence the sample text.
  await document.fonts?.load('italic 900 100px "Archivo Variable"', "2026ÁÑÇ").catch(() => undefined);
  const wide = options.format === "wide";
  const tall = options.format === "story";
  const pad = wide ? 64 : 72;
  const inner = p.width - pad * 2;
  p.rect(0, 0, p.width, p.height, card.color);
  await drawBrand(p, pad, wide ? 52 : tall ? 88 : 64, inner, wide ? 0.85 : 1, card.date);

  // Shrinks until it touches both sides, whatever the digits are.
  const digits = { size: wide ? 400 : 500, display: true, tracking: -0.05, color: WHITE } as const;
  const room = wide ? 780 : inner;
  const size = digits.size * Math.min(1, room / p.measure(card.year, digits));
  const yearY = (wide ? 150 : tall ? 260 : 160) + size * 0.74;
  p.text(card.year, pad - size * 0.02, yearY, { ...digits, size });
  p.text(card.player, pad, yearY + (wide ? 58 : 74), {
    size: wide ? 34 : 42,
    weight: 600,
    color: WHITE,
    maxWidth: wide ? 640 : inner,
  });

  const calendarH = drawCalendar(p, card, pad, p.height - (wide ? 48 : tall ? 96 : 60), inner);
  const statsBottom = p.height - (wide ? 48 : tall ? 96 : 60) - calendarH - (wide ? 44 : tall ? 88 : 48);
  const columns = wide ? 6 : 3;
  const rows = Math.ceil(card.stats.length / columns);
  const rowH = wide ? 104 : tall ? 178 : 138;
  card.stats.forEach((stat, index) => {
    const x = pad + (inner / columns) * (index % columns);
    const y = statsBottom - (rows - 1 - Math.floor(index / columns)) * rowH;
    const maxWidth = inner / columns - 20;
    p.text(stat.value, x, y - (wide ? 38 : 48), {
      size: wide ? 62 : tall ? 94 : 80,
      display: true,
      tracking: -0.035,
      color: WHITE,
      maxWidth,
      minSize: 36,
    });
    p.text(stat.label, x, y, { size: wide ? 27 : 33, color: alpha(WHITE, 0.82), maxWidth, minSize: 20 });
  });

  const statsTop = statsBottom - (rows - 1) * rowH - (wide ? 100 : tall ? 142 : 124);
  const headline = {
    size: wide ? 50 : tall ? 68 : 54,
    weight: 700,
    tracking: -0.025,
    color: WHITE,
  } as const;
  const lines = options.headline.trim()
    ? p.wrap(options.headline.trim(), headline, wide ? 700 : inner, wide ? 1 : 2)
    : [];
  lines.forEach((line, index) => {
    p.text(line, pad, statsTop - (wide ? 16 : 24) - (lines.length - 1 - index) * headline.size * 1.15, {
      ...headline,
      maxWidth: wide ? 760 : inner,
      minSize: 30,
    });
  });

  const cover = await loadImage(coverUrl);
  if (!cover) return;
  const w = wide ? 740 : tall ? 1220 : 900;
  const h = (w * cover.naturalHeight) / cover.naturalWidth;
  const { ctx } = p;
  ctx.save();
  ctx.imageSmoothingQuality = "high";
  // The ball leaves the frame a little: it is going somewhere.
  const x = wide ? p.width - w + 16 : tall ? -96 : p.width - w + 40;
  const y = wide ? 104 : tall ? 640 : 330;
  ctx.drawImage(cover, x, y, w, h);
  ctx.restore();
}

/** Every day of the year; returns how tall it came out. */
function drawCalendar(p: Painter, card: YearCard, x: number, bottom: number, w: number): number {
  const weeks = Math.max(...card.days.map((day) => day.week)) + 1;
  const cell = w / weeks;
  const height = cell * 7;
  for (const { week, weekday, level, won } of card.days) {
    p.rect(
      x + week * cell + cell * 0.09,
      bottom - height + weekday * cell + cell * 0.09,
      cell * 0.82,
      cell * 0.82,
      level === 0 ? alpha(WHITE, 0.13) : alpha(won ? "#ffd23f" : WHITE, 0.68 + level * 0.32),
      cell * 0.2,
    );
  }
  return height;
}
