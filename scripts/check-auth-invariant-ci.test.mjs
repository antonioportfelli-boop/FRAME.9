import assert from "node:assert/strict";
import test from "node:test";
import { waitForDevAuthEnabled } from "./check-auth-invariant-ci.mjs";

test("auth probe uses the dev instance value and preserves explicit false", async () => {
  let requests = 0;
  const value = await waitForDevAuthEnabled("http://127.0.0.1:12345", {
    timeoutMs: 1_000,
    fetchImpl: async (url, options) => {
      requests += 1;
      assert.match(url, /\/__app-env$/);
      assert.ok(options.signal instanceof AbortSignal);
      return new Response(JSON.stringify({ VITE_AUTH_ENABLED: "false" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    },
  });

  assert.equal(value, false);
  assert.equal(requests, 1);
});

test("auth probe retries unavailable endpoint before accepting the owned instance", async () => {
  let requests = 0;
  const value = await waitForDevAuthEnabled("http://127.0.0.1:12345", {
    timeoutMs: 1_000,
    intervalMs: 1,
    fetchImpl: async () => {
      requests += 1;
      if (requests === 1) return new Response("not ready", { status: 503 });
      return new Response(JSON.stringify({ VITE_AUTH_ENABLED: "true" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    },
  });

  assert.equal(value, true);
  assert.equal(requests, 2);
});

test("auth probe enforces a deadline while a request is stalled", async () => {
  const started = Date.now();
  await assert.rejects(
    waitForDevAuthEnabled("http://127.0.0.1:12345", {
      timeoutMs: 1_000,
      probeTimeoutMs: 20,
      intervalMs: 5,
      fetchImpl: async (_url, { signal }) => new Promise((_resolve, reject) => {
        if (signal.aborted) {
          reject(signal.reason);
          return;
        }
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      }),
    }),
    /did not expose \/__app-env within 1000ms/,
  );
  assert.ok(Date.now() - started < 1_500);
});

test("auth probe rejects invalid timeout settings", async () => {
  await assert.rejects(
    waitForDevAuthEnabled("http://127.0.0.1:12345", { timeoutMs: 0 }),
    /timeoutMs must be an integer/,
  );
});
