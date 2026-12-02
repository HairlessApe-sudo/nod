import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { loadEventDetail } from "@/lib/public-events";
import { loadPublishedSchedule, type PublicScheduleItem } from "@/lib/public-operations";
import { formatDay, formatTime } from "@/lib/time";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Event display | Nerds of Darts", robots: { index: false, follow: false } };

async function splitSchedule(eventId: string) {
  const schedule = (await loadPublishedSchedule(eventId)) ?? [];
  const now = Date.now();
  const end = (s: PublicScheduleItem) => Date.parse(s.endsAt ?? s.startsAt) || 0;
  return { now, current: schedule.filter(s => Date.parse(s.startsAt) <= now && end(s) > now), next: schedule.filter(s => Date.parse(s.startsAt) > now).slice(0, 3) };
}

// Read-only big-screen view for the venue. Shows only PUBLISHED schedule data of a PUBLISHED event
// (RLS-enforced); no participant, contact, dietary or administration data. Reloads every minute.
export default async function DisplayPage({ params }: { params: Promise<{ slug: string }> }) {
  const result = await loadEventDetail((await params).slug);
  if (result.status === "not_found") notFound();
  if (result.status === "error") return <main className="grid min-h-screen place-items-center bg-black p-10 text-4xl text-white"><meta httpEquiv="refresh" content="60" />Schedule temporarily unavailable</main>;
  const { current, next, now } = await splitSchedule(result.event.id);
  const Item = ({ s, big }: { s: PublicScheduleItem; big?: boolean }) => <div className={big ? "space-y-2" : "space-y-1"}>
    <p className={big ? "text-6xl font-bold" : "text-3xl font-semibold"}>{s.title}</p>
    <p className={big ? "text-3xl text-zinc-300" : "text-2xl text-zinc-300"}>{formatTime(s.startsAt)}{s.endsAt ? `–${formatTime(s.endsAt)}` : ""}{s.location ? ` · ${s.location}` : ""}{s.forSelectedTeams ? " · selected teams" : " · everyone"}</p>
  </div>;
  return <main className="min-h-screen space-y-12 bg-black p-10 text-white">
    <meta httpEquiv="refresh" content="60" />
    <header className="flex flex-wrap items-baseline justify-between gap-6"><h1 className="text-5xl font-bold">{result.event.name}</h1>
      <p className="text-4xl tabular-nums" aria-label="Last updated">{formatTime(new Date(now).toISOString())}</p></header>
    <section aria-label="Now"><h2 className="mb-4 text-2xl uppercase tracking-widest text-zinc-400">Now</h2>
      {current.length ? <div className="space-y-8">{current.map(s => <Item key={s.id} s={s} big />)}</div> : <p className="text-4xl text-zinc-300">No activity in progress</p>}</section>
    <section aria-label="Next"><h2 className="mb-4 text-2xl uppercase tracking-widest text-zinc-400">Next</h2>
      {next.length ? <div className="space-y-6">{next.map(s => <div key={s.id}><p className="text-xl capitalize text-zinc-400">{formatDay(s.startsAt)}</p><Item s={s} /></div>)}</div> : <p className="text-3xl text-zinc-300">Nothing else scheduled</p>}</section>
  </main>;
}
