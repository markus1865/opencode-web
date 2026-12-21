import test from "node:test"
import assert from "node:assert/strict"
import { configDefaults } from "../public/config.js"

const STORAGE_KEY = "ocweb.settings"
let loadCount = 0

function stubStorage(raw) {
  const previous = globalThis.localStorage
  globalThis.localStorage = {
    getItem: (key) => (key === STORAGE_KEY ? raw : null),
  }
  return () => {
    if (previous === undefined) delete globalThis.localStorage
    else globalThis.localStorage = previous
  }
}

async function loadStored(raw) {
  const restore = stubStorage(raw)
  try {
    loadCount += 1
    return await import(`../public/config.js?stored=${loadCount}`)
  } finally {
    restore()
  }
}

function assertDefaults(settings) {
  assert.deepEqual(settings, configDefaults)
}

test("a valid stored number overrides the default", async () => {
  const { config } = await loadStored(JSON.stringify({ sidebarWidth: 400, historyLimit: 80 }))
  assert.equal(config.sidebarWidth, 400)
  assert.equal(config.historyLimit, 80)
})

test("session load size accepts integers from 1 to 1000", async () => {
  for (const value of [1, 300, 1000]) {
    const { config } = await loadStored(JSON.stringify({ sessionPageSize: value }))
    assert.equal(config.sessionPageSize, value)
  }
  for (const value of [0, -1, 1.5, 1001, "300"]) {
    const { config } = await loadStored(JSON.stringify({ sessionPageSize: value }))
    assert.equal(config.sessionPageSize, 300)
  }
})

test("drops stored numbers that are zero, negative, or not numeric", async () => {
  const payloads = [
    { sidebarWidth: 0 },
    { sidebarWidth: -10 },
    { sidebarWidth: "400" },
  ]
  for (const settings of payloads) {
    const { config } = await loadStored(JSON.stringify(settings))
    assert.equal(config.sidebarWidth, configDefaults.sidebarWidth, JSON.stringify(settings))
  }
})

test("drops a stored NaN that JSON writes as null", async () => {
  const { config } = await loadStored(JSON.stringify({ sidebarWidth: Number.NaN }))
  assert.equal(config.sidebarWidth, configDefaults.sidebarWidth)
})

test("drops stored positive and negative infinity", async () => {
  const payloads = ['{"sidebarWidth":1e999}', '{"sidebarWidth":-1e999}']
  for (const raw of payloads) {
    const { config } = await loadStored(raw)
    assert.equal(config.sidebarWidth, configDefaults.sidebarWidth, raw)
  }
})

test("drops a stored theme outside the known list", async () => {
  const { config } = await loadStored(JSON.stringify({ theme: "solarized" }))
  assert.equal(config.theme, configDefaults.theme)
})

test("drops a stored boolean with the wrong type", async () => {
  const payloads = [
    { desktopNotifications: 1 },
    { desktopNotifications: "true" },
    { desktopNotifications: null },
  ]
  for (const settings of payloads) {
    const { config } = await loadStored(JSON.stringify(settings))
    assert.equal(config.desktopNotifications, configDefaults.desktopNotifications, JSON.stringify(settings))
  }
})

test("keeps a valid stored sidebar setting", async () => {
  const { config } = await loadStored(JSON.stringify({ sidebarVisible: false }))
  assert.equal(config.sidebarVisible, false)
})

test("drops an invalid stored sidebar setting", async () => {
  const payloads = [{ sidebarVisible: "no" }, { sidebarVisible: 0 }, { sidebarVisible: null }]
  for (const settings of payloads) {
    const { config } = await loadStored(JSON.stringify(settings))
    assert.equal(config.sidebarVisible, configDefaults.sidebarVisible, JSON.stringify(settings))
  }
})

test("backend settings default on and accept only stored booleans", async () => {
  const { config } = await loadStored(JSON.stringify({ opencodeEnabled: false, copilotEnabled: "false" }))
  assert.equal(config.opencodeEnabled, false)
  assert.equal(config.copilotEnabled, true)
  const other = await loadStored(JSON.stringify({ opencodeEnabled: true, copilotEnabled: false }))
  assert.equal(other.config.opencodeEnabled, true)
  assert.equal(other.config.copilotEnabled, false)
})

test("invalid JSON falls back to the defaults", async () => {
  const { config } = await loadStored("{")
  assertDefaults(config)
})

test("a stored value that is not an object falls back to the defaults", async () => {
  for (const raw of ["null", "42", "[]", '"text"']) {
    const { config } = await loadStored(raw)
    assertDefaults(config)
  }
})
