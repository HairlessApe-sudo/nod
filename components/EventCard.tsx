import Link from "next/link";
import { EventImage } from "@/components/EventImage";
import type { PublicEvent } from "@/lib/public-events";
import { eventDateTime, eventHref } from "@/lib/visitor-content";
import { EventStatusBadge } from "@/components/EventStatusBadge";

export function EventCard({ event, headingLevel = 2 }: { event: PublicEvent; headingLevel?: 2 | 3 }) {
  const Heading = headingLevel === 3 ? "h3" : "h2";
  return <article className="flex h-full min-w-0 flex-col overflow-hidden rounded-xl border border-zinc-800 bg-zinc-900/30">
    <EventImage src={event.featured_image_url} alt={`Event image for ${event.name}`} />
    <div className="flex min-w-0 flex-1 flex-col gap-4 p-5 sm:p-6">
      <EventStatusBadge status={event.status} />
      <p className="text-sm leading-6 text-zinc-300"><time dateTime={event.starts_at}>{eventDateTime(event.starts_at)}</time><span className="block text-zinc-400">Amsterdam time</span></p>
      <Heading className="break-words text-2xl font-semibold tracking-tight"><Link href={eventHref(event.slug)} prefetch={false} className="rounded-sm underline-offset-4 hover:underline">{event.name}</Link></Heading>
      <p className="break-words text-sm text-zinc-300">{event.location_name || "Location not provided"}</p>
      {event.short_description && <p className="break-words leading-7 text-zinc-400">{event.short_description}</p>}
      <Link href={eventHref(event.slug)} prefetch={false} aria-label={`View details for ${event.name}`} className="visitor-button visitor-button-secondary mt-auto self-start">View event</Link>
    </div>
  </article>;
}
