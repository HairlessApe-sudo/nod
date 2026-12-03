import { NextRequest, NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { emailDeliveryEnabled } from "@/lib/payment-config";
import { renderEmail } from "@/lib/email-templates";

export const runtime = "nodejs";
const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

function authorized(request: NextRequest): boolean {
  const secret = process.env.CRON_SECRET;
  const header = request.headers.get("authorization") ?? "";
  if (!secret || secret.length < 16) return false;
  const a = Buffer.from(header), b = Buffer.from(`Bearer ${secret}`);
  return a.length === b.length && timingSafeEqual(a, b);
}

// Daily: queue registration reminders, apply the 30-day dietary retention, deliver the outbox.
// Without explicit email activation nothing is claimed or discarded: messages stay queued
// ("held") and the sweep expires or cancels any that become outdated, so enabling email
// later only ever sends notifications that are still correct.
export async function GET(request: NextRequest) {
  if (!authorized(request)) return json({ error: "Unauthorized." }, 401);
  try {
    const now = new Date().toISOString();
    const queued = await supabaseAdmin.rpc("nod_queue_registration_reminders", { p_now: now });
    const retention = await supabaseAdmin.rpc("nod_purge_expired_dietary", { p_now: now, p_apply: true });
    if (queued.error || retention.error) return json({ error: "Notification processing unavailable." }, 503);
    const site = process.env.NEXT_PUBLIC_SITE_URL ?? "";
    const base = { success: true, queued: queued.data?.queued ?? 0, dietaryCleared: retention.data?.tickets ?? 0 };
    if (!emailDeliveryEnabled() || !site) {
      const sweep = await supabaseAdmin.rpc("nod_sweep_outbox", { p_now: now });
      if (sweep.error) return json({ error: "Notification processing unavailable." }, 503);
      return json({ ...base, delivery: "disabled", held: sweep.data?.pending ?? 0, expired: sweep.data?.expired ?? 0, cancelled: sweep.data?.cancelled ?? 0, sent: 0 });
    }
    const claimed = await supabaseAdmin.rpc("nod_claim_outbox", { p_limit: 25 });
    if (claimed.error) return json({ error: "Notification processing unavailable." }, 503);
    let sent = 0, suppressed = 0, failed = 0;
    for (const m of (claimed.data?.messages ?? []) as { id: number; kind: string; to: string; payload: Record<string, unknown>; ticketId: string | null; dedupeKey: string }[]) {
      let ticketLink: string | null = null;
      if (m.kind === "registration_reminder" && m.ticketId) {
        const link = await supabaseAdmin.rpc("nod_issue_ticket_link_for_delivery", { p_ticket_id: m.ticketId });
        if (!link.error && typeof link.data?.token === "string") ticketLink = `${site.replace(/\/$/, "")}/ticket#t=${link.data.token}`;
      }
      const email = renderEmail({ kind: m.kind, payload: m.payload, ticketLink }, site);
      if (!email) { await supabaseAdmin.rpc("nod_finish_outbox", { p_id: m.id, p_status: "suppressed", p_error: "no template" }); suppressed++; continue; }
      try {
        // The outbox dedupe key doubles as the provider idempotency key: retries cannot send twice.
        const r = await fetch("https://api.resend.com/emails", { method: "POST", headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, "Content-Type": "application/json", "Idempotency-Key": m.dedupeKey.slice(0, 256) },
          body: JSON.stringify({ from: process.env.RESEND_FROM_EMAIL, to: [m.to], subject: email.subject, text: email.text, html: email.html }) });
        await supabaseAdmin.rpc("nod_finish_outbox", { p_id: m.id, p_status: r.ok ? "sent" : "failed", p_error: r.ok ? null : `provider status ${r.status}` });
        if (r.ok) sent++; else failed++;
      } catch { await supabaseAdmin.rpc("nod_finish_outbox", { p_id: m.id, p_status: "failed", p_error: "network error" }); failed++; }
    }
    return json({ ...base, delivery: "enabled", sent, suppressed, failed });
  } catch { return json({ error: "Notification processing unavailable." }, 503); }
}
