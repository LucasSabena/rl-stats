import { headlineBlock, type Block } from "../blocks";
import type { BreakdownCard, ShareOptions } from "../model";
import { alpha, PALETTE, type Painter } from "../painter";
import { drawArena, drawBrand } from "../scenery";

export async function drawBreakdownCard(p: Painter, card: BreakdownCard, options: ShareOptions) {
  const wide = options.format === "wide";
  const pad = wide ? 60 : 72;
  const heroW = wide ? 760 : p.width;
  const listX = wide ? heroW + 20 : pad;
  const listW = p.width - listX - pad;
  const u = wide ? 0.78 : options.format === "post" ? 0.88 : 1;
  const bottom = p.height - (wide ? 64 : 80);

  const maxRows = options.format === "story" ? 9 : wide ? 7 : 6;
  const list = rowsBlock(p, card, listX, listW, u, maxRows, wide ? 640 : p.height * 0.5);
  const heroH = wide ? p.height : bottom - list.height - 56 * u;

  await drawArena(
    p,
    null,
    { x: 0, y: 0, w: p.width, h: heroH },
    { left: PALETTE.accent, right: PALETTE.blue },
  );
  await drawBrand(p, pad, wide ? 56 : 68, p.width - pad * 2, wide ? 0.82 : 1, card.date);

  const heroU = wide ? 0.84 : heroH < 720 ? 0.8 : 1;
  const w = heroW - pad * 2;
  const sentence = headlineBlock(p, options.headline, pad, w, {
    size: 52 * heroU,
    weight: 600,
    tracking: -0.02,
  }, 3);
  let y = (wide ? bottom : heroH) - sentence.height;
  sentence.draw(y);
  y -= sentence.height > 0 ? 46 * heroU : 0;
  p.text(card.heroLabel, pad, y, { size: 36 * heroU, color: PALETTE.soft, maxWidth: w });
  y -= 62 * heroU;
  p.text(card.heroValue, pad - 10 * heroU, y, {
    size: 270 * heroU,
    weight: 800,
    tracking: -0.035,
    color: PALETTE.accent,
    maxWidth: w,
    minSize: 96 * heroU,
  });
  y -= 246 * heroU;
  p.text(card.title, pad, y, { size: 44 * heroU, weight: 600, maxWidth: w, minSize: 28 * heroU });
  p.text(card.player, pad, y - 56 * heroU, { size: 32 * heroU, color: PALETTE.soft, maxWidth: w });

  list.draw(wide ? (p.height - list.height) / 2 + 40 : heroH + 56 * u);
}

function rowsBlock(
  p: Painter,
  card: BreakdownCard,
  x: number,
  w: number,
  u: number,
  maxRows: number,
  maxHeight: number,
): Block {
  // Keep the row the card is about even when the list has to be cut.
  const kept = card.rows
    .map((row, index) => ({ ...row, index }))
    .filter((row, position) => position < maxRows - 1 || row.index === card.highlight || card.rows.length <= maxRows)
    .slice(0, maxRows);
  const rowH = Math.min(132 * u, Math.max(88 * u, maxHeight / Math.max(kept.length, 1)));
  const peak = card.isWinRate ? 100 : Math.max(...kept.map((row) => row.value), 1);
  return {
    height: rowH * kept.length,
    draw: (top) => {
      kept.forEach((row, position) => {
        const y = top + position * rowH;
        const active = row.index === card.highlight;
        const valueStyle = { size: 38 * u, weight: 700 } as const;
        const valueW = p.measure(row.valueLabel, valueStyle);
        const labelW = p.text(row.label, x, y + 34 * u, {
          size: 33 * u,
          weight: active ? 700 : 500,
          color: active ? PALETTE.text : PALETTE.soft,
          maxWidth: w - valueW - 190 * u,
        });
        p.text(row.detail, x + labelW + 16 * u, y + 34 * u, { size: 25 * u, color: PALETTE.muted });
        p.text(row.valueLabel, x + w, y + 35 * u, {
          ...valueStyle,
          color: active ? PALETTE.text : PALETTE.soft,
          align: "right",
        });
        const barY = y + 52 * u;
        const barH = 18 * u;
        p.rect(x, barY, w, barH, PALETTE.track, barH / 2);
        p.rect(
          x,
          barY,
          Math.max((w * row.value) / peak, barH),
          barH,
          active ? PALETTE.accent : alpha(PALETTE.accent, 0.42),
          barH / 2,
        );
        if (card.isWinRate) p.rect(x + w / 2 - u, barY - 5 * u, 2 * u, barH + 10 * u, PALETTE.soft);
      });
    },
  };
}
