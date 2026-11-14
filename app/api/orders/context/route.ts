import { NextRequest, NextResponse } from "next/server";
import { createCheckoutContext } from "@/lib/checkout-context";
import { CHECKOUT_RESPONSE_HEADERS, readCheckoutBody, sameOriginCheckoutRequest } from "@/lib/checkout-security";
export const runtime = "nodejs";
export async function POST(request: NextRequest) {
  const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: CHECKOUT_RESPONSE_HEADERS });
  if (!sameOriginCheckoutRequest(request)) return json({ error: "Checkout request denied." }, 403);
  try { await readCheckoutBody(request); }
  catch { return json({ error: "Invalid checkout input." }, 400); }
  try {
    // Fresh server-selected IDs; this cannot reissue a capability for a caller's
    // existing context or order. No database/payment/email operation occurs.
    const context = createCheckoutContext();
    const response = json({ success: true, contextId: context.contextId });
    response.cookies.set(context.name, context.value, context.options);
    return response;
  } catch { return json({ error: "Checkout is temporarily unavailable." }, 503); }
}
