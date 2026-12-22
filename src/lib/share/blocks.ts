import type { ShareStatItem } from "./model";
import { PALETTE, type Painter, type TextStyle } from "./painter";

/**
 * A piece of a card with a known height. Cards stack blocks and give what is
 * left to the hero, so every format is filled no matter how many players or
 * matches there are.
 */
export interface Block {
  height: number;
  draw: (y: number) => void;
}

export function stackBlocks(blocks: Block[], top: number, gap: number) {
  let y = top;
  for (const block of blocks) {
    block.draw(y);
    y += block.height + gap;
  }
}

export const stackHeight = (blocks: Block[], gap: number) =>
  blocks.reduce((sum, block) => sum + block.height, 0) + gap * Math.max(blocks.length - 1, 0);

/** Row of big numbers separated by hairlines. */
export function statsBlock(
  p: Painter,
  stats: ShareStatItem[],
  x: number,
  w: number,
  u: number,
): Block {
  const hasDetail = stats.some((stat) => stat.detail);
  return {
    height: (hasDetail ? 158 : 124) * u,
    draw: (y) => {
      const column = w / stats.length;
      stats.forEach((stat, index) => {
        const left = x + column * index;
        const inset = index === 0 ? 0 : 24 * u;
        if (index > 0) p.rect(left, y + 8 * u, 2 * u, (hasDetail ? 142 : 108) * u, PALETTE.line);
        const maxWidth = column - inset - 14 * u;
        p.text(stat.value, left + inset, y + 70 * u, {
          size: 80 * u,
          weight: 700,
          tracking: -0.04,
          maxWidth,
          minSize: 40 * u,
        });
        p.text(stat.label, left + inset, y + 112 * u, {
          size: 27 * u,
          color: PALETTE.soft,
          maxWidth,
          minSize: 18 * u,
        });
        if (stat.detail) {
          p.text(stat.detail, left + inset, y + 148 * u, {
            size: 24 * u,
            color: PALETTE.muted,
            maxWidth,
            minSize: 17 * u,
          });
        }
      });
    },
  };
}

/** Sentence that wraps to two lines; zero height when it was cleared. */
export function headlineBlock(
  p: Painter,
  text: string,
  x: number,
  w: number,
  style: TextStyle,
  maxLines = 2,
): Block {
  const lines = text.trim() ? p.wrap(text.trim(), style, w, maxLines) : [];
  const lineHeight = style.size * 1.18;
  return {
    height: lines.length * lineHeight,
    draw: (y) =>
      lines.forEach((line, index) =>
        p.text(line, x, y + lineHeight * index + style.size * 0.95, {
          ...style,
          maxWidth: w,
          minSize: style.size * 0.6,
        }),
      ),
  };
}
