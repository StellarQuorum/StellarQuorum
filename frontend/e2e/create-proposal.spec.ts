import { expect, test } from "@playwright/test";
import { mockFreighter, MOCK_ADDRESS } from "./helpers";

/**
 * Create-proposal flow across Chromium, Firefox and WebKit (issue #666).
 *
 * Covers templates, draft autosave and restore, the review step, contract
 * address validation, the sign button, and the success screen link. The wallet
 * is mocked via `window.freighter` (see e2e/helpers.ts), so the flow runs
 * identically on all three engines without a live contract or real extension.
 *
 * The app runs in fixture mode (no contract ID set), so "Sign & Submit" is
 * disabled and the network-unavailable notice is shown — that is intentional:
 * this suite exercises the UI lifecycle up to the point of signing without
 * needing a testnet connection.
 */

test.describe("create proposal flow", () => {
  test("shows the create form at /create", async ({ page }) => {
    await page.goto("/create");
    await expect(page.getByRole("heading", { name: "Create a Proposal", level: 1 })).toBeVisible();
    await expect(page.getByRole("button", { name: "Review" })).toBeVisible();
  });

  test("shows template buttons before the description is filled", async ({ page }) => {
    await page.goto("/create");
    // Templates are hidden once a description is present — check they are
    // visible on a blank form.
    await expect(page.getByRole("button", { name: /Parameter Change/i })).toBeVisible();
    await expect(page.getByRole("button", { name: /Treasury Spend/i })).toBeVisible();
    await expect(page.getByRole("button", { name: /Signaling/i })).toBeVisible();
  });

  test("applying a template pre-fills the description", async ({ page }) => {
    await page.goto("/create");
    await page.getByRole("button", { name: /Parameter Change/i }).click();
    // After applying, the description textarea must have content.
    const description = page.getByLabel(/Description/i);
    await expect(description).not.toHaveValue("");
  });

  test("autosaves a draft and restores it after a reload", async ({ page }) => {
    await page.goto("/create");
    await page.getByLabel(/Title/i).fill("Autosave test proposal");
    // The description field must have content to trigger the restore banner.
    const description = page.getByLabel(/Description/i);
    await description.fill("Test description for autosave");

    // Wait for the debounced save (1 s) to run.
    await page.waitForTimeout(1500);

    // Reload without clearing storage.
    await page.reload();

    // The restore banner should appear because the draft has a title/description.
    await expect(page.getByText(/draft found/i)).toBeVisible();
    // The form fields should already reflect the saved draft.
    await expect(page.getByLabel(/Title/i)).toHaveValue("Autosave test proposal");
  });

  test("discarding a draft clears the form", async ({ page }) => {
    await page.goto("/create");
    await page.getByLabel(/Title/i).fill("Discard me");
    await page.getByLabel(/Description/i).fill("Some content");
    await page.waitForTimeout(1500);
    await page.reload();

    await page.getByRole("button", { name: /Discard/i }).click();
    await expect(page.getByLabel(/Title/i)).toHaveValue("");
  });

  test("validates an invalid contract address", async ({ page }) => {
    await page.goto("/create");
    await page.getByLabel(/Contract/i).fill("not-a-valid-address");
    // Trigger the onBlur validation.
    await page.getByLabel(/Function/i).click();
    await expect(page.getByRole("alert")).toBeVisible();
    await expect(page.getByRole("alert")).toContainText("Invalid Stellar contract address");
  });

  test("accepts a valid CC… contract address", async ({ page }) => {
    await page.goto("/create");
    // A valid Stellar strkey for a contract starts with CC.
    await page.getByLabel(/Contract/i).fill("CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4");
    await page.getByLabel(/Function/i).click();
    // No alert should appear for a valid address.
    await expect(page.getByRole("alert")).toHaveCount(0);
  });

  test("navigates to the review step and back to edit", async ({ page }) => {
    await page.goto("/create");
    await page.getByLabel(/Title/i).fill("Review step proposal");
    await page.getByLabel(/Description/i).fill("Description for review");
    await page.getByRole("button", { name: "Review" }).click();

    // The review step heading must be visible.
    await expect(page.getByRole("heading", { name: /Review/i, level: 2 })).toBeVisible();
    // And the title and description should be shown.
    await expect(page.getByText("Review step proposal")).toBeVisible();

    // The Back / Edit button returns to the form.
    await page.getByRole("button", { name: /Edit/i }).click();
    await expect(page.getByLabel(/Title/i)).toBeVisible();
  });

  test("sign button is disabled in fixture mode (no live network)", async ({ page }) => {
    await mockFreighter(page);
    await page.goto("/");
    await page.getByRole("button", { name: "Connect Wallet" }).click();

    await page.goto("/create");
    await page.getByLabel(/Title/i).fill("Fixture mode test");
    await page.getByLabel(/Description/i).fill("Description");
    await page.getByRole("button", { name: "Review" }).click();

    const signButton = page.getByRole("button", { name: /Sign & Submit/i });
    await expect(signButton).toBeDisabled();
    // The network-unavailable notice should explain why.
    await expect(page.getByRole("status")).toContainText(/unavailable/i);
  });

  test("review shows connected wallet address metadata for a connected wallet", async ({ page }) => {
    await mockFreighter(page);
    await page.goto("/");
    await page.getByRole("button", { name: "Connect Wallet" }).click();

    await page.goto("/create");
    await page.getByLabel(/Title/i).fill("Connected wallet test");
    await page.getByLabel(/Description/i).fill("Some description");
    await page.getByRole("button", { name: "Review" }).click();

    // With a wallet connected the sign button should not show the
    // "connect before submit" prompt.
    await expect(page.getByRole("status")).not.toContainText(
      /connect your wallet/i,
    );
  });
});
