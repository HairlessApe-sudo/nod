import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { ADMIN_HEADERS, verifyAdminToken } from "@/lib/admin-auth";
import { parseEventInput, parseLocationInput, parseTicketInput, projectAdminEvent, projectAdminLocation, projectAdminTicketType, projectAdminRegistration } from "@/lib/admin-contract";
import { isUuid } from "@/lib/checkout-selection";
import { readCheckoutBody, sameOriginCheckoutRequest } from "@/lib/checkout-security";
export const runtime = "nodejs";
type Context = { params: Promise<{ path: string[] }> };
type Row = Record<string, unknown>;
const record = (v: unknown): v is Row => !!v && typeof v === "object" && !Array.isArray(v);
const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: ADMIN_HEADERS });
const invalid = () => json({ error: "Check required fields, dates, identifiers and capacities." }, 400);
const unavailable = () => json({ error: "Administration is unavailable pending database setup or verification." }, 503);
const positiveInt = (v: unknown) => typeof v === "number" && Number.isSafeInteger(v) && v > 0 && v <= 2147483647;
const states = ["all", "draft", "published", "sold_out", "completed", "cancelled"];
function list<T>(value: unknown, project: (v: unknown) => T | null, max = 20): T[] | null {
  if (!Array.isArray(value) || value.length > max) return null;
  const rows = value.map(project);
  return rows.every(v => v !== null) ? rows as T[] : null;
}
function projected(kind: string, value: unknown, page: number, eventId?: string) {
  if (!record(value) || value.success !== true) return null;
  if (kind === "dashboard") {
    if (!record(value.counts)) return null;
    const keys = ["upcoming", "draft", "published", "completed"];
    if (!keys.every(k => typeof (value.counts as Row)[k] === "number" && Number.isSafeInteger((value.counts as Row)[k]) && ((value.counts as Row)[k] as number) >= 0)) return null;
    const events = list(value.events, projectAdminEvent);
    return events ? { success: true, counts: Object.fromEntries(keys.map(k => [k, (value.counts as Row)[k]])), events,
      warnings: ["Inventory guarantees await approved PostgreSQL integration.", ...(process.env.NODE_ENV === "production" ? ["Administration writes are disabled for hosted validation."] : [])] } : null;
  }
  if (kind === "event" || kind === "save_event") {
    const event = projectAdminEvent(value.event);
    if (!event || (eventId && event.id.toLowerCase() !== eventId.toLowerCase())) return null;
    if (kind === "save_event") return { success: true, event };
    const ticketTypes = list(value.ticketTypes, projectAdminTicketType, 200);
    return ticketTypes && ticketTypes.every(t => t.event_id.toLowerCase() === event.id.toLowerCase()) ? { success: true, event, ticketTypes } : null;
  }
  if (kind === "save_location") { const location = projectAdminLocation(value.location); return location ? { success: true, location } : null; }
  if (kind === "save_ticket") { const ticketType = projectAdminTicketType(value.ticketType); return ticketType && ticketType.event_id.toLowerCase() === eventId?.toLowerCase() ? { success: true, ticketType } : null; }
  if (value.page !== page || typeof value.hasMore !== "boolean") return null;
  if (kind === "events") { const events = list(value.events, projectAdminEvent); return events ? { success: true, events, page, hasMore: value.hasMore } : null; }
  if (kind === "locations") { const locations = list(value.locations, projectAdminLocation); return locations ? { success: true, locations, page, hasMore: value.hasMore } : null; }
  if (kind === "registrations") { const registrations = list(value.registrations, projectAdminRegistration); return registrations ? { success: true, registrations, page, hasMore: value.hasMore } : null; }
  return null;
}
async function handle(request: NextRequest, context: Context, method: "GET" | "POST" | "PATCH") {
  try {
    // This assignment authorizes deployment, not hosted record modifications.
    if (method !== "GET" && process.env.NODE_ENV === "production") return unavailable();
    if (method !== "GET" && !sameOriginCheckoutRequest(request)) return json({ error: "Administration request denied." }, 403);
    // The cookie gates the server-rendered shell only. Data/action authority
    // must follow the current Supabase session, including shared-browser logout
    // and account switches; an older admin page cookie is never a fallback.
    const authorization = request.headers.get("authorization");
    const access = await verifyAdminToken(authorization?.startsWith("Bearer ") ? authorization.slice(7) : null);
    if (!access.ok) return json({ error: access.state === "unavailable" ? "Administration is unavailable pending database setup." : "Administrator access is required." }, access.state === "sign_in" ? 401 : access.state === "forbidden" ? 403 : 503);
    const { path } = await context.params;
    if (!Array.isArray(path) || path.some(p => typeof p !== "string" || p.length > 100)) return invalid();
    const query = new URL(request.url).searchParams;
    if ([...query.keys()].some(k => !["page", "status"].includes(k)) || query.getAll("page").length > 1 || query.getAll("status").length > 1) return invalid();
    const rawPage = query.get("page") ?? "1";
    if (!/^[1-9][0-9]{0,4}$/.test(rawPage) || Number(rawPage) > 10000 || !states.includes(query.get("status") ?? "all")) return invalid();
    const page = Number(rawPage);
    let rpc = "", kind = "";
    const args: Record<string, unknown> = { p_actor_id: access.actorId };
    let eventId: string | undefined;
    if (method === "GET") {
      if (path.length === 1 && path[0] === "dashboard") { rpc = "nod_admin_dashboard"; kind = "dashboard"; }
      else if (path.length === 1 && path[0] === "events") { rpc = "nod_admin_events"; kind = "events"; Object.assign(args, { p_page: page, p_status: query.get("status") ?? "all" }); }
      else if (path.length === 1 && path[0] === "locations") { rpc = "nod_admin_locations"; kind = "locations"; args.p_page = page; }
      else if (path[0] === "events" && isUuid(path[1]) && (path.length === 2 || (path.length === 3 && path[2] === "registrations"))) {
        eventId = path[1]; args.p_event_id = eventId;
        if (path.length === 2) { rpc = "nod_admin_event"; kind = "event"; }
        else { rpc = "nod_admin_registrations"; kind = "registrations"; args.p_page = page; }
      }
    } else {
      if ([...query.keys()].length) return invalid();
      let body: Row;
      try { body = await readCheckoutBody(request); } catch { return invalid(); }
      const version = method === "PATCH" ? body.expectedVersion : null;
      if (method === "PATCH" && !positiveInt(version)) return invalid();
      if (path[0] === "events" && ((method === "POST" && path.length === 1) || (method === "PATCH" && path.length === 2 && isUuid(path[1])))) {
        const allowed = method === "POST" ? ["event"] : ["event", "expectedVersion", "confirmTransition"];
        const event = parseEventInput(body.event);
        if (!event || Object.keys(body).some(k => !allowed.includes(k)) || (method === "PATCH" && typeof body.confirmTransition !== "boolean")) return invalid();
        rpc = "nod_admin_save_event"; kind = "save_event"; eventId = method === "PATCH" ? path[1] : undefined;
        Object.assign(args, { p_event_id: eventId ?? null, p_expected_version: version, p_event: event, p_confirm_transition: method === "PATCH" ? body.confirmTransition : false });
      } else if (path[0] === "locations" && ((method === "POST" && path.length === 1) || (method === "PATCH" && path.length === 2 && isUuid(path[1])))) {
        const location = parseLocationInput(body.location);
        if (!location || Object.keys(body).some(k => !["location", ...(method === "PATCH" ? ["expectedVersion"] : [])].includes(k))) return invalid();
        rpc = "nod_admin_save_location"; kind = "save_location";
        Object.assign(args, { p_location_id: method === "PATCH" ? path[1] : null, p_expected_version: version, p_location: location });
      } else if (path[0] === "events" && isUuid(path[1]) && path[2] === "ticket-types" && ((method === "POST" && path.length === 3) || (method === "PATCH" && path.length === 4 && isUuid(path[3])))) {
        const ticketType = parseTicketInput(body.ticketType);
        if (!ticketType || Object.keys(body).some(k => !["ticketType", ...(method === "PATCH" ? ["expectedVersion"] : [])].includes(k))) return invalid();
        rpc = "nod_admin_save_ticket_type"; kind = "save_ticket"; eventId = path[1];
        Object.assign(args, { p_event_id: eventId, p_ticket_type_id: method === "PATCH" ? path[3] : null, p_expected_version: version, p_ticket_type: ticketType });
      }
    }
    if (!rpc) return json({ error: "Administration resource unavailable." }, 404);
    const result = await supabaseAdmin.rpc(rpc, args);
    if (result.error) {
      const code = result.error.code;
      if (code === "NOD80") return json({ error: "Administrator access is required." }, 403);
      if (code === "NOD81") return invalid();
      if (code === "NOD82") return json({ error: "This change conflicts with the saved version, slug or capacity. Reload and review before retrying." }, 409);
      if (code === "NOD83") return json({ error: "Administration resource unavailable." }, 404);
      return unavailable();
    }
    const output = projected(kind, result.data, page, eventId);
    return output ? json(output) : unavailable();
  } catch { return unavailable(); }
}
export const GET = (request: NextRequest, context: Context) => handle(request, context, "GET");
export const POST = (request: NextRequest, context: Context) => handle(request, context, "POST");
export const PATCH = (request: NextRequest, context: Context) => handle(request, context, "PATCH");
