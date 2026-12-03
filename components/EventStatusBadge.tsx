import type { PublicEventStatus } from "@/lib/public-events";

const LABELS: Record<PublicEventStatus, { text: string; tone: string } | null> = {
  published: null,
  sold_out: { text: "Sold out", tone: "border-amber-400 text-amber-200" },
  cancelled: { text: "Cancelled", tone: "border-red-400 text-red-200" },
  completed: { text: "Event finished", tone: "border-zinc-400 text-zinc-200" },
};
// Text label (not colour alone) so the state is clear to everyone.
export function EventStatusBadge({ status }: { status: PublicEventStatus }) {
  const l = LABELS[status];
  return l ? <span className={`inline-flex min-h-8 items-center rounded-full border px-3 text-sm font-semibold ${l.tone}`}>{l.text}</span> : null;
}
