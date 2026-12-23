import { expect, test, type Page } from "@playwright/test";
import { generateDetail, generateHistory } from "../src/dev/mockData";
import { makeTrack } from "../src/dev/mockTrack";
import { installTauriMock } from "./tauriMock";

const match = generateHistory(1_780_000_000).find((m) => m.scoreBlue + m.scoreOrange > 2)!;
const detail = generateDetail(match);

async function openMatch(page: Page, track: ArrayBuffer) {
  await installTauriMock(page, {
    get_match_detail: {
      match: {
        id: match.id,
        guid: match.guid,
        start_time: new Date(match.startTime * 1000).toISOString(),
        end_time: new Date(match.endTime * 1000).toISOString(),
        arena: match.arena,
        score_blue: match.scoreBlue,
        score_orange: match.scoreOrange,
        winner: match.winner,
        duration_seconds: match.durationSeconds,
      },
      ...detail,
    },
    get_adjacent_matches: { prevId: null, nextId: null },
    get_match_track: Array.from(new Uint8Array(track)),
  });
  await page.goto(`/history/${match.id}`);
}

test("a match with a replay is played again in 2D and in 3D", async ({ page }) => {
  await openMatch(page, makeTrack(match, detail));
  const timeline = page.getByRole("slider", { name: "Momento de la partida" });
  await timeline.scrollIntoViewIfNeeded();
  const at = async () => Number(await timeline.inputValue());

  await page.getByRole("button", { name: "Reproducir" }).first().click();
  await expect.poll(at).toBeGreaterThan(5);
  await page.getByRole("button", { name: "Pausar" }).click();

  // A play starts a bit before it happens.
  await page.getByRole("button", { name: /Gol · 1-0|Gol · 0-1/ }).click();
  await expect(page.getByText(`Gol de ${detail.goals[0].scorerName}`)).toBeVisible({
    timeout: 15_000,
  });

  await page.getByRole("radio", { name: "3D" }).click();
  await expect(page.getByRole("radio", { name: "Seguir auto" })).toBeVisible();
  await expect(page.getByLabel("Cargando la cancha")).toBeHidden({ timeout: 20_000 });
  await expect(page.getByRole("radio", { name: "3D" })).toBeChecked();

  await page.getByRole("radio", { name: "Mapa de calor" }).click();
  await page.getByRole("radio", { name: "Atacando" }).click();
  await expect(page.getByRole("img", { name: /^Dónde estuvo/ })).toBeVisible();
});

test("without a replay the touches tell the match", async ({ page }) => {
  await openMatch(page, new ArrayBuffer(0));
  await expect(page.getByRole("radio", { name: "Jugadas" })).toBeChecked();
  await expect(page.getByText(/guardá la repetición en el juego/)).toBeVisible();
  await page.getByRole("radio", { name: "Mapa de calor" }).click();
  await expect(page.getByRole("img", { name: /^Dónde tocó la pelota/ })).toBeVisible();
});
