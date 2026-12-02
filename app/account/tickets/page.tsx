import type { Metadata } from "next";
import { PageHeader } from "@/components/PageHeader";
import TicketPortal from "@/components/TicketPortal";

export const metadata: Metadata = { title: "My tickets", robots: { index: false, follow: false } };

export default function MyTicketsPage() {
  return <main className="mx-auto max-w-4xl space-y-8 px-4 py-10 text-zinc-100 sm:px-6">
    <PageHeader title="Your NOD tickets" description="Your check-in code, team, programme and participant details." />
    <TicketPortal />
  </main>;
}
