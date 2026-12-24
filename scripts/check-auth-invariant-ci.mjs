#!/usr/bin/env node
/**
 * Verify the dev/build auth invariant against the exact Vite server instance
 * owned by this process. No caller-supplied URL or pre-existing port is trusted.
 */
import { createServer } from "vite";
import { setTimeout as sleep } from "node:timers/promises";
import {
  buildAuthEnabled,
  compareAuthInvariant,
  probeDevAuthEnabled,
} from "./check-auth-invariant.mjs";
import { mergeAppEnv, projectRoot, readAppEnv } from "./with-app-env.mjs";

const READY_TIMEOUT_MS = Number(process.env.FRAME9_AUTH_READY_TIMEOUT_MS || 45_000);
const PROBE_TIMEOUT_MS = 1_000;
const POLL_INTERVAL_MS = 100;

export async function waitForDevAuthEnabled(
  devUrl,
  {
    timeoutMs = 45_000,
    probeTimeoutMs = PROBE_TIMEOUT_MS,
    intervalMs = POLL_INTERVAL_MS,
    probe = probeDevAuthEnabled,
    fetchImpl = fetch,
    pause = sleep,
    now = Date.now,
  } = {},
) {
  for (const [name, value, min, max] of [
    ["timeoutMs", timeoutMs, 1_000, 120_000],
    ["probeTimeoutMs", probeTimeoutMs, 1, 10_000],
    ["intervalMs", intervalMs, 1, 5_000],
  ]) {
    if (!Number.isSafeInteger(value) || value < min || value > max) {
      throw new Error(`${name} must be an integer from ${min} to ${max}`);
    }
  }

  const deadline = now() + timeoutMs;
  while (now() < deadline) {
    const remaining = deadline - now();
    const controller = new AbortController();
    const probeTimer = setTimeout(
      () => controller.abort(new Error("auth endpoint probe timed out")),
      Math.max(1, Math.min(probeTimeoutMs, remaining)),
    );

    let observed = null;
    try {
      observed = await probe(
        devUrl,
        (url) => fetchImpl(url, { signal: controller.signal }),
      );
    } catch {
      observed = null;
    } finally {
      clearTimeout(probeTimer);
    }

    // Do not accept a response that arrived after the overall deadline.
    if (observed !== null) {
      if (now() < deadline) return observed;
      break;
    }

    const remainingAfterProbe = deadline - now();
    if (remainingAfterProbe <= 0) break;
    await pause(Math.min(intervalMs, remainingAfterProbe));
  }

  throw new Error(`Vite dev server did not expose /__app-env within ${timeoutMs}ms`);
}

async function main() {
  if (!Number.isSafeInteger(READY_TIMEOUT_MS) || READY_TIMEOUT_MS < 1_000 || READY_TIMEOUT_MS > 120_000) {
    throw new Error("FRAME9_AUTH_READY_TIMEOUT_MS must be an integer from 1000 to 120000");
  }

  const root = projectRoot();
  const mergedEnv = mergeAppEnv(readAppEnv(root), process.env);
  for (const [key, value] of Object.entries(mergedEnv)) {
    if (key.startsWith("VITE_") && typeof value === "string") {
      process.env[key] = value;
    }
  }

  // Let Vite choose an unused ephemeral port and retain the actual server
  // handle. This prevents a stale listener or URL override from satisfying
  // the check before the server created for this run has successfully bound.
  const server = await createServer({
    root,
    logLevel: "error",
    server: {
      host: "127.0.0.1",
      port: 0,
      strictPort: true,
    },
  });

  try {
    await server.listen();
    const address = server.httpServer?.address();
    if (!address || typeof address === "string" || !Number.isInteger(address.port)) {
      throw new Error("Vite did not expose the bound loopback server address");
    }

    const devUrl = `http://127.0.0.1:${address.port}`;
    const devAuthEnabled = await waitForDevAuthEnabled(devUrl, {
      timeoutMs: READY_TIMEOUT_MS,
    });
    const result = compareAuthInvariant({
      devAuthEnabled,
      buildAuthEnabled: buildAuthEnabled(root, process.env),
    });

    if (result.status !== "ok") {
      console.error(result.message);
      process.exitCode = result.status === "diverged" ? 1 : 2;
      return;
    }

    console.log(result.message);
  } finally {
    await server.close();
  }
}

if (import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  main().catch((error) => {
    console.error("[auth-invariant-ci]", error?.stack || error?.message || error);
    process.exitCode = 2;
  });
}
