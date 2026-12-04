import { defineConfig } from "@playwright/test";

/**
 * Keeps Chrome's save-password bubble and autofill UI from covering the auth
 * controls these specs click.
 */
const chromeLaunchOptions = {
  args: [
    "--disable-features=PasswordManager,AutofillServerCommunication,PasswordManagerOnboarding",
    "--disable-save-password-bubble",
    "--autofill-test-by-default=false",
  ],
};

// One worker: the specs share one local D1 file with the preview server.
export default defineConfig({
  testDir: "./tests/e2e",
  workers: 1,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 2 : 0,
  reporter: "list",
  timeout: 60_000,
  use: {
    // Override with E2E_BASEURL=https://<preview>.workers.dev to run the smoke
    // against a deployed staging/preview Worker.
    baseURL: process.env.E2E_BASEURL ?? "http://127.0.0.1:4173",
    trace: "retain-on-failure",
    // Use installed Google Chrome on x86_64/macOS; fall back to bundled Chromium on Linux arm64.
    channel: process.platform === "linux" && process.arch === "arm64" ? undefined : "chrome",
    launchOptions: chromeLaunchOptions,
  },
  webServer: process.env.E2E_BASEURL
    ? undefined
    : {
        command: "vp preview --host 127.0.0.1 --port 4173 --strictPort",
        env: {
          ...process.env,
          WORKER_TARGET: "local",
          ENVIRONMENT: "local",
          VOID_INSPECTOR_PORT: "false",
        },
        reuseExistingServer: process.env.E2E_REUSE === "1" && !process.env.CI,
        stderr: "pipe",
        stdout: "pipe",
        timeout: 120_000,
        url: "http://127.0.0.1:4173",
      },
});
