import test from "node:test"
import assert from "node:assert/strict"
import { config, configDefaults } from "../public/config.js"

const defaults = {
  workbarHeight: 18,
  thinkbarHeight: 18,
  stripeRatio: 3,
  recentSessions: 20,
  sessionPageSize: 300,
  recentDirectories: 12,
  historyLimit: 50,
  maxAttachmentBytes: 20 * 1024 * 1024,
  maxTabs: 1,
  maxClosedTabs: 20,
  sidebarWidth: 272,
}

const THEMES = ["dark", "light"]
const STORAGE_KEY = "ocweb.settings"

function numbersOnly(settings) {
  const values = {}
  for (const [name, value] of Object.entries(settings)) {
    if (typeof value === "number") values[name] = value
  }
  return values
}

function stubStoredSettings(settings) {
  const previous = globalThis.localStorage
  globalThis.localStorage = {
    getItem: (key) => (key === STORAGE_KEY ? JSON.stringify(settings) : null),
  }
  return () => {
    if (previous === undefined) delete globalThis.localStorage
    else globalThis.localStorage = previous
  }
}

test("numeric config values are positive numbers", () => {
  for (const [name, value] of Object.entries(numbersOnly(config))) {
    assert.equal(typeof value, "number", `${name} is not a number`)
    assert.ok(Number.isFinite(value), `${name} is not finite`)
    assert.ok(value > 0, `${name} is not positive`)
  }
})

test("config holds the default values", () => {
  assert.deepEqual(numbersOnly(config), defaults)
  assert.deepEqual(numbersOnly(configDefaults), defaults)
  assert.equal(config.theme, "dark")
  assert.equal(configDefaults.theme, "dark")
})

test("desktop notifications are on by default", () => {
  assert.equal(config.desktopNotifications, true)
  assert.equal(configDefaults.desktopNotifications, true)
})

test("the sidebar is visible by default", () => {
  assert.equal(config.sidebarVisible, true)
  assert.equal(configDefaults.sidebarVisible, true)
})

test("theme holds a known value", () => {
  assert.ok(THEMES.includes(config.theme), `unknown theme ${config.theme}`)
  assert.ok(THEMES.includes(configDefaults.theme), `unknown default theme ${configDefaults.theme}`)
})

test("a stored light theme is kept", async () => {
  const restore = stubStoredSettings({ theme: "light" })
  try {
    const stored = await import("../public/config.js?theme=light")
    assert.equal(stored.config.theme, "light")
  } finally {
    restore()
  }
})

test("an unknown stored theme falls back to dark", async () => {
  const restore = stubStoredSettings({ theme: "sepia" })
  try {
    const stored = await import("../public/config.js?theme=sepia")
    assert.equal(stored.config.theme, "dark")
  } finally {
    restore()
  }
})

test("a stored notification setting is kept", async () => {
  const restore = stubStoredSettings({ desktopNotifications: false })
  try {
    const stored = await import("../public/config.js?notifications=false")
    assert.equal(stored.config.desktopNotifications, false)
  } finally {
    restore()
  }
})

test("a stored notification setting that is not a boolean is dropped", async () => {
  const restore = stubStoredSettings({ desktopNotifications: "off" })
  try {
    const stored = await import("../public/config.js?notifications=off")
    assert.equal(stored.config.desktopNotifications, true)
  } finally {
    restore()
  }
})
