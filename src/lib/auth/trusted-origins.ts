import cloudflareResources from "../../../cloudflare.resources.json" with { type: "json" };

const LOCAL_HOSTS = [
  "127.0.0.1:5173",
  "localhost:5173",
  "127.0.0.1:4173",
  "localhost:4173",
  "127.0.0.1:3000",
  "localhost:3000",
] as const;

const LOCAL_ORIGINS = LOCAL_HOSTS.map((host) => `http://${host}`);

export interface BetterAuthSecretEntry {
  version: number;
  value: string;
}

export interface AuthHostEnv {
  APP_ENV?: string;
  ENVIRONMENT?: string;
  BETTER_AUTH_URL?: string;
  APP_URL?: string;
  BETTER_AUTH_ALLOWED_HOSTS?: string;
  BETTER_AUTH_TRUSTED_ORIGINS?: string;
}

export interface AuthHostConfig {
  baseURL: {
    allowedHosts: string[];
    fallback: string;
    protocol: "http" | "https" | "auto";
  };
  trustedOrigins: string[];
}

/**
 * Better Auth rejects requests whose `Origin` header is not in
 * `trustedOrigins`. Production is served from both the apex and `www`
 * hostnames (`cloudflare.resources.json`), so trusting only the configured
 * `BETTER_AUTH_URL` breaks login on the other hostname with "invalid origin".
 */
export function expandWithWwwVariants(rawUrl: string | undefined | null): string[] {
  if (!rawUrl) return [];
  const trimmed = rawUrl.trim();
  if (!trimmed) return [];
  const normalized = trimmed.replace(/\/$/, "");
  let parsed: URL;
  try {
    parsed = new URL(normalized);
  } catch {
    return [normalized];
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return [normalized];
  const hostname = parsed.hostname.toLowerCase();
  const isLocalOrIp =
    hostname === "localhost" ||
    /^\d{1,3}(\.\d{1,3}){3}$/.test(hostname) ||
    hostname.includes(":") ||
    !hostname.includes(".");
  if (isLocalOrIp) return [parsed.origin];
  const counterpart = new URL(parsed.origin);
  if (hostname.startsWith("www.")) {
    counterpart.hostname = hostname.slice(4);
  } else {
    counterpart.hostname = `www.${hostname}`;
  }
  return [...new Set([parsed.origin, counterpart.origin])];
}

function splitCsv(raw: string | undefined | null): string[] {
  if (!raw) return [];
  return raw
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
}

function extractHost(rawUrlOrHost: string): string | null {
  const trimmed = rawUrlOrHost.trim().replace(/\/$/, "");
  if (!trimmed) return null;
  try {
    return new URL(trimmed).host.toLowerCase();
  } catch {
    return (
      trimmed
        .replace(/^https?:\/\//i, "")
        .split("/")[0]
        ?.toLowerCase() || null
    );
  }
}

/** All origins Better Auth should accept requests from (legacy helper kept for compatibility). */
export function buildTrustedOrigins(...configuredUrls: (string | undefined | null)[]): string[] {
  const expanded = configuredUrls.flatMap((url) => expandWithWwwVariants(url));
  return [...new Set([...expanded, ...LOCAL_ORIGINS])];
}

/**
 * Parse Better Auth `BETTER_AUTH_SECRETS` (`<version>:<secret>,<version>:<secret>`)
 * for zero-downtime key rotation. Returns `undefined` when unset.
 */
export function parseBetterAuthSecrets(
  raw: string | undefined | null,
): BetterAuthSecretEntry[] | undefined {
  const entries = splitCsv(raw);
  if (entries.length === 0) return undefined;
  return entries.map((entry, index) => {
    const colonIdx = entry.indexOf(":");
    if (colonIdx === -1) {
      throw new Error(
        `Invalid BETTER_AUTH_SECRETS entry at position ${index + 1}; expected "<version>:<secret>".`,
      );
    }
    const version = Number.parseInt(entry.slice(0, colonIdx), 10);
    const value = entry.slice(colonIdx + 1).trim();
    if (!Number.isInteger(version) || version < 0 || !value) {
      throw new Error(
        `Invalid BETTER_AUTH_SECRETS entry at position ${index + 1}; expected non-negative integer version and non-empty secret.`,
      );
    }
    return { version, value };
  });
}

/**
 * Build host-safe `baseURL` (`allowedHosts` + `fallback` + `protocol`) and
 * `trustedOrigins` for production, staging, `cf previews deploy`, and local runs.
 */
export function buildAuthHostConfig(env: AuthHostEnv): AuthHostConfig {
  const configuredUrls = [
    env.BETTER_AUTH_URL,
    env.APP_URL,
    ...splitCsv(env.BETTER_AUTH_TRUSTED_ORIGINS),
  ];
  const configuredOrigins = configuredUrls.flatMap((url) => expandWithWwwVariants(url));
  const configuredHosts = configuredOrigins
    .map((origin) => extractHost(origin))
    .filter((host): host is string => Boolean(host));
  const extraAllowedHosts = splitCsv(env.BETTER_AUTH_ALLOWED_HOSTS)
    .map((entry) => extractHost(entry))
    .filter((host): host is string => Boolean(host));

  const isLocalEnv =
    env.ENVIRONMENT === "local" || env.APP_ENV === "local" || env.APP_ENV === "test";
  const isPreview = !isLocalEnv && env.APP_ENV === "preview";
  const isStaging = !isLocalEnv && env.APP_ENV === "staging";

  const productionHosts = cloudflareResources.productionDomains.map((d) => d.toLowerCase());
  const productionOrigins = productionHosts.map((host) => `https://${host}`);
  const previewHostPatterns = [
    `*-${cloudflareResources.workerName}.*.workers.dev`,
    `${cloudflareResources.workerName}.*.workers.dev`,
  ];
  const stagingHostPatterns = [`${cloudflareResources.stagingWorkerName}.*.workers.dev`];

  const primaryConfigured = (env.BETTER_AUTH_URL || env.APP_URL || "").trim().replace(/\/$/, "");

  if (isPreview) {
    const allowedHosts = [
      ...new Set([...previewHostPatterns, ...configuredHosts, ...extraAllowedHosts]),
    ];
    const trustedOrigins = [
      ...new Set([...configuredOrigins, ...previewHostPatterns.map((host) => `https://${host}`)]),
    ];
    return {
      baseURL: {
        allowedHosts,
        fallback: primaryConfigured || `https://${productionHosts[0] ?? "vektorhq.co.za"}`,
        protocol: "https",
      },
      trustedOrigins,
    };
  }

  if (isStaging) {
    const allowedHosts = [
      ...new Set([...stagingHostPatterns, ...configuredHosts, ...extraAllowedHosts]),
    ];
    const trustedOrigins = [
      ...new Set([...configuredOrigins, ...stagingHostPatterns.map((host) => `https://${host}`)]),
    ];
    return {
      baseURL: {
        allowedHosts,
        fallback: primaryConfigured || `https://${productionHosts[0] ?? "vektorhq.co.za"}`,
        protocol: "https",
      },
      trustedOrigins,
    };
  }

  if (isLocalEnv) {
    const allowedHosts = [...new Set([...LOCAL_HOSTS, ...configuredHosts, ...extraAllowedHosts])];
    const trustedOrigins = [...new Set([...configuredOrigins, ...LOCAL_ORIGINS])];
    return {
      baseURL: {
        allowedHosts,
        fallback: primaryConfigured || "http://127.0.0.1:4173",
        protocol: "auto",
      },
      trustedOrigins,
    };
  }

  // Production: strictly production custom domains + any explicitly configured origins/hosts.
  const allowedHosts = [...new Set([...productionHosts, ...configuredHosts, ...extraAllowedHosts])];
  const trustedOrigins = [...new Set([...productionOrigins, ...configuredOrigins])];
  return {
    baseURL: {
      allowedHosts,
      fallback: primaryConfigured || `https://${productionHosts[0] ?? "vektorhq.co.za"}`,
      protocol: "https",
    },
    trustedOrigins,
  };
}
