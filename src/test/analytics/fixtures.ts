/** Shape of `public.get_visitor_stats` output (supabase/migrations/20261116000000_visitor_analytics.sql). */
export const SAMPLE_STATS = {
  total_visitors: 12,
  total_visits: 30,
  visitors_today: 3,
  visits_today: 4,
  new_visitors_today: 1,
  first_visit_at: "2026-11-01T10:00:00+00:00",
  last_visit_at: "2026-11-16T11:00:00+00:00",
  day_starts_at: "2026-11-16T00:00:00+00:00",
  daily: [
    { day: "2026-11-15", visitors: 2, visits: 2 },
    { day: "2026-11-16", visitors: 3, visits: 4 },
  ],
  you: { visitor_number: 7, visits: 2, first_visit_at: "2026-11-10T09:00:00+00:00" },
  generated_at: "2026-11-16T12:00:00+00:00",
};
