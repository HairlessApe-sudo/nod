import Image from "next/image";
import Link from "next/link";
import { EventList } from "@/components/EventList";
import { loadUpcomingEvents } from "@/lib/public-events";
import { SITE, VISITOR_ASSETS } from "@/lib/visitor-content";

export const dynamic = "force-dynamic";

export default async function Home() {
  const events = await loadUpcomingEvents();
  return <main className="visitor-container">
    <section className="grid items-center gap-10 py-12 sm:py-16 lg:grid-cols-2 lg:gap-16">
      <div className="min-w-0">
        <p className="text-sm font-medium uppercase tracking-widest text-zinc-400">Foam-dart events &amp; community</p>
        <h1 className="mt-5 max-w-xl break-words text-4xl font-semibold tracking-tight sm:text-6xl">{SITE.name}</h1>
        <p className="mt-6 max-w-xl text-lg leading-8 text-zinc-300">{SITE.introduction}</p>
        <div className="mt-8 flex flex-wrap gap-3">
          <Link href="/events" prefetch={false} className="visitor-button">View events</Link>
          <Link href="/about" prefetch={false} className="visitor-button visitor-button-secondary">Learn about NOD</Link>
        </div>
      </div>
      <figure className="min-w-0">
        <Image src={VISITOR_ASSETS.hero} width={1600} height={1000} alt="Homepage banner placeholder" unoptimized className="aspect-[8/5] h-auto w-full rounded-xl border border-zinc-800 bg-zinc-900 object-cover" />
        <figcaption className="mt-3 text-sm text-zinc-400">Temporary banner — final branding and artwork by Carlo.</figcaption>
      </figure>
    </section>
    <section aria-labelledby="upcoming-events" className="border-t border-zinc-800 py-12 sm:py-16">
      <div className="mb-8 flex flex-wrap items-end justify-between gap-4">
        <div><h2 id="upcoming-events" className="text-3xl font-semibold tracking-tight">Upcoming events</h2><p className="mt-3 text-zinc-300">Explore published events, dates and ticket categories.</p></div>
        <Link href="/events" prefetch={false} className="visitor-button visitor-button-secondary">View all events</Link>
      </div>
      <EventList state={events} limit={3} headingLevel={3} />
    </section>
    <section aria-labelledby="about-nod" className="grid gap-6 border-t border-zinc-800 py-12 sm:py-16 md:grid-cols-[1fr_2fr] md:gap-12">
      <h2 id="about-nod" className="text-3xl font-semibold tracking-tight">About NOD</h2>
      <div><p className="max-w-2xl text-lg leading-8 text-zinc-300">{SITE.about}</p><Link href="/about" prefetch={false} className="visitor-button visitor-button-secondary mt-6">Learn about NOD</Link></div>
    </section>
    <section className="mb-12 rounded-xl border border-zinc-800 bg-zinc-900/40 p-6 sm:mb-16 sm:p-10">
      <h2 className="text-3xl font-semibold tracking-tight">Find your next event</h2>
      <p className="mt-4 max-w-2xl leading-7 text-zinc-300">Start with the event information, then choose your ticket category. Already have an account? Your tickets and event history are available there.</p>
      <div className="mt-6 flex flex-wrap gap-3"><Link href="/events" prefetch={false} className="visitor-button">Browse events</Link><Link href="/account" prefetch={false} className="visitor-button visitor-button-secondary">My account</Link></div>
    </section>
  </main>;
}
