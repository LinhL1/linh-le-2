import { beforeEach, describe, expect, it } from "vitest";
import {
  isUuid,
  randomId,
  readVisitorId,
  resolveIdentity,
  SESSION_TIMEOUT_MS,
  STORAGE_KEYS,
  type KeyValueStorage,
} from "@/lib/analytics/identity";

const memoryStorage = (): KeyValueStorage & { data: Map<string, string> } => {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => void data.set(k, v),
    removeItem: (k) => void data.delete(k),
  };
};

const T0 = Date.UTC(2026, 10, 16, 12, 0, 0);
const MIN = 60_000;

describe("visitor + session identity", () => {
  let storage: ReturnType<typeof memoryStorage>;
  beforeEach(() => {
    storage = memoryStorage();
  });

  it("creates random UUIDs", () => {
    const a = randomId();
    expect(isUuid(a)).toBe(true);
    expect(a).not.toEqual(randomId());
  });

  it("first visit: new visitor ID and a new session", () => {
    const id = resolveIdentity(storage, T0);
    expect(id?.newSession).toBe(true);
    expect(isUuid(id?.visitorId)).toBe(true);
    expect(isUuid(id?.sessionId)).toBe(true);
    expect(readVisitorId(storage)).toBe(id?.visitorId);
  });

  it("a refresh inside the timeout reuses the session (no new visit)", () => {
    const first = resolveIdentity(storage, T0)!;
    const refresh = resolveIdentity(storage, T0 + 5 * MIN)!;
    expect(refresh).toEqual({ visitorId: first.visitorId, sessionId: first.sessionId, newSession: false });
  });

  it("activity keeps the session alive past 30 minutes in total", () => {
    const first = resolveIdentity(storage, T0)!;
    resolveIdentity(storage, T0 + 25 * MIN);
    const later = resolveIdentity(storage, T0 + 50 * MIN)!; // 25 min after the last activity
    expect(later.sessionId).toBe(first.sessionId);
    expect(later.newSession).toBe(false);
  });

  it("a returning visitor after > 30 idle minutes keeps the visitor ID and starts a new visit", () => {
    const first = resolveIdentity(storage, T0)!;
    const back = resolveIdentity(storage, T0 + SESSION_TIMEOUT_MS + 1)!;
    expect(back.visitorId).toBe(first.visitorId);
    expect(back.sessionId).not.toBe(first.sessionId);
    expect(back.newSession).toBe(true);
  });

  it("exactly 30 idle minutes is still the same visit", () => {
    const first = resolveIdentity(storage, T0)!;
    expect(resolveIdentity(storage, T0 + SESSION_TIMEOUT_MS)!.sessionId).toBe(first.sessionId);
  });

  it("a clock that jumped far backwards starts a new visit", () => {
    const first = resolveIdentity(storage, T0)!;
    const id = resolveIdentity(storage, T0 - 2 * SESSION_TIMEOUT_MS)!;
    expect(id.sessionId).not.toBe(first.sessionId);
    expect(id.newSession).toBe(true);
  });

  it("recovers from corrupt stored values", () => {
    storage.setItem(STORAGE_KEYS.visitor, "not-a-uuid");
    storage.setItem(STORAGE_KEYS.session, "{oops");
    const id = resolveIdentity(storage, T0)!;
    expect(isUuid(id.visitorId)).toBe(true);
    expect(id.newSession).toBe(true);
  });

  it("a new visitor ID never inherits a stored session (it belongs to someone else in the DB)", () => {
    const first = resolveIdentity(storage, T0)!;
    storage.removeItem(STORAGE_KEYS.visitor);
    const id = resolveIdentity(storage, T0 + MIN)!;
    expect(id.visitorId).not.toBe(first.visitorId);
    expect(id.sessionId).not.toBe(first.sessionId);
    expect(id.newSession).toBe(true);
  });

  it("returns null (so nothing is tracked) when IDs can't be created or saved", () => {
    expect(resolveIdentity(storage, T0, () => null)).toBeNull();
    const broken: KeyValueStorage = {
      getItem: () => null,
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
      removeItem: () => {},
    };
    expect(resolveIdentity(broken, T0)).toBeNull();
  });
});
