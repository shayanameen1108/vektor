import path from "node:path";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import { configDefaults, defineConfig } from "vite-plus";

export default defineConfig(async () => {
  const migrationsPath = path.join(import.meta.dirname, "db/migrations");
  const migrations = await readD1Migrations(migrationsPath);

  return {
    test: {
      projects: [
        {
          resolve: { tsconfigPaths: true },
          test: {
            name: "unit",
            environment: "node",
            include: ["tests/unit/**/*.test.ts"],
            exclude: [...configDefaults.exclude, "tests/e2e/**"],
          },
        },
        {
          resolve: { tsconfigPaths: true },
          plugins: [
            cloudflareTest({
              config: true,
              miniflare: {
                bindings: { TEST_MIGRATIONS: migrations },
              },
            }),
            tanstackStart(),
            viteReact(),
          ],
          test: {
            name: "workers",
            include: ["tests/worker/**/*.test.ts"],
            exclude: [...configDefaults.exclude, "tests/e2e/**"],
            setupFiles: ["./tests/apply-migrations.ts"],
            // TanStack Start's server-fn compiler registers function IDs in memory
            // during Vite transform(); disable Vitest 5's disk module cache so cached
            // route transforms do not bypass server-fn ID registration on warm runs.
            fsModuleCache: false,
            testTimeout: 60_000,
          },
        },
      ],
    },
  };
});
