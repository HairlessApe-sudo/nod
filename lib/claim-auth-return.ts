export type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

const HANDLE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const PREFIX = 'nod:claim-auth-return:';
const TTL = 30 * 60 * 1000;

function validHandle(value: unknown): value is string {
  return typeof value === 'string' && HANDLE.test(value);
}

/** The mapping lives only in this tab; URLs carry the random handle, not a token. */
export function rememberClaimReturn(
  storage: StorageLike | null,
  target: string,
  now: number = Date.now(),
  randomId: () => string = () => globalThis.crypto.randomUUID(),
): string | null {
  const canonical = validateClaimReturnTarget(target);
  if (!storage || !canonical || !Number.isFinite(now)) return null;
  try {
    const handle = randomId();
    if (!validHandle(handle)) return null;
    storage.setItem(PREFIX + handle, JSON.stringify({ target: canonical, createdAt: now }));
    return handle;
  } catch {
    return null;
  }
}

/** Reading is nonconsuming until authentication has produced a valid session. */
export function resolveClaimReturn(
  storage: StorageLike | null,
  handle: string | null,
  now: number = Date.now(),
  consume: boolean = false,
): string | null {
  if (!storage || !validHandle(handle) || !Number.isFinite(now)) return null;
  try {
    const raw = storage.getItem(PREFIX + handle);
    if (raw === null) return null;
    const record: unknown = JSON.parse(raw);
    if (!record || typeof record !== 'object' || Array.isArray(record)) return null;
    const { target, createdAt } = record as { target?: unknown; createdAt?: unknown };
    if (typeof createdAt !== 'number' || !Number.isFinite(createdAt) || createdAt > now || now - createdAt >= TTL) return null;
    const canonical = validateClaimReturnTarget(target);
    if (!canonical) return null;
    if (consume) storage.removeItem(PREFIX + handle);
    return canonical;
  } catch {
    return null;
  }
}

export function authReturnHref(path: '/login' | '/signup', handle: string | null): string {
  return validHandle(handle) ? `${path}?return=${handle}` : path;
}

export function getTabStorage(): StorageLike | null {
  try {
    return typeof window === 'undefined' ? null : window.sessionStorage ?? null;
  } catch {
    return null;
  }
}

/** Only claim tokens, never caller-supplied origins or redirect paths. */
export function validateClaimReturnTarget(value: unknown): string | null {
  if (typeof value !== 'string' || /[\\\x00-\x20\x7f]/.test(value)) return null;
  const match = /^\/claim-ticket\?token=([^&?#]+)$/.exec(value);
  if (!match) return null;
  try {
    const token = decodeURIComponent(match[1]);
    return /^[A-Za-z0-9_-]{1,1024}$/.test(token) ? `/claim-ticket?token=${token}` : null;
  } catch {
    return null;
  }
}
