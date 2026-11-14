import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { EventImage } from "@/components/EventImage";
import { PageHeader } from "@/components/PageHeader";
import { EmptyState, ErrorState } from "@/components/VisitorState";
import TicketSelector from "@/components/TicketSelector";
import { loadEventDetail } from "@/lib/public-events";
import { eventDateTime } from "@/lib/visitor-content";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Event | Nerds of Darts" };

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
  return <main className="visitor-container py-10 sm:py-16">
    <Link href="/events" prefetch={false} className="mb-8 inline-flex min-h-11 items-center text-zinc-300 underline underline-offset-4">Back to events</Link>
    <PageHeader title={event.name} description={event.short_description ?? undefined}>
      <a href="#tickets" className="visitor-button">Choose tickets</a>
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
    <section id="tickets" aria-labelledby="ticket-heading" className="mb-8 scroll-mt-6 border-t border-zinc-800 pt-10">
      <h2 id="ticket-heading" className="mb-3 text-3xl font-semibold tracking-tight">Tickets</h2>
      <p className="mb-6 leading-7 text-zinc-300">Choose a ticket category and quantity, then continue to player details. Online payments are not yet available on this replacement website.</p>
      {tickets.status === "error" ? <ErrorState title="Tickets unavailable" headingLevel={3}>Ticket categories could not be loaded. Please try again later.</ErrorState>
        : tickets.ticketTypes.length ? <TicketSelector eventId={event.id} ticketTypes={tickets.ticketTypes} />
        : <EmptyState title="Tickets currently unavailable" headingLevel={3}>No ticket categories are currently offered for selection. Check back later.</EmptyState>}
    </section>
  </main>;
}
