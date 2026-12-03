// Friendly NOD transactional messages. Subjects never contain personal details; bodies contain
// no dietary or contact data. Pure functions: rendered identically by tests and the cron worker.
export type OutboxMessage = { kind: string; payload: Record<string, unknown>; ticketLink?: string | null };
export type RenderedEmail = { subject: string; text: string; html: string };

const esc = (v: string) => v.replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] as string));
const str = (v: unknown, fallback = "") => (typeof v === "string" ? v.slice(0, 2000) : fallback);
const when = (iso: unknown) => {
  const ms = typeof iso === "string" ? Date.parse(iso) : NaN;
  return Number.isFinite(ms) ? new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Amsterdam", weekday: "long", day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" }).format(new Date(ms)) : "soon";
};

function wrap(subject: string, paragraphs: string[], cta?: { label: string; url: string }): RenderedEmail {
  const text = [...paragraphs, ...(cta ? [`${cta.label}: ${cta.url}`] : []), "", "See you on the field,", "The Nerds of Darts crew"].join("\n\n");
  const html = `<!doctype html><html><body style="font-family:system-ui,sans-serif;background:#0b0b0d;color:#f4f4f5;padding:24px">
<div style="max-width:560px;margin:auto"><p style="letter-spacing:.2em;text-transform:uppercase;color:#a1a1aa;font-size:12px">Nerds of Darts</p>
${paragraphs.map(p => `<p style="line-height:1.6">${esc(p)}</p>`).join("\n")}
${cta ? `<p><a href="${esc(cta.url)}" style="display:inline-block;background:#f4f4f5;color:#09090b;padding:12px 18px;border-radius:10px;text-decoration:none;font-weight:600">${esc(cta.label)}</a></p>` : ""}
<p style="line-height:1.6">See you on the field,<br>The Nerds of Darts crew</p></div></body></html>`;
  return { subject, text, html };
}

export function renderEmail(m: OutboxMessage, siteUrl: string): RenderedEmail | null {
  const event = str(m.payload.eventName, "our next event");
  const eventUrl = `${siteUrl.replace(/\/$/, "")}/events/${encodeURIComponent(str(m.payload.eventSlug))}`;
  switch (m.kind) {
    case "registration_reminder":
      return wrap(`Almost game time — complete your NOD registration`, [
        `Hi there! ${event} starts ${when(m.payload.startsAt)} and we still miss a few details for your ticket.`,
        "It takes a minute: check your name and, if asked, a phone number and any dietary needs. That helps us build fair teams and plan the day.",
      ], m.ticketLink ? { label: "Complete my ticket", url: m.ticketLink } : { label: "Event details", url: eventUrl });
    case "event_cancelled":
      return wrap(`Update about a Nerds of Darts event`, [
        `We're sorry: ${event} has been cancelled.`, str(m.payload.message),
        "We'll contact you about your payment. You don't need to do anything right now.",
      ], { label: "Event page", url: eventUrl });
    case "event_update":
      return wrap(`News for your Nerds of Darts event`, [`An update about ${event} (${when(m.payload.startsAt)}):`, str(m.payload.message)], { label: "See the programme", url: eventUrl });
    case "waitlist_update":
      return wrap(`Waitlist news from Nerds of Darts`, [`Good news about ${event}: places may be available.`, str(m.payload.message)], { label: "Check tickets", url: eventUrl });
    default:
      return null;
  }
}
