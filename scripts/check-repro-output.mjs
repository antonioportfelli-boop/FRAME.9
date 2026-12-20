// Exercise the generated server in memory. An invalid DB target rules out
// accidentally depending on a live application database during this check.
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { projectRoot } from "./with-app-env.mjs";

process.env.DATABASE_URL = "postgres://frame9:unused@127.0.0.1:9/none";
const server = join(projectRoot(), ".vercel/output/functions/__server.func");
const manifests = readdirSync(server).filter((name) =>
  /^_tanstack-start-manifest_v-.*\.mjs$/.test(name),
);
assert.equal(manifests.length, 1);
const { tsrStartManifest } = await import(
  pathToFileURL(join(server, manifests[0]))
);
const { routes } = tsrStartManifest();
assert.ok(routes.__root__.children.includes("/api/auth/$"));
assert.ok(routes.__root__.children.includes("/login"));
for (const route of Object.values(routes)) {
  assert.match(route.filePath, /^src\/routes\//);
}
const { default: app } = await import(pathToFileURL(join(server, "index.mjs")));
for (const route of ["/", "/login"]) {
  const res = await app.fetch(
    new Request("http://localhost:8080" + route, {
      headers: { accept: "text/html" },
    }),
  );
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type"), /^text\/html/);
  const html = await res.text();
  assert.match(html, /<script[^>]+src="\/assets\//);
  assert.ok(!html.includes(projectRoot()));
}
console.log("SSR passed for / and /login");
