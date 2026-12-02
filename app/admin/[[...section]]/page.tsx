import { cookies } from "next/headers";
import { notFound } from "next/navigation";
import { adminCookieName, verifyAdminToken } from "@/lib/admin-auth";
import { isUuid } from "@/lib/checkout-selection";
import AdminAccess from "@/components/admin/AdminAccess";
import AdminWorkspace from "@/components/admin/AdminWorkspace";
export const dynamic = "force-dynamic";
export default async function AdminPage({ params }: { params: Promise<{ section?: string[] }> }) {
  const { section = [] } = await params;
  const valid = section.length === 0 || (section.length === 1 && ["events", "locations"].includes(section[0]))
    || (section[0] === "events" && section.length === 2 && (section[1] === "new" || isUuid(section[1])))
    || (section[0] === "events" && isUuid(section[1]) && section.length === 3 && section[2] === "registrations");
  if (!valid) notFound();
  const store = await cookies();
  const access = await verifyAdminToken(store.get(adminCookieName())?.value);
  if (!access.ok) return <AdminAccess state={access.state} />;
  // Auth credentials and actor identity never become client props. Every API
  // request independently repeats Auth + role authorization, including reads.
  return <AdminWorkspace section={section} />;
}
