import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { execFileSync } from "node:child_process"
import { fileURLToPath } from "node:url"
import { composeApp, composeIndex } from "../compose.mjs"

const publicDir = fileURLToPath(new URL("../public", import.meta.url))

test("composeIndex inserts every partial", () => {
  const html = composeIndex(publicDir)
  assert.match(html, /id="tabs"/)
  assert.match(html, /id="sidebar"/)
  assert.match(html, /id="btw-wrap"/)
  assert.match(html, /src="\/app\.js"/)
  assert.doesNotMatch(html, /<!--\s*include/)
})

test("composeApp writes a valid module with each part", () => {
  const source = composeApp(publicDir)
  assert.match(source, /\/\/ ---- part: parts\/01-head\.js ----/)
  assert.match(source, /\/\/ ---- part: parts\/15-boot\.js ----/)
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "opencode-compose-"))
  const file = path.join(dir, "app.mjs")
  try {
    fs.writeFileSync(file, source)
    execFileSync(process.execPath, ["--check", file], { stdio: "pipe" })
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test("composeApp has no duplicate top-level function names", () => {
  const source = composeApp(publicDir)
  const names = new Map()
  for (const match of source.matchAll(/^(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/gm)) {
    names.set(match[1], (names.get(match[1]) || 0) + 1)
  }
  const duplicates = [...names].filter(([, count]) => count > 1)
  assert.deepEqual(duplicates, [])
})

test("composeIndex rejects a missing partial", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "opencode-compose-"))
  try {
    fs.writeFileSync(path.join(dir, "index.html"), "<!-- include partials/missing.html -->")
    assert.throws(() => composeIndex(dir), /ENOENT/)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test("composeIndex rejects a path outside partials", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "opencode-compose-"))
  try {
    fs.writeFileSync(path.join(dir, "index.html"), "<!-- include ../opencodeweb-server.mjs -->")
    assert.throws(() => composeIndex(dir), /Invalid page include/)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
