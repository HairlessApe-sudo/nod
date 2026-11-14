import type { Metadata } from "next";
import { EventList } from "@/components/EventList";
import { PageHeader } from "@/components/PageHeader";
import { loadUpcomingEvents } from "@/lib/public-events";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Events | Nerds of Darts", description: "Explore upcoming published NOD foam-dart events." };

export default async function EventsPage() {
  const events = await loadUpcomingEvents();
  return <main className="visitor-container py-12 sm:py-16">
    <PageHeader title="Events" description="Upcoming published events, in date order. Open an event for location information and ticket categories." />
    <EventList state={events} />
  </main>;
}
