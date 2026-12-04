compose-validate.js: how it was made, and how to refresh it
=============================================================

compose-validate.js is the official Compose Specification JSON Schema precompiled into a
plain JavaScript function with Ajv (standalone mode). It is precompiled because Cockpit's
Content-Security-Policy blocks eval, which Ajv would otherwise need to compile the schema in
the browser. There is no build step for the plugin itself; this is only needed to refresh the
schema when the Compose Specification changes.

  cd build-validator
  npm install
  npm run build          # or: node build.mjs [path-or-url-to-compose-spec.json]

build.mjs downloads the schema (compose-spec main branch by default, or pass a path/URL to pin a
version), compiles it with Ajv standalone, bundles it with esbuild, and writes
../compose-validate.js. The schema's source and hash go in the file's header comment and in
build-validator/schema-source.txt. node_modules/ is only needed for the rebuild and should not be
deployed to the Cockpit directory (only compose-validate.js is used at runtime).

The script writes compose-validate.js next to index.html already. The schema in the current file was
fetched from the main branch on 2026-12-03.
