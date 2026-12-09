import { afterEach, describe, expect, it } from "vite-plus/test";

import configFn, {
  COMPLIANCE_CRON_SCHEDULE,
  PRODUCTION_D1_ID,
  PRODUCTION_D1_NAME,
  PRODUCTION_DOMAINS,
  PRODUCTION_R2_BUCKET,
  WORKER_NAME,
} from "../../cloudflare.config";

const ENV_KEYS = [
  "CLOUDFLARE_PREVIEW_D1_ID",
  "CLOUDFLARE_PREVIEW_R2_BUCKET",
  "CLOUDFLARE_STAGING_D1_ID",
  "CLOUDFLARE_STAGING_R2_BUCKET",
  "ENVIRONMENT",
] as const;

const ORIGINAL_ENV = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));

afterEach(() => {
  for (const key of ENV_KEYS) {
    const value = ORIGINAL_ENV[key];
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
});

describe("cloudflare.config.ts environment and isolation", () => {
  it("preserves live production D1 UUID, R2 bucket, custom domains, cron, AI, and SEND_EMAIL", () => {
    delete process.env.ENVIRONMENT;

    const resolved = configFn({ mode: "production", isPreview: false });

    expect(resolved.worker.name).toBe(WORKER_NAME);
    expect(resolved.worker.entrypoint).toBe("./src/server.ts");
    expect(resolved.worker.workersDev).toBe(false);
    expect(resolved.worker.previewUrls).toBe(false);
    expect(resolved.worker.domains).toEqual(PRODUCTION_DOMAINS);
    expect(resolved.worker.triggers).toEqual([
      { type: "scheduled", schedule: COMPLIANCE_CRON_SCHEDULE },
    ]);
    expect(resolved.worker.env?.DB).toEqual({
      type: "d1",
      id: PRODUCTION_D1_ID,
      name: PRODUCTION_D1_NAME,
    });
    expect(resolved.worker.env?.STORAGE).toEqual({
      type: "r2",
      name: PRODUCTION_R2_BUCKET,
    });
    expect(resolved.worker.env?.SEND_EMAIL).toEqual({ type: "send-email" });
    expect(resolved.worker.env?.AI).toEqual({ type: "ai" });
    expect(resolved.worker.env?.APP_ENV).toEqual({ type: "text", value: "production" });
  });

  it("isolates preview builds onto dedicated D1/R2 without production domains or crons", () => {
    process.env.CLOUDFLARE_PREVIEW_D1_ID = "11111111-2222-3333-4444-555555555555";
    process.env.CLOUDFLARE_PREVIEW_R2_BUCKET = "vektor-pr-preview-storage";

    const resolved = configFn({ mode: "preview", isPreview: true });

    expect(resolved.worker.name).toBe(WORKER_NAME);
    expect(resolved.worker.workersDev).toBe(true);
    expect(resolved.worker.previewUrls).toBe(true);
    expect(resolved.worker.domains).toBeUndefined();
    expect(resolved.worker.triggers).toBeUndefined();
    expect(resolved.worker.env?.APP_ENV).toEqual({ type: "text", value: "preview" });
    expect(resolved.worker.env?.DB).toEqual({
      type: "d1",
      id: "11111111-2222-3333-4444-555555555555",
      name: "vektor-preview-db",
    });
    expect(resolved.worker.env?.STORAGE).toEqual({
      type: "r2",
      name: "vektor-pr-preview-storage",
    });
    expect(resolved.worker.env?.SEND_EMAIL).toEqual({ type: "send-email" });
    expect(resolved.worker.env?.AI).toEqual({ type: "ai" });
  });

  it("isolates staging builds onto vektor-staging with dedicated D1/R2 and no production cron", () => {
    process.env.CLOUDFLARE_STAGING_D1_ID = "22222222-3333-4444-5555-666666666666";
    process.env.CLOUDFLARE_STAGING_R2_BUCKET = "vektor-staging-storage";

    const resolved = configFn({ mode: "staging", isPreview: false });

    expect(resolved.worker.name).toBe("vektor-staging");
    expect(resolved.worker.workersDev).toBe(true);
    expect(resolved.worker.previewUrls).toBe(false);
    expect(resolved.worker.domains).toBeUndefined();
    expect(resolved.worker.triggers).toBeUndefined();
    expect(resolved.worker.env?.APP_ENV).toEqual({ type: "text", value: "staging" });
    expect(resolved.worker.env?.DB).toEqual({
      type: "d1",
      id: "22222222-3333-4444-5555-666666666666",
      name: "vektor-staging-db",
    });
    expect(resolved.worker.env?.STORAGE).toEqual({
      type: "r2",
      name: "vektor-staging-storage",
    });
    expect(resolved.worker.env?.AI).toEqual({ type: "ai" });
  });

  it("rejects preview and staging configs attempting to bind production D1 or R2", () => {
    process.env.CLOUDFLARE_PREVIEW_D1_ID = PRODUCTION_D1_ID;
    expect(() => configFn({ mode: "preview", isPreview: true })).toThrow(/production D1/);

    delete process.env.CLOUDFLARE_PREVIEW_D1_ID;
    process.env.CLOUDFLARE_PREVIEW_R2_BUCKET = PRODUCTION_R2_BUCKET;
    expect(() => configFn({ mode: "preview", isPreview: true })).toThrow(/production R2/);

    process.env.CLOUDFLARE_STAGING_D1_ID = PRODUCTION_D1_ID;
    expect(() => configFn({ mode: "staging", isPreview: false })).toThrow(/production D1/);

    delete process.env.CLOUDFLARE_STAGING_D1_ID;
    process.env.CLOUDFLARE_STAGING_R2_BUCKET = PRODUCTION_R2_BUCKET;
    expect(() => configFn({ mode: "staging", isPreview: false })).toThrow(/production R2/);
  });

  it("omits remote Workers AI and sets ENVIRONMENT=local in local and test modes", () => {
    const testConfig = configFn({ mode: "test", isPreview: false });
    expect(testConfig.worker.entrypoint).toBeUndefined();
    expect(testConfig.worker.env?.AI).toBeUndefined();
    expect(testConfig.worker.env?.ENVIRONMENT).toEqual({ type: "text", value: "local" });
    expect(testConfig.worker.env?.APP_ENV).toEqual({ type: "text", value: "test" });

    process.env.ENVIRONMENT = "local";
    const localConfig = configFn({ mode: "production", isPreview: false });
    expect(localConfig.worker.entrypoint).toBe("./src/server.ts");
    expect(localConfig.worker.env?.AI).toBeUndefined();
    expect(localConfig.worker.env?.ENVIRONMENT).toEqual({ type: "text", value: "local" });
    expect(localConfig.worker.env?.APP_ENV).toEqual({ type: "text", value: "local" });
  });
});
