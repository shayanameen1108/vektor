import { env } from "cloudflare:workers";

/**
 * Secrets and runtime configuration available on the Worker `env` in addition
 * to the bindings inferred from `cloudflare.config.ts`.
 *
 * Production values live in per-Worker Cloudflare secrets (`cf workers secrets`).
 * Local dev/preview reads `.env` / `.dev.vars` and sets `ENVIRONMENT="local"`
 * to keep email and Workers AI 100% offline.
 */
export interface RuntimeSecrets {
  ENVIRONMENT?: string;
  APP_URL?: string;
  BETTER_AUTH_URL?: string;
  BETTER_AUTH_SECRET?: string;
  BETTER_AUTH_SECRETS?: string;
  BETTER_AUTH_ALLOWED_HOSTS?: string;
  BETTER_AUTH_TRUSTED_ORIGINS?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  EMAIL_FROM?: string;
  SENDER_EMAIL?: string;
  SENDER_NAME?: string;
  SUPPORT_EMAIL?: string;
  EFT_BANK_NAME?: string;
  EFT_ACCOUNT_HOLDER?: string;
  EFT_ACCOUNT_NUMBER?: string;
  EFT_BRANCH_CODE?: string;
  EFT_ACCOUNT_TYPE?: string;
}

export type RuntimeEnv = Cloudflare.Env & RuntimeSecrets;

export const runtimeEnv = env as unknown as RuntimeEnv;

export interface EmailSender {
  send(builder: EmailMessageBuilder): Promise<EmailSendResult>;
}

export interface MailEnv {
  ENVIRONMENT?: string;
  APP_ENV?: string;
  APP_URL?: string;
  SEND_EMAIL?: EmailSender;
  EMAIL_FROM?: string;
  SENDER_EMAIL?: string;
  SENDER_NAME?: string;
  SUPPORT_EMAIL?: string;
}
