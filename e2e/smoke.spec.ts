import { expect, test, type Page } from "@playwright/test";
import { installTauriMock } from "./tauriMock";

function collectConsoleErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  page.on("pageerror", (error) => errors.push(error.message));
  return errors;
}

test("app shell renders", async ({ page }) => {
  const errors = collectConsoleErrors(page);
  await installTauriMock(page);

  await page.goto("/");

  await expect(page.getByRole("navigation")).toBeVisible();
  await expect(page.locator("header h1")).toHaveText(/\S+/);
  await expect(page.locator('[data-tour="nav-analytics"]')).toBeVisible();
  await expect(
    page.getByText(/Listo para despegar|Ready for takeoff/),
  ).toBeVisible();

  await page.waitForTimeout(300);
  expect(errors).toEqual([]);
});

test("navigates to Analytics", async ({ page }) => {
  const errors = collectConsoleErrors(page);
  await installTauriMock(page);

  await page.goto("/");
  await page.locator('[data-tour="nav-analytics"]').click();

  await expect(page).toHaveURL(/\/analytics$/);
  await expect(page.locator('[data-tour="nav-analytics"]')).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(
    page.getByText(/No hay datos para este período|No data for this period/),
  ).toBeVisible();
  await expect(
    page.getByText(/La interfaz tuvo un problema/),
  ).toHaveCount(0);

  await page.waitForTimeout(300);
  expect(errors).toEqual([]);
});
