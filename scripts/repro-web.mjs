import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isMainModule, projectRoot } from "./with-app-env.mjs";

export function sourceDate(epoch) {
  if (typeof epoch !== "string" || !/^(?:0|[1-9]\d{0,11})$/.test(epoch)) {
    throw new Error("Provide SOURCE_DATE_EPOCH in whole seconds");
  }
  return new Date(Number(epoch) * 1000).toISOString();
}

// Only generated route metadata is relative. Imports and route URLs stay intact.
export function routeMetadata(code, root) {
  const prefix = JSON.stringify(
    root.replaceAll("\\", "/") + "/src/routes/",
  ).slice(1, -1);
  const marker = 'filePath:"' + prefix;
  if (!code.includes(marker))
    throw new Error("Unexpected TanStack route metadata");
  const result = code.replaceAll(marker, 'filePath:"src/routes/');
  if (result.includes(prefix) || /filePath:(?!"src\/routes\/)/.test(result)) {
    throw new Error("Unrecognized route path");
  }
  return result;
}

// Nitro derives this local symbol from the absolute path. Match only the
// pinned plugin's SSR renderer binding and reference, before chunk hashing.
export function rendererBinding(code) {
  const matches = [
    ...code.matchAll(
      /^const (_lazy_\w+) = h3\.defineLazyEventHandler\(\(\) => import\("[^"\n]*\/nitro\/dist\/runtime\/internal\/vite\/ssr-renderer"\)\);$/gm,
    ),
  ];
  if (matches.length !== 1 || code.includes("_frame9SSR")) {
    throw new Error("Unexpected Nitro renderer declaration");
  }
  const symbol = matches[0][1];
  if (
    code.split(symbol).length !== 3 ||
    !code.includes("handler:" + symbol + "}")
  ) {
    throw new Error("Unexpected Nitro renderer references");
  }
  return code.replaceAll(symbol, "_frame9SSR");
}

export function reproWebPlugin() {
  let root;
  return {
    name: "frame9:reproducible-web",
    apply: "build",
    enforce: "post",
    configResolved(config) {
      root = config.root;
    },
    transform(code, id) {
      if (
        this.environment.name === "ssr" &&
        id === "\0tanstack-start-manifest:v"
      ) {
        return routeMetadata(code, root);
      }
      if (
        this.environment.name === "nitro" &&
        id === "#nitro/virtual/routing"
      ) {
        return rendererBinding(code);
      }
    },
  };
}

if (isMainModule(import.meta.url)) {
  const root = projectRoot();
  const date = sourceDate(process.env.SOURCE_DATE_EPOCH);
  execFileSync(
    process.execPath,
    [
      "scripts/with-app-env.mjs",
      "node",
      "node_modules/vite/bin/vite.js",
      "build",
    ],
    {
      cwd: root,
      env: { ...process.env, FRAME9_REPRO_WEB: "1" },
      stdio: "inherit",
    },
  );
  // Nitro emits this metadata after the compiled hook. Keep all other
  // fields and every executable asset produced by Vite untouched.
  const path = join(root, ".vercel/output/nitro.json");
  const info = JSON.parse(readFileSync(path, "utf8"));
  if (
    info.preset !== "vercel" ||
    new Date(info.date).toISOString() !== info.date
  ) {
    throw new Error("Unexpected Nitro build metadata");
  }
  writeFileSync(path, JSON.stringify({ ...info, date }, null, 2));
}
