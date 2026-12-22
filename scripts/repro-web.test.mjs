import { test } from "node:test";
import assert from "node:assert/strict";
import {
  sourceDate,
  routeMetadata,
  rendererBinding,
  reproWebPlugin,
} from "./repro-web.mjs";

test("source epoch is explicit and independent of the current clock", () => {
  assert.equal(sourceDate("0"), "1970-01-01T00:00:00.000Z");
  assert.equal(sourceDate("1700000000"), "2023-11-14T22:13:20.000Z");
  for (const bad of [
    undefined,
    0,
    "0.5",
    "01",
    "-1",
    "1e10",
    "",
    "7 ",
    "9999999999999",
  ]) {
    assert.throws(() => sourceDate(bad), /SOURCE_DATE_EPOCH/);
  }
});

test("TanStack metadata loses only the checkout prefix", () => {
  const make = (root) =>
    'filePath:"' + root + '/src/routes/index.tsx",children:["/login"]';
  const expected = 'filePath:"src/routes/index.tsx",children:["/login"]';
  for (const root of ["/tmp/a", "/tmp/b/$&-test", "C:/build/root"]) {
    assert.equal(routeMetadata(make(root), root), expected);
  }
  assert.throws(() => routeMetadata(make("/other"), "/right"), /Unexpected/);
  assert.throws(
    () => routeMetadata(make("/a") + make("/b"), "/a"),
    /Unrecognized/,
  );
});

test("only the generated Nitro variable changes, the import and handler stay connected", () => {
  const make = (name) =>
    "const " +
    name +
    ' = h3.defineLazyEventHandler(() => import("/path/nitro/dist/runtime/internal/vite/ssr-renderer"));\nconst x = {handler:' +
    name +
    "}";
  const a = make("_lazy_012aBC");
  assert.equal(rendererBinding(a), make("_frame9SSR"));
  assert.equal(rendererBinding(make("_lazy_XyZ123")), rendererBinding(a));
  for (const bad of [
    a + "\n" + a,
    a + "_frame9SSR",
    a + "_lazy_012aBC",
    a.replace("handler:", "other:"),
    a.replace("ssr-renderer", "other"),
  ]) {
    assert.throws(() => rendererBinding(bad), /Unexpected/);
  }
});

test("reproducible mode skips ordinary source, user text and client modules", () => {
  const plugin = reproWebPlugin();
  assert.equal(plugin.apply, "build");
  for (const [name, id] of [
    ["ssr", "entry.ts"],
    ["client", "\0tanstack-start-manifest:v"],
    ["ssr", "#nitro/virtual/routing"],
  ]) {
    assert.equal(
      plugin.transform.call({ environment: { name } }, "unchanged", id),
      undefined,
    );
  }
});
