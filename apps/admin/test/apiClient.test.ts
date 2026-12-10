import { afterEach, describe, expect, it, vi } from "vitest";
import { apiFetch } from "../src/api/client.js";

function okResponse() {
  return { ok: true, status: 200, json: async () => ({ ok: true }) };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("apiFetch", () => {
  it("does not send a JSON content-type on a bodyless DELETE", async () => {
    const fetchMock = vi.fn().mockResolvedValue(okResponse());
    vi.stubGlobal("fetch", fetchMock);

    await apiFetch("/admin/branches/branch-1", { method: "DELETE" });

    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect(new Headers(init.headers).has("content-type")).toBe(false);
    expect(init.credentials).toBe("include");
    expect(init.method).toBe("DELETE");
  });

  it("does not send a JSON content-type on a bodyless POST", async () => {
    const fetchMock = vi.fn().mockResolvedValue(okResponse());
    vi.stubGlobal("fetch", fetchMock);

    await apiFetch("/admin/conversations/conv-1/resolve", { method: "POST" });

    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect(new Headers(init.headers).has("content-type")).toBe(false);
  });

  it("sends JSON content-type only when there is a body and preserves explicit headers", async () => {
    const fetchMock = vi.fn().mockResolvedValue(okResponse());
    vi.stubGlobal("fetch", fetchMock);

    await apiFetch("/admin/branches/branch-1", {
      method: "PUT",
      body: JSON.stringify({ active: false }),
      headers: { "x-test": "yes" },
    });

    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    const headers = new Headers(init.headers);
    expect(headers.get("content-type")).toBe("application/json");
    expect(headers.get("x-test")).toBe("yes");
  });

  it("returns undefined for a 204 response", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: true, status: 204, json: async () => ({}) }),
    );

    await expect(apiFetch("/admin/thing", { method: "DELETE" })).resolves.toBeUndefined();
  });
});
