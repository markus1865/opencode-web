import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { composeApp, composeIndex } from "../compose.mjs"

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "opencode-compose-guard-"))
}

function writeManifest(dir, manifest) {
  const jsDir = path.join(dir, "js")
  fs.mkdirSync(jsDir, { recursive: true })
  fs.writeFileSync(path.join(jsDir, "app.parts.json"), JSON.stringify(manifest))
}

function withTempDir(run) {
  const dir = tempDir()
  try {
    return run(dir)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

test("composeApp rejects an empty manifest", () => {
  withTempDir((dir) => {
    writeManifest(dir, [])
    assert.throws(() => composeApp(dir), /manifest is empty/)
  })
})

test("composeApp rejects a manifest that is not an array", () => {
  withTempDir((dir) => {
    writeManifest(dir, { parts: ["parts/01-head.js"] })
    assert.throws(() => composeApp(dir), /manifest is empty/)
  })
})

test("composeApp rejects a part name that escapes parts", () => {
  withTempDir((dir) => {
    writeManifest(dir, ["../opencodeweb-server.mjs"])
    assert.throws(() => composeApp(dir), /Invalid app part name/)
  })
})

test("composeApp rejects a part name outside parts", () => {
  withTempDir((dir) => {
    writeManifest(dir, ["index.html"])
    assert.throws(() => composeApp(dir), /Invalid app part name/)
  })
})

test("composeApp rejects a missing part file", () => {
  withTempDir((dir) => {
    writeManifest(dir, ["parts/missing.js"])
    assert.throws(() => composeApp(dir), /ENOENT/)
  })
})

test("composeApp keeps the manifest order and adds a banner", () => {
  withTempDir((dir) => {
    writeManifest(dir, ["parts/02-second.js", "parts/01-first.js"])
    const partsDir = path.join(dir, "js", "parts")
    fs.mkdirSync(partsDir, { recursive: true })
    fs.writeFileSync(path.join(partsDir, "02-second.js"), "const second = 2\n")
    fs.writeFileSync(path.join(partsDir, "01-first.js"), "const first = 1\n")
    const source = composeApp(dir)
    const second = source.indexOf("// ---- part: parts/02-second.js ----")
    const first = source.indexOf("// ---- part: parts/01-first.js ----")
    assert.ok(second >= 0)
    assert.ok(first > second)
    assert.match(source, /\/\/ ---- part: parts\/02-second\.js ----\nconst second = 2\n/)
    assert.match(source, /\/\/ ---- part: parts\/01-first\.js ----\nconst first = 1\n/)
  })
})

test("composeIndex rejects an absolute include", () => {
  withTempDir((dir) => {
    fs.writeFileSync(path.join(dir, "index.html"), "<!-- include /etc/passwd -->")
    assert.throws(() => composeIndex(dir), /Invalid page include/)
  })
})

test("composeIndex rejects a nested include", () => {
  withTempDir((dir) => {
    fs.writeFileSync(path.join(dir, "index.html"), "<!-- include partials/deep/page.html -->")
    assert.throws(() => composeIndex(dir), /Invalid page include/)
  })
})
