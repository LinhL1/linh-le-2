import { beforeEach, describe, expect, it, vi } from "vitest";

const rpcMock = vi.fn();
vi.mock("@/lib/supabase/client", () => ({
  isSupabaseConfigured: true,
  getSupabase: vi.fn(async () => ({ rpc: rpcMock })),
}));

import { callRpc } from "@/lib/supabase/rpc";

/** Mimics supabase-js: rpc() returns a builder with abortSignal() that resolves to { data, error, status }. */
const respond = (fn: (signal: AbortSignal) => Promise<object>) =>
  rpcMock.mockImplementation(() => ({ abortSignal: (signal: AbortSignal) => fn(signal) }));

describe("callRpc", () => {
  beforeEach(() => rpcMock.mockReset());

  it("returns data on success", async () => {
    respond(async () => ({ data: { n: 1 }, error: null, status: 200 }));
    expect(await callRpc("f", { a: 1 })).toEqual({ ok: true, data: { n: 1 } });
    expect(rpcMock).toHaveBeenCalledWith("f", { a: 1 });
  });

  // Shapes below were observed from supabase-js 2.119 (see docs/BACKEND.md → Verification).
  it("maps a fetch failure (status 0) to network", async () => {
    respond(async () => ({ data: null, error: { message: "TypeError: fetch failed", code: "" }, status: 0 }));
    expect(await callRpc("f")).toMatchObject({ ok: false, reason: "network" });
  });

  it("maps a raised database exception to server, keeping its message", async () => {
    respond(async () => ({ data: null, error: { message: "guestbook_rate_limited", code: "P0001" }, status: 400 }));
    expect(await callRpc("f")).toEqual({ ok: false, reason: "server", message: "guestbook_rate_limited" });
  });

  it("times out", async () => {
    respond(
      (signal) =>
        new Promise((resolve) =>
          signal.addEventListener("abort", () => resolve({ data: null, error: { message: "AbortError" }, status: 0 })),
        ),
    );
    expect(await callRpc("f", {}, { timeoutMs: 20 })).toEqual({ ok: false, reason: "timeout" });
  });

  it("never throws", async () => {
    // Throw from a plain function (Vitest reports errors thrown directly by a vi.fn implementation).
    respond(() => {
      throw new Error("boom");
    });
    expect(await callRpc("f")).toEqual({ ok: false, reason: "network" });
  });
});
