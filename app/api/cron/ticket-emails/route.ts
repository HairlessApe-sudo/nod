
import { emailDeliveryEnabled } from "@/lib/payment-config";
import { NextRequest, NextResponse } from "next/server";
import { timingSafeEqual } from "crypto";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { decryptClaimEmailPayload } from "@/lib/ticket-claims";
import { createMailer, mailConfig, type Mailer } from "@/lib/mailer";

export const runtime = "nodejs";
export const maxDuration = 60;

const MAX_BATCHES_PER_RUN = 10;
const MAX_RETRY_DELAY_MS = 24 * 60 * 60 * 1000;

type EmailBatch = {
  id: string;
  order_id: string;
  recipient_email: string;
  status: string;
  encrypted_payload: string | null;
  encryption_key_version: number;
  idempotency_key: string;
  attempt_count: number;
};

function isAuthorized(request: NextRequest): boolean {
  const secret = process.env.CRON_SECRET;

  if (!secret) {
    throw new Error("Missing CRON_SECRET environment variable.");
  }

  const authorization = request.headers.get("authorization") ?? "";
  const suppliedSecret = authorization.startsWith("Bearer ")
    ? authorization.slice(7)
    : "";

  const expected = Buffer.from(secret, "utf8");
  const supplied = Buffer.from(suppliedSecret, "utf8");

  return (
    expected.length > 0 &&
    expected.length === supplied.length &&
    timingSafeEqual(expected, supplied)
  );
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function getRetryTime(attemptCount: number): string {
  const exponent = Math.min(Math.max(attemptCount - 1, 0), 10);
  const delayMs = Math.min(
    60_000 * 2 ** exponent,
    MAX_RETRY_DELAY_MS
  );

  return new Date(Date.now() + delayMs).toISOString();
}

async function markBatchFailed(
  batch: EmailBatch,
  errorMessage: string
): Promise<void> {
  const { data, error } = await supabaseAdmin
    .from("ticket_email_batches")
    .update({
      status: "failed",
      processing_started_at: null,
      next_attempt_at: getRetryTime(batch.attempt_count),
      last_error: errorMessage.slice(0, 1000),
      updated_at: new Date().toISOString(),
    })
    .eq("id", batch.id)
    .eq("status", "processing")
    .select("id")
    .maybeSingle();

  if (error) {
    console.error("Unable to record email failure:", {
      batchId: batch.id,
      error: error.message,
    });
    return;
  }

  // Another worker may already have completed or changed this batch.
  if (!data) {
    console.warn("Email batch was no longer processing:", batch.id);
  }
}

// SMTP has no idempotency key: a send whose outcome is unknown (or a permanent rejection) is
// parked and never retried automatically, so nobody receives the same invitation twice.
// Organisers can always hand out a personal ticket link instead.
async function parkBatch(batch: EmailBatch, reason: string): Promise<void> {
  const { error } = await supabaseAdmin
    .from("ticket_email_batches")
    .update({
      status: "failed",
      processing_started_at: null,
      next_attempt_at: "infinity",
      last_error: reason.slice(0, 1000),
      updated_at: new Date().toISOString(),
    })
    .eq("id", batch.id)
    .eq("status", "processing");
  if (error) console.error("Unable to park email batch:", { batchId: batch.id, error: error.message });
}

async function processBatch(batch: EmailBatch, mailer: Mailer): Promise<boolean> {
  try {
    if (!batch.encrypted_payload) {
      throw new Error("Email batch has no encrypted payload.");
    }

    const siteUrl = process.env.NEXT_PUBLIC_SITE_URL;

    if (!siteUrl) {
      throw new Error("Missing NEXT_PUBLIC_SITE_URL environment variable.");
    }

    const baseUrl = new URL(siteUrl);

    if (
      baseUrl.protocol !== "https:" &&
      baseUrl.hostname !== "localhost"
    ) {
      throw new Error(
        "NEXT_PUBLIC_SITE_URL must use HTTPS outside localhost."
      );
    }

    const payload = decryptClaimEmailPayload(
      batch.encrypted_payload,
      batch.encryption_key_version
    );

    if (
      payload.orderId !== batch.order_id ||
      payload.recipientEmail.toLowerCase() !==
        batch.recipient_email.toLowerCase()
    ) {
      throw new Error(
        "Encrypted email payload does not match its batch."
      );
    }

    const claimLinks = payload.tickets.map((ticket) => {
      const url = new URL("/claim-ticket", baseUrl);
      url.searchParams.set("token", ticket.token);

      return {
        url: url.toString(),
        expiresAt: ticket.expiresAt,
      };
    });

    const htmlTickets = claimLinks
      .map(
        (ticket, index) => `
          <li style="margin: 0 0 20px;">
            <p><strong>Ticket ${index + 1}</strong></p>
            <p>
              <a href="${escapeHtml(ticket.url)}"
                 style="display:inline-block;padding:12px 18px;background:#18181b;color:#ffffff;text-decoration:none;border-radius:8px;">
                Claim your ticket
              </a>
            </p>
            <p style="color:#666;font-size:13px;">
              Claim link expires ${escapeHtml(
                new Date(ticket.expiresAt).toLocaleDateString("en-GB", {
                  day: "numeric",
                  month: "long",
                  year: "numeric",
                  timeZone: "Europe/Amsterdam",
                })
              )}.
            </p>
          </li>
        `
      )
      .join("");

    const textTickets = claimLinks
      .map(
        (ticket, index) =>
          `Ticket ${index + 1}\nClaim your ticket: ${ticket.url}\n` +
          `Link expires: ${ticket.expiresAt}`
      )
      .join("\n\n");

    const emailBody = {
      subject: `Your tickets — order #${payload.orderNumber}`,
      html: `
        <div style="font-family:Arial,sans-serif;max-width:600px;margin:0 auto;color:#18181b;line-height:1.6;">
          <h1>Your Nerds of Darts tickets</h1>
          <p>Thank you for your order <strong>#${payload.orderNumber}</strong>.</p>
          <p>Use the individual links below to claim your tickets. You can forward each link to the person who will use that ticket.</p>
          <p>Each ticket must be claimed by its intended player after logging in to their account.</p>
          <ul style="padding-left:20px;">
            ${htmlTickets}
          </ul>
          <p>If you did not make this purchase, please contact the Nerds of Darts team.</p>
        </div>
      `,
      text: [
        `Your Nerds of Darts tickets — order #${payload.orderNumber}`,
        "",
        "Use the individual links below to claim your tickets.",
        "You can forward each link to the person who will use that ticket.",
        "",
        textTickets,
        "",
        "If you did not make this purchase, please contact the Nerds of Darts team.",
      ].join("\n"),
    };

    const result = await mailer.send({
      kind: "ticket_invitation",
      to: payload.recipientEmail,
      subject: emailBody.subject,
      text: emailBody.text,
      html: emailBody.html,
      dedupeKey: batch.idempotency_key,
      orderNumber: payload.orderNumber,
    });

    if (result.status === "failed") {
      // Certainly not handed over to the mail server: retried with backoff.
      throw new Error(result.error);
    }

    if (result.status !== "sent") {
      await parkBatch(batch, `${result.status === "uncertain" ? "UNCERTAIN" : "REJECTED"}: ${result.error}`);
      console.error("Ticket email not retried", { batchId: batch.id, orderId: batch.order_id, outcome: result.status });
      return false;
    }

    const { data: updatedBatch, error: updateError } =
      await supabaseAdmin
        .from("ticket_email_batches")
        .update({
          status: "sent",
          // Legacy column name: holds the SMTP Message-ID of the delivered message.
          resend_email_id: result.messageId,
          sent_at: new Date().toISOString(),
          encrypted_payload: null,
          processing_started_at: null,
          last_error: null,
          updated_at: new Date().toISOString(),
        })
        .eq("id", batch.id)
        .eq("status", "processing")
        .select("id")
        .maybeSingle();

    if (updateError) {
      throw new Error(
        `Email sent, but recording success failed: ${updateError.message}`
      );
    }

    if (!updatedBatch) {
      throw new Error(
        "Email was sent, but this batch was no longer processing."
      );
    }

    console.info("Ticket email sent", {
      batchId: batch.id,
      orderId: batch.order_id,
      messageId: result.messageId,
      ticketCount: payload.tickets.length,
    });

    return true;
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Unexpected email error.";

    console.error("Ticket email failed", {
      batchId: batch.id,
      orderId: batch.order_id,
      attempt: batch.attempt_count,
      error: message,
    });

    await markBatchFailed(batch, message);
    return false;
  }
}

async function handleRequest(request: NextRequest) {
  try {
    // Authorise first: callers without the cron secret learn nothing, not even whether email is on.
    if (!isAuthorized(request)) {
      return NextResponse.json(
        { error: "Unauthorized." },
        { status: 401 }
      );
    }
    // Real email only when delivery is explicitly enabled and configured (lib/payment-config.ts).
    const config = mailConfig();
    if (!emailDeliveryEnabled() || !config) return NextResponse.json(
      { error: "Email delivery is not enabled." },
      { status: 503, headers: { "Cache-Control": "no-store" } }
    );

    const { data, error } = await supabaseAdmin.rpc(
      "claim_ticket_email_batches",
      { p_limit: MAX_BATCHES_PER_RUN }
    );

    if (error) {
      throw new Error(
        `Unable to claim email batches: ${error.message}`
      );
    }

    const batches = (data ?? []) as EmailBatch[];
    let sent = 0;
    let failed = 0;
    const mailer = createMailer(config);

    try {
      for (const batch of batches) {
        if (await processBatch(batch, mailer)) {
          sent += 1;
        } else {
          failed += 1;
        }
      }
    } finally {
      mailer.close();
    }

    return NextResponse.json({
      success: true,
      processed: batches.length,
      sent,
      failed,
    });
  } catch (error) {
    console.error("Ticket email worker error:", error);

    return NextResponse.json(
      {
        error:
          error instanceof Error
            ? error.message
            : "Unexpected worker error.",
      },
      { status: 500 }
    );
  }
}

export async function GET(request: NextRequest) {
  return handleRequest(request);
}

export async function POST(request: NextRequest) {
  return handleRequest(request);
}
