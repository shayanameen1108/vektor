import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { betterAuth } from "better-auth";
import { admin } from "better-auth/plugins";
import { tanstackStartCookies } from "better-auth/tanstack-start";
import { waitUntil } from "cloudflare:workers";

import { createDb } from "@/db";
import * as schema from "@/db/schema";
import { buildAuthHostConfig, parseBetterAuthSecrets } from "@/lib/auth/trusted-origins";
import { sendEmail } from "@/lib/email";
import { ensureReferralCode, recordSignup } from "@/lib/referral";
import { buildPasswordResetHtml } from "@/lib/reminder-template";
import { runtimeEnv } from "@/lib/runtime-env";

const db = createDb(runtimeEnv.DB);
const hostConfig = buildAuthHostConfig(runtimeEnv);
const versionedSecrets = parseBetterAuthSecrets(runtimeEnv.BETTER_AUTH_SECRETS);

/** The only application auth instance, bound to the Worker's D1 binding. */
export const auth = betterAuth({
  database: drizzleAdapter(db, { provider: "sqlite", schema }),
  databaseHooks: {
    user: {
      create: {
        after: async (createdUser) => {
          try {
            await ensureReferralCode(db, createdUser.id);
          } catch {
            // Referral codes are recoverable through the referral dashboard.
          }
          const code =
            typeof createdUser.referredByCode === "string" ? createdUser.referredByCode : undefined;
          if (code) {
            try {
              await recordSignup(db, createdUser.id, createdUser.email, code, runtimeEnv.DB);
            } catch {
              // Attribution must never prevent account creation.
            }
          }
        },
      },
    },
  },
  user: {
    additionalFields: {
      role: { type: "string", required: false, defaultValue: "user", input: false },
      referralCode: { type: "string", required: false, input: false },
      referredByUserId: { type: "string", required: false, input: false },
      referredByCode: { type: "string", required: false, input: true },
    },
  },
  emailAndPassword: {
    enabled: true,
    minPasswordLength: 10,
    maxPasswordLength: 128,
    revokeSessionsOnPasswordReset: true,
    sendResetPassword: async ({ user, url }) => {
      const appUrl = (
        runtimeEnv.APP_URL ||
        runtimeEnv.BETTER_AUTH_URL ||
        hostConfig.baseURL.fallback
      ).replace(/\/$/, "");
      const delivery = sendEmail(runtimeEnv, {
        to: user.email,
        subject: "[Vektor] Reset your password",
        html: buildPasswordResetHtml({ url, appUrl }),
      }).catch((error) => {
        console.error({ what: "password_reset_email_failed", userId: user.id, error });
      });
      waitUntil(delivery);
    },
  },
  secret: runtimeEnv.BETTER_AUTH_SECRET,
  ...(versionedSecrets ? { secrets: versionedSecrets } : {}),
  baseURL: hostConfig.baseURL,
  socialProviders: {
    google: {
      clientId: runtimeEnv.GOOGLE_CLIENT_ID ?? "",
      clientSecret: runtimeEnv.GOOGLE_CLIENT_SECRET ?? "",
    },
  },
  trustedOrigins: hostConfig.trustedOrigins,
  plugins: [admin(), tanstackStartCookies()],
});
