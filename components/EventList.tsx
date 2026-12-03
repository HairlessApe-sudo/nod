import { EventCard } from "@/components/EventCard";
import { EmptyState, ErrorState, LoadingState } from "@/components/VisitorState";
import type { EventListState, PublicEvent } from "@/lib/public-events";

function Grid({ events, headingLevel }: { events: PublicEvent[]; headingLevel: 2 | 3 }) {
  return <ul className="grid min-w-0 gap-6 sm:grid-cols-2 lg:grid-cols-3">
    {events.map(event => <li key={event.id} className="min-w-0"><EventCard event={event} headingLevel={headingLevel} /></li>)}
  </ul>;
}

// showPast: also list completed events (labelled "Event finished") under a "Past events" heading.
export function EventList({ state, limit, headingLevel = 2, showPast = false }: { state: EventListState; limit?: number; headingLevel?: 2 | 3; showPast?: boolean }) {
  if (state.status === "loading") return <LoadingState />;
  if (state.status === "error") return <ErrorState title="Events unavailable" headingLevel={headingLevel}>Published events could not be loaded. Please try again later.</ErrorState>;
  const past = showPast ? state.past ?? [] : [];
  const upcoming = state.events.length
    ? <Grid events={state.events.slice(0, limit)} headingLevel={headingLevel} />
    : <EmptyState title="No upcoming events" headingLevel={headingLevel}>No upcoming events are currently published. Check back later.</EmptyState>;
  if (!past.length) return upcoming;
  const PastHeading = headingLevel === 2 ? "h2" : "h3";
  return <div className="grid min-w-0 gap-12">
    {upcoming}
    <section aria-labelledby="past-events" className="min-w-0 border-t border-zinc-800 pt-10">
      <PastHeading id="past-events" className="mb-6 text-2xl font-semibold tracking-tight">Past events</PastHeading>
      <Grid events={past} headingLevel={3} />
    </section>
  </div>;
}
