import { expect, test } from "@playwright/test";
import { mockRecaps } from "../src/dev/mockRecap";
import { installTauriMock } from "./tauriMock";

const { recap } = mockRecaps[0];

test("the save bar follows what changed in Settings", async ({ page }) => {
  await installTauriMock(page);
  await page.goto("/settings");

  const save = page.getByRole("button", { name: "Guardar cambios" });
  await expect(save).toBeInViewport();
  await expect(save).toBeDisabled();

  const name = page.locator('[data-setting="playerName"] input');
  await name.fill("Otro nombre");
  await expect(page.getByText("1 cambio sin guardar")).toBeVisible();

  // Going to look at something else must not lose the edit.
  await page.locator('[data-tour="nav-analytics"]').click();
  await expect(page).toHaveURL(/\/analytics$/);
  await page.goBack();
  await expect(name).toHaveValue("Otro nombre");

  await expect(save).toBeInViewport();
  await save.click();
  await expect(page.getByText("Todo guardado")).toBeVisible();
  const sent = await page.evaluate(() => window.__calls.set_settings_cmd);
  expect(sent).toEqual([{ settings: { player_name: "Otro nombre" } }]);
});

test("the recap opens by itself once and can be played again", async ({ page }) => {
  await page.clock.setFixedTime(new Date(recap.year + 1, 0, 3, 12));
  await installTauriMock(page, { get_year_recaps: [{ recap, seen: false }] });
  await page.goto("/");

  const story = page.getByRole("dialog", { name: String(recap.year) });
  await expect(story).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => window.__calls.mark_recap_seen))
    .toEqual([{ year: recap.year }]);
  await page.keyboard.press("Escape");
  await expect(story).toBeHidden();

  await page.goto("/recap");
  // A new page load asks the mock again, which still says "not seen".
  await expect(story).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: /Volver a ver|Ver el resumen/ }).first().click();
  await expect(story).toBeVisible();
});
