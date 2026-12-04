// npm pack, install the tarball into a scratch consumer, then import (ESM), require (CJS) and typecheck both.
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const pkgDir = fileURLToPath(new URL("..", import.meta.url));
const require = createRequire(import.meta.url);
const tsc = require.resolve("typescript/bin/tsc");
const work = mkdtempSync(join(tmpdir(), "mxf-sdk-pack-"));

const REQUIRED = ["package.json", "README.md", "LICENSE", "dist/index.js", "dist/index.cjs", "dist/index.d.ts", "dist/index.d.cts"];
const EXPORTS = ["MxForwarder", "createClient", "Inbox", "getCode", "getLink", "isValidTag", "assertTag", "uniqueTag", "MxfError", "WaitTimeoutError", "UnexpectedEmailError", "verifyWebhook"];

function fail(msg) {
  console.error(`pack-smoke: ${msg}`);
  process.exitCode = 1;
}

try {
  // Built first so the prepack build's log can't mix into npm's JSON.
  execFileSync("npm", ["run", "build", "--silent"], { cwd: pkgDir, stdio: ["ignore", "ignore", "inherit"] });
  const out = execFileSync("npm", ["pack", "--json", "--ignore-scripts", "--pack-destination", work], { cwd: pkgDir, encoding: "utf8" });
  const [packed] = JSON.parse(out);
  const files = packed.files.map((f) => f.path);
  for (const f of REQUIRED) if (!files.includes(f)) fail(`missing ${f} in the tarball`);
  for (const f of files) if (/^(src|test|scripts|examples)\//.test(f) || f.startsWith("tsup.config")) fail(`${f} should not be published`);

  const manifest = JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8"));
  if (Object.keys(manifest.dependencies ?? {}).length) fail("runtime dependencies found: the SDK is fetch-only");
  if (manifest.private) fail("package is private");
  if (manifest.publishConfig?.access !== "public") fail("publishConfig.access must be public (scoped package)");
  if (!manifest.scripts?.prepublishOnly?.includes("MXF_PUBLISH")) fail("prepublishOnly MXF_PUBLISH guard missing");

  execFileSync("tar", ["-xzf", join(work, packed.filename), "-C", work]);
  const consumer = join(work, "consumer");
  const installed = join(consumer, "node_modules", "@mx-forwarder", "sdk");
  mkdirSync(installed, { recursive: true });
  cpSync(join(work, "package"), installed, { recursive: true });

  const names = JSON.stringify(EXPORTS);
  writeFileSync(join(consumer, "package.json"), JSON.stringify({ name: "consumer", private: true }));
  writeFileSync(
    join(consumer, "esm.mjs"),
    `import * as m from "@mx-forwarder/sdk";
for (const n of ${names}) if (typeof m[n] !== "function") throw new Error("ESM export missing: " + n);
const inbox = m.createClient({ apiKey: "k", fetch: async () => new Response("{}") }).inbox("id", { email: "qa@mx-inbox.dev" });
if (inbox.address("run-1") !== "qa+run-1@mx-inbox.dev") throw new Error("address() broken");
`
  );
  writeFileSync(
    join(consumer, "cjs.cjs"),
    `const m = require("@mx-forwarder/sdk");
for (const n of ${names}) if (typeof m[n] !== "function") throw new Error("CJS export missing: " + n);
`
  );
  writeFileSync(
    join(consumer, "types.mts"),
    `import { createClient, getCode, type Email } from "@mx-forwarder/sdk";
const inbox = createClient({ apiKey: "k" }).inbox("id", { email: "qa@mx-inbox.dev" });
export const run = async (): Promise<string> => getCode((await inbox.waitForEmail({ subject: /verify/i })) satisfies Email);
`
  );
  writeFileSync(
    join(consumer, "types.cts"),
    `import sdk = require("@mx-forwarder/sdk");
export const tag: string = sdk.uniqueTag("cjs");
`
  );
  writeFileSync(
    join(consumer, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: { module: "nodenext", moduleResolution: "nodenext", target: "es2022", lib: ["es2022", "dom"], strict: true, noEmit: true, types: [] },
      files: ["types.mts", "types.cts"],
    })
  );

  execFileSync(process.execPath, ["esm.mjs"], { cwd: consumer, stdio: "inherit" });
  execFileSync(process.execPath, ["cjs.cjs"], { cwd: consumer, stdio: "inherit" });
  execFileSync(process.execPath, [tsc, "-p", "tsconfig.json"], { cwd: consumer, stdio: "inherit" });
  if (!process.exitCode) console.log(`pack-smoke: ok (${packed.filename}, ${files.length} files, ${packed.size} bytes)`);
} catch (err) {
  fail(err instanceof Error ? err.message : String(err));
} finally {
  rmSync(work, { recursive: true, force: true });
}
