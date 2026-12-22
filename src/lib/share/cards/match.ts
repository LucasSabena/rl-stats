import { headlineBlock, stackBlocks, stackHeight, statsBlock, type Block } from "../blocks";
import type { MatchCard, ShareOptions, SharePlayerRow } from "../model";
import { alpha, loadImage, PALETTE, teamColor, type Painter } from "../painter";
import { drawArena, drawBrand } from "../scenery";

const RESULT_COLOR = { win: PALETTE.win, loss: PALETTE.loss, draw: PALETTE.soft } as const;

export async function drawMatchCard(p: Painter, card: MatchCard, options: ShareOptions) {
  const wide = options.format === "wide";
  const pad = wide ? 60 : 72;
  const heroW = wide ? 880 : p.width;
  const sideX = wide ? heroW + 20 : pad;
  const sideW = wide ? p.width - sideX - pad : p.width - pad * 2;
  // The horizontal and 4:5 formats have less height for the same rows.
  const crowded = card.players.length > 4;
  const u = wide ? 0.72 : options.format === "post" ? (crowded ? 0.84 : 0.92) : 1;
  const gap = (wide ? 44 : 48) * u;
  const bottom = p.height - (wide ? 60 : 64);

  const details: Block[] = [];
  if (card.me) details.push(await meBlock(p, card.me, sideX, sideW, u));
  const timeline = card.goals.length > 0 ? timelineBlock(p, card, wide ? pad : sideX, wide ? heroW - pad * 2 : sideW, u) : null;
  if (timeline && !wide) details.push(timeline);
  if (card.players.length > 0) details.push(rosterBlock(p, card, options, sideX, sideW, u));

  const detailsH = stackHeight(details, gap);
  const heroH = wide ? p.height : Math.max(p.height * 0.32, bottom - detailsH - gap);

  await drawArena(
    p,
    card.arenaImage,
    { x: 0, y: 0, w: heroW, h: heroH },
    { left: teamColor(card.ownTeam), right: teamColor(card.ownTeam === 0 ? 1 : 0) },
  );
  if (wide) {
    // Blend the photo into the panel on the right.
    const fade = p.ctx.createLinearGradient(heroW - 260, 0, heroW, 0);
    fade.addColorStop(0, alpha(PALETTE.canvas, 0));
    fade.addColorStop(1, PALETTE.canvas);
    p.rect(heroW - 260, 0, 260, p.height, fade);
  }
  await drawBrand(p, pad, wide ? 56 : 68, p.width - pad * 2, wide ? 0.82 : 1, card.date);

  const heroBottom = wide ? bottom - (timeline ? timeline.height + 40 : 0) : heroH - 8 * u;
  drawScore(p, card, options.headline, pad, heroBottom, heroW - pad * 2, wide ? 0.86 : heroH < 620 ? 0.8 : 1);
  if (wide && timeline) timeline.draw(bottom - timeline.height);

  stackBlocks(details, wide ? Math.max(150, (p.height - detailsH) / 2 + 30) : heroH + gap, gap);
}

/** Score, result and headline, laid out upwards from `bottom`. */
function drawScore(
  p: Painter,
  card: MatchCard,
  headline: string,
  x: number,
  bottom: number,
  w: number,
  u: number,
) {
  const sentence = headlineBlock(p, headline, x, w, {
    size: 46 * u,
    weight: 500,
    color: PALETTE.soft,
    tracking: -0.01,
  });
  let y = bottom - sentence.height;
  sentence.draw(y);

  y -= sentence.height > 0 ? 30 * u : 12 * u;
  p.text(card.resultLabel, x, y, {
    size: 92 * u,
    weight: 800,
    tracking: -0.035,
    color: card.result ? RESULT_COLOR[card.result] : PALETTE.text,
    maxWidth: w,
    minSize: 48 * u,
  });

  y -= 118 * u;
  const digits = { size: 330 * u, weight: 800, tracking: -0.055 } as const;
  const own = String(card.ownScore);
  const ownWidth = p.text(own, x - 12 * u, y, { ...digits, color: teamColor(card.ownTeam) });
  const dashX = x + ownWidth + 14 * u;
  p.rect(dashX, y - 128 * u, 62 * u, 16 * u, "rgba(255,255,255,0.45)", 8 * u);
  p.text(String(card.rivalScore), dashX + 86 * u, y, {
    ...digits,
    color: alpha(teamColor(card.ownTeam === 0 ? 1 : 0), 0.62),
  });

  p.text(card.meta, x, y - 292 * u, {
    size: 32 * u,
    weight: 500,
    color: PALETTE.text,
    maxWidth: w,
    minSize: 22 * u,
  });
}

async function meBlock(
  p: Painter,
  me: NonNullable<MatchCard["me"]>,
  x: number,
  w: number,
  u: number,
): Promise<Block> {
  const icon = me.rank ? await loadImage(me.rank.iconUrl) : null;
  const stats = statsBlock(p, me.stats, x, w, u);
  const header = 84 * u;
  return {
    height: header + stats.height,
    draw: (y) => {
      const mid = y + 28 * u;
      let right = x + w;
      if (me.rank) {
        const mmr = `${me.rank.mmr} MMR`;
        const style = { size: 30 * u, weight: 500, color: PALETTE.soft } as const;
        p.text(mmr, right, mid, { ...style, align: "right", baseline: "middle" });
        right -= p.measure(mmr, style) + 12 * u;
        if (icon) {
          const size = 56 * u;
          p.ctx.drawImage(icon, right - size, mid - size / 2, size, size);
          right -= size;
        }
        right -= 24 * u;
      }
      const tagW = me.isMvp ? 92 * u : 0;
      const nameW = p.text(me.name, x, mid, {
        size: 46 * u,
        weight: 700,
        tracking: -0.02,
        baseline: "middle",
        maxWidth: right - x - tagW,
        minSize: 30 * u,
      });
      if (me.isMvp) {
        const left = x + nameW + 18 * u;
        p.rect(left, mid - 21 * u, 84 * u, 42 * u, "#e8b04b", 10 * u);
        p.text("MVP", left + 42 * u, mid + 2 * u, {
          size: 25 * u,
          weight: 800,
          color: PALETTE.canvas,
          align: "center",
          baseline: "middle",
        });
      }
      stats.draw(y + header);
    },
  };
}

/** Every goal on the match clock, with the running score above it. */
function timelineBlock(p: Painter, card: MatchCard, x: number, w: number, u: number): Block {
  return {
    height: 118 * u,
    draw: (y) => {
      const lineY = y + 62 * u;
      const inset = 26 * u;
      p.rect(x, lineY - 2 * u, w, 4 * u, PALETTE.track, 2 * u);
      let own = 0;
      let rival = 0;
      let lastLabel = -Infinity;
      let lastX = -Infinity;
      for (const goal of card.goals) {
        if (goal.team === card.ownTeam) own += 1;
        else rival += 1;
        // Goals seconds apart must stay readable as separate marks.
        const goalX = Math.max(x + inset + (w - inset * 2) * goal.at, lastX + 34 * u);
        lastX = goalX;
        p.circle(goalX, lineY, 14 * u, teamColor(goal.team), PALETTE.canvas, 5 * u);
        if (goal.isLocal) p.circle(goalX, lineY, 5 * u, PALETTE.canvas);
        if (goalX - lastLabel < 78 * u) continue;
        lastLabel = goalX;
        p.text(`${own}–${rival}`, goalX, y + 28 * u, {
          size: 28 * u,
          weight: 600,
          align: "center",
        });
        p.text(goal.clock, goalX, y + 110 * u, {
          size: 23 * u,
          color: PALETTE.muted,
          align: "center",
        });
      }
    },
  };
}

function rosterBlock(
  p: Painter,
  card: MatchCard,
  options: ShareOptions,
  x: number,
  w: number,
  u: number,
): Block {
  const rowH = 60 * u;
  const headerH = 40 * u;
  const teamGap = 18 * u;
  const teams: SharePlayerRow[][] = [card.ownTeam, card.ownTeam === 0 ? 1 : 0].map((team) =>
    card.players.filter((player) => player.team === team),
  );
  const filled = teams.filter((team) => team.length > 0);
  const columns = [
    { key: "score", right: 300 * u },
    { key: "goals", right: 200 * u },
    { key: "assists", right: 102 * u },
    { key: "saves", right: 16 * u },
  ] as const;

  return {
    height: headerH + card.players.length * rowH + teamGap * Math.max(filled.length - 1, 0),
    draw: (top) => {
      for (const column of columns) {
        p.text(card.columns[column.key], x + w - column.right, top + 22 * u, {
          size: 23 * u,
          color: PALETTE.muted,
          align: "right",
        });
      }
      let y = top + headerH;
      let anonymous = 0;
      for (const team of filled) {
        const color = teamColor(team[0].team);
        p.rect(x, y + 6 * u, 6 * u, team.length * rowH - 12 * u, color, 3 * u);
        for (const player of team) {
          if (player.isLocal) p.rect(x + 14 * u, y, w - 14 * u, rowH, alpha(color, 0.16), 12 * u);
          const mid = y + rowH / 2 + 1;
          const hidden = options.hideNames && !player.isLocal;
          if (hidden) anonymous += 1;
          p.text(hidden ? `${card.anonymousLabel} ${anonymous}` : player.name, x + 32 * u, mid, {
            size: 31 * u,
            weight: player.isLocal ? 700 : 500,
            color: player.isLocal ? PALETTE.text : PALETTE.soft,
            baseline: "middle",
            maxWidth: w - 440 * u,
          });
          for (const column of columns) {
            p.text(String(player[column.key]), x + w - column.right, mid, {
              size: 31 * u,
              weight: column.key === "score" || player.isLocal ? 700 : 500,
              color:
                player[column.key] === 0
                  ? PALETTE.muted
                  : player.isLocal || column.key === "score"
                    ? PALETTE.text
                    : PALETTE.soft,
              align: "right",
              baseline: "middle",
            });
          }
          y += rowH;
        }
        y += teamGap;
      }
    },
  };
}
