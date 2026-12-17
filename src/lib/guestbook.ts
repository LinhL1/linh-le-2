// Guestbook API (backend: supabase/migrations/*_guestbook.sql, docs: docs/BACKEND.md).
// There is no guestbook UI yet; this is the client a future window or terminal command would use.

import { getStorage, readVisitorId } from "@/lib/analytics/identity";
import { callRpc, type RpcFailureReason } from "@/lib/supabase/rpc";

/** Must match the CHECK constraints in the migration. */
export const GUESTBOOK_LIMITS = { name: 40, message: 280 } as const;

export interface GuestbookEntry {
  id: number;
  name: string;
  message: string;
  createdAt: Date;
}

export type GuestbookListResult =
  | { status: "ok"; entries: GuestbookEntry[] }
  | { status: "unconfigured" }
  | { status: "error"; reason: Exclude<RpcFailureReason, "unconfigured"> | "invalid-response" };

export type SignFailureReason =
  | RpcFailureReason
  | "not-tracked" // this browser has no visitor record (tracking off, blocked, or not sent yet)
  | "invalid-name"
  | "invalid-message"
  | "rate-limited"
  | "invalid-response";

export type SignResult = { status: "ok"; entry: GuestbookEntry } | { status: "error"; reason: SignFailureReason };

function parseEntry(raw: unknown): GuestbookEntry | null {
  const r = raw as Record<string, unknown> | null;
  const id = Number(r?.id);
  const createdAt = new Date(String(r?.created_at));
  if (!Number.isSafeInteger(id) || typeof r?.name !== "string" || typeof r?.message !== "string") return null;
  if (Number.isNaN(createdAt.getTime())) return null;
  return { id, name: r.name, message: r.message, createdAt };
}

/** Visible entries, newest first. Pass the last entry's id as `beforeId` to get the next page. */
export async function listGuestbookEntries({ limit = 20, beforeId }: { limit?: number; beforeId?: number } = {}): Promise<GuestbookListResult> {
  const result = await callRpc<unknown[]>("get_guestbook_entries", { p_limit: limit, p_before_id: beforeId ?? null });
  if (!result.ok) return result.reason === "unconfigured" ? { status: "unconfigured" } : { status: "error", reason: result.reason };
  if (!Array.isArray(result.data)) return { status: "error", reason: "invalid-response" };
  const entries = result.data.map(parseEntry);
  return entries.every(Boolean) ? { status: "ok", entries } : { status: "error", reason: "invalid-response" };
}

const SERVER_ERRORS: Record<string, SignFailureReason> = {
  guestbook_unknown_visitor: "not-tracked",
  guestbook_invalid_name: "invalid-name",
  guestbook_invalid_message: "invalid-message",
  guestbook_rate_limited: "rate-limited",
};

/** Signs as this browser's visitor. The database trims, validates and rate-limits (1 per 10 min). */
export async function signGuestbook(name: string, message: string): Promise<SignResult> {
  const visitorId = readVisitorId(getStorage());
  if (!visitorId) return { status: "error", reason: "not-tracked" };
  const result = await callRpc<unknown>("sign_guestbook", { p_visitor_id: visitorId, p_name: name, p_message: message });
  if (!result.ok) return { status: "error", reason: SERVER_ERRORS[result.message ?? ""] ?? result.reason };
  const entry = parseEntry(result.data);
  return entry ? { status: "ok", entry } : { status: "error", reason: "invalid-response" };
}
