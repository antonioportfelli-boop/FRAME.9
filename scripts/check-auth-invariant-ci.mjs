#!/usr/bin/env node
/**
 * Run the auth-build invariant against a real, short-lived Vite dev server.
 *
 * scripts/check-auth-invariant.mjs intentionally probes a live /__app-env
 * endpoint. Calling "npm run check:auth" without starting the dev server is
 * an invalid test setup and produces an indeterminate result (exit 2).
 */
import { spawn } from "node:child_process";
import { once } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";
import {
  buildAuthEnabled,
  compareAuthInvariant,
  probeDevAuthEnabled,
} from "./check-auth-invariant.mjs";
import { projectRoot } from "./with-app-env.mjs";

const DEV_URL = process.env.FRAME9_AUTH_DEV_URL || "http://127.0.0.1:8080";
const READY_TIMEOUT_MS = Number(process.env.FRAME9_AUTH_READY_TIMEOUT_MS || 45_000);
const POLL_INTERVAL_MS = 250;

function startDevServer() {
  // Use the same app-env wrapper and Vite entry point as package.json's "dev"
  // script. The wrapper forwards SIGTERM to Vite so both processes are cleaned.
  return spawn(
    process.execPath,
    [
      "scripts/with-app-env.mjs",
      process.execPath,
      "node_modules/vite/bin/vite.js",
      "dev",
      "--host",
      "127.0.0.1",
      "--port",
      "8080",
    ],
    {
      cwd: projectRoot(),
      env: process.env,
      stdio: "inherit",
      windowsHide: true,
    },
  );
}

async function stopChild(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  try {
    child.kill("SIGTERM");
  } catch {
    return;
  }
  await Promise.race([
    once(child, "exit").catch(() => undefined),
    sleep(5_000),
  ]);
  if (child.exitCode === null && child.signalCode === null) {
    try {
      child.kill("SIGKILL");
    } catch {
      // The process may have exited between the state check and kill.
    }
  }
}

async function main() {
  if (!Number.isSafeInteger(READY_TIMEOUT_MS) || READY_TIMEOUT_MS < 1_000 || READY_TIMEOUT_MS > 120_000) {
    throw new Error("FRAME9_AUTH_READY_TIMEOUT_MS must be an integer from 1000 to 120000");
  }

  const child = startDevServer();
  let childError = null;
  child.on("error", (error) => {
    childError = error;
  });

  try {
    const deadline = Date.now() + READY_TIMEOUT_MS;
    let devAuthEnabled = null;

    while (Date.now() < deadline) {
      if (childError) throw childError;
      if (child.exitCode !== null || child.signalCode !== null) {
        throw new Error("Vite dev server exited before /__app-env became available");
      }

      devAuthEnabled = await probeDevAuthEnabled(DEV_URL);
      if (devAuthEnabled !== null) break;
      await sleep(POLL_INTERVAL_MS);
    }

    if (devAuthEnabled === null) {
      throw new Error(`Vite dev server did not expose /__app-env within ${READY_TIMEOUT_MS}ms`);
    }

    const result = compareAuthInvariant({
      devAuthEnabled,
      buildAuthEnabled: buildAuthEnabled(),
    });
    if (result.status !== "ok") {
      console.error(result.message);
      process.exitCode = result.status === "diverged" ? 1 : 2;
      return;
    }

    console.log(result.message);
  } finally {
    await stopChild(child);
  }
}

main().catch((error) => {
  console.error("[auth-invariant-ci]", error?.stack || error?.message || error);
  process.exitCode = 2;
});
