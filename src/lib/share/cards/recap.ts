import { headlineBlock, stackBlocks, stackHeight, statsBlock, type Block } from "../blocks";
import type { RecapCard, ShareOptions } from "../model";
import { alpha, PALETTE, type Painter } from "../painter";
import { drawArena, drawBrand } from "../scenery";

export async function drawRecapCard(p: Painter, card: RecapCard, options: ShareOptions) {
  const wide = options.format === "wide";
  const pad = wide ? 60 : 72;
  const heroW = wide ? 800 : p.width;
  const sideX = wide ? heroW + 40 : pad;
  const sideW = p.width - sideX - pad;
  const u = wide ? 0.78 : options.format === "post" ? 0.9 : 1;
  const gap = 60 * u;
  const bottom = p.height - (wide ? 60 : 76);

  const details: Block[] = [];
  if (card.games.length > 1) details.push(gamesBlock(p, card, sideX, sideW, u));
  else if (card.days.length > 1) details.push(daysBlock(p, card, sideX, sideW, u));
  details.push(statsBlock(p, card.stats, sideX, sideW, u));
  if (card.mates.length > 0 && !options.hideNames) {
    details.push(matesBlock(p, card, sideX, sideW, u));
  }
  const detailsH = stackHeight(details, gap);
  // Without a photo the backdrop can run under both halves with no seam.
  const sceneW = card.arenaImage ? heroW : p.width;
  const heroH = wide ? p.height : Math.max(p.height * 0.36, bottom - detailsH - gap);

  await drawArena(
    p,
    card.arenaImage,
    { x: 0, y: 0, w: sceneW, h: heroH },
    { left: card.wins >= card.losses ? PALETTE.accent : PALETTE.loss, right: PALETTE.blue },
  );
  if (wide && sceneW < p.width) {
    const fade = p.ctx.createLinearGradient(heroW - 260, 0, heroW, 0);
    fade.addColorStop(0, alpha(PALETTE.canvas, 0));
    fade.addColorStop(1, PALETTE.canvas);
    p.rect(heroW - 260, 0, 260, p.height, fade);
  }
  await drawBrand(p, pad, wide ? 56 : 68, p.width - pad * 2, wide ? 0.82 : 1, card.date);
  drawRecord(p, card, options.headline, pad, wide ? bottom : heroH - 8 * u, heroW - pad * 2, wide ? 0.86 : heroH < 700 ? 0.84 : 1);
  stackBlocks(details, wide ? Math.max(150, (p.height - detailsH) / 2 + 30) : heroH + gap, gap);
}

function drawRecord(
  p: Painter,
  card: RecapCard,
  headline: string,
  x: number,
  bottom: number,
  w: number,
  u: number,
) {
  const sentence = headlineBlock(p, headline, x, w, {
    size: 54 * u,
    weight: 600,
    tracking: -0.02,
  });
  let y = bottom - sentence.height;
  sentence.draw(y);

  y -= sentence.height > 0 ? 58 * u : 10 * u;
  const labels = { size: 34 * u, weight: 500, color: PALETTE.soft } as const;
  const digits = { size: 340 * u, weight: 800, tracking: -0.04 } as const;
  const baseline = y - 56 * u;
  const winsW = p.text(String(card.wins), x - 12 * u, baseline, { ...digits, color: PALETTE.win });
  const lossX = Math.max(x + winsW + 70 * u, x + p.measure(card.winsLabel, labels) + 70 * u);
  p.text(String(card.losses), lossX - 12 * u, baseline, { ...digits, color: alpha(PALETTE.loss, 0.8) });
  p.text(card.winsLabel, x, y, labels);
  p.text(card.lossesLabel, lossX, y, labels);
  // Next to the labels when it fits, above the digits when the record is wide.
  const rate = { ...labels, color: PALETTE.text, weight: 600, align: "right" } as const;
  const rateW = p.measure(card.winRate, rate);
  const beside = lossX + p.measure(card.lossesLabel, labels) + 36 * u + rateW <= x + w;
  p.text(card.winRate, x + w, beside ? y : baseline - 304 * u, rate);

  p.text(card.title, x, baseline - 304 * u, {
    size: 40 * u,
    weight: 600,
    maxWidth: beside ? w : w - rateW - 36 * u,
    minSize: 26 * u,
  });
  p.text(card.player, x, baseline - 358 * u, { size: 32 * u, color: PALETTE.soft, maxWidth: w });
}

/** One tile per match in playing order: the shape of the session at a glance. */
function gamesBlock(p: Painter, card: RecapCard, x: number, w: number, u: number): Block {
  const count = card.games.length;
  const perRow = count <= 10 ? Math.max(count, 5) : Math.min(10, Math.ceil(count / 2));
  const rows = card.games.slice(-perRow * 3);
  const space = 12 * u;
  const tileW = (w - space * (perRow - 1)) / perRow;
  const tileH = Math.min(96 * u, Math.max(tileW * 0.72, 62 * u));
  const lines = Math.ceil(rows.length / perRow);
  return {
    height: 46 * u + lines * tileH + (lines - 1) * space,
    draw: (y) => {
      p.text(card.stripLabel, x, y + 24 * u, { size: 28 * u, color: PALETTE.soft });
      rows.forEach((game, index) => {
        const left = x + (index % perRow) * (tileW + space);
        const top = y + 46 * u + Math.floor(index / perRow) * (tileH + space);
        const color =
          game.result === "win" ? PALETTE.win : game.result === "loss" ? PALETTE.loss : PALETTE.muted;
        p.rect(left, top, tileW, tileH, alpha(color, game.result === "win" ? 0.92 : 0.2), 12 * u);
        p.text(game.score, left + tileW / 2, top + tileH / 2 + 2, {
          size: Math.min(34 * u, tileW * 0.36),
          weight: 700,
          color: game.result === "win" ? PALETTE.canvas : color,
          align: "center",
          baseline: "middle",
        });
      });
    },
  };
}

/** Wins above the line, losses below it, one column per day. */
function daysBlock(p: Painter, card: RecapCard, x: number, w: number, u: number): Block {
  const days = card.days.slice(-31);
  const half = 92 * u;
  return {
    height: 46 * u + half * 2 + 44 * u,
    draw: (y) => {
      p.text(card.stripLabel, x, y + 24 * u, { size: 28 * u, color: PALETTE.soft });
      const peak = Math.max(...days.map((day) => Math.max(day.wins, day.losses)), 1);
      const mid = y + 46 * u + half;
      const slot = w / days.length;
      const bar = Math.min(slot * 0.62, 72 * u);
      const labelEvery = Math.ceil(days.length / Math.max(1, Math.floor(w / (92 * u))));
      p.rect(x, mid - u, w, 2 * u, PALETTE.line);
      days.forEach((day, index) => {
        const center = x + slot * (index + 0.5);
        const winH = (day.wins / peak) * (half - 10 * u);
        const lossH = (day.losses / peak) * (half - 10 * u);
        const radius = Math.min(8 * u, bar / 3);
        if (winH > 0) p.rect(center - bar / 2, mid - 3 * u - winH, bar, winH, PALETTE.win, radius);
        if (lossH > 0) {
          p.rect(center - bar / 2, mid + 3 * u, bar, lossH, alpha(PALETTE.loss, 0.75), radius);
        }
        if (index % labelEvery === 0) {
          p.text(day.label, center, y + 46 * u + half * 2 + 34 * u, {
            size: 23 * u,
            color: PALETTE.muted,
            align: "center",
          });
        }
      });
    },
  };
}

function matesBlock(p: Painter, card: RecapCard, x: number, w: number, u: number): Block {
  const mates = card.mates.slice(0, 3);
  const rowH = 58 * u;
  return {
    height: 40 * u + mates.length * rowH,
    draw: (y) => {
      p.text(card.matesLabel, x, y + 24 * u, { size: 28 * u, color: PALETTE.soft });
      mates.forEach((mate, index) => {
        const top = y + 40 * u + index * rowH;
        if (index > 0) p.rect(x, top, w, 2 * u, PALETTE.line);
        const mid = top + rowH / 2 + 2 * u;
        p.text(mate.name, x, mid, {
          size: 32 * u,
          weight: 600,
          baseline: "middle",
          maxWidth: w - 180 * u,
        });
        p.text(mate.record, x + w, mid, {
          size: 32 * u,
          weight: 600,
          align: "right",
          baseline: "middle",
        });
      });
    },
  };
}
