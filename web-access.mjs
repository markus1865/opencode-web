import { createHash, randomBytes, scrypt, scryptSync, timingSafeEqual } from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { promisify } from "node:util"
import { readPrivateCredential, validateWebPassword } from "./source-viewer.mjs"

const derive = promisify(scrypt)
const KEY_BYTES = 32
const SETUP_USER = "opencode-web"
const SCRYPT = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }
const STATE_VERSION = 2
const HASH_PATTERN = /^[a-f0-9]{64}$/
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/
const PASSWORD_MISMATCH = "The repeated password must match the new password"
const LOGIN_TOKEN_TTL_MS = 10 * 60 * 1000
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000
const SESSION_TTL_SECONDS = SESSION_TTL_MS / 1000

export const SESSION_COOKIE = "ocweb_session"
export const LOGIN_TOKEN_TTL_MINUTES = LOGIN_TOKEN_TTL_MS / 60000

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

function randomToken() {
  return randomBytes(32).toString("base64url")
}

function hashToken(token) {
  return createHash("sha256").update(token).digest("hex")
}

function sameHash(left, right) {
  const a = Buffer.from(left, "hex")
  const b = Buffer.from(right, "hex")
  return a.length === b.length && timingSafeEqual(a, b)
}

function cookieValue(header, name) {
  if (typeof header !== "string") return null
  for (const part of header.split(";")) {
    const separator = part.indexOf("=")
    if (separator === -1) continue
    if (part.slice(0, separator).trim() === name) return part.slice(separator + 1).trim()
  }
  return null
}

function sessionHash(cookieHeader) {
  const token = cookieValue(cookieHeader, SESSION_COOKIE)
  return token && TOKEN_PATTERN.test(token) ? hashToken(token) : null
}

function sessionExists(snapshot, hash, current) {
  if (!hash) return false
  return snapshot.sessions.some((session) => session.expiresAt > current && sameHash(session.hash, hash))
}

function newState() {
  return {
    version: STATE_VERSION,
    enabled: true,
    username: SETUP_USER,
    setupPending: true,
    passwordSet: false,
    sessions: [],
    loginToken: null,
  }
}

function migrateState(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Invalid web access settings")
  if (Object.hasOwn(raw, "password") && !Object.hasOwn(raw, "hash")) {
    const who = identity(raw)
    return {
      state: {
        version: STATE_VERSION,
        ...who,
        setupPending: false,
        passwordSet: true,
        ...initialHash(validateWebPassword(raw.password)),
        sessions: [],
        loginToken: null,
      },
      changed: true,
    }
  }
  if (raw.version === STATE_VERSION) return { state: raw, changed: false }
  const who = identity(raw)
  if (typeof raw.setupPending !== "boolean") throw new Error("Invalid web access settings")
  if (raw.setupPending) {
    return {
      state: {
        version: STATE_VERSION,
        enabled: true,
        username: SETUP_USER,
        setupPending: true,
        passwordSet: false,
        sessions: [],
        loginToken: null,
      },
      changed: true,
    }
  }
  return {
    state: {
      version: STATE_VERSION,
      ...who,
      setupPending: false,
      passwordSet: true,
      salt: raw.salt,
      hash: raw.hash,
      sessions: [],
      loginToken: null,
    },
    changed: true,
  }
}

function normalizeState(state, current) {
  identity(state)
  if (state.version !== STATE_VERSION || typeof state.setupPending !== "boolean" || typeof state.passwordSet !== "boolean") {
    throw new Error("Invalid web access settings")
  }
  if (state.passwordSet) {
    if (state.setupPending || !/^[a-f0-9]{32}$/.test(state.salt) || !HASH_PATTERN.test(state.hash)) {
      throw new Error("Invalid web access settings")
    }
  } else if (!state.setupPending || !state.enabled) {
    throw new Error("Invalid web access settings")
  }
  if (!Array.isArray(state.sessions)) throw new Error("Invalid web access settings")
  let changed = false
  const sessions = []
  for (const session of state.sessions) {
    if (!session || typeof session !== "object" || !HASH_PATTERN.test(session.hash) || !Number.isFinite(session.expiresAt)) {
      throw new Error("Invalid web access settings")
    }
    if (session.expiresAt > current) sessions.push({ hash: session.hash, expiresAt: session.expiresAt })
    else changed = true
  }
  let loginToken = state.loginToken ?? null
  if (loginToken !== null) {
    if (typeof loginToken !== "object" || !HASH_PATTERN.test(loginToken.hash) ||
        !Number.isFinite(loginToken.expiresAt) || !state.setupPending || state.passwordSet) {
      throw new Error("Invalid web access settings")
    }
    if (loginToken.expiresAt <= current) {
      loginToken = null
      changed = true
    }
  }
  if (loginToken !== state.loginToken) changed = true
  const next = {
    version: STATE_VERSION,
    enabled: state.enabled,
    username: state.username,
    setupPending: state.setupPending,
    passwordSet: state.passwordSet,
    sessions,
    loginToken,
  }
  if (state.passwordSet) {
    next.salt = state.salt
    next.hash = state.hash
  }
  return { state: next, changed }
}

function loadAccess(directory, current) {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 })
  const stat = fs.lstatSync(directory)
  if (!stat.isDirectory() || stat.uid !== process.getuid() || (stat.mode & 0o077)) {
    throw new Error("Web access settings directory must be owned by the user and private")
  }
  const file = path.join(directory, "web-access.json")
  const legacyFile = path.join(directory, "web-client-password")
  const setupFile = path.join(directory, "web-setup-code")
  let raw
  try { raw = JSON.parse(readPrivateCredential(file, 32768)) }
  catch (error) {
    if (error.code !== "ENOENT") throw error
    raw = newState()
    save(file, JSON.stringify(raw), true)
  }
  const migrated = migrateState(raw)
  const normalized = normalizeState(migrated.state, current)
  if (migrated.changed || normalized.changed) save(file, JSON.stringify(normalized.state))
  fs.rmSync(legacyFile, { force: true })
  fs.rmSync(setupFile, { force: true })
  return { file, state: normalized.state }
}

export function createSessionCookieHeader(token) {
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_TTL_SECONDS}`
}

export function clearSessionCookieHeader() {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`
}

export function openWebAccess(directory, { now = Date.now } = {}) {
  const loaded = loadAccess(directory, now())
  let state = loaded.state
  let acceptedDigest
  let pending = 0

  // Limit memory used by untrusted password attempts. Cache only a successful
  // header digest in memory so normal app requests do not repeat scrypt.
  async function check(password, snapshot) {
    if (!snapshot.passwordSet || typeof password !== "string" || !password ||
        Buffer.byteLength(password) > 4096 || pending >= 2) return false
    pending++
    try {
      const key = await derive(password, snapshot.salt, KEY_BYTES, SCRYPT)
      return state === snapshot && timingSafeEqual(key, Buffer.from(snapshot.hash, "hex"))
    } finally { pending-- }
  }

  return {
    settings: () => ({
      enabled: state.enabled,
      username: state.username,
      setupPending: state.setupPending,
      passwordSet: state.passwordSet,
    }),
    sessionActive: (cookieHeader) => sessionExists(state, sessionHash(cookieHeader), now()),
    issueLoginToken() {
      if (!state.setupPending || state.passwordSet) {
        throw new Error("Login links are only available while setup is pending")
      }
      const token = randomToken()
      const next = {
        ...state,
        loginToken: { hash: hashToken(token), expiresAt: now() + LOGIN_TOKEN_TTL_MS },
      }
      save(loaded.file, JSON.stringify(next))
      state = next
      acceptedDigest = undefined
      return token
    },
    exchangeLoginToken(token) {
      const snapshot = state
      const stored = snapshot.loginToken
      const current = now()
      if (!snapshot.setupPending || snapshot.passwordSet || !stored) return null
      if (typeof token !== "string" || !TOKEN_PATTERN.test(token)) return null
      if (stored.expiresAt <= current) {
        const next = { ...snapshot, loginToken: null }
        save(loaded.file, JSON.stringify(next))
        state = next
        return null
      }
      if (!sameHash(hashToken(token), stored.hash)) return null
      const sessionToken = randomToken()
      const next = {
        ...snapshot,
        loginToken: null,
        sessions: [...snapshot.sessions, { hash: hashToken(sessionToken), expiresAt: current + SESSION_TTL_MS }],
      }
      save(loaded.file, JSON.stringify(next))
      state = next
      acceptedDigest = undefined
      return sessionToken
    },
    async verifyPassword(password) {
      const snapshot = state
      return await check(password, snapshot) && state === snapshot
    },
    async allows(authorization, cookieHeader = "") {
      const snapshot = state
      if (!snapshot.enabled) return true
      if (sessionExists(snapshot, sessionHash(cookieHeader), now())) return true
      if (!snapshot.passwordSet) return false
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
    logout(cookieHeader) {
      const hash = sessionHash(cookieHeader)
      if (!hash) return
      const sessions = state.sessions.filter((session) => !sameHash(session.hash, hash))
      if (sessions.length === state.sessions.length) return
      const next = { ...state, sessions }
      save(loaded.file, JSON.stringify(next))
      state = next
      acceptedDigest = undefined
    },
    async update(body, cookieHeader = "") {
      const snapshot = state
      const current = now()
      const actorHash = sessionHash(cookieHeader)
      if (snapshot.passwordSet) {
        if (!await check(body?.currentPassword, snapshot)) {
          throw Object.assign(new Error("Current password is incorrect"), { status: 403 })
        }
      } else if (!sessionExists(snapshot, actorHash, current)) {
        throw Object.assign(new Error("OpenCode Web login required"), { status: 403 })
      }
      const { enabled, username, confirmPassword, skipPassword } = body ?? {}
      const newPassword = body?.newPassword ?? ""
      let next
      try {
        if (confirmPassword !== undefined && confirmPassword !== newPassword) throw new Error(PASSWORD_MISMATCH)
        if (!snapshot.passwordSet) {
          if (skipPassword === true && newPassword !== "") throw new Error("Skip password setup cannot include a new password")
          if (!newPassword && skipPassword !== true) throw new Error("Enter a new password, or choose to skip password setup")
        }
        if (newPassword !== "") validateWebPassword(newPassword)
        const who = identity({ enabled, username })
        if (!snapshot.passwordSet && !newPassword && !who.enabled) {
          throw new Error("Set a browser password before turning off browser login")
        }
        next = {
          version: STATE_VERSION,
          ...who,
          setupPending: snapshot.setupPending,
          passwordSet: snapshot.passwordSet,
          sessions: snapshot.sessions,
          loginToken: snapshot.loginToken ?? null,
        }
        if (snapshot.passwordSet) {
          next.salt = snapshot.salt
          next.hash = snapshot.hash
        } else if (!newPassword) {
          next.setupPending = true
          next.passwordSet = false
        }
      } catch (error) { throw Object.assign(error, { status: 400 }) }
      if (newPassword !== "") {
        if (pending >= 2) throw Object.assign(new Error("Password checks are busy; try again"), { status: 503 })
        const salt = randomBytes(16).toString("hex")
        pending++
        let hash
        try { hash = (await derive(newPassword, salt, KEY_BYTES, SCRYPT)).toString("hex") }
        finally { pending-- }
        if (state !== snapshot) throw Object.assign(new Error("Access settings changed; reload and try again"), { status: 409 })
        const sessions = snapshot.passwordSet
          ? []
          : snapshot.sessions.filter((session) => session.expiresAt > now() && actorHash && sameHash(session.hash, actorHash))
        next = {
          version: STATE_VERSION,
          enabled,
          username,
          setupPending: false,
          passwordSet: true,
          salt,
          hash,
          sessions,
          loginToken: null,
        }
      } else if (state !== snapshot) {
        throw Object.assign(new Error("Access settings changed; reload and try again"), { status: 409 })
      }
      save(loaded.file, JSON.stringify(next))
      state = next
      acceptedDigest = undefined
    },
  }
}
