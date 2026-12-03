import type { Metadata } from "next";
import { PageHeader } from "@/components/PageHeader";
import GuestTicket from "@/components/GuestTicket";

export const metadata: Metadata = { title: "My ticket | Nerds of Darts", robots: { index: false, follow: false }, referrer: "no-referrer" };

export default function GuestTicketPage() {
  return <main className="mx-auto max-w-3xl space-y-8 px-4 py-10 text-zinc-100 sm:px-6">
    <PageHeader title="Your NOD ticket" description="Check-in code, team and your participant details — no account needed." />
    <GuestTicket />
  </main>;
}
