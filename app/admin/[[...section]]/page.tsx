import { cookies } from "next/headers";
import { notFound } from "next/navigation";
import { adminCookieName, verifyAdminToken } from "@/lib/admin-auth";
import { isUuid } from "@/lib/checkout-selection";
import AdminAccess from "@/components/admin/AdminAccess";
import AdminWorkspace from "@/components/admin/AdminWorkspace";
import OpsWorkspace from "@/components/admin/OpsWorkspace";
import { OPS_TABS, type OpsTab } from "@/lib/ops-contract";
import { verifyStaffToken } from "@/lib/ops-auth";
export const dynamic = "force-dynamic";
export default async function AdminPage({ params }: { params: Promise<{ section?: string[] }> }) {
  const { section = [] } = await params;
  // Event operations (check-in, participants, teams, schedule, orders) are open to any staff
  // capability; each API call re-checks the specific capability on the server.
  const opsEvent = section[0] === "events" && isUuid(section[1]) && section.length === 4 && section[2] === "ops" && (OPS_TABS as readonly string[]).includes(section[3]);
  const opsOrders = section[0] === "orders" && (section.length === 1 || (section.length === 2 && isUuid(section[1])));
  const home = section.length === 0;
  if (opsEvent || opsOrders || home) {
    const store = await cookies();
    const staff = await verifyStaffToken(store.get(adminCookieName())?.value);
    if (!staff.ok) return <AdminAccess state={staff.state} />;
    return home ? <OpsWorkspace home /> : opsEvent ? <OpsWorkspace eventId={section[1]} tab={section[3] as OpsTab} /> : <OpsWorkspace orderId={section[1]} />;
  }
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
