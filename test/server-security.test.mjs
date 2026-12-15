import test from "node:test"
import assert from "node:assert/strict"
import http from "node:http"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { createServer } from "../opencodeweb-server.mjs"
import { validateWebPassword } from "../source-viewer.mjs"
import { openWebAccess, SESSION_COOKIE } from "../web-access.mjs"

const publicDir = fileURLToPath(new URL("../public", import.meta.url))

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject)
      resolve()
    })
  })
}

function close(server) {
  return new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())))
}

async function withWeb(options, run) {
  const server = createServer({ publicDir, password: "secret", ...options })
  await listen(server)
  try {
    return await run(`http://127.0.0.1:${server.address().port}`)
  } finally {
    await close(server)
  }
}

function rawGet(port, pathname, headers) {
  return new Promise((resolve, reject) => {
    const request = http.request(
      { host: "127.0.0.1", port, path: pathname, method: "GET", headers },
      (response) => {
        let body = ""
        response.on("data", (chunk) => {
          body += chunk
        })
        response.on("end", () => resolve({ status: response.statusCode, headers: response.headers, body }))
      },
    )
    request.on("error", reject)
    request.end()
  })
}

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "opencode-web-security-"))
}

const webToken = "test-web-password"
const authorization = `Basic ${Buffer.from(`opencode-web:${webToken}`).toString("base64")}`

const basicAuth = (user, password) => `Basic ${Buffer.from(`${user}:${password}`).toString("base64")}`
const sessionCookie = (session) => `${SESSION_COOKIE}=${session}`

function putAccess(base, body, headers = {}) {
  return fetch(`${base}/web/access`, {
    method: "PUT",
    headers: { "content-type": "application/json", origin: base, ...headers },
    body: JSON.stringify(body),
  })
}

function postLogin(base, token) {
  return fetch(`${base}/web/login`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: base },
    body: JSON.stringify({ token }),
  })
}

function loginCookie(response) {
  const header = response.headers.get("set-cookie")
  assert.ok(header)
  return header.split(";")[0]
}

function setupSession(access) {
  return sessionCookie(access.exchangeLoginToken(access.issueLoginToken()))
}

function seedWebAccess() {
  const dir = tempDir()
  const access = openWebAccess(dir)
  return { dir, access, cookie: setupSession(access) }
}

test("first-use link creates a session and sets a password while keeping that session", async () => {
  const dir = tempDir()
  const access = openWebAccess(dir)
  const setupFile = path.join(dir, "web-setup-code")
  try {
    assert.equal(fs.existsSync(setupFile), false)
    assert.deepEqual(access.settings(), { enabled: true, username: "opencode-web", setupPending: true, passwordSet: false })
    const token = access.issueLoginToken()
    assert.match(token, /^[A-Za-z0-9_-]{43}$/)
    assert.equal(fs.readFileSync(path.join(dir, "web-access.json"), "utf8").includes(token), false)
    await withWeb({ webAccess: access }, async (base) => {
      assert.equal((await fetch(`${base}/`)).status, 401)
      const navigation = await rawGet(new URL(base).port, "/", { "sec-fetch-mode": "navigate", "sec-fetch-site": "none" })
      assert.equal(navigation.status, 302)
      assert.equal(navigation.headers.location, "/login")
      const state = await fetch(`${base}/web/access`)
      assert.equal(state.status, 401)
      assert.equal(state.headers.get("www-authenticate"), null)
      const loginPage = await fetch(`${base}/login`)
      assert.equal(loginPage.status, 200)
      assert.match(await loginPage.text(), /\/login\.js/)
      const script = await fetch(`${base}/login.js`)
      assert.equal(script.status, 200)
      assert.match(await script.text(), /replaceState/)
      const crossSite = await fetch(`${base}/web/login`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: "http://other.example" },
        body: JSON.stringify({ token }),
      })
      assert.equal(crossSite.status, 403)
      const login = await postLogin(base, token)
      assert.equal(login.status, 200)
      assert.match(login.headers.get("set-cookie"),
        /^ocweb_session=[A-Za-z0-9_-]{43}; Path=\/; HttpOnly; SameSite=Strict; Max-Age=2592000$/)
      const cookie = loginCookie(login)
      assert.equal((await postLogin(base, token)).status, 401)
      const settings = await fetch(`${base}/web/access`, { headers: { cookie } })
      assert.deepEqual(await settings.json(),
        { enabled: true, username: "opencode-web", setupPending: true, passwordSet: false, session: true })
      const crossOrigin = await putAccess(base, {
        enabled: true, username: "owner", currentPassword: "", newPassword: "Owner!", confirmPassword: "Owner!",
      }, { cookie, origin: "http://other.example" })
      assert.equal(crossOrigin.status, 403)
      const save = await putAccess(base, {
        enabled: true, username: "owner", currentPassword: "", newPassword: "Owner!", confirmPassword: "Owner!",
      }, { cookie })
      assert.equal(save.status, 200)
      assert.equal((await fetch(base, { headers: { cookie } })).status, 200)
      assert.equal((await fetch(base, { headers: { authorization: basicAuth("owner", "Owner!") } })).status, 200)
    })
    assert.deepEqual(openWebAccess(dir).settings(),
      { enabled: true, username: "owner", setupPending: false, passwordSet: true })
    assert.throws(() => access.issueLoginToken(), /setup is pending/)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

test("access changes require the current password and a password change ends all browser logins", async () => {
  const { dir, access, cookie } = seedWebAccess()
  try {
    await access.update({ enabled: true, username: "owner", newPassword: "Owner!", confirmPassword: "Owner!" }, cookie)
    assert.equal(access.sessionActive(cookie), true)
    await withWeb({ webAccess: access }, async (base) => {
      const wrong = await putAccess(base, {
        enabled: true, username: "owner", currentPassword: "wrong", newPassword: "", confirmPassword: "",
      }, { cookie })
      assert.equal(wrong.status, 403)
      const rename = await putAccess(base, {
        enabled: false, username: "owner", currentPassword: "Owner!", newPassword: "", confirmPassword: "",
      }, { cookie })
      assert.equal(rename.status, 200)
      assert.equal(access.sessionActive(cookie), true)
      assert.equal((await fetch(`${base}/web/access`, { headers: { cookie } })).status, 200)
      const changed = await putAccess(base, {
        enabled: true, username: "new-user", currentPassword: "Owner!", newPassword: "New! ☕", confirmPassword: "New! ☕",
      }, { cookie })
      assert.equal(changed.status, 200)
      assert.equal(access.sessionActive(cookie), false)
      assert.equal((await fetch(base, { headers: { cookie } })).status, 401)
      assert.equal((await fetch(base, { headers: { authorization: basicAuth("owner", "Owner!") } })).status, 401)
      assert.equal((await fetch(base, { headers: { authorization: basicAuth("new-user", "New! ☕") } })).status, 200)
    })
    const saved = path.join(dir, "web-access.json")
    assert.equal(fs.statSync(saved).mode & 0o777, 0o600)
    const stored = JSON.parse(fs.readFileSync(saved, "utf8"))
    assert.equal(Object.hasOwn(stored, "password"), false)
    assert.match(stored.hash, /^[0-9a-f]{64}$/)
    assert.match(stored.salt, /^[0-9a-f]{32}$/)
    assert.deepEqual(openWebAccess(dir).settings(),
      { enabled: true, username: "new-user", setupPending: false, passwordSet: true })
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

test("refuses a new password when the repeated entry differs", async () => {
  const { dir, access, cookie } = seedWebAccess()
  try {
    await withWeb({ webAccess: access }, async (base) => {
      const response = await putAccess(base, {
        enabled: true,
        username: "owner",
        currentPassword: "",
        newPassword: "New! Owner",
        confirmPassword: "New! Typo",
      }, { cookie })
      assert.equal(response.status, 400)
      assert.match(await response.text(), /must match the new password/)
      assert.equal((await fetch(base, { headers: { cookie } })).status, 200)
    })
    assert.deepEqual(access.settings(), { enabled: true, username: "opencode-web", setupPending: true, passwordSet: false })
    assert.equal(access.sessionActive(cookie), true)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

test("skipping the password keeps setup pending, the session, and link access", async () => {
  const dir = tempDir()
  const access = openWebAccess(dir)
  let cookie = ""
  try {
    const firstToken = access.issueLoginToken()
    await withWeb({ webAccess: access }, async (base) => {
      const login = await postLogin(base, firstToken)
      assert.equal(login.status, 200)
      cookie = loginCookie(login)
      const missingSkip = await putAccess(base, {
        enabled: true, username: "opencode-web", currentPassword: "", newPassword: "", confirmPassword: "",
      }, { cookie })
      assert.equal(missingSkip.status, 400)
      const skip = await putAccess(base, {
        enabled: true, username: "owner", currentPassword: "", newPassword: "", confirmPassword: "", skipPassword: true,
      }, { cookie })
      assert.equal(skip.status, 200)
      assert.equal((await fetch(base, { headers: { cookie } })).status, 200)
      assert.deepEqual(access.settings(), { enabled: true, username: "owner", setupPending: true, passwordSet: false })
      const secondToken = access.issueLoginToken()
      assert.notEqual(secondToken, firstToken)
      assert.equal((await postLogin(base, secondToken)).status, 200)
    })
    assert.equal(openWebAccess(dir).sessionActive(cookie), true)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

test("one-time login tokens expire, work once, and only hashes are stored", () => {
  const dir = tempDir()
  let time = 1_000
  const access = openWebAccess(dir, { now: () => time })
  try {
    const token = access.issueLoginToken()
    const file = path.join(dir, "web-access.json")
    assert.equal(fs.readFileSync(file, "utf8").includes(token), false)
    const session = access.exchangeLoginToken(token)
    assert.match(session, /^[A-Za-z0-9_-]{43}$/)
    assert.equal(fs.readFileSync(file, "utf8").includes(session), false)
    assert.equal(access.exchangeLoginToken(token), null)
    assert.equal(access.sessionActive(sessionCookie(session)), true)
    time += 30 * 24 * 60 * 60 * 1000 + 1
    assert.equal(access.sessionActive(sessionCookie(session)), false)
    const expired = access.issueLoginToken()
    time += 10 * 60 * 1000 + 1
    assert.equal(access.exchangeLoginToken(expired), null)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

test("sign out removes only the current session", async () => {
  const dir = tempDir()
  const access = openWebAccess(dir)
  try {
    const first = setupSession(access)
    const second = setupSession(access)
    await withWeb({ webAccess: access }, async (base) => {
      const response = await fetch(`${base}/web/logout`, {
        method: "POST",
        headers: { origin: base, cookie: first },
      })
      assert.equal(response.status, 200)
      assert.match(response.headers.get("set-cookie"),
        /^ocweb_session=; Path=\/; HttpOnly; SameSite=Strict; Max-Age=0$/)
      assert.equal(access.sessionActive(first), false)
      assert.equal(access.sessionActive(second), true)
      assert.equal((await fetch(base, { headers: { cookie: second } })).status, 200)
    })
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

test("requires browser authentication for every route except the minimal health check", async () => {
  await withWeb({ webToken }, async (base) => {
    const health = await fetch(`${base}/health`)
    assert.deepEqual(await health.json(), { ok: true })
    for (const route of ["/", "/app.js", "/api/session", "/api/event", "/api/experimental/media/id", "/web/pins", "/web/backends", "/file?uri=file:///tmp/report.html", "/open-local", "/source"]) {
      const response = await fetch(base + route)
      assert.equal(response.status, 401, route)
      assert.equal(response.headers.get("www-authenticate"), 'Basic realm="OpenCode Web", charset="UTF-8"')
    }
    assert.equal((await fetch(`${base}/picker/directory`, { method: "POST" })).status, 401)
    const wrongPassword = `Basic ${Buffer.from("opencode-web:wrong-password").toString("base64")}`
    assert.equal((await fetch(base, { headers: { authorization: wrongPassword } })).status, 401)
    const response = await fetch(base, { headers: { authorization } })
    assert.equal(response.status, 200)
    assert.equal(response.headers.get("cache-control"), "no-store")
    assert.equal(response.headers.get("x-frame-options"), "DENY")
  })
})

test("an allowed frame ancestor can embed the app home and its login challenge", async () => {
  const frameAncestor = "http://127.0.0.1:8080"
  const headers = { authorization, "sec-fetch-site": "same-site", "sec-fetch-mode": "navigate" }
  await withWeb({ webToken, frameAncestor }, async (base) => {
    const app = await rawGet(new URL(base).port, "/", headers)
    assert.equal(app.status, 200)
    assert.equal(app.headers["content-security-policy"], `frame-ancestors ${frameAncestor}`)
    assert.equal(app.headers["x-frame-options"], undefined)

    const login = await fetch(base)
    assert.equal(login.status, 401)
    assert.equal(login.headers.get("x-frame-options"), "DENY")

    const framedLogin = await rawGet(new URL(base).port, "/", {
      "sec-fetch-site": "same-site", "sec-fetch-mode": "navigate", "sec-fetch-dest": "iframe",
    })
    assert.equal(framedLogin.status, 401)
    assert.equal(framedLogin.headers["content-security-policy"], app.headers["content-security-policy"])
    assert.match(framedLogin.headers["www-authenticate"], /^Basic /)

    const index = await fetch(`${base}/index.html`, { headers: { authorization } })
    assert.equal(index.status, 200)
    assert.equal(index.headers.get("x-frame-options"), "DENY")

    const api = await fetch(`${base}/api/session`, { headers: { authorization, origin: frameAncestor } })
    assert.equal(api.status, 403)
    assert.equal(api.headers.get("x-frame-options"), "DENY")
  })
})

test("rejects unsafe frame ancestor configuration", () => {
  for (const frameAncestor of ["", "*", "http://other.example:8080", "http://localhost",
    "http://localhost:8080/", "http://user@localhost:8080", "http://localhost:8080; script-src *",
    "http://localhost:8080 http://localhost:9090"]) {
    assert.throws(() => createServer({ password: "", frameAncestor }), /one HTTP loopback origin/)
  }
})

test("migrates a legacy password to a hash without changing login", async () => {
  const dir = tempDir()
  const file = path.join(dir, "web-access.json")
  const legacy = path.join(dir, "web-client-password")
  const custom = " Äbc:123!? & "
  try {
    fs.writeFileSync(file, JSON.stringify({ enabled: true, username: "owner", password: custom }), { mode: 0o600 })
    fs.writeFileSync(legacy, "old initial password", { mode: 0o600 })
    const webAccess = openWebAccess(dir)
    assert.equal(fs.existsSync(legacy), false)
    assert.equal(fs.readFileSync(file, "utf8").includes(custom), false)
    await withWeb({ webAccess }, async (base) => {
      const basic = (value) => `Basic ${Buffer.from(`owner:${value}`).toString("base64")}`
      assert.equal((await fetch(base, { headers: { authorization: basic(custom) } })).status, 200)
      assert.equal((await fetch(base, { headers: { authorization: basic(custom.trim()) } })).status, 401)
    })
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

test("deleting only the hash file starts a fresh, protected setup", async () => {
  const dir = tempDir()
  const state = path.join(dir, "web-access.json")
  try {
    const access = openWebAccess(dir)
    const cookie = setupSession(access)
    const firstToken = access.issueLoginToken()
    await access.update({ enabled: false, username: "owner", newPassword: "old-pass", confirmPassword: "old-pass" }, cookie)
    fs.unlinkSync(state)
    const reset = openWebAccess(dir)
    const secondToken = reset.issueLoginToken()
    assert.notEqual(firstToken, secondToken)
    assert.deepEqual(reset.settings(), { enabled: true, username: "opencode-web", setupPending: true, passwordSet: false })
    assert.equal(await reset.allows(basicAuth("owner", "old-pass")), false)
    assert.equal(reset.sessionActive(cookie), false)
    assert.equal(reset.exchangeLoginToken(firstToken), null)
    assert.match(reset.exchangeLoginToken(secondToken), /^[A-Za-z0-9_-]{43}$/)
    fs.chmodSync(state, 0o644)
    assert.throws(() => openWebAccess(dir), /owner-only/)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

test("migrates a pending setup code state to a login link setup", () => {
  const dir = tempDir()
  const state = path.join(dir, "web-access.json")
  const setup = path.join(dir, "web-setup-code")
  try {
    fs.writeFileSync(state, JSON.stringify({
      enabled: true,
      username: "opencode-web",
      setupPending: true,
      salt: "a".repeat(32),
      hash: "b".repeat(64),
    }), { mode: 0o600 })
    fs.writeFileSync(setup, "old-setup-code", { mode: 0o600 })
    const access = openWebAccess(dir)
    assert.equal(fs.existsSync(setup), false)
    assert.deepEqual(access.settings(), { enabled: true, username: "opencode-web", setupPending: true, passwordSet: false })
    assert.match(access.issueLoginToken(), /^[A-Za-z0-9_-]{43}$/)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

test("accepts short passwords but rejects empty, multiline, and oversized passwords", () => {
  assert.equal(validateWebPassword("x"), "x")
  for (const value of ["", "\n", "x\ny", "x\0y", "x".repeat(4097)]) {
    assert.throws(() => validateWebPassword(value), /non-empty single line/)
  }
})

test("rejects an untrusted Host even on a loopback connection with credentials", async () => {
  await withWeb({ webToken }, async (base) => {
    const { port } = new URL(base)
    const status = await new Promise((resolve, reject) => {
      const request = http.get(base, { headers: { host: `untrusted.example:${port}`, authorization } }, (response) => {
        response.resume()
        response.on("end", () => resolve(response.statusCode))
      })
      request.on("error", reject)
    })
    assert.equal(status, 403)
  })
})

test("rejects cross-origin calls even with the browser password", async () => {
  await withWeb({ webToken }, async (base) => {
    const response = await fetch(`${base}/api/session`, { headers: { authorization, origin: "http://127.0.0.1:1234" } })
    assert.equal(response.status, 403)
    const sameSite = await fetch(`${base}/api/session`, { headers: { authorization, "sec-fetch-site": "same-site" } })
    assert.equal(sameSite.status, 403)
  })
})

test("keeps SVG attachments from running scripts on the authenticated origin", async () => {
  const dir = tempDir()
  const file = path.join(dir, "image.svg")
  fs.writeFileSync(file, '<svg xmlns="http://www.w3.org/2000/svg"/>')
  try {
    await withWeb({ webToken }, async (base) => {
      const response = await fetch(`${base}/file?uri=${encodeURIComponent(`file://${file}`)}`, { headers: { authorization } })
      assert.equal(response.status, 200)
      assert.match(response.headers.get("content-security-policy"), /^sandbox;/)
    })
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

test("sends only the upstream password to OpenCode, not the browser password", async () => {
  const upstream = http.createServer((req, res) => res.end(req.headers.authorization || ""))
  await listen(upstream)
  try {
    await withWeb({ webToken, upstreamUrl: `http://127.0.0.1:${upstream.address().port}` }, async (base) => {
      const response = await fetch(`${base}/api/info`, { headers: { authorization } })
      assert.equal(await response.text(), `Basic ${Buffer.from("opencode:secret").toString("base64")}`)
      assert.equal(response.headers.get("cache-control"), "no-store")
    })
  } finally { await close(upstream) }
})

test("rejects a picker request from another origin", async () => {
  await withWeb(
    { pickDirectory: async () => "/tmp/picked-directory" },
    async (baseUrl) => {
      const response = await fetch(`${baseUrl}/picker/directory`, {
        method: "POST",
        headers: { origin: "http://evil.example" },
      })
      assert.equal(response.status, 403)
      assert.match(response.headers.get("content-type"), /application\/json/)
      assert.deepEqual(await response.json(), { error: "Cross-origin request rejected" })
    },
  )
})

test("accepts a picker request from the local origin", async () => {
  await withWeb(
    { pickDirectory: async () => "/tmp/picked-directory" },
    async (baseUrl) => {
      const response = await fetch(`${baseUrl}/picker/directory`, {
        method: "POST",
        headers: { origin: baseUrl },
      })
      assert.equal(response.status, 200)
      assert.deepEqual(await response.json(), { data: { directory: "/tmp/picked-directory" } })
    },
  )
})

test("rejects a malformed file uri escape", async () => {
  await withWeb({}, async (baseUrl) => {
    const port = new URL(baseUrl).port
    const response = await rawGet(port, "/file?uri=file:%E0%A4%A")
    assert.equal(response.status, 400)
    assert.equal(response.body, "bad uri")
  })
})

test("rejects a relative file uri", async () => {
  await withWeb({}, async (baseUrl) => {
    const uri = "file:relative.png"
    const response = await fetch(`${baseUrl}/file?uri=${encodeURIComponent(uri)}`)
    assert.equal(response.status, 400)
    assert.equal(await response.text(), "not absolute")
  })
})

test("rejects an image larger than 25 MB", async () => {
  const dir = tempDir()
  const file = path.join(dir, "huge.png")
  fs.writeFileSync(file, "")
  fs.truncateSync(file, 26 * 1024 * 1024)
  try {
    await withWeb({}, async (baseUrl) => {
      const uri = `file://${file}`
      const response = await fetch(`${baseUrl}/file?uri=${encodeURIComponent(uri)}`)
      assert.equal(response.status, 413)
      assert.equal(await response.text(), "file too large")
    })
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test("rejects a proxy request that leaves the upstream origin", async () => {
  await withWeb({ upstreamUrl: "http://127.0.0.1:9" }, async (baseUrl) => {
    const port = new URL(baseUrl).port
    // The path must still carry /api/ so that the proxy handles it.
    const response = await rawGet(port, "//example.com/api/x")
    assert.equal(response.status, 400)
    assert.equal(response.body, "bad target")
  })
})

test("reports an unreachable upstream", async () => {
  const probe = http.createServer()
  await listen(probe)
  const upstreamUrl = `http://127.0.0.1:${probe.address().port}`
  await close(probe)
  await withWeb({ upstreamUrl }, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/info`)
    assert.equal(response.status, 502)
    assert.match(await response.text(), /^upstream error: /)
  })
})

test("reports a failed composed index", async () => {
  const dir = tempDir()
  fs.writeFileSync(path.join(dir, "index.html"), "<!-- include partials/missing.html -->")
  try {
    await withWeb({ publicDir: dir, upstreamUrl: "http://127.0.0.1:9" }, async (baseUrl) => {
      const response = await fetch(`${baseUrl}/`)
      assert.equal(response.status, 500)
      assert.match(await response.text(), /ENOENT/)
    })
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test("reports a failed composed app", async () => {
  const dir = tempDir()
  fs.mkdirSync(path.join(dir, "js"))
  fs.writeFileSync(path.join(dir, "js", "app.parts.json"), JSON.stringify(["parts/missing.js"]))
  try {
    await withWeb({ publicDir: dir, upstreamUrl: "http://127.0.0.1:9" }, async (baseUrl) => {
      const response = await fetch(`${baseUrl}/app.js`)
      assert.equal(response.status, 500)
      assert.match(await response.text(), /ENOENT/)
    })
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test("serves html pages only from the pages directory, sandboxed", async () => {
  const dir = tempDir()
  const pages = path.join(dir, "public_html")
  fs.mkdirSync(pages)
  fs.writeFileSync(path.join(pages, "r.html"), "<p>hi</p>")
  fs.writeFileSync(path.join(dir, "outside.html"), "<p>no</p>")
  fs.symlinkSync(path.join(dir, "outside.html"), path.join(pages, "link.html"))
  try {
    await withWeb({ pagesDir: pages }, async (baseUrl) => {
      const get = (file) => fetch(`${baseUrl}/file?uri=${encodeURIComponent("file://" + file)}`)
      const ok = await get(path.join(pages, "r.html"))
      assert.equal(ok.status, 200)
      assert.match(ok.headers.get("content-type"), /text\/html/)
      assert.match(ok.headers.get("content-security-policy"), /^sandbox allow-scripts/)
      assert.equal(await ok.text(), "<p>hi</p>")
      assert.equal((await get(path.join(dir, "outside.html"))).status, 403)
      assert.equal((await get(path.join(pages, "link.html"))).status, 403)
      assert.equal((await get(path.join(pages, "../outside.html"))).status, 403)
    })
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
