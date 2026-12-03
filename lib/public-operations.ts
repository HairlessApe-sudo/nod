import { supabase } from "@/lib/supabase";

// Public, read-only event information. Uses the browser-safe client: RLS limits schedules to
// published entries of public events, and availability exposes only sold-out booleans.
export type PublicScheduleItem = { id: string; title: string; description: string | null; startsAt: string; endsAt: string | null; location: string | null; forSelectedTeams: boolean };
export type Availability = { soldOut: boolean; ticketTypes: { id: string; soldOut: boolean }[] } | null;

const str = (v: unknown, max = 2000): v is string => typeof v === "string" && v.length <= max;
const instant = (v: unknown): v is string => typeof v === "string" && Number.isFinite(Date.parse(v));

export async function loadPublishedSchedule(eventId: string): Promise<PublicScheduleItem[] | null> {
  try {
    const { data, error } = await supabase.from("event_schedule").select("id,title,description,starts_at,ends_at,location,event_schedule_teams(team_id)")
      .eq("event_id", eventId).eq("published", true).order("starts_at").order("sort_order").limit(200);
    if (error || !Array.isArray(data)) return null;
    return data.filter(r => str(r.id, 64) && str(r.title, 120) && instant(r.starts_at)).map(r => ({
      id: r.id, title: r.title, description: str(r.description) ? r.description : null, startsAt: r.starts_at,
      endsAt: instant(r.ends_at) ? r.ends_at : null, location: str(r.location, 120) ? r.location : null,
      forSelectedTeams: Array.isArray(r.event_schedule_teams) && r.event_schedule_teams.length > 0,
    }));
  } catch { return null; }
}

export async function loadAvailability(eventId: string): Promise<Availability> {
  try {
    const { data, error } = await supabase.rpc("nod_public_availability", { p_event_id: eventId });
    if (error || data?.success !== true || typeof data.soldOut !== "boolean" || !Array.isArray(data.ticketTypes)) return null;
    return { soldOut: data.soldOut, ticketTypes: data.ticketTypes.filter((t: { id?: unknown; soldOut?: unknown }) => str(t.id, 64) && typeof t.soldOut === "boolean") };
  } catch { return null; }
}

export function siteUrl(): URL | null {
  try {
    const url = new URL(process.env.NEXT_PUBLIC_SITE_URL ?? "");
    return url.protocol === "https:" || url.hostname === "localhost" ? url : null;
  } catch { return null; }
}
