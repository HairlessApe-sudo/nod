import { NextRequest, NextResponse } from "next/server";
import { ADMIN_HEADERS, adminCookieName, adminCookieOptions, verifyAdminToken } from "@/lib/admin-auth";
import { readCheckoutBody, sameOriginCheckoutRequest } from "@/lib/checkout-security";
export const runtime = "nodejs";
const reply = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: ADMIN_HEADERS });
export async function POST(request: NextRequest) {
  try {
    if (!sameOriginCheckoutRequest(request)) return reply({ error: "Administration request denied." }, 403);
    let body: Record<string, unknown>;
    try { body = await readCheckoutBody(request); } catch { return reply({ error: "Invalid administration request." }, 400); }
    if (Object.keys(body).length) return reply({ error: "Invalid administration request." }, 400);
    const header = request.headers.get("authorization");
    const access = await verifyAdminToken(header?.startsWith("Bearer ") ? header.slice(7) : null);
    if (!access.ok) return reply({ error: access.state === "unavailable" ? "Administration is unavailable pending database setup." : "Administrator access is required." }, access.state === "sign_in" ? 401 : access.state === "forbidden" ? 403 : 503);
    const response = reply({ success: true });
    response.cookies.set(adminCookieName(), access.token, adminCookieOptions(access.expiresAt));
    return response;
  } catch { return reply({ error: "Administration is temporarily unavailable." }, 503); }
}
