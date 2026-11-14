import { resolveClaimReturn, type StorageLike } from './claim-auth-return';

export type AuthFlowResult =
  | { kind: 'authenticated'; target: string }
  | { kind: 'confirmation_required' }
  | { kind: 'error'; message: string };

type Credentials = { email: string; password: string };
type AuthResponse = { data: { session: unknown; user?: unknown }; error: unknown };
type SignInAuth = { signInWithPassword(credentials: Credentials): Promise<AuthResponse> };
type SignUpAuth = {
  signUp(credentials: Credentials & { options: { data: { full_name: string } } }): Promise<AuthResponse>;
};

export async function signUpForClaim(
  auth: SignUpAuth,
  credentials: Credentials & { name: string },
  storage: StorageLike | null,
  handle: string | null,
): Promise<AuthFlowResult> {
  try {
    const response: unknown = await auth.signUp({
      email: credentials.email,
      password: credentials.password,
      options: { data: { full_name: credentials.name } },
    });
    if (isRecord(response) && response.error === null && isRecord(response.data)) {
      if (hasSession(response.data.session)) return authenticated(storage, handle);
      if (response.data.session === null && hasUser(response.data.user)) {
        return { kind: 'confirmation_required' };
      }
    }
  } catch {
    // Keep provider details and credentials out of results and logs.
  }
  return { kind: 'error', message: 'Unable to sign up. Please try again.' };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasUser(value: unknown): boolean {
  return isRecord(value) && typeof value.id === 'string' && value.id.trim().length > 0;
}

function hasSession(value: unknown): boolean {
  return isRecord(value)
    && typeof value.access_token === 'string' && value.access_token.trim().length > 0
    && hasUser(value.user);
}

function authenticated(storage: StorageLike | null, handle: string | null): AuthFlowResult {
  return { kind: 'authenticated', target: resolveClaimReturn(storage, handle, Date.now(), true) ?? '/account' };
}

export async function signInForClaim(
  auth: SignInAuth,
  credentials: Credentials,
  storage: StorageLike | null,
  handle: string | null,
): Promise<AuthFlowResult> {
  try {
    const response: unknown = await auth.signInWithPassword({ email: credentials.email, password: credentials.password });
    if (isRecord(response) && response.error === null && isRecord(response.data) && hasSession(response.data.session)) {
      return authenticated(storage, handle);
    }
  } catch {
    // Provider errors may contain credentials or claim data; never expose or log them.
  }
  return { kind: 'error', message: 'Unable to sign in. Please try again.' };
}
