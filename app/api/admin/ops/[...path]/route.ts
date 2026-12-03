import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { OPS_HEADERS, STATUS_MESSAGES, bearer, statusForRpcError, verifyStaffToken } from "@/lib/ops-auth";
import { readCheckoutBody, sameOriginCheckoutRequest } from "@/lib/checkout-security";
import {
  ORDER_FILTERS, PARTICIPANT_FILTERS, isUuid, parseAssignment, parseCheckinReference, parseDistribution, parseGame, parsePage,
  parseReason, parseScheduleEntry, parseDuplicate, parseExpense, parseNotify, parseRetention, parseSearch, parseSettings, parseTeam, parseWaitlistUpdate,
} from "@/lib/ops-contract";

export const runtime = "nodejs";
type Context = { params: Promise<{ path: string[] }> };
type Body = Record<string, unknown>;
type Call = { rpc: string; args: Record<string, unknown> };

const reply = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: OPS_HEADERS });
const fail = (status: number) => reply({ error: STATUS_MESSAGES[status] ?? STATUS_MESSAGES[503] }, status);
const only = (body: Body, keys: string[]) => Object.keys(body).every(k => keys.includes(k));

// GET routes. Each returns the RPC + args, or null when the path/query is not recognised or invalid.
function readCall(path: string[], query: URLSearchParams, actor: string): Call | null | "invalid" {
  const allowed = new Set(["page", "filter", "q", "event"]);
  if ([...query.keys()].some(k => !allowed.has(k) || query.getAll(k).length > 1)) return "invalid";
  const page = parsePage(query.get("page"));
  const q = parseSearch(query.get("q"), 254);
  if (page === null || q === undefined) return "invalid";
  const a = { p_actor_id: actor };
  if (path.length === 1 && path[0] === "capabilities") return { rpc: "nod_ops_capabilities", args: a };
  if (path.length === 1 && path[0] === "overview") return { rpc: "nod_ops_overview", args: a };
  if (path.length === 1 && path[0] === "orders") {
    const filter = query.get("filter") ?? "all", event = query.get("event");
    if (!(ORDER_FILTERS as readonly string[]).includes(filter) || (event !== null && !isUuid(event))) return "invalid";
    return { rpc: "nod_ops_orders", args: { ...a, p_event_id: event, p_page: page, p_filter: filter, p_search: q } };
  }
  if (path.length === 2 && path[0] === "orders" && isUuid(path[1])) return { rpc: "nod_ops_order", args: { ...a, p_order_id: path[1] } };
  if (path.length === 1 && path[0] === "audit") {
    const event = query.get("event");
    if (event !== null && !isUuid(event)) return "invalid";
    return { rpc: "nod_ops_audit", args: { ...a, p_event_id: event, p_page: page } };
  }
  if (path.length === 3 && path[0] === "events" && isUuid(path[1])) {
    const e = { ...a, p_event_id: path[1] };
    switch (path[2]) {
      case "inventory": return { rpc: "nod_ops_inventory", args: e };
      case "dietary": return { rpc: "nod_ops_dietary", args: e };
      case "teams": return { rpc: "nod_ops_teams", args: e };
      case "games": return { rpc: "nod_ops_games", args: e };
      case "schedule": return { rpc: "nod_ops_schedule", args: e };
      case "waitlist": return { rpc: "nod_ops_waitlist", args: e };
      case "finance": return { rpc: "nod_ops_finance", args: e };
      case "participants": {
        const filter = query.get("filter") ?? "all";
        if (!(PARTICIPANT_FILTERS as readonly string[]).includes(filter)) return "invalid";
        return { rpc: "nod_ops_participants", args: { ...e, p_page: page, p_filter: filter, p_search: q } };
      }
    }
  }
  return null;
}

function writeCall(path: string[], body: Body, actor: string): Call | null | "invalid" {
  const a = { p_actor_id: actor };
  if (path[0] === "events" && isUuid(path[1])) {
    const e = { ...a, p_event_id: path[1] };
    const tail = path.slice(2).join("/");
    if (tail === "checkin") {
      const reference = parseCheckinReference(body.reference);
      return reference && only(body, ["reference"]) ? { rpc: "nod_ops_checkin", args: { ...e, p_reference: reference } } : "invalid";
    }
    if (tail === "settings") {
      const settings = parseSettings(body.settings), v = body.expectedVersion;
      return settings && only(body, ["settings", "expectedVersion"]) && Number.isSafeInteger(v) && (v as number) >= 0
        ? { rpc: "nod_ops_save_event_settings", args: { ...e, p_expected_version: v, p_settings: settings } } : "invalid";
    }
    if (tail === "teams") {
      const team = parseTeam(body);
      return team ? { rpc: "nod_ops_save_team", args: { ...e, p_team_id: team.teamId, p_name: team.name, p_colour_id: team.colourId } } : "invalid";
    }
    if (path.length === 5 && path[2] === "teams" && isUuid(path[3]) && path[4] === "delete")
      return only(body, []) ? { rpc: "nod_ops_delete_team", args: { ...e, p_team_id: path[3] } } : "invalid";
    if (tail === "assign") {
      const x = parseAssignment(body);
      return x ? { rpc: "nod_ops_assign_team", args: { ...e, p_ticket_id: x.ticketId, p_team_id: x.teamId } } : "invalid";
    }
    if (tail === "distribute") {
      const x = parseDistribution(body);
      return x ? { rpc: "nod_ops_distribute_teams", args: { ...e, p_apply: x.apply, p_expected_unassigned: x.expectedUnassigned } } : "invalid";
    }
    if (tail === "schedule") {
      const entry = parseScheduleEntry(body.entry), id = body.entryId ?? null;
      return entry && only(body, ["entry", "entryId"]) && (id === null || isUuid(id))
        ? { rpc: "nod_ops_save_schedule_entry", args: { ...e, p_entry_id: id, p_entry: entry } } : "invalid";
    }
    if (path.length === 5 && path[2] === "schedule" && isUuid(path[3]) && path[4] === "delete")
      return only(body, []) ? { rpc: "nod_ops_delete_schedule_entry", args: { ...e, p_entry_id: path[3] } } : "invalid";
    if (tail === "duplicate") {
      const x = parseDuplicate(body);
      return x ? { rpc: "nod_ops_duplicate_event", args: { ...a, p_source_id: path[1], p_name: x.name, p_slug: x.slug, p_starts_at: x.startsAt, p_ends_at: x.endsAt } } : "invalid";
    }
    if (tail === "teams/setup") {
      const n = body.count;
      return only(body, ["count"]) && Number.isSafeInteger(n) && (n as number) >= 2 && (n as number) <= 12 ? { rpc: "nod_ops_setup_teams", args: { ...e, p_count: n } } : "invalid";
    }
    if (tail === "teams/regenerate") return only(body, []) ? { rpc: "nod_ops_regenerate_teams", args: e } : "invalid";
    if (tail === "teams/confirm") return only(body, []) ? { rpc: "nod_ops_confirm_teams", args: e } : "invalid";
    if (tail === "expenses") {
      const x = parseExpense(body.expense), id = body.expenseId ?? null;
      return x && only(body, ["expense", "expenseId"]) && (id === null || isUuid(id)) ? { rpc: "nod_ops_save_expense", args: { ...e, p_expense_id: id, p_expense: x } } : "invalid";
    }
    if (path.length === 5 && path[2] === "expenses" && isUuid(path[3]) && path[4] === "delete")
      return only(body, []) ? { rpc: "nod_ops_delete_expense", args: { ...e, p_expense_id: path[3] } } : "invalid";
    if (tail === "notify") {
      const x = parseNotify(body);
      return x ? { rpc: "nod_ops_notify_event", args: { ...e, p_kind: x.kind, p_message: x.message } } : "invalid";
    }
    if (tail === "archive")
      return typeof body.archived === "boolean" && only(body, ["archived"]) ? { rpc: "nod_ops_archive_event", args: { ...e, p_archived: body.archived } } : "invalid";
    if (tail === "dietary-retention") {
      const x = parseRetention(body);
      return x ? { rpc: "nod_ops_retain_dietary", args: { ...e, p_until: x.until, p_reason: x.reason } } : "invalid";
    }
    if (tail === "games") {
      return isUuid(body.gameId) && typeof body.linked === "boolean" && only(body, ["gameId", "linked"])
        ? { rpc: "nod_ops_link_game", args: { ...e, p_game_id: body.gameId, p_linked: body.linked } } : "invalid";
    }
  }
  if (path.length === 3 && path[0] === "tickets" && isUuid(path[1]) && path[2] === "link")
    return only(body, []) ? { rpc: "nod_ops_ticket_link", args: { ...a, p_ticket_id: path[1] } } : "invalid";
  if (path.length === 3 && path[0] === "tickets" && isUuid(path[1]) && path[2] === "checkin-undo") {
    const reason = parseReason(body.reason);
    return reason && only(body, ["reason"]) ? { rpc: "nod_ops_checkin_undo", args: { ...a, p_ticket_id: path[1], p_reason: reason } } : "invalid";
  }
  if (path.length === 1 && path[0] === "games") {
    const game = parseGame(body.game), id = body.gameId ?? null;
    return game && only(body, ["game", "gameId"]) && (id === null || isUuid(id)) ? { rpc: "nod_ops_save_game", args: { ...a, p_game_id: id, p_game: game } } : "invalid";
  }
  if (path.length === 2 && path[0] === "waitlist" && isUuid(path[1])) {
    const x = parseWaitlistUpdate(body);
    return x ? { rpc: "nod_ops_waitlist_update", args: { ...a, p_entry_id: path[1], p_status: x.status, p_note: x.note } } : "invalid";
  }
  return null;
}

async function handle(request: NextRequest, context: Context, method: "GET" | "POST") {
  try {
    if (method === "POST" && !sameOriginCheckoutRequest(request)) return fail(403);
    const access = await verifyStaffToken(bearer(request));
    if (!access.ok) return fail(access.state === "sign_in" ? 401 : access.state === "forbidden" ? 403 : 503);
    const { path } = await context.params;
    if (!Array.isArray(path) || path.length > 6 || path.some(p => typeof p !== "string" || p.length > 64)) return fail(400);
    let call: Call | null | "invalid";
    if (method === "GET") call = readCall(path, new URL(request.url).searchParams, access.actorId);
    else {
      if (new URL(request.url).search) return fail(400);
      let body: Body;
      try { body = await readCheckoutBody(request); } catch { return fail(400); }
      call = writeCall(path, body, access.actorId);
    }
    if (call === "invalid") return fail(400);
    if (!call) return reply({ error: "Unknown operations resource." }, 404);
    const result = await supabaseAdmin.rpc(call.rpc, call.args);
    if (result.error) return fail(statusForRpcError(result.error.code));
    if (!result.data || typeof result.data !== "object" || result.data.success !== true) return fail(503);
    return reply(result.data);
  } catch { return fail(503); }
}

export const GET = (request: NextRequest, context: Context) => handle(request, context, "GET");
export const POST = (request: NextRequest, context: Context) => handle(request, context, "POST");
