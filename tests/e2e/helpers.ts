import AxeBuilder from "@axe-core/playwright";
import { expect, type Page } from "@playwright/test";

/** Shared password — every spec signs up with the same strong passphrase. */
export const TEST_PASSWORD = "correct-horse-battery-staple-123";

/**
 * Recipient used for the smoke reminder alert. Local runs capture mail in the
 * in-memory mailbox (`GET /api/dev/mail`); remote staging/preview runs can set
 * `SMOKE_TEST_INBOX` to a verified Cloudflare Email Sending inbox.
 */
export const SMOKE_TEST_INBOX = process.env.SMOKE_TEST_INBOX ?? "smoke-alerts@example.com";

/** Unique per-test email — Date.now() + random suffix avoids cross-worker collisions. */
export function uniqueEmail(prefix = "vektor"): string {
  // `signUp()` derives the prefix from a display name, so fold anything that is
  // not email-safe (spaces, capitals, punctuation) into a `-` separated slug.
  const slug =
    prefix
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "vektor";
  const rand = Math.random().toString(36).slice(2, 8);
  return `${slug}.${Date.now()}.${rand}@example.com`;
}

/** Days from today as YYYY-MM-DD, for expiry dates that must land on a reminder threshold. */
export function daysFromNow(days: number): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/**
 * Wait until the root React tree has hydrated (`data-hydrated="true"` set by
 * `RootDocument`'s mount effect in `src/routes/__root.tsx`). Typing into a
 * controlled form before hydration leaves React state empty.
 */
export async function waitForHydration(page: Page, testId?: string): Promise<void> {
  await expect(page.locator('html[data-hydrated="true"]')).toHaveCount(1, { timeout: 20000 });
  if (testId) {
    await expect(page.getByTestId(testId)).toBeVisible({ timeout: 20000 });
  }
}

/**
 * Sign up through the UI and wait until the authenticated chrome confirms the
 * session, so no later step races the post-signup redirect.
 */
export async function signUp(
  page: Page,
  name: string,
  opts: { email?: string; ref?: string } = {},
): Promise<string> {
  const email = opts.email ?? uniqueEmail(name);
  await page.goto(opts.ref ? `/signup?ref=${opts.ref}` : "/signup");
  await waitForHydration(page, "signup-form");
  if (opts.ref) {
    await expect(page.getByTestId("signup-referral-banner")).toBeVisible();
  }
  await page.getByTestId("input-name").fill(name);
  await page.getByTestId("input-email").fill(email);
  await page.getByTestId("input-password").fill(TEST_PASSWORD);
  await page.getByTestId("submit-signup").click();
  // Signup lands on /setup. Sidebar email is not in the DOM below `md` (the
  // rail is off-canvas), so also accept the setup form itself.
  // .first() keeps this out of strict mode when more than one match is present.
  await expect(
    page
      .getByTestId("user-email")
      .or(page.getByTestId("company-form-card"))
      .or(page.getByTestId("dashboard-title"))
      .first(),
  ).toBeVisible({ timeout: 20000 });
  return email;
}

/**
 * Create the active company through the setup form and wait for the dashboard
 * it redirects to. Reaching the dashboard is itself the proof that the create
 * succeeded — a rejected submit leaves the user on /setup.
 */
export async function createCompany(
  page: Page,
  data: {
    name: string;
    contactEmail: string;
    cipc?: string;
    cidb?: string;
    bbbeeLevel?: string;
  },
): Promise<void> {
  await ensureCompanySetup(page);
  await page.getByTestId("input-company-name").fill(data.name);
  await page.getByTestId("input-cipc-num").fill(data.cipc ?? "2021/123456/07");
  await page.getByTestId("input-contact-email").fill(data.contactEmail);
  if (data.cidb) {
    await page.getByTestId("input-cidb-grade").fill(data.cidb);
  }
  if (data.bbbeeLevel) {
    await page.getByTestId("select-bbbee-level").click();
    await page.getByRole("option", { name: new RegExp(`Level ${data.bbbeeLevel}\\b`) }).click();
  }
  await page.getByTestId("submit-company-btn").click();
  await expect(page.getByTestId("dashboard-title")).toBeVisible({ timeout: 20000 });
}

/** Log in and wait for the destination's chrome to settle before the next navigation. */
export async function login(page: Page, email: string, password = TEST_PASSWORD): Promise<void> {
  await clearSession(page);
  await page.goto("/login");
  await waitForHydration(page, "login-form");
  await page.getByTestId("input-email").fill(email);
  await page.getByTestId("input-password").fill(password);
  await page.getByTestId("submit-login").click();
  // Assert the destination chrome rather than the URL: a `?redirect=/app`
  // query string would satisfy a URL match before navigation has happened.
  await expect(page.getByTestId("admin-nav").or(page.getByTestId("dashboard-title"))).toBeVisible({
    timeout: 20000,
  });
}

/**
 * Ensure the company setup form is on screen for the current session.
 *
 * Right after signup the router may still be navigating to `/setup`, so an
 * immediate `page.goto("/setup")` can be interrupted. This waits until routing
 * has settled on the setup form or the dashboard, and only then navigates.
 */
export async function ensureCompanySetup(page: Page): Promise<void> {
  await expect(
    page.getByTestId("dashboard-title").or(page.getByTestId("company-form-card")),
  ).toBeVisible({ timeout: 20000 });
  if (!page.url().includes("/setup")) {
    await page.goto("/setup");
  }
  await waitForHydration(page, "company-form-card");
}

/** Open the EFT dialog (already clicked) and mint a VEK reference. */
export async function generateEftReference(page: Page): Promise<void> {
  const dialog = page.getByTestId("eft-payment-dialog");
  await expect(dialog).toBeVisible({ timeout: 15000 });
  const generateBtn = dialog.getByTestId("eft-generate-reference");
  await expect(generateBtn).toBeEnabled({ timeout: 15000 });
  await generateBtn.click();
  await expect(page.getByTestId("eft-creating")).toBeHidden({ timeout: 15000 });
  await expect(page.getByTestId("eft-instructions")).toBeVisible();
}

export interface EftBankDetails {
  bank_name: string;
  account_holder: string;
  account_number: string;
  branch_code: string;
  account_type: string;
}

/**
 * The bank details the Worker is actually serving, read from the same endpoint
 * the dialog renders. Specs assert against this instead of literals copied out
 * of `.env`, which only exist on a developer's machine.
 */
export async function eftBankDetails(page: Page): Promise<EftBankDetails> {
  const res = await page.request.get("/api/eft/bank-details");
  expect(res.ok()).toBe(true);
  return (await res.json()) as EftBankDetails;
}

/**
 * `src/lib/eft.ts` blanks `bank_name`/`branch_code` when the env var is unset,
 * and an assertion against `""` always passes. Specs that check the rendered
 * values call this first so an unconfigured environment fails loudly.
 */
export function isEftConfigured(details: EftBankDetails): boolean {
  return Boolean(details.account_number && details.account_holder);
}

/**
 * Clear all session state (cookies + web storage) and unload the app.
 *
 * The still-mounted SPA keeps better-auth's last session in memory; after
 * `clearCookies()` its guards react to the next poll and race whatever full
 * page load comes next. Unloading to about:blank first makes the subsequent
 * navigation deterministic.
 */
export async function clearSession(page: Page): Promise<void> {
  await page.context().clearCookies();
  await page.evaluate(() => {
    try {
      localStorage.clear();
      sessionStorage.clear();
    } catch {}
  });
  await page.goto("about:blank");
}

/** Wait until `styles.css` tokens have applied so axe never measures unstyled defaults. */
async function waitForStylesReady(page: Page): Promise<void> {
  await waitForHydration(page);
  await page.waitForFunction(() => {
    const primary = getComputedStyle(document.documentElement).getPropertyValue("--primary").trim();
    if (!primary) return false;
    return getComputedStyle(document.body).backgroundColor !== "rgba(0, 0, 0, 0)";
  });
}

/** Assert the current page has zero axe violations in its active theme and viewport. */
export async function expectNoA11yViolations(page: Page, scope: string): Promise<void> {
  await waitForStylesReady(page);
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations, `a11y violations on ${scope}`).toEqual([]);
}

/**
 * Assert zero axe violations across desktop light, desktop dark, and 320px
 * phone viewports (with zero horizontal overflow at 320px).
 */
export async function expectNoA11yViolationsAcrossModes(page: Page, scope: string): Promise<void> {
  const originalViewport = page.viewportSize() ?? { width: 1280, height: 720 };
  try {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.emulateMedia({ colorScheme: "light" });
    await expect(page.locator("html")).not.toHaveClass(/\bdark\b/);
    await expectNoA11yViolations(page, `${scope} (light desktop)`);

    await page.emulateMedia({ colorScheme: "dark" });
    await expect(page.locator("html")).toHaveClass(/\bdark\b/);
    await expectNoA11yViolations(page, `${scope} (dark desktop)`);

    await page.emulateMedia({ colorScheme: "light" });
    await expect(page.locator("html")).not.toHaveClass(/\bdark\b/);
    await page.setViewportSize({ width: 320, height: 700 });
    await expectNoA11yViolations(page, `${scope} (320px phone)`);

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    expect(overflow, `horizontal overflow on ${scope} at 320px`).toBeLessThanOrEqual(0);
  } finally {
    await page.emulateMedia({ colorScheme: "light" });
    await page.setViewportSize(originalViewport);
  }
}
