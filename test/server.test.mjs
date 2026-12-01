import test, { after, before } from "node:test"
import assert from "node:assert/strict"
import http from "node:http"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { createServer, readPassword } from "../server.mjs"

const publicDir = fileURLToPath(new URL("../public", import.meta.url))
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "opencode-web-test-"))
const imagePath = path.join(tempDir, "pixel.png")
const textPath = path.join(tempDir, "note.txt")
fs.writeFileSync(
  imagePath,
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2n2kAAAAASUVORK5CYII=",
    "base64",
  ),
)
fs.writeFileSync(textPath, "not an image")

let mock
let web
let baseUrl

function listen(server) {
  return new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
}

function close(server) {
  return new Promise((resolve) => server.close(resolve))
}

before(async () => {
  mock = http.createServer((req, res) => {
    let body = ""
    req.on("data", (chunk) => {
      body += chunk
    })
    req.on("end", () => {
      if (req.url === "/api/event") {
        res.writeHead(200, { "content-type": "text/event-stream" })
        res.write("data: one\n\n")
        res.end("data: two\n\n")
        return
      }
      res.writeHead(200, { "content-type": "application/json" })
      res.end(
        JSON.stringify({
          path: req.url,
          method: req.method,
          auth: req.headers.authorization,
          body,
        }),
      )
    })
  })
  await listen(mock)
  web = createServer({
    publicDir,
    upstreamUrl: `http://127.0.0.1:${mock.address().port}`,
    password: "secret",
  })
  await listen(web)
  baseUrl = `http://127.0.0.1:${web.address().port}`
})

after(async () => {
  await close(web)
  await close(mock)
  fs.rmSync(tempDir, { recursive: true, force: true })
})

function rawRequest(pathname) {
  return new Promise((resolve, reject) => {
    const request = http.request(
      { host: "127.0.0.1", port: web.address().port, path: pathname, method: "GET" },
      (response) => {
        let body = ""
        response.on("data", (chunk) => {
          body += chunk
        })
        response.on("end", () => {
          resolve({ status: response.statusCode, body, headers: response.headers })
        })
      },
    )
    request.on("error", reject)
    request.end()
  })
}

test("readPassword uses XDG_CONFIG_HOME", () => {
  const configHome = fs.mkdtempSync(path.join(os.tmpdir(), "opencode-web-xdg-"))
  const serviceFile = path.join(configHome, "opencode", "service.json")
  fs.mkdirSync(path.dirname(serviceFile), { recursive: true })
  fs.writeFileSync(serviceFile, JSON.stringify({ password: "xdg-secret" }))
  const saved = {}
  for (const name of ["OPENCODE_PASSWORD", "OPENCODE_SERVICE_FILE", "XDG_CONFIG_HOME"]) {
    saved[name] = process.env[name]
  }
  try {
    delete process.env.OPENCODE_PASSWORD
    delete process.env.OPENCODE_SERVICE_FILE
    process.env.XDG_CONFIG_HOME = configHome
    assert.equal(readPassword(), "xdg-secret")
  } finally {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
    fs.rmSync(configHome, { recursive: true, force: true })
  }
})

test("health reports the upstream", async () => {
  const response = await fetch(`${baseUrl}/health`)
  assert.equal(response.status, 200)
  const body = await response.json()
  assert.equal(body.ok, true)
  assert.match(body.upstream, /^http:\/\/127\.0\.0\.1:\d+$/)
})

test("serves the index page", async () => {
  const response = await fetch(`${baseUrl}/`)
  assert.equal(response.status, 200)
  assert.match(response.headers.get("content-type"), /text\/html/)
  assert.match(await response.text(), /opencode/)
})

test("serves the stylesheet", async () => {
  const response = await fetch(`${baseUrl}/style.css`)
  assert.equal(response.status, 200)
  assert.match(response.headers.get("content-type"), /text\/css/)
})

test("returns 404 for a missing file", async () => {
  const response = await fetch(`${baseUrl}/missing-file`)
  assert.equal(response.status, 404)
})

test("does not serve a file outside the public directory", async () => {
  const response = await rawRequest("/%2e%2e%2fserver.mjs")
  assert.notEqual(response.status, 200)
  assert.doesNotMatch(response.body, /createServer/)
})

test("proxies API calls with Basic auth", async () => {
  const response = await fetch(`${baseUrl}/api/info`)
  assert.equal(response.status, 200)
  const body = await response.json()
  assert.equal(body.path, "/api/info")
  assert.equal(body.auth, "Basic " + Buffer.from("opencode:secret").toString("base64"))
})

test("forwards the request method and body", async () => {
  const response = await fetch(`${baseUrl}/api/session`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: '{"title":"hello"}',
  })
  assert.equal(response.status, 200)
  const body = await response.json()
  assert.equal(body.method, "POST")
  assert.equal(body.body, '{"title":"hello"}')
})

test("proxies the event stream", async () => {
  const response = await fetch(`${baseUrl}/api/event`)
  assert.equal(response.status, 200)
  assert.match(response.headers.get("content-type"), /text\/event-stream/)
  const text = await response.text()
  assert.match(text, /data: one/)
  assert.match(text, /data: two/)
})

test("serves a local image", async () => {
  const uri = `file://${imagePath}`
  const response = await fetch(`${baseUrl}/file?uri=${encodeURIComponent(uri)}`)
  assert.equal(response.status, 200)
  assert.match(response.headers.get("content-type"), /image\/png/)
  const bytes = Buffer.from(await response.arrayBuffer())
  assert.ok(bytes.length > 0)
})

test("rejects a local file that is not an image", async () => {
  const uri = `file://${textPath}`
  const response = await fetch(`${baseUrl}/file?uri=${encodeURIComponent(uri)}`)
  assert.equal(response.status, 403)
})

test("rejects a non-file image uri", async () => {
  const uri = "https://example.com/pixel.png"
  const response = await fetch(`${baseUrl}/file?uri=${encodeURIComponent(uri)}`)
  assert.equal(response.status, 400)
})

test("rejects a remote file uri", async () => {
  const uri = "file://example.com/tmp/pixel.png"
  const response = await fetch(`${baseUrl}/file?uri=${encodeURIComponent(uri)}`)
  assert.equal(response.status, 403)
})
