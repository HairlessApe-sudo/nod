// Password recovery uses Supabase Auth's built-in flow: resetPasswordForEmail sends a link
// to /reset-password. Supabase returns either tokens in the URL fragment (implicit flow),
// a ?code= (PKCE flow) or an error (expired/used/invalid link). Nothing here is secret-
// bearing beyond the moment of use; the page strips the URL immediately.
export type RecoveryLink =
  | { kind: "error"; reason: "expired" | "invalid" }
  | { kind: "code"; code: string }
  | { kind: "tokens" }
  | { kind: "none" };

export function parseRecoveryLink(href: string): RecoveryLink {
  let url: URL;
  try { url = new URL(href); } catch { return { kind: "error", reason: "invalid" }; }
  const hash = new URLSearchParams(url.hash.replace(/^#/, ""));
  const query = url.searchParams;
  const errorCode = hash.get("error_code") ?? query.get("error_code") ?? "";
  if (hash.has("error") || query.has("error") || errorCode) {
    return { kind: "error", reason: /expired/i.test(errorCode) || /expired/i.test(hash.get("error_description") ?? query.get("error_description") ?? "") ? "expired" : "invalid" };
  }
  const code = query.get("code");
  if (code) return /^[A-Za-z0-9-]{8,128}$/.test(code) ? { kind: "code", code } : { kind: "error", reason: "invalid" };
  if (hash.get("type") === "recovery" && hash.has("access_token")) return { kind: "tokens" };
  return { kind: "none" };
}

export const MIN_PASSWORD_LENGTH = 10;

// Returns a user-facing problem, or null when the new password may be submitted.
export function passwordProblem(password: string, confirmation: string): string | null {
  if (password.length < MIN_PASSWORD_LENGTH) return `Use at least ${MIN_PASSWORD_LENGTH} characters.`;
  if (password.length > 72) return "Use at most 72 characters.";
  if (password !== confirmation) return "The two passwords do not match.";
  return null;
}

// Map Supabase Auth errors to friendly text without revealing account details.
export function recoveryErrorMessage(error: { code?: string; status?: number; message?: string } | null | undefined): string {
  const code = error?.code ?? "";
  if (code === "same_password") return "Choose a password you have not used for this account before.";
  if (code === "weak_password") return "This password is too weak. Use a longer password with a mix of words, numbers or symbols.";
  if (error?.status === 429 || code === "over_email_send_rate_limit" || code === "over_request_rate_limit") return "Too many attempts. Please wait a few minutes and try again.";
  if (code === "session_not_found" || code === "session_expired" || error?.status === 401 || error?.status === 403) return "This reset link has expired. Request a new one.";
  return "Something went wrong. Please try again or request a new reset link.";
}
