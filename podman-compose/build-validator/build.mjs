// Regenerates ../compose-validate.js (the Compose Specification JSON Schema, precompiled with
// Ajv standalone so it runs under Cockpit's CSP, which forbids eval).
//
//   npm install && npm run build
//   node build.mjs [path-or-url-to-compose-spec.json]   # optional: pin a specific schema
//
// Default schema source is the compose-spec "main" branch. The schema that was used is
// recorded in ../compose-validate.js's header comment and in schema-source.txt.
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";

const require = createRequire(import.meta.url);
const Ajv2020 = require("ajv/dist/2020").default;
const standaloneCode = require("ajv/dist/standalone").default;
const esbuild = require("esbuild");

const here = dirname(fileURLToPath(import.meta.url));
const OUT = join(here, "..", "compose-validate.js");
const SRC = process.argv[2] ||
  "https://raw.githubusercontent.com/compose-spec/compose-spec/main/schema/compose-spec.json";

async function loadSchema(src) {
  if (/^https?:/.test(src)) {
    const r = await fetch(src);
    if (!r.ok) throw new Error(`Fetching ${src} failed: HTTP ${r.status}`);
    return await r.text();
  }
  return readFileSync(src, "utf8");
}

const text = await loadSchema(SRC);
const schema = JSON.parse(text);
const sha = createHash("sha256").update(text).digest("hex").slice(0, 12);

// 1. Compile the schema to a standalone validate function (no eval needed at runtime).
const ajv = new Ajv2020({ allErrors: true, verbose: true, strict: false, code: { source: true } });
const validateCode = standaloneCode(ajv, ajv.compile(schema));

// 2. Collect every property name the schema defines (used to tell typos from unknown-but-legit keys).
const known = new Set();
(function walk(o) {
  if (o && typeof o === "object") {
    if (o.properties && typeof o.properties === "object") Object.keys(o.properties).forEach(k => known.add(k));
    Object.values(o).forEach(walk);
  }
})(schema);

// 3. Bundle both into one browser script exposing the two globals index.html expects.
const tmp = mkdtempSync(join(tmpdir(), "compose-validate-"));
try {
  writeFileSync(join(tmp, "validate.cjs"), validateCode);
  writeFileSync(join(tmp, "known.json"), JSON.stringify([...known].sort()));
  writeFileSync(join(tmp, "entry.js"),
    'window.composeSchemaValidate = require("./validate.cjs");\n' +
    'window.composeSchemaKnownKeys = require("./known.json");\n');
  const res = esbuild.buildSync({
    entryPoints: [join(tmp, "entry.js")], bundle: true, minify: true,
    format: "iife", target: "es2018", write: false,
    nodePaths: [join(here, "node_modules")],   // temp files live outside the project; resolve ajv runtime helpers from here
    banner: { js: `/* Compose Specification schema (sha256 ${sha}) from ${SRC}, built ${new Date().toISOString().slice(0, 10)} with Ajv standalone. Regenerate: build-validator/ */` },
  });
  writeFileSync(OUT, res.outputFiles[0].text);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

writeFileSync(join(here, "schema-source.txt"), `${SRC}\nsha256:${sha}\nbuilt:${new Date().toISOString()}\n`);
console.log(`Wrote ${OUT} (${known.size} known property names, schema sha256 ${sha})`);
