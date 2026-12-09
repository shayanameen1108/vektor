import { describe, expect, it } from "vite-plus/test";

import {
  buildAuthHostConfig,
  expandWithWwwVariants,
  parseBetterAuthSecrets,
} from "@/lib/auth/trusted-origins";

describe("expandWithWwwVariants", () => {
  it("expands the apex domain with its www counterpart", () => {
    expect(expandWithWwwVariants("https://vektorhq.co.za")).toEqual([
      "https://vektorhq.co.za",
      "https://www.vektorhq.co.za",
    ]);
  });

  it("expands the www domain with its apex counterpart", () => {
    expect(expandWithWwwVariants("https://www.vektorhq.co.za")).toEqual([
      "https://www.vektorhq.co.za",
      "https://vektorhq.co.za",
    ]);
  });

  it("does not add www variants for local origins", () => {
    expect(expandWithWwwVariants("http://127.0.0.1:4173")).toEqual(["http://127.0.0.1:4173"]);
    expect(expandWithWwwVariants("http://localhost:5173")).toEqual(["http://localhost:5173"]);
  });

  it("ignores empty values", () => {
    expect(expandWithWwwVariants(undefined)).toEqual([]);
    expect(expandWithWwwVariants("  ")).toEqual([]);
  });
});

describe("buildAuthHostConfig", () => {
  it("restricts production strictly to production custom domains without workers.dev or localhost", () => {
    const config = buildAuthHostConfig({
      APP_ENV: "production",
      BETTER_AUTH_URL: "https://vektorhq.co.za",
    });

    expect(config.baseURL.protocol).toBe("https");
    expect(config.baseURL.fallback).toBe("https://vektorhq.co.za");
    expect(config.baseURL.allowedHosts).toEqual(["vektorhq.co.za", "www.vektorhq.co.za"]);
    expect(config.trustedOrigins).toEqual(["https://vektorhq.co.za", "https://www.vektorhq.co.za"]);
  });

  it("allows scoped cf previews deploy hosts in preview mode", () => {
    const config = buildAuthHostConfig({ APP_ENV: "preview" });

    expect(config.baseURL.protocol).toBe("https");
    expect(config.baseURL.allowedHosts).toContain("*-vektor.*.workers.dev");
    expect(config.trustedOrigins).toContain("https://*-vektor.*.workers.dev");
    expect(config.baseURL.allowedHosts).not.toContain("127.0.0.1:4173");
  });

  it("allows scoped staging workers.dev hosts in staging mode", () => {
    const config = buildAuthHostConfig({ APP_ENV: "staging" });

    expect(config.baseURL.protocol).toBe("https");
    expect(config.baseURL.allowedHosts).toContain("vektor-staging.*.workers.dev");
    expect(config.trustedOrigins).toContain("https://vektor-staging.*.workers.dev");
  });

  it("allows local dev and preview hosts when ENVIRONMENT=local", () => {
    const config = buildAuthHostConfig({
      APP_ENV: "local",
      ENVIRONMENT: "local",
      BETTER_AUTH_URL: "http://127.0.0.1:4173",
    });

    expect(config.baseURL.protocol).toBe("auto");
    expect(config.baseURL.allowedHosts).toContain("127.0.0.1:4173");
    expect(config.baseURL.allowedHosts).toContain("localhost:5173");
    expect(config.trustedOrigins).toContain("http://127.0.0.1:4173");
  });

  it("merges explicit BETTER_AUTH_ALLOWED_HOSTS and BETTER_AUTH_TRUSTED_ORIGINS", () => {
    const config = buildAuthHostConfig({
      APP_ENV: "production",
      BETTER_AUTH_URL: "https://vektorhq.co.za",
      BETTER_AUTH_ALLOWED_HOSTS: "admin.vektorhq.co.za, https://ops.vektorhq.co.za/",
      BETTER_AUTH_TRUSTED_ORIGINS: "https://portal.vektorhq.co.za",
    });

    expect(config.baseURL.allowedHosts).toContain("admin.vektorhq.co.za");
    expect(config.baseURL.allowedHosts).toContain("ops.vektorhq.co.za");
    expect(config.baseURL.allowedHosts).toContain("portal.vektorhq.co.za");
    expect(config.trustedOrigins).toContain("https://portal.vektorhq.co.za");
    expect(config.trustedOrigins).toContain("https://www.portal.vektorhq.co.za");
  });
});

describe("parseBetterAuthSecrets", () => {
  it("returns undefined when unset or blank", () => {
    expect(parseBetterAuthSecrets(undefined)).toBeUndefined();
    expect(parseBetterAuthSecrets("   ")).toBeUndefined();
  });

  it("parses versioned BETTER_AUTH_SECRETS entries for rotation", () => {
    expect(
      parseBetterAuthSecrets("2:new-secret-key-32-chars-minimum-1, 1:old-secret-key-32-chars-min"),
    ).toEqual([
      { version: 2, value: "new-secret-key-32-chars-minimum-1" },
      { version: 1, value: "old-secret-key-32-chars-min" },
    ]);
  });

  it("throws on malformed BETTER_AUTH_SECRETS entries", () => {
    expect(() => parseBetterAuthSecrets("not-versioned")).toThrow(/BETTER_AUTH_SECRETS/);
    expect(() => parseBetterAuthSecrets("-1:bad-version")).toThrow(/BETTER_AUTH_SECRETS/);
    expect(() => parseBetterAuthSecrets("1:")).toThrow(/BETTER_AUTH_SECRETS/);
  });
});
