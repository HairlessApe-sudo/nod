import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { EventImage } from "@/components/EventImage";
import { PageHeader } from "@/components/PageHeader";
import { EmptyState, ErrorState } from "@/components/VisitorState";
import TicketSelector from "@/components/TicketSelector";
import { loadEventDetail } from "@/lib/public-events";
import { eventDateTime } from "@/lib/visitor-content";
import WaitlistForm from "@/components/WaitlistForm";
import { EventStatusBadge } from "@/components/EventStatusBadge";
import { onlinePaymentsAvailable } from "@/lib/payment-config";
import { developmentPaymentsEnabled } from "@/lib/checkout-security";
import { loadAvailability, loadPublishedSchedule, siteUrl } from "@/lib/public-operations";
import { formatDay, formatTime } from "@/lib/time";

export const dynamic = "force-dynamic";
export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const result = await loadEventDetail((await params).slug);
  if (result.status !== "success") return { title: "Event | Nerds of Darts" };
  const { event } = result;
  const base = siteUrl();
  const description = event.short_description ?? undefined;
  return { title: `${event.name} | Nerds of Darts`, description,
    ...(base ? { alternates: { canonical: new URL(`/events/${encodeURIComponent(event.slug)}`, base).toString() } } : {}),
    openGraph: { title: event.name, description, type: "website", ...(event.featured_image_url ? { images: [event.featured_image_url] } : {}) } };
}

type PageProps = { params: Promise<{ slug: string }> };
export default async function EventPage({ params }: PageProps) {
  const { slug } = await params;
  const result = await loadEventDetail(slug);
  if (result.status === "not_found") notFound();
  if (result.status === "error") return <main className="visitor-container py-12 sm:py-16">
    <PageHeader title="Event unavailable" /><ErrorState title="Event details could not be loaded">Please try again later. No ticket selection has been submitted.</ErrorState>
    <Link href="/events" prefetch={false} className="visitor-button visitor-button-secondary mt-6">Back to events</Link>
  </main>;
  const { event, tickets } = result;
  const [availability, schedule] = await Promise.all([loadAvailability(event.id), loadPublishedSchedule(event.id)]);
  const salesClosed = event.status === "sold_out" || availability?.soldOut === true;
  const salesOpen = onlinePaymentsAvailable() || developmentPaymentsEnabled();
  // Structured data only from fields actually known; no invented prices or performers.
  const jsonLd = { "@context": "https://schema.org", "@type": "Event", name: event.name, startDate: event.starts_at, ...(event.ends_at ? { endDate: event.ends_at } : {}),
    eventStatus: event.status === "cancelled" ? "https://schema.org/EventCancelled" : "https://schema.org/EventScheduled", eventAttendanceMode: "https://schema.org/OfflineEventAttendanceMode",
    ...(event.short_description ? { description: event.short_description } : {}), ...(event.featured_image_url ? { image: [event.featured_image_url] } : {}),
    ...(event.location_name ? { location: { "@type": "Place", name: event.location_name, ...(event.location_address ? { address: event.location_address } : {}) } } : {}),
    organizer: { "@type": "Organization", name: "Nerds of Darts" } };
  return <main className="visitor-container py-10 sm:py-16">
    <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd).replace(/</g, "\\u003c") }} />
    <Link href="/events" prefetch={false} className="mb-8 inline-flex min-h-11 items-center text-zinc-300 underline underline-offset-4">Back to events</Link>
    <PageHeader title={event.name} description={event.short_description ?? undefined}>
      <EventStatusBadge status={event.status} />
      {event.status === "cancelled" || event.status === "completed" ? null : salesClosed ? <p role="status" className="inline-flex min-h-11 items-center rounded-lg border border-amber-400 px-4 font-semibold">Sold out — waitlist open</p>
        : salesOpen ? <a href="#tickets" className="visitor-button">Choose tickets</a> : <a href="#tickets" className="visitor-button visitor-button-secondary">Ticket information</a>}
    </PageHeader>
    <div className="mb-12 grid min-w-0 items-start gap-8 lg:grid-cols-[3fr_2fr]">
      <EventImage src={event.featured_image_url} alt={`Event image for ${event.name}`} className="aspect-[3/2] rounded-xl border border-zinc-800" />
      <dl className="grid min-w-0 gap-6 rounded-xl border border-zinc-800 p-6 sm:p-8">
        <div><dt className="text-sm text-zinc-400">Starts — Amsterdam time</dt><dd className="mt-2 break-words text-lg"><time dateTime={event.starts_at}>{eventDateTime(event.starts_at)}</time></dd></div>
        {event.ends_at && <div><dt className="text-sm text-zinc-400">Ends — Amsterdam time</dt><dd className="mt-2 break-words text-lg"><time dateTime={event.ends_at}>{eventDateTime(event.ends_at)}</time></dd></div>}
        <div><dt className="text-sm text-zinc-400">Location</dt><dd className="mt-2 break-words text-lg">{event.location_name || "Location not provided"}{event.location_address && <span className="mt-2 block text-base text-zinc-300">{event.location_address}</span>}</dd></div>
        {event.catering_included && <div><dt className="text-sm text-zinc-400">Event information</dt><dd className="mt-2">Catering included</dd></div>}
      </dl>
    </div>
    {event.description && <section aria-labelledby="event-description" className="mb-12 min-w-0">
      <h2 id="event-description" className="text-2xl font-semibold">About this event</h2>
      <p className="mt-5 max-w-4xl whitespace-pre-wrap break-words leading-8 text-zinc-300">{event.description}</p>
    </section>}
    {schedule && schedule.length > 0 && <section aria-labelledby="event-schedule" className="mb-12 min-w-0">
      <h2 id="event-schedule" className="text-2xl font-semibold">Programme</h2>
      <ol className="mt-5 divide-y divide-zinc-800">{schedule.map(item => <li key={item.id} className="grid gap-1 py-3 sm:grid-cols-[12rem_1fr]">
        <span className="text-zinc-300"><span className="capitalize">{formatDay(item.startsAt)}</span> {formatTime(item.startsAt)}{item.endsAt ? `–${formatTime(item.endsAt)}` : ""}</span>
        <span><strong>{item.title}</strong>{item.location ? ` · ${item.location}` : ""}{item.forSelectedTeams ? " · selected teams" : ""}{item.description && <span className="block text-zinc-300">{item.description}</span>}</span></li>)}</ol>
    </section>}
    <section id="tickets" aria-labelledby="ticket-heading" className="mb-8 scroll-mt-6 border-t border-zinc-800 pt-10">
      <h2 id="ticket-heading" className="mb-3 text-3xl font-semibold tracking-tight">Tickets</h2>
      {salesOpen && !salesClosed && event.status === "published" && <p className="mb-6 leading-7 text-zinc-300">Choose a ticket category and quantity, then add the players. No account needed.</p>}
      {event.status === "cancelled" ? <EmptyState title="This event is cancelled" headingLevel={3}>No tickets are sold for this event. Ticket holders are contacted by the organisers.</EmptyState>
        : event.status === "completed" ? <EmptyState title="This event has finished" headingLevel={3}>Thanks to everyone who played! Check the events page for the next game day.</EmptyState>
        : !salesClosed && !salesOpen ? <EmptyState title="Online ticket sales open soon" headingLevel={3}>Tickets for this event are not on sale online yet. Keep an eye on this page.</EmptyState>
        : tickets.status === "error" ? <ErrorState title="Tickets unavailable" headingLevel={3}>Ticket categories could not be loaded. Please try again later.</ErrorState>
        : salesClosed ? <><EmptyState title="Sold out" headingLevel={3}>All places for this event are taken. Join the waitlist and we will contact you if places become available.</EmptyState><div className="mt-6"><WaitlistForm eventId={event.id} /></div></>
        : tickets.ticketTypes.length ? <TicketSelector eventId={event.id} ticketTypes={availability ? tickets.ticketTypes.filter(t => !availability.ticketTypes.some(a => a.id === t.id && a.soldOut)) : tickets.ticketTypes} />
        : <EmptyState title="Tickets currently unavailable" headingLevel={3}>No ticket categories are currently offered for selection. Check back later.</EmptyState>}
    </section>
  </main>;
}
