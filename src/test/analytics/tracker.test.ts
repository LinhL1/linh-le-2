import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase/client", () => ({ isSupabaseConfigured: true, getSupabase: vi.fn() }));
vi.mock("@/lib/supabase/rpc", () => ({ callRpc: vi.fn() }));

import { callRpc } from "@/lib/supabase/rpc";
import { STORAGE_KEYS } from "@/lib/analytics/identity";

const rpc = vi.mocked(callRpc);

/** A fresh copy of the tracker module = a page load (localStorage survives, module state doesn't). */
const loadPage = async () => {
  vi.resetModules();
  const tracker = await import("@/lib/analytics/tracker");
  tracker.startVisitorTracking();
  await vi.advanceTimersByTimeAsync(2000); // the idle-time first report
  return tracker;
};

describe("visitor tracker", () => {
  beforeEach(() => {
    localStorage.clear();
    rpc.mockReset();
    rpc.mockResolvedValue({ ok: true, data: { new_visitor: true, new_session: true } });
    vi.useFakeTimers();
    vi.stubEnv("VITE_ANALYTICS_TRACK_IN_DEV", "true");
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  it("reports a page load once, with IDs from localStorage", async () => {
    const tracker = await loadPage();
    tracker.startVisitorTracking(); // second call is a no-op
    await vi.advanceTimersByTimeAsync(2000);
    expect(rpc).toHaveBeenCalledTimes(1);
    const [fn, args] = rpc.mock.calls[0];
    expect(fn).toBe("track_visit");
    expect(args.p_visitor_id).toBe(localStorage.getItem(STORAGE_KEYS.visitor));
    expect(tracker.getTrackingStatus()).toBe("tracking");
  });

  it("a reload sends the same visitor and session IDs (the database then counts no new visit)", async () => {
    await loadPage();
    await loadPage();
    expect(rpc).toHaveBeenCalledTimes(2);
    expect(rpc.mock.calls[1][1]).toEqual(rpc.mock.calls[0][1]);
  });

  it("activity after 30+ idle minutes reports a new visit for the same visitor", async () => {
    await loadPage();
    vi.advanceTimersByTime(31 * 60_000);
    window.dispatchEvent(new Event("pointerdown"));
    await vi.advanceTimersByTimeAsync(0);
    expect(rpc).toHaveBeenCalledTimes(2);
    const [first, second] = rpc.mock.calls.map((c) => c[1]);
    expect(second.p_visitor_id).toBe(first.p_visitor_id);
    expect(second.p_session_id).not.toBe(first.p_session_id);
  });

  it("ongoing activity doesn't report anything new", async () => {
    await loadPage();
    for (let i = 0; i < 10; i++) {
      vi.advanceTimersByTime(5 * 60_000);
      window.dispatchEvent(new Event("keydown"));
    }
    await vi.advanceTimersByTimeAsync(0);
    expect(rpc).toHaveBeenCalledTimes(1);
  });

  it("a failed request never throws and is reported as status 'failed'", async () => {
    rpc.mockResolvedValue({ ok: false, reason: "network" });
    const tracker = await loadPage();
    expect(tracker.getTrackingStatus()).toBe("failed");
  });

  it("recovers once from a session that belongs to another visitor", async () => {
    rpc.mockResolvedValueOnce({ ok: false, reason: "server", message: "analytics_session_mismatch" });
    const tracker = await loadPage();
    expect(rpc).toHaveBeenCalledTimes(2);
    expect(rpc.mock.calls[1][1].p_session_id).not.toBe(rpc.mock.calls[0][1].p_session_id);
    expect(tracker.getTrackingStatus()).toBe("tracking");
  });

  it("doesn't track with Do Not Track / GPC, automation, or in dev by default", async () => {
    const { trackingBlocker } = await import("@/lib/analytics/tracker");
    const prod = { PROD: true };
    expect(trackingBlocker({ doNotTrack: "1" }, prod)).toBe("opted-out");
    expect(trackingBlocker({ globalPrivacyControl: true }, prod)).toBe("opted-out");
    expect(trackingBlocker({ webdriver: true }, prod)).toBe("automated");
    expect(trackingBlocker({}, { PROD: false })).toBe("dev");
    expect(trackingBlocker({}, { PROD: false, VITE_ANALYTICS_TRACK_IN_DEV: "true" })).toBeNull();
    expect(trackingBlocker({}, prod)).toBeNull();
  });
});
