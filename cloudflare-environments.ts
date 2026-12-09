/** Local / staging / production Worker targets. Void forbids Wrangler named envs
 * (`CLOUDFLARE_ENV`); pick one flattened top-level target via `WORKER_TARGET`. */

export const WORKER_SHARED = {
  observability: {
    enabled: true,
  },
};

export const WORKER_ENVIRONMENTS = {
  local: {
    name: "vektor",
    r2_buckets: [
      {
        binding: "STORAGE",
        bucket_name: "vektor-storage",
      },
    ],
    d1_databases: [
      {
        binding: "DB",
        database_name: "vektor-db",
        database_id: "local-vektor-db",
        migrations_dir: "./db/migrations",
      },
    ],
  },
  staging: {
    name: "vektor-staging",
    // Staging is served on workers.dev only (no custom domain).
    workers_dev: true,
    preview_urls: false,
    routes: [],
    r2_buckets: [
      {
        binding: "STORAGE",
        bucket_name: "vektor-staging-storage",
      },
    ],
    d1_databases: [
      {
        binding: "DB",
        database_name: "vektor-staging-db",
        migrations_dir: "./db/migrations",
      },
    ],
    ai: {
      binding: "AI",
      remote: true,
    },
  },
  production: {
    name: "vektor",
    // Custom-domain-only Worker (matches live dashboard visibility).
    workers_dev: false,
    preview_urls: false,
    routes: [
      {
        pattern: "vektorhq.co.za",
        custom_domain: true,
      },
      {
        pattern: "www.vektorhq.co.za",
        custom_domain: true,
      },
    ],
    r2_buckets: [
      {
        binding: "STORAGE",
        bucket_name: "vektor-storage",
      },
    ],
    d1_databases: [
      {
        binding: "DB",
        database_name: "vektor-db",
        database_id: "ebb2cb84-3cc8-40ad-9558-f2cb9e40fc3c",
        migrations_dir: "./db/migrations",
      },
    ],
    ai: {
      binding: "AI",
      remote: true,
    },
  },
};

export type WorkerEnvironmentName = keyof typeof WORKER_ENVIRONMENTS;

export function resolveWorkerEnvironmentName(
  workerTarget = process.env.WORKER_TARGET,
): WorkerEnvironmentName {
  if (workerTarget === "staging" || workerTarget === "production") return workerTarget;
  return "local";
}
