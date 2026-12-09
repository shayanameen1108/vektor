/**
 * Thin transactional email adapter over Cloudflare Email Sending (`SEND_EMAIL`
 * binding) with `replyTo` support and offline local mailbox capture.
 *
 * Production sends from a dedicated sending subdomain (default
 * `no-reply@mail.vektorhq.co.za`) with `replyTo` pointing to the apex mailbox
 * (`support@vektorhq.co.za`) so root MX/SPF/DKIM/DMARC records remain untouched.
 */
import { isLocal, sendToLocalMailbox } from "@/lib/ports";
import type { MailEnv } from "@/lib/runtime-env";

export const DEFAULT_SENDER_EMAIL = "no-reply@mail.vektorhq.co.za";
export const DEFAULT_SENDER_NAME = "Vektor";
export const DEFAULT_SUPPORT_EMAIL = "support@vektorhq.co.za";

export class EmailNotConfiguredError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EmailNotConfiguredError";
  }
}

export class EmailSendError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EmailSendError";
  }
}

export interface EmailAddressValue {
  name: string;
  email: string;
}

export interface SendEmailInput {
  to: string;
  subject: string;
  html: string;
  text?: string;
  replyTo?: string;
}

function stripQuotes(value: string | undefined): string {
  return (value || "")
    .trim()
    .replace(/^"+|"+$/g, "")
    .trim();
}

/** Parse `EMAIL_FROM` (`Name <addr>` or bare `addr`) or `SENDER_NAME` + `SENDER_EMAIL`. */
export function resolveSender(env: MailEnv): EmailAddressValue {
  const emailFrom = stripQuotes(env.EMAIL_FROM);
  if (emailFrom) {
    const bracketed = emailFrom.match(/^(.*?)<([^<>]+)>$/);
    if (bracketed) {
      const name = bracketed[1]?.trim().replace(/^"+|"+$/g, "") || DEFAULT_SENDER_NAME;
      const email = bracketed[2]?.trim() || DEFAULT_SENDER_EMAIL;
      return { name, email };
    }
    return {
      name: stripQuotes(env.SENDER_NAME) || DEFAULT_SENDER_NAME,
      email: emailFrom,
    };
  }

  return {
    name: stripQuotes(env.SENDER_NAME) || DEFAULT_SENDER_NAME,
    email: stripQuotes(env.SENDER_EMAIL) || DEFAULT_SENDER_EMAIL,
  };
}

export function resolveReplyTo(env: MailEnv, override?: string): string {
  const explicit = stripQuotes(override);
  if (explicit) return explicit;
  return stripQuotes(env.SUPPORT_EMAIL) || DEFAULT_SUPPORT_EMAIL;
}

/**
 * Send one transactional email and return its provider message id.
 * Captures locally in `localMail` when `ENVIRONMENT="local"`; otherwise uses
 * the native Cloudflare `SEND_EMAIL` Worker binding.
 */
export async function sendEmail(env: MailEnv, input: SendEmailInput): Promise<string> {
  const from = resolveSender(env);
  const replyTo = resolveReplyTo(env, input.replyTo);

  if (isLocal(env)) {
    return sendToLocalMailbox({
      from: `${from.name} <${from.email}>`,
      to: input.to,
      replyTo,
      subject: input.subject,
      html: input.html,
      ...(input.text ? { text: input.text } : {}),
    });
  }

  if (!env.SEND_EMAIL) {
    throw new EmailNotConfiguredError("SEND_EMAIL binding is not configured");
  }

  const result = await env.SEND_EMAIL.send({
    from,
    to: input.to,
    replyTo,
    subject: input.subject,
    html: input.html,
    ...(input.text ? { text: input.text } : {}),
  });

  const messageId = typeof result?.messageId === "string" ? result.messageId.trim() : "";
  if (!messageId) {
    throw new EmailSendError("Cloudflare Email Sending returned no message id");
  }
  return messageId;
}
