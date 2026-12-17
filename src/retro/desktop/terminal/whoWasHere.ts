import { fetchVisitorStats, type StatsResult, type VisitorStats } from "@/lib/analytics/stats";
import { getTrackingStatus, type TrackingStatus } from "@/lib/analytics/tracker";
import type { LineKind, TerminalLine } from "./commands";

// `who_was_here`: live visitor stats from Supabase. The command prints a loading line straight
// away; TerminalApp then awaits `loadWhoWasHere()` and appends what it returns.

export const WHO_WAS_HERE_LOADING = "querying the visitor log...";

const line = (text: string, kind: LineKind = "output"): TerminalLine => ({ text, kind });
const plural = (n: number, word: string) => `${n.toLocaleString("en-US")} ${word}${n === 1 ? "" : "s"}`;
const row = (label: string, value: string) => line(`  ${label.padEnd(12)}${value}`);

export const formatDate = (d: Date) => d.toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" });

export function timeAgo(then: Date, now: Date): string {
  const seconds = Math.max(0, Math.round((now.getTime() - then.getTime()) / 1000));
  if (seconds < 60) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${plural(minutes, "minute")} ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${plural(hours, "hour")} ago`;
  const days = Math.round(hours / 24);
  if (days < 30) return `${plural(days, "day")} ago`;
  return `on ${formatDate(then)}`;
}

const BARS = "▁▂▃▄▅▆▇█";
/** One bar per value; 0 is the lowest bar, any non-zero day is at least the second. */
export function sparkline(values: number[]): string {
  const max = Math.max(0, ...values);
  return values.map((v) => (v === 0 || max === 0 ? BARS[0] : BARS[1 + Math.round((v / max) * (BARS.length - 2))])).join("");
}

const NOT_COUNTED: Partial<Record<TrackingStatus, string>> = {
  dev: "not counted (development build)",
  "opted-out": "not counted (Do Not Track / Global Privacy Control is on)",
  automated: "not counted (automated browser)",
  "no-storage": "not counted (this browser blocks site storage)",
  failed: "not counted (recording your visit failed)",
  unconfigured: "not counted",
};

function youLine(stats: VisitorStats, tracking: TrackingStatus): TerminalLine {
  if (stats.you) {
    const { visitorNumber, visits, firstVisitAt } = stats.you;
    return row("you", `visitor #${visitorNumber} · visit ${visits} · first here ${formatDate(firstVisitAt)}`);
  }
  return line(`  ${"you".padEnd(12)}${NOT_COUNTED[tracking] ?? "not in the log yet (your visit is still being recorded)"}`, "muted");
}

export function formatVisitorStats(result: StatsResult, now = new Date(), tracking: TrackingStatus = getTrackingStatus()): TerminalLine[] {
  switch (result.status) {
    case "unconfigured":
      return [line("who_was_here: the visitor log isn't connected on this build.", "muted")];
    case "error":
      return [
        line(
          result.reason === "timeout"
            ? "who_was_here: the visitor log didn't answer in time. try again in a moment."
            : result.reason === "network"
              ? "who_was_here: couldn't reach the visitor log (offline?). try again later."
              : "who_was_here: the visitor log returned an error. try again later.",
          "error",
        ),
      ];
  }

  const { stats } = result;
  const out: TerminalLine[] = [line("who_was_here: visitor log", "heading")];

  if (stats.totalVisitors === 0) {
    out.push(line("  the log is empty: no visits recorded yet.", "muted"));
    if (!stats.you && NOT_COUNTED[tracking]) out.push(youLine(stats, tracking));
    return out;
  }

  out.push(row("all time", `${plural(stats.totalVisitors, "visitor")}, ${plural(stats.totalVisits, "visit")}`));
  out.push(
    row(
      "today (UTC)",
      stats.visitorsToday === 0
        ? "no visits yet"
        : `${plural(stats.visitorsToday, "visitor")}, ${plural(stats.visitsToday, "visit")} ` +
            `(${stats.newVisitorsToday} new, ${stats.returningVisitorsToday} returning)`,
    ),
  );
  if (stats.daily.length) {
    const peak = Math.max(...stats.daily.map((d) => d.visits));
    out.push(row(`past ${stats.daily.length} days`, `${sparkline(stats.daily.map((d) => d.visits))}  peak ${plural(peak, "visit")}/day`));
  }
  if (stats.firstVisitAt) out.push(row("since", formatDate(stats.firstVisitAt)));
  if (stats.lastVisitAt) out.push(row("last seen", `someone else, ${timeAgo(stats.lastVisitAt, now)}`));
  out.push(youLine(stats, tracking));
  out.push(line("  no IPs or personal data stored. a visit ends after 30 idle min.", "muted"));
  return out;
}

export async function loadWhoWasHere(): Promise<TerminalLine[]> {
  return formatVisitorStats(await fetchVisitorStats());
}
