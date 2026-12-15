import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { createServer } from "../opencodeweb-server.mjs"
import { openSourceRoots } from "../source-roots.mjs"
import { openWebAccess } from "../web-access.mjs"
import { createSourceServer } from "../source-viewer.mjs"
import { fileURLToPath } from "node:url"

const temp = fs.existsSync("/tmp/opencode") ? "/tmp/opencode" : os.tmpdir()
const publicDir = fileURLToPath(new URL("../public", import.meta.url))

test("source directory settings persist privately and override defaults on restart", () => {
  const dir = fs.mkdtempSync(path.join(temp, "source-roots-"))
  const first = path.join(dir, "first")
  const second = path.join(dir, "second")
  const nested = path.join(second, "nested")
  fs.mkdirSync(first)
  fs.mkdirSync(nested, { recursive: true })
  try {
    const settings = openSourceRoots(dir, [first])
    assert.deepEqual(settings.settings().roots, [first])
    assert.deepEqual(settings.settings().allowUntracked, [])
    settings.update([second, second], settings.settings().revision, [nested, nested])
    assert.equal(fs.statSync(path.join(dir, "source-roots.json")).mode & 0o777, 0o600)
    const saved = openSourceRoots(dir, [first]).settings()
    assert.deepEqual(saved.roots, [second])
    assert.deepEqual(saved.allowUntracked, [nested])
    const reopened = openSourceRoots(dir, [first])
    assert.deepEqual(reopened.activeRoots(), [{ input: second, real: fs.realpathSync(second) }])
    assert.deepEqual(reopened.activeAllowUntracked(), [{ input: nested, real: fs.realpathSync(nested) }])
    settings.update([], settings.settings().revision)
    const cleared = openSourceRoots(dir, [first]).settings()
    assert.deepEqual(cleared.roots, [])
    assert.deepEqual(cleared.allowUntracked, [])
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

test("invalid directories and unsafe settings files fail closed", () => {
  const dir = fs.mkdtempSync(path.join(temp, "source-roots-"))
  try {
    const settings = openSourceRoots(dir)
    for (const roots of [["/"], ["relative"], [`${dir}/../other`], [`${dir}\nother`], [path.join(dir, "missing")], [dir, 1], "wrong"]) {
      assert.throws(() => settings.update(roots, settings.settings().revision), { status: 400 })
    }
    assert.throws(() => settings.update([dir], settings.settings().revision, [path.join(dir, "other")]), { status: 400 })
    assert.throws(() => settings.update([dir], settings.settings().revision, "wrong"), { status: 400 })
    assert.deepEqual(settings.settings().roots, [])
    fs.writeFileSync(path.join(dir, "source-roots.json"), '{"roots":[]}', { mode: 0o644 })
    assert.throws(() => openSourceRoots(dir), /owner-only/)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

test("updating source directories needs same-origin JSON and the current password even with login off", async () => {
  const dir = fs.mkdtempSync(path.join(temp, "source-roots-"))
  const access = openWebAccess(dir)
  const cookie = `ocweb_session=${access.exchangeLoginToken(access.issueLoginToken())}`
  await access.update({ enabled: false, username: "owner", newPassword: "password", confirmPassword: "password" }, cookie)
  const sourceRootSettings = openSourceRoots(dir)
  const server = createServer({ webAccess: access, sourceRootSettings })
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  const base = `http://127.0.0.1:${server.address().port}`
  const put = (body, headers = {}) => fetch(`${base}/web/source-roots`, {
    method: "PUT", headers: { origin: base, "content-type": "application/json", ...headers }, body: JSON.stringify(body),
  })
  try {
    const revision = sourceRootSettings.settings().revision
    assert.equal((await put({ roots: [dir], allowUntracked: [dir], currentPassword: "wrong" })).status, 403)
    assert.equal((await put({ roots: [dir], allowUntracked: [dir], currentPassword: "password" }, { origin: "http://other.example" })).status, 403)
    assert.equal((await put({ roots: [dir], allowUntracked: [dir], currentPassword: "password" }, { "content-type": "text/plain" })).status, 415)
    assert.equal((await put({ roots: ["/"], allowUntracked: [], revision, currentPassword: "password" })).status, 400)
    assert.equal((await put({ roots: [dir], allowUntracked: [path.join(dir, "other")], revision, currentPassword: "password" })).status, 400)
    assert.equal((await put({ roots: [dir], allowUntracked: [dir], revision, currentPassword: "password" })).status, 200)
    assert.equal((await put({ roots: [], allowUntracked: [], revision, currentPassword: "password" })).status, 409)
    const result = await (await fetch(`${base}/web/source-roots`)).json()
    assert.deepEqual(result.roots, [dir])
    assert.deepEqual(result.allowUntracked, [dir])
    const saved = openSourceRoots(dir).settings()
    assert.deepEqual(saved.roots, [dir])
    assert.deepEqual(saved.allowUntracked, [dir])
  } finally {
    await new Promise((resolve) => server.close(resolve))
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test("legacy source settings without allowUntracked allow no untracked directories", () => {
  const dir = fs.mkdtempSync(path.join(temp, "source-roots-"))
  const root = path.join(dir, "root")
  fs.mkdirSync(root)
  try {
    fs.writeFileSync(path.join(dir, "source-roots.json"), JSON.stringify({ roots: [root], targets: [fs.realpathSync(root)] }), { mode: 0o600 })
    const settings = openSourceRoots(dir).settings()
    assert.deepEqual(settings.roots, [root])
    assert.deepEqual(settings.allowUntracked, [])
    fs.writeFileSync(path.join(dir, "source-roots.json"), JSON.stringify({ roots: [root], allowUntracked: [path.join(dir, "other")] }), { mode: 0o600 })
    assert.throws(() => openSourceRoots(dir), /inside an approved directory/)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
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
    assert.throws(() => reopened.update([link], reopened.settings().revision, [link]), /target changed/)
    reopened.update([], reopened.settings().revision)
    reopened.update([link], reopened.settings().revision, [link])
    const active = openSourceRoots(dir)
    assert.deepEqual(active.activeRoots(), [{ input: link, real: fs.realpathSync(second) }])
    assert.deepEqual(active.activeAllowUntracked(), [{ input: link, real: fs.realpathSync(second) }])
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

test("saved directories apply to the running viewer without a restart", async () => {
  const dir = fs.mkdtempSync(path.join(temp, "source-roots-"))
  const settingsDir = path.join(dir, "settings")
  const first = path.join(dir, "first")
  const second = path.join(dir, "second")
  fs.mkdirSync(settingsDir)
  fs.mkdirSync(first)
  fs.mkdirSync(second)
  fs.writeFileSync(path.join(first, "note.txt"), "first")
  fs.writeFileSync(path.join(second, "note.txt"), "second")
  const settings = openSourceRoots(settingsDir)
  const viewer = createSourceServer({
    getAccess: () => ({ roots: settings.activeRoots(), untrackedDirectories: settings.activeAllowUntracked() }),
    allows: () => true,
    publicDir,
  })
  await new Promise((resolve) => viewer.listen(0, "127.0.0.1", resolve))
  const base = `http://127.0.0.1:${viewer.address().port}`
  const read = (file) => fetch(`${base}/source/data?path=${encodeURIComponent(file)}`)
  try {
    assert.equal((await read(path.join(second, "note.txt"))).status, 503)
    settings.update([first], settings.settings().revision, [first])
    assert.equal((await read(path.join(first, "note.txt"))).status, 200)
    assert.equal((await read(path.join(second, "note.txt"))).status, 403)
    settings.update([second], settings.settings().revision, [second])
    assert.equal((await read(path.join(first, "note.txt"))).status, 403)
    assert.equal((await read(path.join(second, "note.txt"))).status, 200)
    settings.update([], settings.settings().revision)
    assert.equal((await read(path.join(second, "note.txt"))).status, 503)
  } finally {
    await new Promise((resolve) => viewer.close(resolve))
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test("source directory settings require browser authentication when login is on", async () => {
  const dir = fs.mkdtempSync(path.join(temp, "source-roots-"))
  const access = openWebAccess(dir)
  const cookie = `ocweb_session=${access.exchangeLoginToken(access.issueLoginToken())}`
  const server = createServer({ webAccess: access, sourceRootSettings: openSourceRoots(dir) })
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  const base = `http://127.0.0.1:${server.address().port}`
  try {
    assert.equal((await fetch(`${base}/web/source-roots`)).status, 401)
    assert.equal((await fetch(`${base}/web/source-roots`, { headers: { cookie } })).status, 200)
  } finally {
    await new Promise((resolve) => server.close(resolve))
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
