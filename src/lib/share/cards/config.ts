import { headlineBlock } from "../blocks";
import type { ConfigCard, ShareOptions } from "../model";
import { PALETTE, type Painter } from "../painter";
import { drawBrand } from "../scenery";

/** Camera, deadzone, controls and hardware as a readable spec sheet. */
export async function drawConfigCard(p: Painter, card: ConfigCard, options: ShareOptions) {
  const wide = options.format === "wide";
  const pad = wide ? 60 : 72;
  const w = p.width - pad * 2;
  p.glow(0, 0, p.width * 0.8, PALETTE.accent, 0.3);
  const brandU = wide ? 0.82 : 1;
  await drawBrand(p, pad, wide ? 56 : 68, w, brandU, card.date);

  const nameSize = wide ? 84 : 112;
  let y = (wide ? 56 : 68) + 56 * brandU + (wide ? 110 : options.format === "post" ? 140 : 190);
  p.text(card.name, pad, y, {
    size: nameSize,
    weight: 800,
    tracking: -0.04,
    maxWidth: w,
    minSize: nameSize * 0.5,
  });
  const sentence = headlineBlock(p, options.headline, pad, w, {
    size: wide ? 30 : 38,
    color: PALETTE.soft,
  });
  sentence.draw(y + 28);
  y += 28 + sentence.height + (wide ? 34 : 60);

  const columnGap = 72;
  const perRow = 3;
  const groups = card.groups.map((group) => ({
    ...group,
    // Title plus rows, in units; the last 0.35 is the gap to the next group.
    units: 1.15 + Math.ceil(group.items.length / perRow) * 1.7,
  }));
  const split = wide ? balancedSplit(groups.map((group) => group.units)) : groups.length;
  const total = (list: { units: number }[]) => list.reduce((sum, group) => sum + group.units, 0);
  const tallest = Math.max(total(groups.slice(0, split)), total(groups.slice(split)), 1);
  const columnW = split < groups.length ? (w - columnGap) / 2 : w;
  const unit = Math.min(
    wide ? 76 : options.format === "story" ? 90 : 80,
    (p.height - (wide ? 40 : 60) - y) / tallest,
  );

  let cursor = y;
  groups.forEach((group, position) => {
    if (position === split) cursor = y;
    const column = position >= split ? 1 : 0;
    const x = pad + column * (columnW + columnGap);
    p.text(group.title, x, cursor + unit * 0.42, {
      size: unit * 0.4,
      weight: 600,
      color: PALETTE.accent,
    });
    p.rect(x, cursor + unit * 0.68, columnW, 2, PALETTE.line);
    group.items.forEach((item, index) => {
      const cellW = columnW / perRow;
      const left = x + (index % perRow) * cellW;
      const top = cursor + unit * 0.8 + Math.floor(index / perRow) * unit * 1.7;
      p.text(item.value, left, top + unit * 0.78, {
        size: unit * 0.56,
        weight: 700,
        tracking: -0.02,
        maxWidth: cellW - 16,
        minSize: unit * 0.28,
      });
      p.text(item.label, left, top + unit * 1.2, {
        size: unit * 0.31,
        color: PALETTE.soft,
        maxWidth: cellW - 16,
        minSize: unit * 0.22,
      });
    });
    cursor += group.units * unit;
  });
}

/** Where to break a list so both columns end up about as tall. */
function balancedSplit(heights: number[]): number {
  if (heights.length < 2) return heights.length;
  let best = 1;
  let bestTallest = Infinity;
  for (let split = 1; split < heights.length; split += 1) {
    const sum = (list: number[]) => list.reduce((total, height) => total + height, 0);
    const tallest = Math.max(sum(heights.slice(0, split)), sum(heights.slice(split)));
    if (tallest < bestTallest) [best, bestTallest] = [split, tallest];
  }
  return best;
}
