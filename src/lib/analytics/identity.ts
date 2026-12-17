// First-party visitor + session identifiers. No cookies, no fingerprinting, no personal data:
// just two random UUIDs in localStorage.
//
// Why localStorage (not sessionStorage or a cookie)?
//   * It survives reloads and browser restarts, so a returning visitor keeps the same visitor ID.
//   * It's shared by every tab of the site, so two open tabs are one visit, not two.
//     (sessionStorage is per tab, which would count each new tab as a new visit.)
//   * It's never sent to any server automatically (a cookie would ride along on every request).

/** A visit ends after this much inactivity (the common analytics convention, e.g. Google Analytics). */
export const SESSION_TIMEOUT_MS = 30 * 60 * 1000;

export const STORAGE_KEYS = {
  visitor: "linhos.visitor-id",
  session: "linhos.session",
} as const;

export type KeyValueStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export interface VisitIdentity {
  visitorId: string;
  sessionId: string;
  /** True when this call started a new visit (first ever, or after > SESSION_TIMEOUT_MS idle). */
  newSession: boolean;
}

interface StoredSession {
  id: string;
  /** Epoch ms of the last recorded activity. */
  lastActivity: number;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (value: unknown): value is string => typeof value === "string" && UUID_RE.test(value);

/** A random v4 UUID, or null if the browser has no crypto API (then we don't track). */
export function randomId(): string | null {
  const c = globalThis.crypto;
  if (typeof c?.randomUUID === "function") {
    try {
      return c.randomUUID(); // only exists on HTTPS / localhost
    } catch {
      /* fall through */
    }
  }
  if (typeof c?.getRandomValues !== "function") return null;
  const b = c.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40; // version 4
  b[8] = (b[8] & 0x3f) | 0x80; // RFC 4122 variant
  const h = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** localStorage if it's usable (it throws in some private modes or when site data is blocked). */
export function getStorage(): KeyValueStorage | null {
  try {
    const storage = window.localStorage;
    const probe = "linhos.probe";
    storage.setItem(probe, "1");
    storage.removeItem(probe);
    return storage;
  } catch {
    return null;
  }
}

/** The stored visitor ID, without creating one. */
export function readVisitorId(storage: KeyValueStorage | null): string | null {
  try {
    const id = storage?.getItem(STORAGE_KEYS.visitor);
    return isUuid(id) ? id : null;
  } catch {
    return null;
  }
}

function readSession(storage: KeyValueStorage): StoredSession | null {
  try {
    const parsed = JSON.parse(storage.getItem(STORAGE_KEYS.session) ?? "null");
    if (isUuid(parsed?.id) && Number.isFinite(parsed?.lastActivity)) return parsed;
  } catch {
    /* corrupt value: start a new session */
  }
  return null;
}

/** Forget the current session so the next resolveIdentity() starts a new visit. */
export function forgetSession(storage: KeyValueStorage): void {
  try {
    storage.removeItem(STORAGE_KEYS.session);
  } catch {
    /* ignore */
  }
}

/**
 * Returns the visitor + session for "activity right now", creating or rotating IDs as needed, and
 * records `now` as the session's last activity. A reload within the timeout returns the same
 * session with `newSession: false`, which is what keeps refreshes from counting as visits.
 *
 * Returns null if IDs can't be created or saved. The caller then skips tracking entirely: an ID we
 * can't keep would make every reload look like a brand-new visitor.
 */
export function resolveIdentity(
  storage: KeyValueStorage,
  now: number,
  makeId: () => string | null = randomId,
): VisitIdentity | null {
  try {
    let visitorId = readVisitorId(storage);
    const newVisitor = !visitorId;
    if (newVisitor) {
      visitorId = makeId();
      if (!visitorId) return null;
      storage.setItem(STORAGE_KEYS.visitor, visitorId);
    }

    const session = newVisitor ? null : readSession(storage); // a new visitor never inherits a session
    const idleFor = session ? now - session.lastActivity : Infinity;
    // A clock that jumped far backwards also ends the session.
    const expired = !session || idleFor > SESSION_TIMEOUT_MS || idleFor < -SESSION_TIMEOUT_MS;
    const sessionId = expired ? makeId() : session.id;
    if (!sessionId) return null;

    storage.setItem(STORAGE_KEYS.session, JSON.stringify({ id: sessionId, lastActivity: now } satisfies StoredSession));
    return { visitorId, sessionId, newSession: expired };
  } catch {
    return null;
  }
}
