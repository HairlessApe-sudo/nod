import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader } from "@/components/PageHeader";
import { SITE } from "@/lib/visitor-content";

export const metadata: Metadata = { title: "About NOD | Nerds of Darts", description: "Meet the Nerds of Darts foam-dart event community." };

export default function AboutPage() {
  return <main className="visitor-container py-12 sm:py-16">
    <PageHeader title="About NOD" description={SITE.introduction} />
    <div className="max-w-3xl space-y-10">
      <section><h2 className="text-2xl font-semibold">A foam-dart event community</h2><p className="mt-4 text-lg leading-8 text-zinc-300">{SITE.about}</p></section>
      <section><h2 className="text-2xl font-semibold">Find your way to an event</h2><p className="mt-4 leading-8 text-zinc-300">Check each event page for the published date, location and ticket categories before choosing tickets. Details can vary by event.</p><Link href="/events" prefetch={false} className="visitor-button mt-6">View events</Link></section>
      <section className="rounded-xl border border-zinc-800 p-6 sm:p-8"><h2 className="text-2xl font-semibold">Your NOD account</h2><p className="mt-4 leading-8 text-zinc-300">Create an account or sign in to access your tickets and event history. You can browse published events without signing in.</p><div className="mt-6 flex flex-wrap gap-3"><Link href="/signup" prefetch={false} className="visitor-button">Create account</Link><Link href="/login" prefetch={false} className="visitor-button visitor-button-secondary">Log in</Link></div></section>
    </div>
  </main>;
}
