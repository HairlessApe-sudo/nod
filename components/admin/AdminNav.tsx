import Link from "next/link";
import { OPS_TABS, type OpsTab } from "@/lib/ops-contract";

// One navigation for all organiser pages (Carlo, Dennis, Koen and Ray share the same rights).
const button = "visitor-button visitor-button-secondary";
const current = "visitor-button";
export type AdminArea = "overview" | "events" | "new-event" | "venues" | "orders" | null;
const AREAS: [Exclude<AdminArea, null>, string, string][] = [
  ["overview", "/admin", "Overview"], ["events", "/admin/events", "Events"], ["new-event", "/admin/events/new", "New event"],
  ["venues", "/admin/locations", "Venues"], ["orders", "/admin/orders", "Orders"],
];
export function AdminNav({ area }: { area: AdminArea }) {
  return <nav aria-label="Administration" className="flex flex-wrap gap-2">
    {AREAS.map(([key, href, label]) => <Link key={key} href={href} prefetch={false} className={key === area ? current : button} aria-current={key === area ? "page" : undefined}>{label}</Link>)}
    <Link href="/" prefetch={false} className={button}>Website</Link>
  </nav>;
}

// Event pages: "Details" (edit event, tickets) plus the operations tabs, in one row.
export const EVENT_TAB_LABELS: Record<OpsTab, string> = { overview: "Tickets & orders", participants: "Players", teams: "Teams", schedule: "Programme & games",
  checkin: "Check-in", waitlist: "Waitlist", finance: "Finance", audit: "History" };
export function EventTabs({ eventId, tab, visible }: { eventId: string; tab: OpsTab | "details"; visible?: (t: OpsTab) => boolean }) {
  return <nav aria-label="Event" className="flex flex-wrap gap-2 border-b border-zinc-700 pb-3">
    <Link href={`/admin/events/${eventId}`} prefetch={false} aria-current={tab === "details" ? "page" : undefined} className={tab === "details" ? current : button}>Details</Link>
    {OPS_TABS.filter(t => !visible || visible(t)).map(t => <Link key={t} href={`/admin/events/${eventId}/ops/${t}`} prefetch={false} aria-current={t === tab ? "page" : undefined} className={t === tab ? current : button}>{EVENT_TAB_LABELS[t]}</Link>)}
  </nav>;
}

export const STATUS_LABELS: Record<string, string> = { draft: "Draft", published: "Published", sold_out: "Sold out", completed: "Finished", cancelled: "Cancelled" };
export const statusLabel = (status: unknown) => STATUS_LABELS[String(status)] ?? String(status);
