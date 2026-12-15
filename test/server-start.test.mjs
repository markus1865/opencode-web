import test from "node:test"
import assert from "node:assert/strict"
import http from "node:http"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { spawn } from "node:child_process"
import { fileURLToPath } from "node:url"
import { createServer } from "../opencodeweb-server.mjs"
import { openWebAccess } from "../web-access.mjs"

const root = fileURLToPath(new URL("..", import.meta.url))
const serverPath = path.join(root, "opencodeweb-server.mjs")
const publicDir = path.join(root, "public")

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

function runServer(env) {
  return new Promise((resolve, reject) => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "opencode-web-start-"))
    const child = spawn(process.execPath, [serverPath], {
      env: { ...process.env, HOME: home, ...env },
      stdio: ["ignore", "pipe", "pipe"],
    })
    let stdout = ""
    let stderr = ""
    child.stdout.on("data", (chunk) => {
      stdout += chunk
    })
    child.stderr.on("data", (chunk) => {
      stderr += chunk
    })
    const timer = setTimeout(() => child.kill("SIGKILL"), 5000)
    child.on("error", reject)
    child.on("exit", (code, signal) => {
      clearTimeout(timer)
      fs.rmSync(home, { recursive: true, force: true })
      resolve({ code, signal, stdout, stderr })
    })
  })
}

function startServer(home, port) {
  const child = spawn(process.execPath, [serverPath], {
    env: { ...process.env, HOME: home, OPENCODE_WEB_COPILOT: "off", OPENCODE_WEB_PORT: String(port) },
    stdio: ["ignore", "pipe", "pipe"],
  })
  let stdout = ""
  child.stdout.on("data", (chunk) => {
    stdout += chunk
  })
  const exited = new Promise((resolve) => child.once("exit", resolve))
  return { child, exited, stdout: () => stdout }
}

async function waitForOutput(server, text) {
  const deadline = Date.now() + 5000
  while (!server.stdout().includes(text)) {
    if (Date.now() > deadline) throw new Error(`Server did not print ${text}: ${server.stdout()}`)
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
}

async function freePort() {
  const probe = http.createServer()
  await listen(probe)
  const port = probe.address().port
  await close(probe)
  return port
}

test("reports a port that another program uses", async () => {
  const blocker = http.createServer((req, res) => {
    res.writeHead(200, { "content-type": "text/html" })
    res.end("another program")
  })
  await listen(blocker)
  const port = blocker.address().port
  try {
    const result = await runServer({ OPENCODE_WEB_PORT: String(port) })
    assert.equal(result.code, 1)
    assert.match(result.stderr, new RegExp(`Port ${port} is in use`))
    assert.doesNotMatch(result.stderr, /EADDRINUSE/)
  } finally {
    await close(blocker)
  }
})

test("refuses to start on a non-loopback address", async () => {
  const result = await runServer({ OPENCODE_WEB_HOST: "0.0.0.0" })
  assert.equal(result.code, 1)
  assert.match(result.stderr, /must be a loopback address/)
})

test("reports an opencode web server that is already running", async () => {
  const running = createServer({
    publicDir,
    upstreamUrl: "http://127.0.0.1:9",
    password: "secret",
  })
  await listen(running)
  const port = running.address().port
  try {
    const result = await runServer({ OPENCODE_WEB_PORT: String(port) })
    assert.equal(result.code, 0)
    assert.match(result.stdout, new RegExp(`opencode web is already running at http://127\\.0\\.0\\.1:${port}`))
  } finally {
    await close(running)
  }
})

test("prints a first-use hint without the setup code on start", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "opencode-web-first-use-"))
  const port = await freePort()
  const server = startServer(home, port)
  try {
    await waitForOutput(server, "Choose a user name and a new password there.")
    const stdout = server.stdout()
    const setupFile = path.join(home, ".config", "opencode-web", "web-setup-code")
    const code = fs.readFileSync(setupFile, "utf8")
    assert.match(stdout, new RegExp(`First use: open http://127\\.0\\.0\\.1:${port} and sign in as opencode-web with the one-time setup code in ${setupFile}\\.`))
    assert.match(stdout, new RegExp(`Run cat ${setupFile} to read the code\\.`))
    assert.match(stdout, /Enter the code again in Settings > Access\./)
    assert.doesNotMatch(stdout, new RegExp(code))
  } finally {
    server.child.kill("SIGKILL")
    await server.exited
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test("prints no first-use hint after setup is complete", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "opencode-web-set-up-"))
  const settingsDir = path.join(home, ".config", "opencode-web")
  const access = openWebAccess(settingsDir)
  const code = fs.readFileSync(path.join(settingsDir, "web-setup-code"), "utf8")
  await access.update({ enabled: true, username: "owner", currentPassword: code, newPassword: "Owner!" })
  const server = startServer(home, await freePort())
  try {
    await waitForOutput(server, "copilot cli backend off")
    await new Promise((resolve) => setTimeout(resolve, 250))
    assert.doesNotMatch(server.stdout(), /First use:/)
  } finally {
    server.child.kill("SIGKILL")
    await server.exited
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test("reports a bad port value without a stack trace", async () => {
  const result = await runServer({ OPENCODE_WEB_PORT: "abc" })
  assert.equal(result.code, 1)
  assert.match(result.stderr, /OPENCODE_WEB_PORT must be a port number: abc/)
  assert.doesNotMatch(result.stderr, /\n\s+at /)
})

test("reports an already running app when the source viewer port is occupied", async () => {
  const dir = fs.mkdtempSync(path.join(fs.existsSync("/tmp/opencode") ? "/tmp/opencode" : os.tmpdir(), "source-start-"))
  const app = createServer({ publicDir, upstreamUrl: "http://127.0.0.1:9" })
  const viewer = http.createServer()
  await listen(app)
  await listen(viewer)
  try {
    const port = app.address().port
    const result = await runServer({ HOME: dir, OPENCODE_WEB_COPILOT: "off", OPENCODE_WEB_PORT: String(port), OPENCODE_WEB_SOURCE_PORT: String(viewer.address().port), OPENCODE_WEB_SOURCE_ROOTS: dir })
    assert.equal(result.code, 0)
    assert.match(result.stdout, /opencode web is already running/)
  } finally {
    await close(viewer)
    await close(app)
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
