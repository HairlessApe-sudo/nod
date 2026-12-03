import { NextRequest, NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { emailDeliveryEnabled } from "@/lib/payment-config";
import { createMailer, mailConfig, type MailKind } from "@/lib/mailer";
import { renderEmail } from "@/lib/email-templates";

export const runtime = "nodejs";
export const maxDuration = 60;
const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
const KINDS = new Set<MailKind>(["registration_reminder", "event_cancelled", "event_update", "waitlist_update", "ticket_access", "purchase_confirmation"]);

function authorized(request: NextRequest): boolean {
  const secret = process.env.CRON_SECRET;
  const header = request.headers.get("authorization") ?? "";
  if (!secret || secret.length < 16) return false;
  const a = Buffer.from(header), b = Buffer.from(`Bearer ${secret}`);
  return a.length === b.length && timingSafeEqual(a, b);
}

type Claimed = { id: number; kind: string; to: string; payload: Record<string, unknown>; ticketId: string | null; dedupeKey: string };

// Daily: queue registration reminders, apply the 30-day dietary retention, deliver the outbox.
// Without explicit email activation nothing is claimed or discarded: messages stay queued
// ("held") and the sweep expires or cancels any that become outdated, so enabling email
// later only ever sends notifications that are still correct.
// SMTP gives no exactly-once guarantee: a send whose outcome is unknown is recorded as
// "uncertain" and never retried automatically (see lib/mailer.ts classifySmtpError).
export async function GET(request: NextRequest) {
  if (!authorized(request)) return json({ error: "Unauthorized." }, 401);
  try {
    const now = new Date().toISOString();
    const queued = await supabaseAdmin.rpc("nod_queue_registration_reminders", { p_now: now });
    const retention = await supabaseAdmin.rpc("nod_purge_expired_dietary", { p_now: now, p_apply: true });
    if (queued.error || retention.error) return json({ error: "Notification processing unavailable." }, 503);
    const site = process.env.NEXT_PUBLIC_SITE_URL ?? "";
    const base = { success: true, queued: queued.data?.queued ?? 0, dietaryCleared: retention.data?.tickets ?? 0 };
    const config = mailConfig();
    if (!emailDeliveryEnabled() || !config || !site) {
      const sweep = await supabaseAdmin.rpc("nod_sweep_outbox", { p_now: now });
      if (sweep.error) return json({ error: "Notification processing unavailable." }, 503);
      return json({ ...base, delivery: "disabled", held: sweep.data?.pending ?? 0, expired: sweep.data?.expired ?? 0, cancelled: sweep.data?.cancelled ?? 0, sent: 0 });
    }
    const claimed = await supabaseAdmin.rpc("nod_claim_outbox", { p_limit: 25 });
    if (claimed.error) return json({ error: "Notification processing unavailable." }, 503);
    const mailer = createMailer(config);
    const counts = { sent: 0, failed: 0, rejected: 0, uncertain: 0, suppressed: 0 };
    try {
      for (const m of (claimed.data?.messages ?? []) as Claimed[]) {
        let ticketLink: string | null = null;
        if (m.kind === "registration_reminder" && m.ticketId) {
          const link = await supabaseAdmin.rpc("nod_issue_ticket_link_for_delivery", { p_ticket_id: m.ticketId });
          if (!link.error && typeof link.data?.token === "string") ticketLink = `${site.replace(/\/$/, "")}/ticket#t=${link.data.token}`;
        }
        const email = KINDS.has(m.kind as MailKind) ? renderEmail({ kind: m.kind, payload: m.payload, ticketLink }, site) : null;
        if (!email) {
          await supabaseAdmin.rpc("nod_finish_outbox", { p_id: m.id, p_status: "suppressed", p_error: "no template" });
          counts.suppressed++; continue;
        }
        const result = await mailer.send({ kind: m.kind as MailKind, to: m.to, subject: email.subject, text: email.text, html: email.html,
          dedupeKey: m.dedupeKey, eventSlug: typeof m.payload?.eventSlug === "string" ? m.payload.eventSlug : null });
        await supabaseAdmin.rpc("nod_finish_outbox", { p_id: m.id, p_status: result.status, p_error: result.status === "sent" ? null : result.error });
        counts[result.status]++;
      }
    } finally { mailer.close(); }
    return json({ ...base, delivery: "enabled", ...counts });
  } catch { return json({ error: "Notification processing unavailable." }, 503); }
}
