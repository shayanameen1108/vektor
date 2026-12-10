import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  DEFAULT_SENDER_EMAIL,
  DEFAULT_SENDER_NAME,
  DEFAULT_SUPPORT_EMAIL,
  EmailNotConfiguredError,
  EmailSendError,
  resolveReplyTo,
  resolveSender,
  sendEmail,
} from "@/lib/email";
import { clearLocalMailbox, localMail } from "@/lib/ports";
import type { EmailSender } from "@/lib/runtime-env";

afterEach(() => {
  clearLocalMailbox();
});

describe("Cloudflare Email Sending adapter (src/lib/email.ts)", () => {
  it("resolves default dedicated sending subdomain and apex replyTo", () => {
    expect(resolveSender({})).toEqual({
      name: DEFAULT_SENDER_NAME,
      email: DEFAULT_SENDER_EMAIL,
    });
    expect(resolveReplyTo({})).toBe(DEFAULT_SUPPORT_EMAIL);
  });

  it("parses EMAIL_FROM display name and address or SENDER_NAME/SENDER_EMAIL", () => {
    expect(resolveSender({ EMAIL_FROM: '"Vektor Alerts <alerts@mail.vektorhq.co.za>"' })).toEqual({
      name: "Vektor Alerts",
      email: "alerts@mail.vektorhq.co.za",
    });
    expect(
      resolveSender({ SENDER_NAME: "Compliance", SENDER_EMAIL: "noreply@mail.vektorhq.co.za" }),
    ).toEqual({
      name: "Compliance",
      email: "noreply@mail.vektorhq.co.za",
    });
  });

  it("sends via the native SEND_EMAIL binding with replyTo and returns messageId", async () => {
    const send = vi.fn<EmailSender["send"]>().mockResolvedValue({ messageId: "cf_msg_123" });

    const messageId = await sendEmail(
      {
        SEND_EMAIL: { send },
        SENDER_EMAIL: "no-reply@mail.vektorhq.co.za",
        SENDER_NAME: "Vektor",
        SUPPORT_EMAIL: "support@vektorhq.co.za",
      },
      {
        to: "bidder@example.co.za",
        subject: "[Vektor] Tax PIN expires in 7 days",
        html: "<p>Renew now</p>",
        text: "Renew now",
      },
    );

    expect(messageId).toBe("cf_msg_123");
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith({
      from: { name: "Vektor", email: "no-reply@mail.vektorhq.co.za" },
      to: "bidder@example.co.za",
      replyTo: "support@vektorhq.co.za",
      subject: "[Vektor] Tax PIN expires in 7 days",
      html: "<p>Renew now</p>",
      text: "Renew now",
    });
  });

  it("supports per-message replyTo override", async () => {
    const send = vi.fn<EmailSender["send"]>().mockResolvedValue({ messageId: "cf_msg_reply" });

    await sendEmail(
      { SEND_EMAIL: { send }, SUPPORT_EMAIL: "support@vektorhq.co.za" },
      {
        to: "bidder@example.co.za",
        replyTo: "billing@vektorhq.co.za",
        subject: "EFT confirmation",
        html: "<p>Confirmed</p>",
      },
    );

    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({ replyTo: "billing@vektorhq.co.za" }),
    );
  });

  it("captures emails into the local mailbox when ENVIRONMENT=local without calling SEND_EMAIL", async () => {
    const send = vi.fn<EmailSender["send"]>();

    const id = await sendEmail(
      { ENVIRONMENT: "local", SEND_EMAIL: { send } },
      {
        to: "local-user@example.com",
        subject: "Local test",
        html: "<p>Hello</p>",
      },
    );

    expect(id).toMatch(/^local_/);
    expect(send).not.toHaveBeenCalled();
    expect(localMail).toHaveLength(1);
    expect(localMail[0]).toMatchObject({
      id,
      from: "Vektor <no-reply@mail.vektorhq.co.za>",
      to: "local-user@example.com",
      replyTo: "support@vektorhq.co.za",
      subject: "Local test",
      html: "<p>Hello</p>",
    });
  });

  it("throws EmailNotConfiguredError when SEND_EMAIL binding is missing", async () => {
    await expect(
      sendEmail(
        {},
        {
          to: "bidder@example.co.za",
          subject: "Missing binding",
          html: "<p>Body</p>",
        },
      ),
    ).rejects.toBeInstanceOf(EmailNotConfiguredError);
  });

  it("throws EmailSendError when Cloudflare Email Sending returns an empty messageId", async () => {
    const send = vi.fn<EmailSender["send"]>().mockResolvedValue({ messageId: "" });

    await expect(
      sendEmail(
        { SEND_EMAIL: { send } },
        {
          to: "bidder@example.co.za",
          subject: "Empty id",
          html: "<p>Body</p>",
        },
      ),
    ).rejects.toBeInstanceOf(EmailSendError);
  });
});
