import { describe, expect, it } from "vitest";
import { parseVisitorStats, type StatsResult } from "@/lib/analytics/stats";
import { formatVisitorStats, sparkline, timeAgo } from "@/retro/desktop/terminal/whoWasHere";
import { SAMPLE_STATS } from "../analytics/fixtures";

const NOW = new Date("2026-11-16T12:00:00Z");
const ok = (raw: object): StatsResult => ({ status: "ok", stats: parseVisitorStats(raw)! });
const text = (result: StatsResult, tracking: Parameters<typeof formatVisitorStats>[2] = "tracking") =>
  formatVisitorStats(result, NOW, tracking)
    .map((l) => l.text)
    .join("\n");

describe("who_was_here output", () => {
  it("shows real totals, today, the week, and the caller", () => {
    const out = text(ok(SAMPLE_STATS));
    expect(out).toContain("12 visitors, 30 visits");
    expect(out).toContain("3 visitors, 4 visits (1 new, 2 returning)");
    expect(out).toMatch(/past 2 days\s+▅█\s+peak 4 visits\/day/);
    expect(out).toContain("someone else, 1 hour ago");
    expect(out).toContain("visitor #7 · visit 2");
  });

  it("uses singular words for 1", () => {
    const out = text(ok({ ...SAMPLE_STATS, total_visitors: 1, total_visits: 1 }));
    expect(out).toContain("1 visitor, 1 visit");
  });

  it("handles an empty database without inventing numbers", () => {
    const empty = { ...SAMPLE_STATS, total_visitors: 0, total_visits: 0, visitors_today: 0, visits_today: 0, new_visitors_today: 0, first_visit_at: null, last_visit_at: null, daily: [], you: null };
    expect(text(ok(empty))).toContain("the log is empty");
    expect(text(ok(empty))).not.toMatch(/\d+ visitor/);
    expect(text(ok(empty), "dev")).toContain("not counted (development build)");
  });

  it("explains why the caller isn't counted", () => {
    const noYou = { ...SAMPLE_STATS, you: null };
    expect(text(ok(noYou), "opted-out")).toContain("Do Not Track");
    expect(text(ok(noYou), "tracking")).toContain("still being recorded");
  });

  it("reports unconfigured and failure states as messages, not numbers", () => {
    expect(text({ status: "unconfigured" })).toContain("isn't connected");
    expect(text({ status: "error", reason: "timeout" })).toContain("didn't answer in time");
    expect(text({ status: "error", reason: "network" })).toContain("couldn't reach");
    expect(text({ status: "error", reason: "server" })).toContain("returned an error");
    expect(formatVisitorStats({ status: "error", reason: "network" }, NOW)[0].kind).toBe("error");
  });
});

describe("helpers", () => {
  it("sparkline scales to the peak; zero days are the lowest bar", () => {
    expect(sparkline([0, 0, 0])).toBe("▁▁▁");
    expect(sparkline([0, 1, 10])).toBe("▁▃█");
  });

  it("timeAgo", () => {
    expect(timeAgo(new Date(NOW.getTime() - 20_000), NOW)).toBe("just now");
    expect(timeAgo(new Date(NOW.getTime() - 60_000), NOW)).toBe("1 minute ago");
    expect(timeAgo(new Date(NOW.getTime() - 3 * 3600_000), NOW)).toBe("3 hours ago");
    expect(timeAgo(new Date(NOW.getTime() - 2 * 86400_000), NOW)).toBe("2 days ago");
    expect(timeAgo(new Date("2026-01-02T12:00:00Z"), NOW)).toMatch(/^on Jan 2, 2026$/);
  });
});
