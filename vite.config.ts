import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import tailwindcss from "@tailwindcss/vite";
import { devtools } from "@tanstack/devtools-vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import { voidPlugin } from "void";
import { defineConfig, lazyPlugins } from "vite-plus";
import { resolveWorkerEnvironmentName } from "./cloudflare-environments";

// Void's materializeCloudflareConfig rewrites void.lock.json whenever
// void.config.ts selects a non-production WORKER_TARGET; preserve the
// committed production lock during local and staging runs.
function voidPluginPreservingProdLock() {
  if (resolveWorkerEnvironmentName() === "production") return voidPlugin();
  const lockPath = join(process.cwd(), "void.lock.json");
  const snapshot = existsSync(lockPath) ? readFileSync(lockPath, "utf8") : null;
  const restore = () => {
    if (
      snapshot !== null &&
      (!existsSync(lockPath) || readFileSync(lockPath, "utf8") !== snapshot)
    ) {
      writeFileSync(lockPath, snapshot);
    }
  };
  try {
    const plugins = voidPlugin();
    restore();
    process.once("exit", restore);
    return [
      ...(Array.isArray(plugins) ? plugins : [plugins]),
      { name: "vektor:preserve-prod-void-lock", configResolved: restore, closeBundle: restore },
    ];
  } catch (error) {
    restore();
    throw error;
  }
}

export default defineConfig({
  staged: {
    "*": "vp check --fix",
  },
  fmt: {
    ignorePatterns: [
      ".agents/**",
      ".claude/**",
      "**/routeTree.gen.ts",
      "db/migrations/meta/**",
      "void.lock.json",
    ],
  },
  lint: {
    plugins: ["typescript", "unicorn", "oxc", "import", "jsx-a11y"],
    categories: {
      correctness: "error",
    },
    ignorePatterns: [".agents/**", ".claude/**", "**/routeTree.gen.ts"],
    jsPlugins: [{ name: "vite-plus", specifier: "vite-plus/oxlint-plugin" }],
    rules: {
      "vite-plus/prefer-vite-plus-imports": "error",
    },
    options: {
      typeAware: true,
      typeCheck: true,
    },
    overrides: [
      {
        files: ["src/**"],
        plugins: ["react"],
      },
      {
        files: ["tests/unit/**/*.test.ts", "tests/unit/**/*.test.tsx"],
        plugins: ["vitest"],
        rules: {
          "vitest/expect-expect": ["warn", { assertFunctionNames: ["expect", "expect*"] }],
        },
      },
      {
        files: ["src/components/ui/**", "src/hooks/use-mobile.ts"],
        rules: {
          "jsx-a11y/label-has-associated-control": "off",
          "jsx-a11y/click-events-have-key-events": "off",
          "jsx-a11y/no-noninteractive-element-interactions": "off",
          "jsx-a11y/prefer-tag-over-role": "off",
          "typescript/restrict-template-expressions": "off",
          "react/set-state-in-effect": "off",
        },
      },
    ],
  },
  test: {
    environment: "node",
    include: ["tests/unit/**/*.test.ts"],
  },
  run: {
    tasks: {
      "check:tokens": "node scripts/check-tokens.mjs",
      // A deploy must always run, never be replayed from the task cache.
      deploy: {
        command: "WORKER_TARGET=production void deploy --platform cloudflare",
        cache: false,
      },
      "deploy:staging": {
        command: "WORKER_TARGET=staging void deploy --platform cloudflare",
        cache: false,
      },
      "deploy:production": {
        command: "WORKER_TARGET=production void deploy --platform cloudflare",
        cache: false,
      },
    },
  },
  resolve: { tsconfigPaths: true },
  // Lazy, so `vp check`, `vp lint`, and `vp fmt` read this file without
  // starting the plugins. voidPlugin must come before the framework plugin
  // and is skipped under Vitest so unit tests run cleanly in Node.
  plugins: lazyPlugins(() => [
    ...(process.env.VITEST ? [] : [devtools(), voidPluginPreservingProdLock()]),
    tailwindcss(),
    tanstackStart(),
    viteReact(),
  ]),
});
