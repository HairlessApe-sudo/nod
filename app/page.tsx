import Image from "next/image";
import Link from "next/link";
import { EventList } from "@/components/EventList";
import { loadUpcomingEvents } from "@/lib/public-events";
import { SITE, VISITOR_ASSETS } from "@/lib/visitor-content";
import { nodAsset } from "@/lib/nod-assets";

export const dynamic = "force-dynamic";

// Content below restates what NOD already publishes on nerdsofdarts.nl; no invented claims.
const GAME_MODES = ["Humans vs Zombies", "Capture the Flag", "Payload", "Kill Confirmed", "King of the Castle", "Gold Rush", "Scavenger Fever", "Hunter"];
const FAQ = [
  { q: "Who can join?", a: "Everyone aged 15 and up — beginners, veterans, families and solo players." },
  { q: "Which blasters are allowed?", a: "Flywheel and electric or spring blasters, stock or custom (Nerf, Rival, X-Shot, Worker, 3D-printed and more). HPA blasters are not allowed. Every blaster gets a safety check before play, unless you rent a club blaster." },
  { q: "What kind of games do you play?", a: "Fast mixed formats: competitive rounds and story-driven scenarios, from Capture the Flag to zombie survival. Some days are themed or cosplay-friendly." },
  { q: "Do I need an account to buy a ticket?", a: "No. You can buy tickets for yourself and friends without an account. Every player gets their own ticket and check-in code." },
];

export default async function Home() {
  const events = await loadUpcomingEvents();
  const banner = nodAsset("banner"), photo = nodAsset("event-photo");
  return <main className="visitor-container">
    <section className="grid items-center gap-10 py-12 sm:py-16 lg:grid-cols-2 lg:gap-16">
      <div className="min-w-0">
        <p className="text-sm font-medium uppercase tracking-widest text-zinc-400">Foam-dart games · community · since 2023</p>
        <h1 className="mt-5 max-w-xl break-words text-4xl font-semibold tracking-tight sm:text-6xl">{SITE.name}</h1>
        <p className="mt-6 max-w-xl text-lg leading-8 text-zinc-300">{SITE.introduction}</p>
        <div className="mt-8 flex flex-wrap gap-3">
          <Link href="/events" prefetch={false} className="visitor-button">Find a game day</Link>
          <Link href="/account/tickets" prefetch={false} className="visitor-button visitor-button-secondary">My tickets</Link>
        </div>
      </div>
      <figure className="min-w-0">
        {banner ? <Image src={banner.src} width={banner.width} height={banner.height} alt={banner.alt} priority sizes="(min-width: 1024px) 50vw, 100vw" className="h-auto w-full rounded-xl border border-zinc-800 object-cover" />
          : <Image src={VISITOR_ASSETS.hero} width={1600} height={1000} alt="Homepage banner placeholder" unoptimized className="aspect-[8/5] h-auto w-full rounded-xl border border-zinc-800 bg-zinc-900 object-cover" />}
      </figure>
    </section>
    <section aria-labelledby="upcoming-events" className="border-t border-zinc-800 py-12 sm:py-16">
      <div className="mb-8 flex flex-wrap items-end justify-between gap-4">
        <div><h2 id="upcoming-events" className="text-3xl font-semibold tracking-tight">Upcoming game days</h2><p className="mt-3 text-zinc-300">Dates, venues and tickets.</p></div>
        <Link href="/events" prefetch={false} className="visitor-button visitor-button-secondary">All events</Link>
      </div>
      <EventList state={events} limit={3} headingLevel={3} />
    </section>
    <section aria-labelledby="about-nod" className="grid gap-8 border-t border-zinc-800 py-12 sm:py-16 md:grid-cols-2 md:gap-12">
      <div><h2 id="about-nod" className="text-3xl font-semibold tracking-tight">What is Nerds of Darts?</h2>
        <p className="mt-5 text-lg leading-8 text-zinc-300">{SITE.about}</p>
        <Link href="/about" prefetch={false} className="visitor-button visitor-button-secondary mt-6">More about NOD</Link></div>
      {photo && <figure><Image src={photo.src} width={photo.width} height={photo.height} alt={photo.alt} sizes="(min-width: 768px) 50vw, 100vw" className="h-auto w-full rounded-xl border border-zinc-800 object-cover" /></figure>}
    </section>
    <section aria-labelledby="expect" className="border-t border-zinc-800 py-12 sm:py-16">
      <h2 id="expect" className="text-3xl font-semibold tracking-tight">What to expect</h2>
      <ul className="mt-6 grid gap-4 sm:grid-cols-3">
        <li className="rounded-xl border border-zinc-800 p-5"><h3 className="font-semibold">Organised games</h3><p className="mt-2 text-zinc-300">A full programme run by our game masters, with teams in clear colours.</p></li>
        <li className="rounded-xl border border-zinc-800 p-5"><h3 className="font-semibold">Safety first</h3><p className="mt-2 text-zinc-300">Blaster checks, eye protection and a short briefing before anyone plays.</p></li>
        <li className="rounded-xl border border-zinc-800 p-5"><h3 className="font-semibold">A day out together</h3><p className="mt-2 text-zinc-300">Welcoming, respectful and fun — whether you come with friends or on your own.</p></li>
      </ul>
      <p className="mt-6 text-zinc-300">Game modes include {GAME_MODES.join(", ")} and more.</p>
    </section>
    <section aria-labelledby="faq" className="border-t border-zinc-800 py-12 sm:py-16">
      <h2 id="faq" className="text-3xl font-semibold tracking-tight">Frequently asked questions</h2>
      <div className="mt-6 divide-y divide-zinc-800">{FAQ.map(f => <details key={f.q} className="py-4"><summary className="cursor-pointer text-lg font-semibold">{f.q}</summary><p className="mt-3 max-w-3xl leading-7 text-zinc-300">{f.a}</p></details>)}</div>
    </section>
    <section className="mb-12 rounded-xl border border-zinc-800 bg-zinc-900/40 p-6 sm:mb-16 sm:p-10">
      <h2 className="text-3xl font-semibold tracking-tight">Questions or want to join in?</h2>
      <p className="mt-4 max-w-2xl leading-7 text-zinc-300">Find the next game day below, or visit our current website for more about game modes and safety rules.</p>
      <div className="mt-6 flex flex-wrap gap-3"><Link href="/events" prefetch={false} className="visitor-button">Browse events</Link><a href="https://www.nerdsofdarts.nl" rel="noopener" className="visitor-button visitor-button-secondary">nerdsofdarts.nl</a></div>
    </section>
  </main>;
}
