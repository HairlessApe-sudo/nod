import type { MetadataRoute } from "next";
import { siteUrl } from "@/lib/public-operations";

// Private, transactional and participant pages are never indexed.
const PRIVATE_PATHS = ["/ticket", "/display", "/admin", "/api", "/checkout", "/claim-ticket", "/account", "/login", "/signup", "/forgot-password", "/reset-password"];

export default function robots(): MetadataRoute.Robots {
  const base = siteUrl();
  return { rules: [{ userAgent: "*", allow: "/", disallow: PRIVATE_PATHS }], ...(base ? { sitemap: new URL("/sitemap.xml", base).toString() } : {}) };
}
