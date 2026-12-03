import "server-only";
import { createHash } from "node:crypto";
import nodemailer from "nodemailer";

// Transactional email over NOD's own mail server (SMTP, implicit TLS). No paid provider.
// Nothing is sent unless NOD_EMAIL_DELIVERY=enabled AND the SMTP settings are complete.
// The authenticated sender is info@nerdsofdarts.nl until sending from the aliases has been
// verified; per-category senders are optional overrides. Replies go to the alias that fits.

export type MailCategory = "tickets" | "events" | "support";
export type MailKind =
  | "ticket_invitation" | "ticket_access" | "purchase_confirmation" | "registration_reminder"
  | "event_update" | "event_cancelled" | "waitlist_update";

const CATEGORY: Record<MailKind, MailCategory> = {
  ticket_invitation: "tickets", ticket_access: "tickets", purchase_confirmation: "tickets", registration_reminder: "tickets",
  event_update: "events", event_cancelled: "events", waitlist_update: "events",
};

export type MailConfig = {
  host: string; port: number; user: string; password: string;
  from: Record<MailCategory, string>; replyTo: Record<MailCategory, string>;
  subjectPrefix: string; messageIdDomain: string;
};

type Env = Record<string, string | undefined>;
const DEFAULT_FROM = "Nerds of Darts <info@nerdsofdarts.nl>";
const DEFAULT_REPLY_TO: Record<MailCategory, string> = {
  tickets: "tickets@nerdsofdarts.nl", events: "events@nerdsofdarts.nl", support: "support@nerdsofdarts.nl",
};
// A bare address, or "Display Name <address>". No line breaks, commas or extra angle brackets.
const ADDRESS = /^(?:[^<>,"\r\n]{1,80} )?<?([A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,190}\.[A-Za-z]{2,24})>?$/;
const HOST = /^[A-Za-z0-9.-]{1,253}$/;

function address(value: string | undefined, fallback: string): string | null {
  const v = (value ?? "").trim() || fallback;
  const m = ADDRESS.exec(v);
  if (!m) return null;
  const bare = !v.includes("<");
  return bare ? m[1] : v;
}
const domainOf = (a: string) => (/@([A-Za-z0-9.-]+)>?$/.exec(a)?.[1] ?? "nerdsofdarts.nl").toLowerCase();

// Returns null unless every required setting is present and valid. Implicit TLS is mandatory.
export function mailConfig(env: Env = process.env): MailConfig | null {
  const host = (env.NOD_SMTP_HOST ?? "").trim();
  const port = Number(env.NOD_SMTP_PORT ?? "465");
  const user = (env.NOD_SMTP_USER ?? "").trim();
  const password = env.NOD_SMTP_PASSWORD ?? "";
  if (!HOST.test(host) || !Number.isInteger(port) || port < 1 || port > 65535 || !user || !password) return null;
  if ((env.NOD_SMTP_SECURE ?? "true").trim().toLowerCase() !== "true") return null;
  const base = address(env.NOD_MAIL_FROM, DEFAULT_FROM);
  if (!base) return null;
  const from = { tickets: address(env.NOD_MAIL_FROM_TICKETS, base), events: address(env.NOD_MAIL_FROM_EVENTS, base), support: address(env.NOD_MAIL_FROM_SUPPORT, base) };
  const replyTo = {
    tickets: address(env.NOD_MAIL_REPLY_TO_TICKETS, DEFAULT_REPLY_TO.tickets),
    events: address(env.NOD_MAIL_REPLY_TO_EVENTS, DEFAULT_REPLY_TO.events),
    support: address(env.NOD_MAIL_REPLY_TO_SUPPORT, DEFAULT_REPLY_TO.support),
  };
  if (Object.values(from).some(v => !v) || Object.values(replyTo).some(v => !v)) return null;
  const prefix = (env.NOD_MAIL_SUBJECT_PREFIX ?? "[Nerds of Darts]").replace(/[\r\n]/g, "").trim().slice(0, 40);
  return { host, port, user, password, from: from as Record<MailCategory, string>, replyTo: replyTo as Record<MailCategory, string>,
    subjectPrefix: prefix, messageIdDomain: domainOf(base) };
}

export const emailDeliveryEnabled = (env: Env = process.env) => env.NOD_EMAIL_DELIVERY === "enabled" && mailConfig(env) !== null;

export type OutgoingMail = {
  kind: MailKind; to: string; subject: string; text: string; html: string;
  dedupeKey: string; eventSlug?: string | null; orderNumber?: number | null;
};
export type SendResult =
  | { status: "sent"; messageId: string }
  | { status: "failed" | "rejected" | "uncertain"; error: string };

// Stable Message-ID per outbox entry: if a message is ever delivered twice, mail clients can
// recognise the duplicate. It is not an idempotency guarantee (SMTP has none).
export function messageIdFor(dedupeKey: string, domain: string): string {
  return `<nod-${createHash("sha256").update(dedupeKey).digest("hex").slice(0, 40)}@${domain}>`;
}

export function buildMessage(mail: OutgoingMail, config: MailConfig) {
  const category = CATEGORY[mail.kind];
  const subject = `${config.subjectPrefix ? config.subjectPrefix + " " : ""}${mail.subject}`.replace(/[\r\n]+/g, " ").slice(0, 200);
  const headers: Record<string, string> = {
    "X-NOD-Message-Type": mail.kind,
    "Auto-Submitted": "auto-generated",
    "X-Auto-Response-Suppress": "All",
  };
  if (mail.eventSlug && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(mail.eventSlug) && mail.eventSlug.length <= 160) headers["X-NOD-Event"] = mail.eventSlug;
  if (Number.isSafeInteger(mail.orderNumber) && (mail.orderNumber as number) > 0) headers["X-NOD-Order"] = String(mail.orderNumber);
  return {
    from: config.from[category], replyTo: config.replyTo[category], to: mail.to, subject,
    text: mail.text, html: mail.html, headers, messageId: messageIdFor(mail.dedupeKey, config.messageIdDomain),
  };
}

type SmtpError = { code?: unknown; command?: unknown; responseCode?: unknown; message?: unknown };
// Steps that happen BEFORE the message is handed over. A failure there cannot have delivered anything.
// "CONN" is deliberately absent: nodemailer reports command "CONN" for a connection lost at ANY stage,
// including after the message content was sent (verified against a local SMTP server, NOD-20).
const PRE_HANDOVER = /^(EHLO|HELO|LHLO|STARTTLS|RCPT TO)/i;
const PRE_HANDOVER_CODES = new Set(["EDNS", "ETLS", "EENVELOPE", "EMESSAGE", "ECONFIG", "ENOAUTH"]);
// Connection problems that provably happened before any SMTP conversation took place.
const NEVER_CONNECTED = /ECONNREFUSED|ENOTFOUND|EHOSTUNREACH|ENETUNREACH|EAI_AGAIN|Connection timeout|Greeting never received/i;

// failed    = certainly not accepted, safe to retry (outbox retries up to 5 attempts). This includes
//             configuration problems (login refused, sender address refused): they affect every message,
//             so they must never mark messages as permanently rejected.
// rejected  = the server permanently refused this message or recipient (5xx at RCPT/DATA): do not retry
// uncertain = the server may have accepted the message (connection lost or timeout during the
//             conversation, or anything unrecognised): never resent automatically, to avoid duplicates.
export function classifySmtpError(error: unknown): { status: "failed" | "rejected" | "uncertain"; error: string } {
  const e = (error && typeof error === "object" ? error : {}) as SmtpError;
  const code = typeof e.code === "string" ? e.code : "";
  const command = typeof e.command === "string" ? e.command : "";
  const message = String(e.message ?? "");
  const response = typeof e.responseCode === "number" ? e.responseCode : null;
  const detail = `${code || "ERROR"}${command ? ` during ${command}` : ""}${response ? ` (${response})` : ""}`.slice(0, 200);
  if (code === "EAUTH" || /^AUTH\b/i.test(command)) return { status: "failed", error: `login refused, check SMTP settings: ${detail}` };
  if (/^MAIL FROM/i.test(command)) return { status: "failed", error: `sender refused, check sender settings: ${detail}` };
  if (response !== null && response >= 500 && response < 600) return { status: "rejected", error: `rejected: ${detail}` };
  if (response !== null && response >= 400 && response < 500) return { status: "failed", error: `temporary refusal: ${detail}` };
  if (NEVER_CONNECTED.test(message) && (code === "ECONNECTION" || code === "ETIMEDOUT" || code === "ESOCKET" || code === "EDNS" || !command || command === "CONN")) {
    return { status: "failed", error: `could not connect: ${detail}` };
  }
  if (command && PRE_HANDOVER.test(command)) return { status: "failed", error: `not handed over: ${detail}` };
  if (!command && PRE_HANDOVER_CODES.has(code)) return { status: "failed", error: `not handed over: ${detail}` };
  return { status: "uncertain", error: `outcome unknown: ${detail}` };
}

export type Mailer = { send(mail: OutgoingMail): Promise<SendResult>; close(): void };

export function createMailer(config: MailConfig, factory: typeof nodemailer.createTransport = nodemailer.createTransport): Mailer {
  const transport = factory({
    host: config.host, port: config.port, secure: true, auth: { user: config.user, pass: config.password },
    connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 20_000,
    tls: { minVersion: "TLSv1.2", servername: config.host, rejectUnauthorized: true },
  });
  return {
    async send(mail) {
      try {
        const info = await transport.sendMail(buildMessage(mail, config));
        const accepted = Array.isArray(info.accepted) ? info.accepted.length : 0;
        if (accepted < 1) return { status: "rejected", error: "rejected: recipient not accepted" };
        return { status: "sent", messageId: String(info.messageId ?? messageIdFor(mail.dedupeKey, config.messageIdDomain)).slice(0, 200) };
      } catch (error) {
        return classifySmtpError(error);
      }
    },
    close() { try { transport.close(); } catch { /* nothing to release */ } },
  };
}
