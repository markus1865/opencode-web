import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { createServer } from "../opencodeweb-server.mjs"
import { openSourceRoots } from "../source-roots.mjs"
import { openWebAccess } from "../web-access.mjs"
import { createSourceServer } from "../source-viewer.mjs"

const temp = fs.existsSync("/tmp/opencode") ? "/tmp/opencode" : os.tmpdir()

test("source directory settings persist privately and override defaults on restart", () => {
  const dir = fs.mkdtempSync(path.join(temp, "source-roots-"))
  const first = path.join(dir, "first")
  const second = path.join(dir, "second")
  fs.mkdirSync(first)
  fs.mkdirSync(second)
  try {
    const settings = openSourceRoots(dir, [first])
    assert.deepEqual(settings.settings().roots, [first])
    settings.update([second, second], settings.settings().revision)
    assert.equal(fs.statSync(path.join(dir, "source-roots.json")).mode & 0o777, 0o600)
    assert.deepEqual(openSourceRoots(dir, [first]).settings().roots, [second])
    settings.update([], settings.settings().revision)
    assert.deepEqual(openSourceRoots(dir, [first]).settings().roots, [])
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

test("invalid directories and unsafe settings files fail closed", () => {
  const dir = fs.mkdtempSync(path.join(temp, "source-roots-"))
  try {
    const settings = openSourceRoots(dir)
    for (const roots of [["/"], ["relative"], [`${dir}/../other`], [`${dir}\nother`], [path.join(dir, "missing")], [dir, 1], "wrong"]) {
      assert.throws(() => settings.update(roots, settings.settings().revision), { status: 400 })
    }
    assert.deepEqual(settings.settings().roots, [])
    fs.writeFileSync(path.join(dir, "source-roots.json"), '{"roots":[]}', { mode: 0o644 })
    assert.throws(() => openSourceRoots(dir), /owner-only/)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

test("updating source directories needs same-origin JSON and the current password even with login off", async () => {
  const dir = fs.mkdtempSync(path.join(temp, "source-roots-"))
  const access = openWebAccess(dir)
  const setup = fs.readFileSync(path.join(dir, "web-setup-code"), "utf8")
  await access.update({ enabled: false, username: "owner", currentPassword: setup, newPassword: "password" })
  const sourceRootSettings = openSourceRoots(dir)
  const server = createServer({ webAccess: access, sourceRootSettings })
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  const base = `http://127.0.0.1:${server.address().port}`
  const put = (body, headers = {}) => fetch(`${base}/web/source-roots`, {
    method: "PUT", headers: { origin: base, "content-type": "application/json", ...headers }, body: JSON.stringify(body),
  })
  try {
    const revision = sourceRootSettings.settings().revision
    assert.equal((await put({ roots: [dir], currentPassword: "wrong" })).status, 403)
    assert.equal((await put({ roots: [dir], currentPassword: "password" }, { origin: "http://other.example" })).status, 403)
    assert.equal((await put({ roots: [dir], currentPassword: "password" }, { "content-type": "text/plain" })).status, 415)
    assert.equal((await put({ roots: ["/"], revision, currentPassword: "password" })).status, 400)
    assert.equal((await put({ roots: [dir], revision, currentPassword: "password" })).status, 200)
    assert.equal((await put({ roots: [], revision, currentPassword: "password" })).status, 409)
    assert.deepEqual((await (await fetch(`${base}/web/source-roots`)).json()).roots, [dir])
    assert.deepEqual(openSourceRoots(dir).settings().roots, [dir])
  } finally {
    await new Promise((resolve) => server.close(resolve))
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test("missing and retargeted roots remain editable but are disabled at restart", () => {
  const dir = fs.mkdtempSync(path.join(temp, "source-roots-"))
  const first = path.join(dir, "first")
  const second = path.join(dir, "second")
  const missing = path.join(dir, "missing")
  const link = path.join(dir, "link")
  fs.mkdirSync(first)
  fs.mkdirSync(second)
  fs.mkdirSync(missing)
  fs.symlinkSync(first, link)
  try {
    const settings = openSourceRoots(dir)
    settings.update([link, missing], settings.settings().revision)
    fs.unlinkSync(link)
    fs.symlinkSync(second, link)
    fs.rmdirSync(missing)
    const reopened = openSourceRoots(dir)
    assert.deepEqual(reopened.settings().inactive, [link, missing])
    assert.deepEqual(reopened.activeRoots(), [])
    assert.throws(() => reopened.update([link], reopened.settings().revision), /target changed/)
    reopened.update([], reopened.settings().revision)
    reopened.update([link], reopened.settings().revision)
    assert.deepEqual(openSourceRoots(dir).activeRoots(), [{ input: link, real: fs.realpathSync(second) }])
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

test("startup rejects a root retargeted after approval was checked", () => {
  const dir = fs.mkdtempSync(path.join(temp, "source-roots-"))
  const first = path.join(dir, "first")
  const second = path.join(dir, "second")
  const link = path.join(dir, "link")
  fs.mkdirSync(first)
  fs.mkdirSync(second)
  fs.symlinkSync(first, link)
  try {
    const settings = openSourceRoots(dir)
    settings.update([link], settings.settings().revision)
    const [approved] = settings.activeRoots()
    fs.unlinkSync(link)
    fs.symlinkSync(second, link)
    const options = { roots: [link], expectedRealRoots: [approved.real], allows: () => true }
    assert.throws(() => createSourceServer(options), /target changed during startup/)
    assert.throws(() => createServer({ sourceRoots: options.roots, expectedRealRoots: options.expectedRealRoots }), /target changed during startup/)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

test("source directory settings require browser authentication when login is on", async () => {
  const dir = fs.mkdtempSync(path.join(temp, "source-roots-"))
  const access = openWebAccess(dir)
  const setup = fs.readFileSync(path.join(dir, "web-setup-code"), "utf8")
  const server = createServer({ webAccess: access, sourceRootSettings: openSourceRoots(dir) })
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  const base = `http://127.0.0.1:${server.address().port}`
  try {
    assert.equal((await fetch(`${base}/web/source-roots`)).status, 401)
    const authorization = `Basic ${Buffer.from(`opencode-web:${setup}`).toString("base64")}`
    assert.equal((await fetch(`${base}/web/source-roots`, { headers: { authorization } })).status, 200)
  } finally {
    await new Promise((resolve) => server.close(resolve))
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
