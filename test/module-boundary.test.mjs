import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))

const browserFiles = [
  "public/lib.js",
  "public/config.js",
  "public/login.js",
  "public/source.js",
  ...fs.readdirSync(path.join(root, "public", "js", "parts"))
    .filter((name) => name.endsWith(".js"))
    .map((name) => path.join("public", "js", "parts", name)),
]

const serverFiles = [
  "compose.mjs",
  "copilot-backend.mjs",
  "diagnostics.mjs",
  "opencodeweb-server.mjs",
  "settings.mjs",
  "source-roots.mjs",
  "source-viewer.mjs",
  "web-access.mjs",
]

// The browser parts run in the page. Node.js APIs there mean the boundary broke.
const nodeApi = /\bnode:|require\(|process\.env|process\.platform|Buffer\b|__dirname|__filename|module\.exports/
// The server files run in Node.js. DOM APIs there mean the boundary broke.
const domApi = /\bdocument\.|window\.|navigator\.|localStorage|querySelector|HTMLElement/

test("the browser parts use no Node.js API", () => {
  const offenders = browserFiles.filter((file) => nodeApi.test(fs.readFileSync(path.join(root, file), "utf8")))
  assert.deepEqual(offenders, [])
})

test("the server files use no DOM API", () => {
  const offenders = serverFiles.filter((file) => domApi.test(fs.readFileSync(path.join(root, file), "utf8")))
  assert.deepEqual(offenders, [])
})
