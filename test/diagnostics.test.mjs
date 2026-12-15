import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import { buildDiagnostics, formatDiagnostics, formatVersionLabel } from "../diagnostics.mjs"
import { createServer } from "../opencodeweb-server.mjs"

const goldenInput = {
  webVersion: "1.2.3",
  gitCommit: "abc1234",
  dirty: false,
  nodeVersion: "v22.0.0",
  platform: "linux",
  arch: "x64",
  time: "2026-01-02T03:04:05.000Z",
  backends: { opencode: true, copilot: { state: "available", connected: true } },
  access: { enabled: true, passwordSet: true, setupPending: false },
  sourceViewer: { count: 2 },
  browser: "TestBrowser/1.0",
}

test("the diagnostics text matches the golden file", () => {
  const golden = fs.readFileSync(new URL("fixtures/diagnostics-golden.txt", import.meta.url), "utf8")
  assert.equal(formatDiagnostics(buildDiagnostics(goldenInput)), golden)
})

test("the version label names the commit and a dirty tree", () => {
  assert.equal(formatVersionLabel("1.2.3", "abc1234", false), "1.2.3+abc1234")
  assert.equal(formatVersionLabel("1.2.3", "abc1234", true), "1.2.3+abc1234.dirty")
  assert.equal(formatVersionLabel("1.2.3", "", false), "1.2.3")
  assert.equal(formatVersionLabel("1.2.3", "", true), "1.2.3+dirty")
})

test("the diagnostics builder ignores secret input fields", () => {
  const text = formatDiagnostics(buildDiagnostics({
    ...goldenInput,
    password: "secret-password",
    access: { ...goldenInput.access, username: "secret-name" },
  }))
  assert.equal(text.includes("secret-password"), false)
  assert.equal(text.includes("secret-name"), false)
})

test("the diagnostics text keeps each value on one line", () => {
  const text = formatDiagnostics(buildDiagnostics({ ...goldenInput, browser: "Test\nforged: yes" }))
  assert.equal(text.split("\n").length, Object.keys(buildDiagnostics(goldenInput)).length + 1)
  assert.equal(text.includes("\nforged:"), false)
})

test("the server reports version and diagnostics without secret values", async () => {
  const server = createServer({
    upstreamUrl: "http://127.0.0.1:1",
    versionInfo: { version: "9.9.9", commit: "deadbee", dirty: false, label: "9.9.9+deadbee" },
    webAccess: {
      settings: () => ({ enabled: true, username: "do-not-leak", setupPending: false, passwordSet: true }),
    },
  })
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  try {
    const base = `http://127.0.0.1:${server.address().port}`
    const version = await (await fetch(`${base}/web/version`)).json()
    assert.equal(version.version, "9.9.9+deadbee")

    const body = await (await fetch(`${base}/web/diagnostics?browser=TestBrowser%2F1.0`)).json()
    assert.equal(body.diagnostics["opencode-web"], "9.9.9+deadbee")
    assert.equal(body.diagnostics["opencode backend"], "unavailable")
    assert.equal(body.diagnostics["copilot cli"], "off")
    assert.equal(body.text.includes("do-not-leak"), false)
    assert.equal(body.diagnostics["browser"], "TestBrowser/1.0")

    const health = await (await fetch(`${base}/health`)).json()
    assert.deepEqual(health, { ok: true })
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
})
