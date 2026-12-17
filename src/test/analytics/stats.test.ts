import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase/rpc", () => ({ callRpc: vi.fn() }));

import { callRpc } from "@/lib/supabase/rpc";
import { fetchVisitorStats, parseVisitorStats } from "@/lib/analytics/stats";
import { STORAGE_KEYS } from "@/lib/analytics/identity";
import { listGuestbookEntries, signGuestbook } from "@/lib/guestbook";
import { SAMPLE_STATS } from "./fixtures";

const rpc = vi.mocked(callRpc);

describe("parseVisitorStats", () => {
  it("maps the database JSON and derives returning visitors", () => {
    const s = parseVisitorStats(SAMPLE_STATS)!;
    expect(s.totalVisitors).toBe(12);
    expect(s.returningVisitorsToday).toBe(2);
    expect(s.daily).toHaveLength(2);
    expect(s.you).toEqual({ visitorNumber: 7, visits: 2, firstVisitAt: new Date("2026-11-10T09:00:00Z") });
    expect(s.lastVisitAt?.toISOString()).toBe("2026-11-16T11:00:00.000Z");
  });

  it("accepts an empty database (zeros, null timestamps, no 'you')", () => {
    const s = parseVisitorStats({ ...SAMPLE_STATS, total_visitors: 0, total_visits: 0, visitors_today: 0, visits_today: 0, new_visitors_today: 0, first_visit_at: null, last_visit_at: null, you: null })!;
    expect(s.totalVisitors).toBe(0);
    expect(s.firstVisitAt).toBeNull();
    expect(s.you).toBeNull();
  });

  it("rejects malformed responses instead of showing wrong numbers", () => {
    expect(parseVisitorStats(null)).toBeNull();
    expect(parseVisitorStats({ ...SAMPLE_STATS, total_visitors: -1 })).toBeNull();
    expect(parseVisitorStats({ ...SAMPLE_STATS, total_visits: "lots" })).toBeNull();
    expect(parseVisitorStats({ ...SAMPLE_STATS, generated_at: undefined })).toBeNull();
    expect(parseVisitorStats({ ...SAMPLE_STATS, daily: [{ day: "x" }] })).toBeNull();
  });
});

describe("fetchVisitorStats", () => {
  beforeEach(() => {
    rpc.mockReset();
    localStorage.clear();
  });

  it("passes this browser's visitor ID (only if it has one)", async () => {
    rpc.mockResolvedValue({ ok: true, data: SAMPLE_STATS });
    await fetchVisitorStats();
    expect(rpc).toHaveBeenLastCalledWith("get_visitor_stats", {}, {});
    localStorage.setItem(STORAGE_KEYS.visitor, "11111111-1111-4111-8111-111111111111");
    await fetchVisitorStats();
    expect(rpc).toHaveBeenLastCalledWith("get_visitor_stats", { p_visitor_id: "11111111-1111-4111-8111-111111111111" }, {});
  });

  it("maps failures", async () => {
    rpc.mockResolvedValueOnce({ ok: false, reason: "unconfigured" });
    expect(await fetchVisitorStats()).toEqual({ status: "unconfigured" });
    rpc.mockResolvedValueOnce({ ok: false, reason: "timeout" });
    expect(await fetchVisitorStats()).toEqual({ status: "error", reason: "timeout" });
    rpc.mockResolvedValueOnce({ ok: true, data: { nope: 1 } });
    expect(await fetchVisitorStats()).toEqual({ status: "error", reason: "invalid-response" });
  });
});

describe("guestbook client", () => {
  beforeEach(() => {
    rpc.mockReset();
    localStorage.clear();
  });

  it("needs a tracked visitor to sign", async () => {
    expect(await signGuestbook("ana", "hi")).toEqual({ status: "error", reason: "not-tracked" });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("maps database errors to reasons", async () => {
    localStorage.setItem(STORAGE_KEYS.visitor, "11111111-1111-4111-8111-111111111111");
    rpc.mockResolvedValueOnce({ ok: false, reason: "server", message: "guestbook_rate_limited" });
    expect(await signGuestbook("ana", "hi")).toEqual({ status: "error", reason: "rate-limited" });
    rpc.mockResolvedValueOnce({ ok: true, data: { id: 3, name: "ana", message: "hi", created_at: "2026-11-16T12:00:00Z" } });
    const ok = await signGuestbook("ana", "hi");
    expect(ok.status).toBe("ok");
  });

  it("lists entries and rejects malformed rows", async () => {
    rpc.mockResolvedValueOnce({ ok: true, data: [{ id: 2, name: "bo", message: "hey", created_at: "2026-11-16T12:00:00Z" }] });
    const list = await listGuestbookEntries({ limit: 5 });
    expect(list).toMatchObject({ status: "ok", entries: [{ id: 2, name: "bo" }] });
    expect(rpc).toHaveBeenLastCalledWith("get_guestbook_entries", { p_limit: 5, p_before_id: null });
    rpc.mockResolvedValueOnce({ ok: true, data: [{ id: "x" }] });
    expect(await listGuestbookEntries()).toEqual({ status: "error", reason: "invalid-response" });
  });
});
