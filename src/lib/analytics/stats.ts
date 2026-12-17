import { callRpc, type RpcFailureReason } from "@/lib/supabase/rpc";
import { getStorage, readVisitorId } from "./identity";

export interface DailyVisits {
  /** UTC calendar day, "YYYY-MM-DD". */
  day: string;
  visitors: number;
  visits: number;
}

/** Aggregates returned by `public.get_visitor_stats` (supabase/migrations). Days are UTC days. */
export interface VisitorStats {
  totalVisitors: number;
  totalVisits: number;
  visitorsToday: number;
  visitsToday: number;
  newVisitorsToday: number;
  /** visitorsToday − newVisitorsToday: people whose first visit was on an earlier day. */
  returningVisitorsToday: number;
  /** The very first recorded visit, or null for an empty database. */
  firstVisitAt: Date | null;
  /** Most recent activity by anyone *other than* the caller. */
  lastVisitAt: Date | null;
  /** The last 7 UTC days, oldest first, today last. */
  daily: DailyVisits[];
  /** The caller's own record, if their browser has been counted. */
  you: { visitorNumber: number; visits: number; firstVisitAt: Date } | null;
  generatedAt: Date;
}

export type StatsResult =
  | { status: "ok"; stats: VisitorStats }
  | { status: "unconfigured" }
  | { status: "error"; reason: Exclude<RpcFailureReason, "unconfigured"> | "invalid-response" };

const count = (v: unknown): number | null => {
  const n = typeof v === "string" && /^\d+$/.test(v) ? Number(v) : v;
  return typeof n === "number" && Number.isInteger(n) && n >= 0 ? n : null;
};

const date = (v: unknown): Date | null => {
  if (typeof v !== "string") return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
};

/** Validates the JSON from the database. Returns null if anything required is missing or malformed. */
export function parseVisitorStats(raw: unknown): VisitorStats | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;

  const totalVisitors = count(r.total_visitors);
  const totalVisits = count(r.total_visits);
  const visitorsToday = count(r.visitors_today);
  const visitsToday = count(r.visits_today);
  const newVisitorsToday = count(r.new_visitors_today);
  const generatedAt = date(r.generated_at);
  if ([totalVisitors, totalVisits, visitorsToday, visitsToday, newVisitorsToday].includes(null) || !generatedAt) {
    return null;
  }

  const daily: DailyVisits[] = [];
  for (const d of Array.isArray(r.daily) ? r.daily : []) {
    const visitors = count(d?.visitors);
    const visits = count(d?.visits);
    if (typeof d?.day !== "string" || visitors === null || visits === null) return null;
    daily.push({ day: d.day, visitors, visits });
  }

  let you: VisitorStats["you"] = null;
  if (r.you && typeof r.you === "object") {
    const y = r.you as Record<string, unknown>;
    const visitorNumber = count(y.visitor_number);
    const visits = count(y.visits);
    const firstVisitAt = date(y.first_visit_at);
    if (visitorNumber !== null && visits !== null && firstVisitAt) you = { visitorNumber, visits, firstVisitAt };
  }

  return {
    totalVisitors,
    totalVisits,
    visitorsToday,
    visitsToday,
    newVisitorsToday,
    returningVisitorsToday: Math.max(0, visitorsToday - newVisitorsToday),
    firstVisitAt: date(r.first_visit_at),
    lastVisitAt: date(r.last_visit_at),
    daily,
    you,
    generatedAt,
  };
}

/** Fetches the public aggregates. Never throws. Includes a "you" block when this browser has an ID. */
export async function fetchVisitorStats(options: { timeoutMs?: number } = {}): Promise<StatsResult> {
  const visitorId = readVisitorId(getStorage());
  const result = await callRpc<unknown>("get_visitor_stats", visitorId ? { p_visitor_id: visitorId } : {}, options);
  if (!result.ok) return result.reason === "unconfigured" ? { status: "unconfigured" } : { status: "error", reason: result.reason };
  const stats = parseVisitorStats(result.data);
  return stats ? { status: "ok", stats } : { status: "error", reason: "invalid-response" };
}
