import test from "node:test"
import assert from "node:assert/strict"
import http from "node:http"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { createServer } from "../opencodeweb-server.mjs"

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

function rawGet(port, pathname) {
  return new Promise((resolve, reject) => {
    const request = http.request(
      { host: "127.0.0.1", port, path: pathname, method: "GET" },
      (response) => {
        let body = ""
        response.on("data", (chunk) => {
          body += chunk
        })
        response.on("end", () => resolve({ status: response.statusCode, body }))
      },
    )
    request.on("error", reject)
    request.end()
  })
}

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "opencode-web-security-"))
}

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
