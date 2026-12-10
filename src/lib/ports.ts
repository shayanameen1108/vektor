/**
 * Adapters for external services. With ENVIRONMENT="local" (set in local mode,
 * `.env`, e2e, and tests) nothing leaves the machine: email lands in an
 * in-memory mailbox (`GET /api/dev/mail`) and tender analysis runs a
 * deterministic stand-in (`src/lib/local-tender-analysis.ts`). Deployed targets
 * use native Cloudflare Email Sending (`SEND_EMAIL`) and Workers AI (`AI`).
 */
export function isLocal(env: { ENVIRONMENT?: string }): boolean {
  return env.ENVIRONMENT === "local";
}

export interface LocalEmail {
  id: string;
  from: string;
  to: string;
  replyTo?: string;
  subject: string;
  html: string;
  text?: string;
  sentAt: string;
}

/**
 * Locally, email goes nowhere: the newest stays in this isolate's memory, for
 * `GET /api/dev/mail` and tests to inspect.
 */
export const localMail: LocalEmail[] = [];

/** Stores the email and returns a deterministic-shape message id. */
export function sendToLocalMailbox(message: {
  from: string;
  to: string;
  replyTo?: string;
  subject: string;
  html: string;
  text?: string;
}): string {
  const id = `local_${crypto.randomUUID()}`;
  localMail.unshift({
    id,
    from: message.from,
    to: message.to,
    ...(message.replyTo ? { replyTo: message.replyTo } : {}),
    subject: message.subject,
    html: message.html,
    ...(message.text ? { text: message.text } : {}),
    sentAt: new Date().toISOString(),
  });
  localMail.length = Math.min(localMail.length, 200);
  return id;
}

/** Clears captured local emails (used by tests). */
export function clearLocalMailbox(): void {
  localMail.length = 0;
}
