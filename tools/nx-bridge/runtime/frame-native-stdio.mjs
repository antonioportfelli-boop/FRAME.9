// Privileged local supervisor only. No listener, browser route, or dispatch.
import { createPrivateKey } from "node:crypto";
import { open } from "node:fs/promises";
import { createFrameIdentity } from "./frame-native-identity.mjs";

async function readLocalFile(path, limit, secret) {
  const file = await open(path, "r");
  const buffer = Buffer.alloc(limit + 1);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > limit ||
        (secret && process.platform !== "win32" && (stat.mode & 0o077) !== 0)) {
      throw Error("FRAME_HOST_FILE_DENIED");
    }
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await file.read(buffer, offset, buffer.length - offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset > limit) throw Error("FRAME_HOST_FILE_DENIED");
    return Buffer.from(buffer.subarray(0, offset));
  } finally {
    buffer.fill(0);
    await file.close();
  }
}

try {
  if (![4, 5].includes(process.argv.length)) throw Error("FRAME_HOST_ARGUMENTS");
  const config = JSON.parse(await readLocalFile(process.argv[2], 8192, false));
  const bytes = await readLocalFile(process.argv[3], 4096, true);
  let key;
  try { key = createPrivateKey(bytes); } finally { bytes.fill(0); }
  const runtime = createFrameIdentity(config, key, Date.now, process.argv[4]);
  const parts = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > 1024) throw Error("FRAME_CHALLENGE_LIMIT");
    parts.push(chunk);
  }
  const message = Buffer.concat(parts).toString("utf8");
  const request = JSON.parse(message);
  if (message !== JSON.stringify({ challenge: request?.challenge, expiresAt: request?.expiresAt }))
    throw Error("FRAME_CHALLENGE_NONCANONICAL");
  process.stdout.write(JSON.stringify(runtime.attest(request)) + "\n");
} catch {
  // Configuration and key paths or contents never enter diagnostics.
  process.stderr.write("FRAME_NATIVE_IDENTITY_DENIED\n");
  process.exitCode = 1;
}
