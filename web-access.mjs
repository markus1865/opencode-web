import { createHash, randomBytes, scrypt, scryptSync, timingSafeEqual } from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { promisify } from "node:util"
import { readPrivateCredential, validateWebPassword } from "./source-viewer.mjs"

const derive = promisify(scrypt)
const KEY_BYTES = 32
const SETUP_USER = "opencode-web"
const SCRYPT = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }

function identity({ enabled, username }) {
  if (typeof enabled !== "boolean") throw new Error("Choose whether to require browser login")
  if (typeof username !== "string" || !/^[a-zA-Z0-9._@+-]{1,128}$/.test(username)) {
    throw new Error("Use 1–128 letters, digits or ._@+- for the user name")
  }
  return { enabled, username }
}

function save(file, text, createOnly = false) {
  const temp = `${file}.${randomBytes(8).toString("hex")}.tmp`
  try {
    fs.writeFileSync(temp, text, { mode: 0o600, flag: "wx" })
    if (createOnly) fs.linkSync(temp, file)
    else fs.renameSync(temp, file)
  } finally { fs.rmSync(temp, { force: true }) }
}

function initialHash(password) {
  const salt = randomBytes(16).toString("hex")
  return { salt, hash: scryptSync(password, salt, KEY_BYTES, SCRYPT).toString("hex") }
}

function loadAccess(directory) {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 })
  const stat = fs.lstatSync(directory)
  if (!stat.isDirectory() || stat.uid !== process.getuid() || (stat.mode & 0o077)) {
    throw new Error("Web access settings directory must be owned by the user and private")
  }
  const file = path.join(directory, "web-access.json")
  const setupFile = path.join(directory, "web-setup-code")
  const legacyFile = path.join(directory, "web-client-password")
  let state
  try { state = JSON.parse(readPrivateCredential(file, 32768)) }
  catch (error) {
    if (error.code !== "ENOENT") throw error
    const code = randomBytes(32).toString("hex")
    state = { enabled: true, username: SETUP_USER, setupPending: true, ...initialHash(code) }
    // Install the hash only once, so concurrent starts cannot overwrite the code.
    save(file, JSON.stringify(state), true)
    save(setupFile, code)
  }
  const who = identity(state)
  if (Object.hasOwn(state, "password") && !Object.hasOwn(state, "hash")) {
    state = { ...who, setupPending: false, ...initialHash(validateWebPassword(state.password)) }
    save(file, JSON.stringify(state))
  }
  if (typeof state.setupPending !== "boolean" || !/^[a-f0-9]{32}$/.test(state.salt) ||
      !/^[a-f0-9]{64}$/.test(state.hash) || (state.setupPending && (!state.enabled || state.username !== SETUP_USER))) {
    throw new Error("Invalid web access settings")
  }
  fs.rmSync(legacyFile, { force: true })
  if (!state.setupPending) fs.rmSync(setupFile, { force: true })
  return { file, setupFile, state }
}

export function openWebAccess(directory) {
  const loaded = loadAccess(directory)
  let state = loaded.state
  let acceptedDigest
  let pending = 0

  // Limit memory used by untrusted password attempts. Cache only a successful
  // header digest in memory so normal app requests do not repeat scrypt.
  async function check(password, snapshot) {
    if (typeof password !== "string" || !password || Buffer.byteLength(password) > 4096 || pending >= 2) return false
    pending++
    try {
      const key = await derive(password, snapshot.salt, KEY_BYTES, SCRYPT)
      return state === snapshot && timingSafeEqual(key, Buffer.from(snapshot.hash, "hex"))
    } finally { pending-- }
  }

  return {
    settings: () => ({ enabled: state.enabled, username: state.username, setupPending: state.setupPending }),
    async verifyPassword(password) {
      const snapshot = state
      return await check(password, snapshot) && state === snapshot
    },
    async allows(authorization) {
      const snapshot = state
      if (!snapshot.enabled) return true
      const match = /^Basic ([a-z0-9+/]+={0,2})$/i.exec(authorization)
      if (!match) return false
      const digest = createHash("sha256").update(match[1]).digest()
      if (acceptedDigest && timingSafeEqual(digest, acceptedDigest)) return true
      const pair = Buffer.from(match[1], "base64").toString("utf8")
      const separator = pair.indexOf(":")
      if (separator < 0 || pair.slice(0, separator) !== snapshot.username ||
          !await check(pair.slice(separator + 1), snapshot) || state !== snapshot) return false
      acceptedDigest = digest
      return true
    },
    async update(body) {
      const snapshot = state
      if (!await check(body?.currentPassword, snapshot)) {
        throw Object.assign(new Error("Current password or setup code is incorrect"), { status: 403 })
      }
      const { enabled, username, newPassword, confirmPassword } = body
      let next
      try {
        if (confirmPassword !== undefined && confirmPassword !== newPassword) throw new Error("The repeated password must match the new password")
        if (snapshot.setupPending && (!newPassword || newPassword === body.currentPassword)) throw new Error("Choose a new password different from the setup code")
        next = { ...identity({ enabled, username }), setupPending: false, salt: snapshot.salt, hash: snapshot.hash }
        if (newPassword !== "") validateWebPassword(newPassword)
      } catch (error) { throw Object.assign(error, { status: 400 }) }
      if (newPassword !== "") {
        if (pending >= 2) throw Object.assign(new Error("Password checks are busy; try again"), { status: 503 })
        const salt = randomBytes(16).toString("hex")
        pending++
        try { next = { ...next, salt, hash: (await derive(newPassword, salt, KEY_BYTES, SCRYPT)).toString("hex") } }
        finally { pending-- }
      }
      if (state !== snapshot) throw Object.assign(new Error("Access settings changed; reload and try again"), { status: 409 })
      save(loaded.file, JSON.stringify(next))
      state = next
      acceptedDigest = undefined
      if (snapshot.setupPending) {
        try { fs.rmSync(loaded.setupFile, { force: true }) }
        catch (error) { console.error("Could not remove the invalidated web setup code file:", error.code || error.name) }
      }
    },
  }
}
