import { cloudflare } from "@cloudflare/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import { defineConfig, lazyPlugins } from "vite-plus";
import cloudflareResources from "./cloudflare.resources.json" with { type: "json" };

export default defineConfig({
  staged: {
    "*": "vp check --fix",
  },
  fmt: {
    ignorePatterns: [
      ".agents/**",
      ".claude/**",
      ".cloudflare/**",
      "db/migrations/**",
      "**/routeTree.gen.ts",
    ],
  },
  lint: {
    plugins: ["typescript", "unicorn", "oxc", "import", "jsx-a11y"],
    jsPlugins: [{ name: "vite-plus", specifier: "vite-plus/oxlint-plugin" }],
    // A correctness finding fails the check; a warning would not.
    categories: {
      correctness: "error",
    },
    rules: {
      "vite-plus/prefer-vite-plus-imports": "error",
    },
    ignorePatterns: [".agents/**", ".claude/**", ".cloudflare/**", "**/routeTree.gen.ts"],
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
        files: ["tests/unit/**/*.test.ts", "tests/unit/**/*.test.tsx", "tests/worker/**/*.test.ts"],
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
  run: {
    tasks: {
      "check:tokens": {
        command: "node scripts/check-tokens.mjs",
      },
      "cf:types": {
        command: "pnpm cf workers types",
        cache: {
          env: [
            "CLOUDFLARE_PREVIEW_BUILD",
            "CLOUDFLARE_PREVIEW_D1_ID",
            "CLOUDFLARE_PREVIEW_R2_BUCKET",
            "CLOUDFLARE_STAGING_D1_ID",
            "CLOUDFLARE_STAGING_R2_BUCKET",
            "ENVIRONMENT",
          ],
          untrackedEnv: ["CF_SEND_TELEMETRY"],
        },
      },
      build: {
        command: "vp build",
        cache: {
          env: [
            "CLOUDFLARE_PREVIEW_BUILD",
            "CLOUDFLARE_PREVIEW_D1_ID",
            "CLOUDFLARE_PREVIEW_R2_BUCKET",
            "CLOUDFLARE_STAGING_D1_ID",
            "CLOUDFLARE_STAGING_R2_BUCKET",
            "ENVIRONMENT",
          ],
        },
      },
      "build:local": {
        command: "ENVIRONMENT=local vp build",
        cache: {
          env: ["ENVIRONMENT"],
        },
      },
      "build:preview": {
        command: "CLOUDFLARE_PREVIEW_BUILD=true vp build --mode preview",
        cache: {
          env: ["CLOUDFLARE_PREVIEW_D1_ID", "CLOUDFLARE_PREVIEW_R2_BUCKET"],
        },
      },
      "build:staging": {
        command: "vp build --mode staging",
        cache: {
          env: ["CLOUDFLARE_STAGING_D1_ID", "CLOUDFLARE_STAGING_R2_BUCKET"],
        },
      },
      deploy: {
        command: "pnpm cf deploy --prebuilt",
        cache: false,
      },
      "deploy:preview": {
        command: "pnpm cf previews deploy --prebuilt",
        cache: false,
      },
      "db:migrate:local": {
        command: `pnpm cf d1 migrations apply ${cloudflareResources.productionD1Id} --local --dir ./db/migrations`,
        cache: false,
      },
    },
  },
  resolve: { tsconfigPaths: true },
  server: { port: 5173 },
  preview: { port: 4173 },
  // Lazy, so `vp check`, `vp lint`, and `vp fmt` read this file without
  // starting the plugins. `cloudflare()` must come before the framework plugin.
  plugins: lazyPlugins(() => [
    cloudflare({ viteEnvironment: { name: "ssr" } }),
    tailwindcss(),
    tanstackStart(),
    viteReact(),
  ]),
});
