import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import http from "node:http"
import { execFileSync } from "node:child_process"
import { fileURLToPath } from "node:url"
import { createServer } from "../opencodeweb-server.mjs"
import { createSourceServer } from "../source-viewer.mjs"
import { openWebAccess } from "../web-access.mjs"
import { markdown } from "../public/lib.js"

const publicDir = fileURLToPath(new URL("../public", import.meta.url))
const basic = (username, password) => `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}`
const auth = basic("opencode-web", "test-password")
const temp = fs.existsSync("/tmp/opencode") ? "/tmp/opencode" : os.tmpdir()

async function fixture(run, options = {}) {
  const dir = fs.mkdtempSync(path.join(temp, "source-viewer-test-"))
  const root = path.join(dir, "workspace")
  fs.mkdirSync(root)
  execFileSync("git", ["init", "-q", root])
  fs.writeFileSync(path.join(root, "code.txt"), "first\n<script>alert(1)</script>\n")
  fs.writeFileSync(path.join(root, "name with spaces.txt"), "spaces")
  fs.writeFileSync(path.join(root, "binary.txt"), Buffer.from([0, 1, 2]))
  fs.writeFileSync(path.join(root, "large.txt"), "")
  fs.truncateSync(path.join(root, "large.txt"), 1024 * 1024 + 1)
  fs.writeFileSync(path.join(root, "many-lines.txt"), "\n".repeat(20000))
  fs.writeFileSync(path.join(root, "untracked.txt"), "untracked")
  fs.writeFileSync(path.join(dir, "outside.txt"), "secret")
  fs.symlinkSync(path.join(dir, "outside.txt"), path.join(root, "link.txt"))
  execFileSync("git", ["-C", root, "add", "code.txt", "name with spaces.txt", "binary.txt", "large.txt", "many-lines.txt", "link.txt"])
  const { untrackedDirectories, ...serverOptions } = options
  const untracked = typeof untrackedDirectories === "function" ? untrackedDirectories(root) : untrackedDirectories
  const server = createSourceServer({ publicDir, roots: [root], untrackedDirectories: untracked || [], allows: (value) => value === auth, ...serverOptions })
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  const base = `http://127.0.0.1:${server.address().port}`
  try { await run({ base, root, dir }) }
  finally {
    await new Promise((resolve) => server.close(resolve))
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

function data(base, file, authorization = auth, headers = {}) {
  return fetch(`${base}/source/data?path=${encodeURIComponent(file)}`, { headers: { authorization, ...headers } })
}

test("source viewer links point to the viewer and keep line anchors", () => {
  assert.match(markdown("[source](file:///tmp/name%20x.cpp#L23)"), /href="\/source\?path=%2Ftmp%2Fname%20x.cpp#L23"/)
  assert.match(markdown("[source](/tmp/name.cpp#L7-L9)"), /href="\/source\?path=%2Ftmp%2Fname.cpp#L7-L9"/)
  assert.doesNotMatch(markdown("[source](file://other/tmp/name.cpp#L7)"), /href=/)
})

test("challenges for browser credentials and rejects cross-origin reads", async () => {
  await fixture(async ({ base, root }) => {
    const response = await fetch(`${base}/source`)
    assert.equal(response.status, 401)
    assert.match(response.headers.get("www-authenticate"), /^Basic /)
    assert.equal((await data(base, path.join(root, "code.txt"), basic("opencode-web", "wrong"))).status, 401)
    assert.equal((await data(base, path.join(root, "code.txt"), auth, { origin: "http://other.example" })).status, 403)
    const navigationStatus = await new Promise((resolve, reject) => {
      const request = http.get(`${base}/source`, { headers: { authorization: auth, "sec-fetch-site": "same-site", "sec-fetch-mode": "navigate" } }, (response) => {
        response.resume()
        response.on("end", () => resolve(response.statusCode))
      })
      request.on("error", reject)
    })
    assert.equal(navigationStatus, 200)
    assert.equal((await fetch(`${base}/source/login`, { method: "POST" })).status, 404)
  })
})

test("shows working-tree text of tracked files as inert JSON", async () => {
  await fixture(async ({ base, root }) => {
    fs.appendFileSync(path.join(root, "code.txt"), "local edit\n")
    const response = await data(base, path.join(root, "code.txt"))
    assert.equal(response.status, 200)
    assert.match(response.headers.get("content-type"), /application\/json/)
    assert.equal(response.headers.get("x-content-type-options"), "nosniff")
    assert.match((await response.json()).text, /<script>alert\(1\)<\/script>\nlocal edit/)
    assert.equal((await data(base, path.join(root, "name with spaces.txt"))).status, 200)
  })
})

test("accepts a tracked file with multiple merge-conflict index stages", async () => {
  await fixture(async ({ base, root }) => {
    const blob = execFileSync("git", ["-C", root, "hash-object", "-w", "--stdin"], { input: "conflict" }).toString().trim()
    execFileSync("git", ["-C", root, "update-index", "--force-remove", "--", "code.txt"])
    execFileSync("git", ["-C", root, "update-index", "--index-info"], {
      input: [1, 2, 3].map((stage) => `100644 ${blob} ${stage}\tcode.txt\n`).join(""),
    })
    assert.equal((await data(base, path.join(root, "code.txt"))).status, 200)
  })
})

test("accepts tracked files inside a submodule in an approved workspace", async () => {
  await fixture(async ({ base, root, dir }) => {
    const upstream = path.join(dir, "submodule-origin")
    fs.mkdirSync(upstream)
    execFileSync("git", ["init", "-q", upstream])
    fs.writeFileSync(path.join(upstream, "nested.txt"), "nested")
    execFileSync("git", ["-C", upstream, "add", "nested.txt"])
    execFileSync("git", ["-C", upstream, "-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-qm", "fixture"])
    execFileSync("git", ["-C", root, "-c", "protocol.file.allow=always", "submodule", "add", "-q", upstream, "nested"])
    assert.equal((await data(base, path.join(root, "nested", "nested.txt"))).status, 200)
  })
})

test("rejects paths outside the workspace, symlinks, git internals, and untracked files", async () => {
  await fixture(async ({ base, root, dir }) => {
    for (const file of [path.join(dir, "outside.txt"), path.join(root, "link.txt"), path.join(root, "untracked.txt"), path.join(root, ".git", "config"), `${root}/../outside.txt`]) {
      assert.notEqual((await data(base, file)).status, 200, file)
    }
  })
})

test("rejects a parent symlink swapped in after path validation", async () => {
  await fixture(async ({ base, root, dir }) => {
    const subdir = path.join(root, "safe")
    const outside = path.join(dir, "outside")
    fs.mkdirSync(subdir)
    fs.mkdirSync(outside)
    const file = path.join(subdir, "file.txt")
    fs.writeFileSync(file, "safe")
    fs.writeFileSync(path.join(outside, "file.txt"), "secret")
    execFileSync("git", ["-C", root, "add", "safe/file.txt"])
    const open = fs.promises.open
    try {
      fs.promises.open = async (target, ...args) => {
        if (target === file) {
          fs.renameSync(subdir, `${subdir}-saved`)
          fs.symlinkSync(outside, subdir)
        }
        return open(target, ...args)
      }
      const response = await data(base, file)
      assert.equal(response.status, 403)
      assert.doesNotMatch(await response.text(), /secret/)
    } finally { fs.promises.open = open }
  })
})

test("allows untracked files only when explicitly enabled", async () => {
  await fixture(async ({ base, root }) => {
    assert.equal((await data(base, path.join(root, "untracked.txt"))).status, 200)
    assert.equal((await data(base, path.join(root, ".git", "config"))).status, 403)
  }, { allowUntracked: true })
})

test("allows untracked files when an approved directory enables them", async () => {
  await fixture(async ({ base, root }) => {
    assert.equal((await data(base, path.join(root, "untracked.txt"))).status, 200)
    assert.equal((await data(base, path.join(root, ".git", "config"))).status, 403)
  }, { untrackedDirectories: (root) => [root] })
})

test("allows tracked files in subdirectories of an approved root", async () => {
  await fixture(async ({ base, root }) => {
    const file = path.join(root, "src", "nested", "file.txt")
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, "nested")
    execFileSync("git", ["-C", root, "add", "src/nested/file.txt"])
    assert.equal((await data(base, file)).status, 200)
  })
})

test("rejects files outside Git with a clear message unless their directory allows untracked files", async () => {
  const dir = fs.mkdtempSync(path.join(temp, "source-viewer-nongit-"))
  const parent = path.join(dir, "notes")
  const child = path.join(parent, "nested")
  const deep = path.join(child, "deep")
  fs.mkdirSync(deep, { recursive: true })
  const parentFile = path.join(parent, "parent.txt")
  const childFile = path.join(child, "child.txt")
  const deepFile = path.join(deep, "deep.txt")
  fs.writeFileSync(parentFile, "parent")
  fs.writeFileSync(childFile, "child")
  fs.writeFileSync(deepFile, "deep")
  const serve = async (roots, untrackedDirectories) => {
    const server = createSourceServer({ publicDir, roots, untrackedDirectories, allows: (value) => value === auth })
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
    return server
  }
  try {
    let server = await serve([parent])
    try {
      const response = await data(`http://127.0.0.1:${server.address().port}`, parentFile)
      assert.equal(response.status, 403)
      assert.match(await response.text(), /outside a Git repository/)
    } finally { await new Promise((resolve) => server.close(resolve)) }
    server = await serve([parent], [child])
    try {
      const base = `http://127.0.0.1:${server.address().port}`
      assert.equal((await data(base, childFile)).status, 200)
      assert.equal((await data(base, deepFile)).status, 200)
      const response = await data(base, parentFile)
      assert.equal(response.status, 403)
      assert.match(await response.text(), /outside a Git repository/)
    } finally { await new Promise((resolve) => server.close(resolve)) }
    server = await serve([parent], [parent])
    try {
      const base = `http://127.0.0.1:${server.address().port}`
      assert.equal((await data(base, parentFile)).status, 200)
      assert.equal((await data(base, deepFile)).status, 200)
    } finally { await new Promise((resolve) => server.close(resolve)) }
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

test("rejects binary and oversized files", async () => {
  await fixture(async ({ base, root }) => {
    assert.equal((await data(base, path.join(root, "binary.txt"))).status, 415)
    assert.equal((await data(base, path.join(root, "large.txt"))).status, 413)
    assert.equal((await data(base, path.join(root, "many-lines.txt"))).status, 413)
  })
})

test("the isolated viewer origin does not serve the app, file route, or proxy", async () => {
  await fixture(async ({ base }) => {
    for (const route of ["/", "/file?uri=file:///tmp/x.svg", "/api/info", "/app.js"]) {
      assert.equal((await fetch(base + route)).status, 404, route)
    }
    assert.equal((await fetch(base + "/source.js", { headers: { authorization: auth } })).status, 200)
  })
})

test("malformed request targets do not crash the viewer", async () => {
  await fixture(async ({ base }) => {
    const port = new URL(base).port
    const status = await new Promise((resolve, reject) => {
      const req = http.get({ host: "127.0.0.1", port, path: "//[" }, (res) => { res.resume(); res.on("end", () => resolve(res.statusCode)) })
      req.on("error", reject)
    })
    assert.equal(status, 400)
    assert.equal((await fetch(base + "/source", { headers: { authorization: auth } })).status, 200)
    const app = createServer({ publicDir })
    await new Promise((resolve) => app.listen(0, "127.0.0.1", resolve))
    try {
      const appStatus = await new Promise((resolve, reject) => {
        const req = http.get({ host: "127.0.0.1", port: app.address().port, path: "//[" }, (res) => { res.resume(); res.on("end", () => resolve(res.statusCode)) })
        req.on("error", reject)
      })
      assert.equal(appStatus, 400)
    } finally { await new Promise((resolve) => app.close(resolve)) }
  })
})

test("the app redirects source links to the isolated viewer", async () => {
  await fixture(async ({ base, root }) => {
    const port = Number(new URL(base).port)
    const app = createServer({ publicDir, sourceViewerPort: port })
    await new Promise((resolve) => app.listen(0, "127.0.0.1", resolve))
    try {
      const file = encodeURIComponent(path.join(root, "code.txt"))
      const response = await fetch(`http://127.0.0.1:${app.address().port}/source?path=${file}`, { redirect: "manual" })
      assert.equal(response.status, 302)
      assert.equal(response.headers.get("location"), `${base}/source?path=${file}`)
      assert.equal((await fetch(`http://127.0.0.1:${app.address().port}/source/data?path=${file}`)).status, 404)
    } finally { await new Promise((resolve) => app.close(resolve)) }
  })
})

test("HTML links route reports to the report handler and source to the viewer", async () => {
  await fixture(async ({ base, root, dir }) => {
    const pages = path.join(dir, "reports")
    fs.mkdirSync(pages)
    const report = path.join(pages, "report.html")
    const htmlSource = path.join(root, "index.html")
    fs.writeFileSync(report, "report")
    fs.writeFileSync(htmlSource, "source")
    const app = createServer({ publicDir, pagesDir: pages, sourceViewerPort: Number(new URL(base).port), sourceRoots: [root] })
    await new Promise((resolve) => app.listen(0, "127.0.0.1", resolve))
    try {
      const local = `http://127.0.0.1:${app.address().port}/open-local?uri=`
      const reportResponse = await fetch(local + encodeURIComponent(`file://${report}`), { redirect: "manual" })
      const sourceResponse = await fetch(local + encodeURIComponent(`file://${htmlSource}`), { redirect: "manual" })
      assert.match(reportResponse.headers.get("location"), /^\/file\?uri=/)
      assert.match(sourceResponse.headers.get("location"), /^\/source\?path=/)
    } finally { await new Promise((resolve) => app.close(resolve)) }
  })
})

test("an approved workspace takes precedence when it is inside the report directory", async () => {
  await fixture(async ({ base, root, dir }) => {
    const html = path.join(root, "index.html")
    fs.writeFileSync(html, "source")
    const app = createServer({ publicDir, pagesDir: dir, sourceViewerPort: Number(new URL(base).port), sourceRoots: [root] })
    await new Promise((resolve) => app.listen(0, "127.0.0.1", resolve))
    try {
      const url = `http://127.0.0.1:${app.address().port}/open-local?uri=${encodeURIComponent(`file://${html}`)}`
      const response = await fetch(url, { redirect: "manual" })
      assert.match(response.headers.get("location"), /^\/source\?path=/)
    } finally { await new Promise((resolve) => app.close(resolve)) }
  })
})

test("the report handler rejects a symlink alias into an approved source workspace", async () => {
  await fixture(async ({ base, root, dir }) => {
    const source = path.join(root, "index.html")
    const alias = path.join(dir, "alias")
    fs.writeFileSync(source, "<script>alert(1)</script>")
    fs.symlinkSync(root, alias)
    const app = createServer({ publicDir, pagesDir: dir, sourceViewerPort: Number(new URL(base).port), sourceRoots: [root] })
    await new Promise((resolve) => app.listen(0, "127.0.0.1", resolve))
    try {
      const uri = encodeURIComponent(`file://${path.join(alias, "index.html")}`)
      const response = await fetch(`http://127.0.0.1:${app.address().port}/open-local?uri=${uri}`)
      assert.equal(response.status, 403)
      assert.doesNotMatch(await response.text(), /<script>/)
    } finally { await new Promise((resolve) => app.close(resolve)) }
  })
})

test("the report handler rejects a file replaced by a source symlink after validation", async () => {
  await fixture(async ({ base, root, dir }) => {
    const pages = path.join(dir, "reports")
    fs.mkdirSync(pages)
    const report = path.join(pages, "report.html")
    const source = path.join(root, "index.html")
    fs.writeFileSync(report, "report")
    fs.writeFileSync(source, "<script>secret</script>")
    const app = createServer({ publicDir, pagesDir: pages, sourceViewerPort: Number(new URL(base).port), sourceRoots: [root] })
    await new Promise((resolve) => app.listen(0, "127.0.0.1", resolve))
    const open = fs.promises.open
    try {
      fs.promises.open = async (target, ...args) => {
        if (target === report) {
          fs.renameSync(report, `${report}.saved`)
          fs.symlinkSync(source, report)
        }
        return open(target, ...args)
      }
      const uri = encodeURIComponent(`file://${report}`)
      const response = await fetch(`http://127.0.0.1:${app.address().port}/file?uri=${uri}`)
      assert.equal(response.status, 403)
      assert.doesNotMatch(await response.text(), /secret/)
    } finally {
      fs.promises.open = open
      await new Promise((resolve) => app.close(resolve))
    }
  })
})

test("HTML reports still open using the real path of a symlinked report directory", async () => {
  await fixture(async ({ base, root, dir }) => {
    const pages = path.join(dir, "reports")
    const alias = path.join(dir, "report-alias")
    fs.mkdirSync(pages)
    fs.symlinkSync(pages, alias)
    const report = path.join(pages, "report.html")
    fs.writeFileSync(report, "<p>report</p>")
    const app = createServer({ publicDir, pagesDir: alias, sourceViewerPort: Number(new URL(base).port), sourceRoots: [root] })
    await new Promise((resolve) => app.listen(0, "127.0.0.1", resolve))
    try {
      const uri = encodeURIComponent(`file://${report}`)
      const response = await fetch(`http://127.0.0.1:${app.address().port}/open-local?uri=${uri}`)
      assert.equal(response.status, 200)
      assert.match(response.headers.get("content-security-policy"), /^sandbox/)
    } finally { await new Promise((resolve) => app.close(resolve)) }
  })
})

test("routing an HTML link does not synchronously access the requested filesystem path", async () => {
  await fixture(async ({ base }) => {
    const app = createServer({ publicDir, sourceViewerPort: Number(new URL(base).port) })
    await new Promise((resolve) => app.listen(0, "127.0.0.1", resolve))
    const original = fs.realpathSync
    try {
      fs.realpathSync = () => { throw new Error("unexpected synchronous filesystem access") }
      const uri = encodeURIComponent("file:///stalled-mount/example.html")
      const response = await fetch(`http://127.0.0.1:${app.address().port}/open-local?uri=${uri}`, { redirect: "manual" })
      assert.equal(response.status, 302)
      assert.match(response.headers.get("location"), /^\/source\?path=/)
    } finally {
      fs.realpathSync = original
      await new Promise((resolve) => app.close(resolve))
    }
  })
})

test("rejects cross-origin data access and untrusted Host headers", async () => {
  await fixture(async ({ base, root }) => {
    assert.equal((await data(base, path.join(root, "code.txt"), auth, { origin: "http://attacker.example" })).status, 403)
    assert.equal((await data(base, path.join(root, "code.txt"), auth, { "sec-fetch-site": "cross-site" })).status, 403)
    const target = new URL(base)
    const status = await new Promise((resolve, reject) => {
      const req = http.get({ host: "127.0.0.1", port: target.port, path: "/source", headers: { host: `attacker.example:${target.port}` } }, (res) => { res.resume(); res.on("end", () => resolve(res.statusCode)) })
      req.on("error", reject)
    })
    assert.equal(status, 403)
  })
})

test("viewer is disabled without approved roots", async () => {
  const server = createServer({ publicDir })
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  try {
    assert.equal((await fetch(`http://127.0.0.1:${server.address().port}/source`)).status, 503)
  } finally { await new Promise((resolve) => server.close(resolve)) }
})

test("the source viewer follows the main app login setting and credentials", async () => {
  const dir = fs.mkdtempSync(path.join(temp, "source-access-test-"))
  try {
    const access = openWebAccess(dir)
    const cookie = `ocweb_session=${access.exchangeLoginToken(access.issueLoginToken())}`
    await fixture(async ({ base, root }) => {
      const file = path.join(root, "code.txt")
      assert.equal((await data(base, file, "")).status, 401)
      assert.equal((await data(base, file, "", { cookie })).status, 200)
      await access.update({ enabled: false, username: "opencode-web", newPassword: "Owner!", confirmPassword: "Owner!" }, cookie)
      assert.equal((await data(base, file, "")).status, 200)
      assert.equal((await data(base, path.join(root, "untracked.txt"), "")).status, 403)
      assert.equal((await data(base, file, "", { origin: "http://other.example" })).status, 403)
      await access.update({ enabled: true, username: "owner", currentPassword: "Owner!", newPassword: "New!", confirmPassword: "New!" })
      assert.equal((await data(base, file, "")).status, 401)
      assert.equal((await data(base, file, "", { cookie })).status, 401)
      assert.equal((await data(base, file, basic("owner", "New!"))).status, 200)
    }, { allows: access.allows })
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})
