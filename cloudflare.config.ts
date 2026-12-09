import { bindings, defineConfig, triggers } from "cf/config";
import cloudflareResources from "./cloudflare.resources.json" with { type: "json" };

export const WORKER_NAME = cloudflareResources.workerName;
export const PRODUCTION_DOMAINS = cloudflareResources.productionDomains;
export const PRODUCTION_D1_ID = cloudflareResources.productionD1Id;
export const PRODUCTION_D1_NAME = cloudflareResources.productionD1Name;
export const PRODUCTION_R2_BUCKET = cloudflareResources.productionR2Bucket;
export const COMPLIANCE_CRON_SCHEDULE = "0 6 * * *";

function assertIsolatedResources(
  target: "Preview" | "Staging",
  d1Id: string | undefined,
  r2Bucket: string,
  d1EnvVar: string,
  r2EnvVar: string,
): void {
  if (d1Id === PRODUCTION_D1_ID) {
    throw new Error(
      `${target} deployments cannot bind to the production D1 database. Set ${d1EnvVar} to a dedicated ${target.toLowerCase()} D1 UUID.`,
    );
  }
  if (r2Bucket === PRODUCTION_R2_BUCKET) {
    throw new Error(
      `${target} deployments cannot bind to the production R2 bucket. Set ${r2EnvVar} to a dedicated ${target.toLowerCase()} bucket.`,
    );
  }
}

export default defineConfig(({ mode, isPreview }) => {
  const preview = isPreview || mode === "preview";
  const staging = !preview && mode === "staging";
  const isTest = !preview && !staging && mode === "test";
  const isLocal =
    !preview &&
    !staging &&
    !isTest &&
    (mode === "development" || process.env.ENVIRONMENT === "local");
  const isProduction = !preview && !staging && !isTest && !isLocal;

  const previewD1Id = process.env.CLOUDFLARE_PREVIEW_D1_ID?.trim();
  const previewR2Bucket =
    process.env.CLOUDFLARE_PREVIEW_R2_BUCKET?.trim() || cloudflareResources.previewR2Bucket;

  const stagingD1Id = process.env.CLOUDFLARE_STAGING_D1_ID?.trim();
  const stagingR2Bucket =
    process.env.CLOUDFLARE_STAGING_R2_BUCKET?.trim() || cloudflareResources.stagingR2Bucket;

  if (preview) {
    assertIsolatedResources(
      "Preview",
      previewD1Id,
      previewR2Bucket,
      "CLOUDFLARE_PREVIEW_D1_ID",
      "CLOUDFLARE_PREVIEW_R2_BUCKET",
    );
  } else if (staging) {
    assertIsolatedResources(
      "Staging",
      stagingD1Id,
      stagingR2Bucket,
      "CLOUDFLARE_STAGING_D1_ID",
      "CLOUDFLARE_STAGING_R2_BUCKET",
    );
  }

  const dbBinding = preview
    ? bindings.d1(
        previewD1Id
          ? { id: previewD1Id, name: cloudflareResources.previewD1Name }
          : { name: cloudflareResources.previewD1Name },
      )
    : staging
      ? bindings.d1(
          stagingD1Id
            ? { id: stagingD1Id, name: cloudflareResources.stagingD1Name }
            : { name: cloudflareResources.stagingD1Name },
        )
      : bindings.d1({
          id: PRODUCTION_D1_ID,
          name: PRODUCTION_D1_NAME,
        });

  const r2Bucket = preview ? previewR2Bucket : staging ? stagingR2Bucket : PRODUCTION_R2_BUCKET;

  const appEnv = preview
    ? "preview"
    : staging
      ? "staging"
      : isTest
        ? "test"
        : isLocal
          ? "local"
          : "production";

  // Remote Workers AI requires Cloudflare auth and has no local Miniflare
  // simulation; scope the binding strictly to deployed targets (production,
  // staging, preview) so local dev, tests, and offline smoke previews run
  // with zero Cloudflare tokens.
  const includeAi = isProduction || staging || preview;

  return {
    worker: {
      name: staging ? cloudflareResources.stagingWorkerName : WORKER_NAME,
      // String entrypoint avoids circular Env typecheck errors under TS 6/7
      // (cloudflare/workers-sdk#17421). Omit in test mode so Vitest can import
      // modules directly without booting the server entry during pool init.
      entrypoint: isTest ? undefined : "./src/server.ts",
      compatibilityDate: "2026-12-01",
      compatibilityFlags: ["nodejs_compat"],
      // Production serves exclusively on custom domains; staging/previews use workers.dev.
      workersDev: !isProduction,
      previewUrls: preview,
      domains: isProduction ? [...PRODUCTION_DOMAINS] : undefined,
      // Compliance Guardian daily sweep runs on production only (08:00 SAST / 06:00 UTC).
      // Omit `triggers` completely on preview/staging so `cf previews deploy --prebuilt` succeeds.
      ...(isProduction
        ? { triggers: [triggers.scheduled({ schedule: COMPLIANCE_CRON_SCHEDULE })] }
        : {}),
      observability: {
        enabled: true,
      },
      env: {
        APP_ENV: bindings.text(appEnv),
        ...(isLocal || isTest ? { ENVIRONMENT: bindings.text("local") } : {}),
        // Miniflare only injects local EFT settings when the bindings are declared.
        ...(isLocal
          ? {
              EFT_BANK_NAME: bindings.secret(),
              EFT_ACCOUNT_HOLDER: bindings.secret(),
              EFT_ACCOUNT_NUMBER: bindings.secret(),
              EFT_BRANCH_CODE: bindings.secret(),
              EFT_ACCOUNT_TYPE: bindings.secret(),
            }
          : {}),
        DB: dbBinding,
        STORAGE: bindings.r2({
          name: r2Bucket,
        }),
        SEND_EMAIL: bindings.sendEmail(),
        AI: includeAi ? bindings.ai() : undefined,
      },
    },
  };
});
