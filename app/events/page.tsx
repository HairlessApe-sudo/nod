import type { Metadata } from "next";
import { EventList } from "@/components/EventList";
import { PageHeader } from "@/components/PageHeader";
import { loadPublicEvents } from "@/lib/public-events";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Events | Nerds of Darts", description: "Upcoming and past NOD foam-dart events." };

export default async function EventsPage() {
  const events = await loadPublicEvents();
  return <main className="visitor-container py-12 sm:py-16">
    <PageHeader title="Events" description="Upcoming events in date order, followed by past events. Open an event for location information and tickets." />
    <EventList state={events} showPast />
  </main>;
}
