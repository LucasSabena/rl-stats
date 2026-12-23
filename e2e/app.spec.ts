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

/** The profile open is "Principal", and Steam has another account open. */
const otherSteamAccount = {
  get_settings_cmd: {
    player_name: "Principal",
    local_primary_id: "Steam|1|0",
    language: "es",
    warn_on_profile_mismatch: true,
  },
  detect_local_accounts_cmd: [
    { primary_id: "Steam|2|0", platform: "steam", display_name: "Si Locura", active: true },
  ],
};

test("the account notice can be answered with a recap waiting", async ({ page }) => {
  await page.clock.setFixedTime(new Date(recap.year + 1, 0, 3, 12));
  await installTauriMock(page, {
    ...otherSteamAccount,
    get_year_recaps: [{ recap, seen: false }],
    find_matching_profile_cmd: { id: "locura", name: "Si Locura", local_primary_id: "Steam|2|0" },
  });
  await page.goto("/");

  const notice = page.getByRole("dialog", { name: "Estás con otra cuenta" });
  await expect(notice.getByRole("button", { name: "Pasar al perfil Si Locura" })).toBeVisible();
  // The account already has a profile: joining it to this one is not offered.
  await expect(notice.getByRole("button", { name: /^Unir/ })).toHaveCount(0);

  await notice.getByRole("button", { name: "Seguir en Principal" }).click();
  await expect(notice).toBeHidden();
  await expect(page.getByRole("dialog", { name: String(recap.year) })).toBeVisible();
});

test("joining two accounts asks for the word", async ({ page }) => {
  await installTauriMock(page, otherSteamAccount);
  await page.goto("/");

  await page.getByRole("button", { name: "Unir Si Locura a Principal" }).click();
  const confirm = page.getByRole("dialog", { name: "¿Unir Si Locura a Principal?" });
  const join = confirm.getByRole("button", { name: "Unir cuentas" });
  await expect(join).toBeDisabled();
  await page.keyboard.type("uni");
  await page.keyboard.press("Enter");
  await expect(join).toBeDisabled();
  expect(await page.evaluate(() => window.__calls.link_player_identity_cmd)).toBeUndefined();

  await page.keyboard.type("r");
  await join.click();
  await expect(confirm).toBeHidden();
  expect(await page.evaluate(() => window.__calls.link_player_identity_cmd)).toEqual([
    { primaryId: "Steam|2|0", playerName: "Si Locura" },
  ]);
});
