import { isSupabaseConfigured } from "@/lib/supabase/client";
import { callRpc } from "@/lib/supabase/rpc";
import { forgetSession, getStorage, resolveIdentity, type KeyValueStorage, type VisitIdentity } from "./identity";

/**
 * Why this browser is (or isn't) being counted. Shown by `who_was_here` so the numbers are honest
 * about the person looking at them.
 */
export type TrackingStatus =
  | "pending" // not started yet
  | "tracking" // visits are being recorded
  | "unconfigured" // no Supabase settings in this build
  | "dev" // `npm run dev` without VITE_ANALYTICS_TRACK_IN_DEV=true
  | "opted-out" // Do Not Track or Global Privacy Control is on
  | "automated" // navigator.webdriver (test runners, headless crawlers)
  | "no-storage" // localStorage is blocked, so we couldn't recognise a reload
  | "failed"; // the last call to the database failed

let status: TrackingStatus = "pending";
let started = false;

export const getTrackingStatus = (): TrackingStatus => status;

/** Activity events that keep a visit alive (checked at most once a minute). */
const ACTIVITY_EVENTS = ["pointerdown", "keydown", "wheel", "touchstart", "scroll"] as const;
const ACTIVITY_THROTTLE_MS = 60_000;

type Nav = Partial<Pick<Navigator, "doNotTrack" | "webdriver">> & { globalPrivacyControl?: boolean };

/** The reason not to track, or null to go ahead. Exported for tests. */
export function trackingBlocker(
  nav: Nav = typeof navigator === "undefined" ? {} : navigator,
  env: { PROD?: boolean; VITE_ANALYTICS_TRACK_IN_DEV?: string } = import.meta.env,
): TrackingStatus | null {
  if (!isSupabaseConfigured) return "unconfigured";
  if (!env.PROD && env.VITE_ANALYTICS_TRACK_IN_DEV !== "true") return "dev";
  if (nav.webdriver) return "automated";
  if (nav.globalPrivacyControl === true || nav.doNotTrack === "1") return "opted-out";
  return null;
}

async function sendVisit(storage: KeyValueStorage, identity: VisitIdentity, retried = false): Promise<void> {
  const result = await callRpc("track_visit", { p_visitor_id: identity.visitorId, p_session_id: identity.sessionId });
  if (result.ok) {
    status = "tracking";
    return;
  }
  // The stored session belongs to a different visitor in the database (e.g. storage was edited):
  // start a fresh session once instead of failing forever.
  if (!retried && result.message === "analytics_session_mismatch") {
    forgetSession(storage);
    const fresh = resolveIdentity(storage, Date.now());
    if (fresh) return sendVisit(storage, fresh, true);
  }
  status = "failed";
  if (import.meta.env.DEV) console.warn("[analytics] track_visit failed:", result.reason, result.message ?? "");
}

const whenIdle = (fn: () => void) => {
  const ric = (window as Window & { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number })
    .requestIdleCallback;
  if (ric) ric(fn, { timeout: 5000 });
  else setTimeout(fn, 1500);
};

/**
 * Records this page load and keeps the visit alive while the visitor is active. Safe to call more
 * than once (only the first call does anything). Never throws and never blocks rendering: the
 * first request waits until the browser is idle, and every failure is swallowed.
 */
export function startVisitorTracking(): void {
  if (started) return;
  started = true;
  try {
    const blocker = trackingBlocker();
    if (blocker) {
      status = blocker;
      return;
    }
    const storage = getStorage();
    if (!storage) {
      status = "no-storage";
      return;
    }

    // Every page load is reported. A reload reuses the session, so the database only bumps that
    // session's page_loads; a new visit is counted only for a session ID it hasn't seen.
    whenIdle(() => {
      const identity = resolveIdentity(storage, Date.now());
      if (identity) void sendVisit(storage, identity);
    });

    // While the page stays open: activity refreshes the session's last-activity time, and
    // activity after more than 30 idle minutes starts (and reports) a new visit.
    let lastCheck = Date.now();
    const onActivity = () => {
      const now = Date.now();
      if (now - lastCheck < ACTIVITY_THROTTLE_MS) return;
      lastCheck = now;
      const identity = resolveIdentity(storage, now);
      if (identity?.newSession) void sendVisit(storage, identity);
    };
    for (const type of ACTIVITY_EVENTS) window.addEventListener(type, onActivity, { passive: true, capture: true });
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") onActivity();
    });
  } catch {
    status = "failed";
  }
}
