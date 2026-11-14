import { EventCard } from "@/components/EventCard";
import { EmptyState, ErrorState, LoadingState } from "@/components/VisitorState";
import type { EventListState } from "@/lib/public-events";

export function EventList({ state, limit, headingLevel = 2 }: { state: EventListState; limit?: number; headingLevel?: 2 | 3 }) {
  if (state.status === "loading") return <LoadingState />;
  if (state.status === "error") return <ErrorState title="Events unavailable" headingLevel={headingLevel}>Published events could not be loaded. Please try again later.</ErrorState>;
  if (!state.events.length) return <EmptyState title="No upcoming events" headingLevel={headingLevel}>No upcoming events are currently published. Check back later.</EmptyState>;
  return <ul className="grid min-w-0 gap-6 sm:grid-cols-2 lg:grid-cols-3">
    {state.events.slice(0, limit).map(event => <li key={event.id} className="min-w-0"><EventCard event={event} headingLevel={headingLevel} /></li>)}
  </ul>;
}
