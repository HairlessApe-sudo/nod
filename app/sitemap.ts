import type { MetadataRoute } from "next";
import { loadPublicEvents } from "@/lib/public-events";
import { siteUrl } from "@/lib/public-operations";

export const dynamic = "force-dynamic";

// Public pages only. Without NEXT_PUBLIC_SITE_URL no absolute URLs can be produced, so the sitemap is empty.
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const base = siteUrl();
  if (!base) return [];
  const pages: MetadataRoute.Sitemap = ["/", "/events", "/about"].map(path => ({ url: new URL(path, base).toString() }));
  const events = await loadPublicEvents();
  if (events.status === "success") for (const e of [...events.events, ...events.past]) pages.push({ url: new URL(`/events/${encodeURIComponent(e.slug)}`, base).toString() });
  return pages;
}
