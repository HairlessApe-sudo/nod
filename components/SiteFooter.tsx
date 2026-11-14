import Link from "next/link";
import { SITE, VISITOR_NAVIGATION } from "@/lib/visitor-content";

export default function SiteFooter() {
  return <footer className="border-t border-zinc-800 bg-zinc-950 text-zinc-400">
    <div className="mx-auto flex max-w-6xl flex-col gap-4 px-4 py-8 sm:flex-row sm:items-center sm:justify-between sm:px-6">
      <div><p className="font-medium text-zinc-200">{SITE.name}</p><p className="mt-1 text-sm">Temporary branding — final identity to follow.</p></div>
      <nav aria-label="Footer navigation" className="flex flex-wrap gap-1">
        {VISITOR_NAVIGATION.map(item => <Link key={item.href} href={item.href} prefetch={false} className="inline-flex min-h-11 items-center rounded px-3 py-2 text-sm hover:bg-zinc-800 hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-zinc-300">{item.label}</Link>)}
      </nav>
    </div>
  </footer>;
}
