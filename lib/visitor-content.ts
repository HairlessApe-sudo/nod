// Temporary public copy/assets, deliberately neutral. Carlo owns final branding.
export const SITE = {
  name: "Nerds of Darts",
  introduction: "Where precision meets passion — and the bullseye is just the beginning. Fast, friendly foam-dart games for beginners and veterans alike.",
  about: "Nerds of Darts is a Dutch foam-dart community founded in 2023 by people who simply love playing. We organise game days with clubs from the Netherlands and abroad: action, respect and safety first, with as few rules as possible.",
};
export const VISITOR_NAVIGATION = [
  { href: "/", label: "Home" }, { href: "/events", label: "Events" }, { href: "/about", label: "About NOD" },
] as const;
export const VISITOR_ASSETS = {
  logo: null as { src: string; width: number; height: number; alt: string } | null,
  hero: "/illustrations/hero-placeholder.svg",
  eventPlaceholder: "/events/event-placeholder.svg",
};

export function publicImageSource(value: unknown): string | null {
  if (typeof value !== "string" || !value || /[\s\\\u0000-\u001f\u007f]/.test(value)) return null;
  if (value.startsWith("/")) {
    return /^\/(events|branding|illustrations|images\/nod)\/[A-Za-z0-9][A-Za-z0-9/_.-]*\.(svg|png|jpe?g|webp|avif)$/i.test(value)
      && value.split("/").slice(1).every(part => part !== "." && part !== ".." && part !== "") ? value : null;
  }
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password && !url.search && !url.hash
      && /\.(svg|png|jpe?g|webp|avif)$/i.test(url.pathname) ? value : null;
  } catch { return null; }
}
export const eventHref = (slug: string) => `/events/${encodeURIComponent(slug)}`;
export const eventDateTime = (value: string) => new Intl.DateTimeFormat("en-GB", {
  dateStyle: "long", timeStyle: "short", timeZone: "Europe/Amsterdam",
}).format(new Date(value));
