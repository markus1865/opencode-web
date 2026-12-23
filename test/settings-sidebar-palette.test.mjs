import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import vm from "node:vm"
import { clampSidebarWidth, escapeHtml, filterPalette, sortByPrompted } from "../public/lib.js"

const read = (name) => fs.readFileSync(new URL(`../public/js/parts/${name}`, import.meta.url), "utf8")
const plain = (value) => JSON.parse(JSON.stringify(value))

function styleRecorder() {
  const properties = new Map()
  return {
    colorScheme: "",
    properties,
    setProperty(name, value) {
      properties.set(name, value)
    },
  }
}

function classList() {
  const names = new Set()
  return {
    add(name) {
      names.add(name)
    },
    remove(name) {
      names.delete(name)
    },
    contains(name) {
      return names.has(name)
    },
    toggle(name, force) {
      const next = force === undefined ? !names.has(name) : Boolean(force)
      if (next) names.add(name)
      else names.delete(name)
      return next
    },
    values() {
      return [...names]
    },
  }
}

function fakeNode(overrides = {}) {
  const node = {
    hidden: true,
    value: "",
    checked: false,
    disabled: false,
    textContent: "",
    innerHTML: "",
    className: "",
    selectionStart: 0,
    focused: false,
    selected: false,
    listeners: {},
    attributes: {},
    setAttribute(name, value) {
      this.attributes[name] = value
    },
    addEventListener(type, callback) {
      this.listeners[type] = callback
    },
    focus() {
      this.focused = true
      if (this.ownerDocument) this.ownerDocument.activeElement = this
    },
    select() {
      this.selected = true
    },
    contains() {
      return false
    },
    querySelector() {
      return null
    },
    querySelectorAll() {
      return []
    },
    getBoundingClientRect() {
      return { width: 0 }
    },
    ...overrides,
  }
  return node
}

function fakeTimers() {
  let nextId = 0
  const pending = new Map()
  return {
    set(callback, delay) {
      const id = (nextId += 1)
      pending.set(id, { callback, delay })
      return id
    },
    clear(id) {
      pending.delete(id)
    },
    get size() {
      return pending.size
    },
    delays() {
      return [...pending.values()].map((entry) => entry.delay)
    },
    run() {
      const entries = [...pending.values()]
      pending.clear()
      return entries.map((entry) => entry.callback())
    },
    async flush() {
      return Promise.all(this.run())
    },
  }
}

function settingsHarness(options = {}) {
  const document = { activeElement: null, documentElement: { dataset: {}, style: styleRecorder() } }
  const nodes = new Map()
  const node = (selector) => {
    if (!nodes.has(selector)) {
      const element = fakeNode()
      element.ownerDocument = document
      nodes.set(selector, element)
    }
    return nodes.get(selector)
  }
  const storage = new Map()
  const localStorage = {
    getItem(key) {
      return storage.has(key) ? storage.get(key) : null
    },
    setItem(key, value) {
      storage.set(key, String(value))
    },
    removeItem(key) {
      storage.delete(key)
    },
  }
  const config = {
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
    sidebarVisible: true,
    theme: "dark",
    desktopNotifications: true,
    opencodeEnabled: true,
    copilotEnabled: true,
    ...options.config,
  }
  const toasts = []
  const reloads = []
  const requests = []
  const counters = { requests: 0 }
  const context = vm.createContext({
    $: node,
    document,
    config,
    localStorage,
    COPILOT_PERMISSION_MODES: ["ask", "reads", "edits", "all"],
    COPILOT_PERMISSION_DETAILS: { ask: "Ask.", reads: "Read.", edits: "Edit.", all: "All." },
    async api(path, request) {
      requests.push({ path, request })
      if (options.api) return options.api(path, request)
      return { mode: "ask" }
    },
    location: {
      reload() {
        reloads.push(true)
      },
    },
    toast(message, kind = "") {
      toasts.push({ message, kind })
    },
    notificationPermission() {
      return options.permission ?? "granted"
    },
    Notification: {
      async requestPermission() {
        counters.requests += 1
      },
    },
    clampSidebarWidth,
    clearTimeout,
    setTimeout,
  })
  vm.runInContext(read("14b-settings.js"), context)
  return {
    context,
    config,
    document,
    localStorage,
    nodes,
    node,
    storage,
    toasts,
    reloads,
    requests,
    counters,
    run: (code) => vm.runInContext(code, context),
  }
}

const NUMBER_FIELDS = [
  ["#settings-workbar-height", "workbarHeight"],
  ["#settings-thinkbar-height", "thinkbarHeight"],
  ["#settings-stripe-ratio", "stripeRatio"],
  ["#settings-recent-sessions", "recentSessions"],
  ["#settings-session-page-size", "sessionPageSize"],
  ["#settings-recent-directories", "recentDirectories"],
  ["#settings-history-limit", "historyLimit"],
  ["#settings-attachment-mb", "maxAttachmentBytes"],
  ["#settings-max-tabs", "maxTabs"],
  ["#settings-closed-tabs", "maxClosedTabs"],
  ["#settings-sidebar-width", "sidebarWidth"],
]

function fillNumberFields(app, values = {}) {
  for (const [selector, name] of NUMBER_FIELDS) {
    app.node(selector).value = String(values[name] ?? app.config[name] / (name === "maxAttachmentBytes" ? 1024 * 1024 : 1))
  }
}

test("source directory settings load and save the complete list", async () => {
  const app = settingsHarness({ api: async (route, request) => {
    assert.equal(route, "/web/source-roots")
    const body = request ? JSON.parse(request.body) : null
    return request
      ? { roots: body.roots, allowUntracked: body.allowUntracked, inactive: [], revision: "next" }
      : { roots: ["/first"], allowUntracked: ["/first"], inactive: [], revision: "initial" }
  } })
  await app.run("loadSourceRoots()")
  assert.equal(app.node("#settings-source-roots").value, "/first")
  assert.equal(app.node("#settings-source-roots-untracked").value, "/first")
  app.node("#settings-source-roots").value = "/first\n/data"
  app.node("#settings-source-roots-untracked").value = "/data/sub"
  app.node("#settings-source-roots-password").value = "password"
  await app.run("saveSourceRoots({ preventDefault() {} })")
  assert.deepEqual(JSON.parse(app.requests[1].request.body), { roots: ["/first", "/data"], allowUntracked: ["/data/sub"], revision: "initial", currentPassword: "password" })
  assert.equal(app.node("#settings-source-roots-password").value, "")
  assert.match(app.node("#settings-source-roots-status").textContent, /immediately/)
})

test("source directory settings reject relative paths and show save errors", async () => {
  const app = settingsHarness({ api: async (route, request) => {
    if (request) throw new Error("save failed")
    return { roots: [], inactive: [], revision: "initial" }
  } })
  await app.run("loadSourceRoots()")
  assert.equal(app.node("#settings-source-roots-untracked").value, "")
  app.node("#settings-source-roots").value = "relative"
  app.node("#settings-source-roots-password").value = "password"
  await app.run("saveSourceRoots({ preventDefault() {} })")
  assert.match(app.node("#settings-source-roots-status").textContent, /absolute/)
  assert.equal(app.requests.length, 1)
  app.node("#settings-source-roots").value = "/data"
  await app.run("saveSourceRoots({ preventDefault() {} })")
  assert.match(app.node("#settings-source-roots-status").textContent, /save failed/)
  assert.equal(app.node("#settings-source-roots-save").disabled, false)
})

test("source directory settings reject untracked directories outside the approved list", async () => {
  const app = settingsHarness({ api: async (route, request) => {
    if (request) throw new Error("unexpected save")
    return { roots: ["/first"], allowUntracked: [], inactive: [], revision: "initial" }
  } })
  await app.run("loadSourceRoots()")
  app.node("#settings-source-roots").value = "/first"
  app.node("#settings-source-roots-untracked").value = "/other"
  app.node("#settings-source-roots-password").value = "password"
  await app.run("saveSourceRoots({ preventDefault() {} })")
  assert.match(app.node("#settings-source-roots-status").textContent, /inside an approved directory/)
  assert.equal(app.requests.length, 1)
  assert.equal(app.node("#settings-source-roots-untracked").focused, true)
})

test("first use opens Access settings and saves the owner's choice without keeping the password in the form", async () => {
  const app = settingsHarness({ api: async (route) => route === "/web/access"
    ? { enabled: true, username: "opencode-web", setupPending: true, passwordSet: false, session: true }
    : { mode: "ask" } })
  await app.context.offerWebAccessSetup()
  assert.equal(app.node("#settings-page-access").hidden, false)
  assert.equal(app.node("#settings-access-setup").hidden, false)
  assert.equal(app.node("#settings-access-current-row").hidden, true)
  assert.equal(app.node("#settings-access-skip").hidden, false)
  assert.equal(app.node("#settings-access-logout").hidden, false)
  assert.equal(app.node("#settings-access-save").textContent, "Set password")
  app.node("#settings-access-enabled").checked = false
  app.node("#settings-access-username").value = "owner"
  app.node("#settings-access-new").value = "New!"
  app.node("#settings-access-confirm").value = "New!"
  await app.context.saveAccessSettings({ preventDefault() {} })
  const request = app.requests.find(({ request }) => request?.method === "PUT")
  assert.deepEqual(JSON.parse(request.request.body), {
    enabled: false, username: "owner", currentPassword: "", newPassword: "New!", confirmPassword: "New!",
  })
  assert.equal(app.node("#settings-access-current").value, "")
  assert.equal(app.node("#settings-access-new").value, "")
  assert.equal(app.node("#settings-access-confirm").value, "")
  assert.equal(app.reloads.length, 1)
})

test("first-use save without a password tells the owner to skip instead", async () => {
  const app = settingsHarness()
  app.context.showAccessSettings({ enabled: true, username: "opencode-web", setupPending: true, passwordSet: false, session: true })
  await app.context.saveAccessSettings({ preventDefault() {} })
  assert.equal(app.requests.length, 0)
  assert.match(app.node("#settings-access-status").textContent, /Skip password for now/)
  assert.equal(app.reloads.length, 0)
})

test("skipping the setup password sends the skip request without passwords", async () => {
  const app = settingsHarness({ api: async (route) => route === "/web/access"
    ? { enabled: true, username: "opencode-web", setupPending: true, passwordSet: false, session: true }
    : { mode: "ask" } })
  await app.context.offerWebAccessSetup()
  app.node("#settings-access-username").value = "owner"
  await app.context.skipAccessPassword({ preventDefault() {} })
  const request = app.requests.find(({ request }) => request?.method === "PUT")
  assert.deepEqual(JSON.parse(request.request.body), {
    enabled: true, username: "owner", currentPassword: "", newPassword: "", confirmPassword: "", skipPassword: true,
  })
  assert.equal(app.reloads.length, 1)
})

test("sign out posts to logout when a session is active", async () => {
  const app = settingsHarness({ api: async (route) => route === "/web/logout" ? { ok: true } : { mode: "ask" } })
  app.context.showAccessSettings({ enabled: true, username: "owner", setupPending: false, passwordSet: true, session: true })
  assert.equal(app.node("#settings-access-logout").hidden, false)
  assert.equal(app.node("#settings-access-skip").hidden, true)
  assert.equal(app.node("#settings-access-save").textContent, "Save access settings")
  await app.context.logoutWebAccess()
  const request = app.requests.find(({ path }) => path === "/web/logout")
  assert.equal(request.request.method, "POST")
  assert.equal(app.reloads.length, 1)
})

test("access settings block a new password when the repeat value differs", async () => {
  const app = settingsHarness()
  app.context.showAccessSettings({ enabled: true, username: "owner", setupPending: false })
  app.node("#settings-access-current").value = "current-test-password"
  app.node("#settings-access-new").value = "New!"
  app.node("#settings-access-confirm").value = "Other!"
  await app.context.saveAccessSettings({ preventDefault() {} })
  assert.equal(app.requests.length, 0)
  assert.match(app.node("#settings-access-status").textContent, /must match the new password/)
  assert.equal(app.node("#settings-access-new").value, "New!")
  assert.equal(app.node("#settings-access-confirm").value, "Other!")
  assert.equal(app.reloads.length, 0)
  app.node("#settings-access-confirm").value = "New!"
  await app.context.saveAccessSettings({ preventDefault() {} })
  assert.equal(app.requests.length, 1)
  assert.equal(JSON.parse(app.requests[0].request.body).confirmPassword, "New!")
  assert.equal(app.node("#settings-access-confirm").value, "")
  assert.equal(app.reloads.length, 1)
})

test("openSettings fills the scaled values and focuses the first field", () => {
  const app = settingsHarness({
    config: {
      workbarHeight: 21,
      thinkbarHeight: 22,
      stripeRatio: 4,
      recentSessions: 7,
      recentDirectories: 8,
      historyLimit: 9,
      maxAttachmentBytes: 30 * 1024 * 1024,
      maxTabs: 4,
      maxClosedTabs: 11,
      sidebarWidth: 320,
      theme: "light",
      desktopNotifications: true,
      sidebarVisible: false,
    },
  })
  app.context.openSettings()
  assert.equal(app.node("#settings-workbar-height").value, "21")
  assert.equal(app.node("#settings-thinkbar-height").value, "22")
  assert.equal(app.node("#settings-stripe-ratio").value, "4")
  assert.equal(app.node("#settings-recent-sessions").value, "7")
  assert.equal(app.node("#settings-recent-directories").value, "8")
  assert.equal(app.node("#settings-history-limit").value, "9")
  assert.equal(app.node("#settings-attachment-mb").value, "30")
  assert.equal(app.node("#settings-max-tabs").value, "4")
  assert.equal(app.node("#settings-closed-tabs").value, "11")
  assert.equal(app.node("#settings-sidebar-width").value, "320")
  assert.equal(app.node("#settings-theme").value, "light")
  assert.equal(app.node("#settings-notifications").checked, true)
  assert.equal(app.node("#settings-opencode-enabled").checked, true)
  assert.equal(app.node("#settings-copilot-enabled").checked, true)
  assert.equal(app.node("#settings-sidebar-visible").checked, false)
  assert.equal(app.node("#settings-wrap").hidden, false)
  assert.equal(app.document.activeElement, app.node("#settings-workbar-height"))
})

test("settings pages show one page at a time", () => {
  const app = settingsHarness()
  app.node("#settings-tab-copilot").listeners.click()
  assert.equal(app.node("#settings-page-general").hidden, true)
  assert.equal(app.node("#settings-page-copilot").hidden, false)
  assert.equal(app.node("#settings-tab-copilot").attributes["aria-pressed"], "true")
})

test("settings load and save the shared Copilot allow mode", async () => {
  const app = settingsHarness({ api: async (_path, request) => ({ mode: request ? "edits" : "reads" }) })
  app.context.openSettings()
  await app.context.loadSettingsCopilotMode()
  assert.equal(app.node("#settings-copilot-allow").value, "reads")
  fillNumberFields(app)
  app.node("#settings-copilot-allow").value = "edits"
  await app.context.saveSettings()
  assert.deepEqual(JSON.parse(app.requests.at(-1).request.body), { mode: "edits" })
  assert.equal(app.reloads.length, 1)
})

test("a failed Copilot allow save keeps the settings open", async () => {
  const app = settingsHarness({ api: async (_path, request) => {
    if (request) throw new Error("offline")
    return { mode: "ask" }
  } })
  app.context.openSettings()
  await app.context.loadSettingsCopilotMode()
  fillNumberFields(app)
  app.node("#settings-copilot-allow").value = "all"
  await app.context.saveSettings()
  assert.equal(app.storage.has("ocweb.settings"), false)
  assert.equal(app.reloads.length, 0)
  assert.match(app.toasts.at(-1).message, /offline/)
})

test("an unavailable Copilot setting cannot be edited", async () => {
  const app = settingsHarness({ api: async () => { throw new Error("offline") } })
  await app.context.loadSettingsCopilotMode()
  assert.equal(app.node("#settings-copilot-allow").disabled, true)
  assert.match(app.node("#settings-copilot-allow-hint").textContent, /offline/)
})

test("saving unchanged settings does not overwrite the shared Copilot mode", async () => {
  const app = settingsHarness()
  app.context.openSettings()
  await app.context.loadSettingsCopilotMode()
  fillNumberFields(app)
  await app.context.saveSettings()
  assert.equal(app.requests.filter((item) => item.request?.method === "PUT").length, 0)
})

test("closeSettings hides the panel and restores focus only from inside", () => {
  const inside = settingsHarness()
  inside.node("#settings-wrap").hidden = false
  inside.node("#settings-wrap").contains = (element) => element === inside.node("#settings-workbar-height")
  inside.node("#settings-workbar-height").focus()
  inside.context.closeSettings()
  assert.equal(inside.node("#settings-wrap").hidden, true)
  assert.equal(inside.document.activeElement, inside.node("#settings-btn"))

  const outside = settingsHarness()
  outside.node("#settings-wrap").hidden = false
  outside.node("#input").focus()
  outside.context.closeSettings()
  assert.equal(outside.node("#settings-wrap").hidden, true)
  assert.equal(outside.node("#settings-btn").focused, false)
})

test("readNumberSettings accepts positive integers and scales the attachment size", () => {
  const app = settingsHarness()
  fillNumberFields(app, {
    workbarHeight: 5,
    thinkbarHeight: 6,
    stripeRatio: 7,
    recentSessions: 8,
    sessionPageSize: 300,
    recentDirectories: 9,
    historyLimit: 10,
    maxAttachmentBytes: 30,
    maxTabs: 4,
    maxClosedTabs: 11,
    sidebarWidth: 320,
  })
  assert.deepEqual(plain(app.context.readNumberSettings()), {
    workbarHeight: 5,
    thinkbarHeight: 6,
    stripeRatio: 7,
    recentSessions: 8,
    sessionPageSize: 300,
    recentDirectories: 9,
    historyLimit: 10,
    maxAttachmentBytes: 30 * 1024 * 1024,
    maxTabs: 4,
    maxClosedTabs: 11,
    sidebarWidth: 320,
  })
  assert.equal(app.toasts.length, 0)
})

test("readNumberSettings rejects zero, negative, decimal and text values", () => {
  for (const raw of ["0", "-3", "1.5", "abc"]) {
    const app = settingsHarness()
    fillNumberFields(app)
    app.node("#settings-workbar-height").value = raw
    assert.equal(app.context.readNumberSettings(), null, raw)
    assert.equal(app.toasts.length, 1, raw)
    assert.match(app.toasts[0].message, /overall bar height must be a positive number/)
    assert.equal(app.toasts[0].kind, "error")
  }
})

test("session load size rejects values above 1000", () => {
  const app = settingsHarness()
  fillNumberFields(app, { sessionPageSize: 1001 })
  assert.equal(app.context.readNumberSettings(), null)
  assert.match(app.toasts[0].message, /session load size must not exceed 1000/)
})

test("the settings wheel steps number fields and clamps them", () => {
  const app = settingsHarness()
  assert.equal(typeof app.node("#settings-wrap").listeners.wheel, "function")
  const input = app.node("#settings-max-tabs")
  input.type = "number"
  input.step = "1"
  input.min = "1"
  input.max = "4"
  input.value = "2"
  let prevented = 0
  const wheel = (deltaY) => {
    app.context.handleSettingsWheel({
      target: input,
      deltaY,
      preventDefault() {
        prevented += 1
      },
    })
  }
  wheel(-1)
  assert.equal(input.value, "3")
  wheel(-1)
  assert.equal(input.value, "4")
  wheel(-1)
  assert.equal(input.value, "4")
  wheel(1)
  assert.equal(input.value, "3")
  input.value = "1"
  wheel(1)
  assert.equal(input.value, "1")
  assert.equal(prevented, 5)
})

test("the settings wheel ignores other controls and an empty delta", () => {
  const app = settingsHarness()
  const input = app.node("#settings-max-tabs")
  input.type = "number"
  input.step = "1"
  input.min = "1"
  input.value = "2"
  let prevented = 0
  const wheel = (target, deltaY) => {
    app.context.handleSettingsWheel({
      target,
      deltaY,
      preventDefault() {
        prevented += 1
      },
    })
  }
  wheel(app.node("#settings-theme"), -1)
  wheel(app.node("#settings-notifications"), -1)
  wheel(input, 0)
  assert.equal(input.value, "2")
  assert.equal(prevented, 0)
})

test("readTheme keeps a known theme and falls back to dark", () => {
  const app = settingsHarness()
  app.node("#settings-theme").value = "light"
  assert.equal(app.context.readTheme(), "light")
  app.node("#settings-theme").value = "dark"
  assert.equal(app.context.readTheme(), "dark")
  app.node("#settings-theme").value = "neon"
  assert.equal(app.context.readTheme(), "dark")
})

test("storeClientSetting merges stored values and recovers from invalid JSON", () => {
  const app = settingsHarness()
  app.storage.set("ocweb.settings", JSON.stringify({ theme: "light", sidebarWidth: 300 }))
  app.context.storeClientSetting({ sidebarWidth: 250, recentSessions: 5 })
  assert.deepEqual(JSON.parse(app.storage.get("ocweb.settings")), {
    theme: "light",
    sidebarWidth: 250,
    recentSessions: 5,
  })

  app.storage.set("ocweb.settings", "{not json")
  app.context.storeClientSetting({ theme: "dark" })
  assert.deepEqual(JSON.parse(app.storage.get("ocweb.settings")), { theme: "dark" })
})

test("requestNotifications skips a disabled request and keeps a granted one quiet", async () => {
  const disabled = settingsHarness()
  await disabled.context.requestNotifications(false)
  assert.equal(disabled.counters.requests, 0)
  assert.deepEqual(disabled.toasts, [])

  const granted = settingsHarness({ permission: "granted" })
  await granted.context.requestNotifications(true)
  assert.equal(granted.counters.requests, 0)
  assert.deepEqual(granted.toasts, [])

  const unsupported = settingsHarness({ permission: "unsupported" })
  await unsupported.context.requestNotifications(true)
  assert.equal(unsupported.counters.requests, 0)
  assert.deepEqual(unsupported.toasts, [])
})

test("requestNotifications warns when denied and asks when undecided", async () => {
  const denied = settingsHarness({ permission: "denied" })
  await denied.context.requestNotifications(true)
  assert.equal(denied.counters.requests, 0)
  assert.match(denied.toasts[0].message, /browser blocks notifications/)
  assert.equal(denied.toasts[0].kind, "error")

  const undecided = settingsHarness({ permission: "default" })
  await undecided.context.requestNotifications(true)
  assert.equal(undecided.counters.requests, 1)
  assert.deepEqual(undecided.toasts, [])
})

test("saveSettings stores the values, clamps the sidebar and reloads", async () => {
  const app = settingsHarness()
  fillNumberFields(app, { ...app.config, maxAttachmentBytes: 20, sidebarWidth: 9999 })
  app.node("#settings-theme").value = "light"
  app.node("#settings-opencode-enabled").checked = true
  app.node("#settings-copilot-enabled").checked = false
  app.node("#settings-notifications").checked = true
  app.node("#settings-sidebar-visible").checked = false
  await app.context.saveSettings()
  const stored = JSON.parse(app.storage.get("ocweb.settings"))
  assert.equal(stored.sidebarWidth, 640)
  assert.equal(stored.theme, "light")
  assert.equal(stored.desktopNotifications, true)
  assert.equal(stored.opencodeEnabled, true)
  assert.equal(stored.copilotEnabled, false)
  assert.equal(stored.sidebarVisible, false)
  assert.equal(stored.workbarHeight, 18)
  assert.equal(stored.maxAttachmentBytes, 20 * 1024 * 1024)
  assert.equal(app.reloads.length, 1)
})

test("saveSettings requires at least one enabled backend", async () => {
  const app = settingsHarness()
  fillNumberFields(app)
  await app.context.saveSettings()
  assert.equal(app.storage.has("ocweb.settings"), false)
  assert.equal(app.reloads.length, 0)
  assert.match(app.toasts[0].message, /at least one backend/)
})

test("saveSettings stops on an invalid number", async () => {
  const app = settingsHarness()
  fillNumberFields(app)
  app.node("#settings-workbar-height").value = "0"
  await app.context.saveSettings()
  assert.equal(app.storage.has("ocweb.settings"), false)
  assert.equal(app.reloads.length, 0)
  assert.match(app.toasts[0].message, /overall bar height/)
})

test("resetSettings removes the stored key and reloads", () => {
  const app = settingsHarness()
  app.storage.set("ocweb.settings", "{}")
  app.context.resetSettings()
  assert.equal(app.storage.has("ocweb.settings"), false)
  assert.equal(app.reloads.length, 1)
})

test("applyTheme sets the theme and falls back to dark", () => {
  const app = settingsHarness()
  app.context.applyTheme("light")
  assert.equal(app.document.documentElement.dataset.theme, "light")
  assert.equal(app.document.documentElement.style.colorScheme, "light")
  app.context.applyTheme("unknown")
  assert.equal(app.document.documentElement.dataset.theme, "dark")
  assert.equal(app.document.documentElement.style.colorScheme, "dark")
})

test("applyLayout writes the bar heights, stripe ratio and clamped width", () => {
  const app = settingsHarness()
  app.config.workbarHeight = 25
  app.config.thinkbarHeight = 26
  app.config.stripeRatio = 5
  app.config.sidebarWidth = 900
  app.context.applyLayout()
  const style = app.document.documentElement.style
  assert.equal(style.properties.get("--workbar-height"), "25px")
  assert.equal(style.properties.get("--thinkbar-height"), "26px")
  assert.equal(style.properties.get("--stripe-ratio"), "5")
  assert.equal(style.properties.get("--sidebar-width"), "640px")
})

function paletteHarness(options = {}) {
  const document = { activeElement: null }
  const nodes = new Map()
  const node = (selector) => {
    if (!nodes.has(selector)) {
      const element = fakeNode()
      element.ownerDocument = document
      nodes.set(selector, element)
    }
    return nodes.get(selector)
  }
  const state = {
    sessions: [],
    skills: [],
    prompt: { mode: null, items: [], index: 0, token: null },
    ...options.state,
  }
  const calls = {
    selectSession: [],
    selectPrompt: 0,
    insertMention: [],
    insertSkillMention: [],
    closePromptMenu: 0,
    focusPrompt: 0,
    toasts: [],
  }
  const timers = fakeTimers()
  const commandCalls = []
  const context = vm.createContext({
    $: node,
    document,
    state,
    esc: escapeHtml,
    sortByPrompted,
    filterPalette,
    commandItems(query) {
      commandCalls.push(query)
      return options.commands ?? []
    },
    selectSession(id) {
      calls.selectSession.push(id)
      return Promise.resolve()
    },
    selectPrompt() {
      calls.selectPrompt += 1
    },
    insertMention(path) {
      calls.insertMention.push(path)
    },
    insertSkillMention(id, name) {
      calls.insertSkillMention.push({ id, name })
    },
    closePromptMenu() {
      calls.closePromptMenu += 1
    },
    focusPrompt() { calls.focusPrompt += 1 },
    toast(message, kind = "") {
      calls.toasts.push({ message, kind })
    },
    fetchFileItems: options.fetchFileItems ?? (async () => []),
    clearTimeout: timers.clear,
    setTimeout: timers.set,
  })
  vm.runInContext(read("14c-palette.js"), context)
  return {
    context,
    document,
    node,
    state,
    calls,
    commandCalls,
    timers,
    run: (code) => vm.runInContext(code, context),
    setFiles(files) {
      vm.runInContext(`paletteFiles = ${JSON.stringify(files)}`, context)
    },
    setVisible(entries) {
      vm.runInContext(`paletteVisible = ${JSON.stringify(entries)}`, context)
    },
  }
}

test("paletteSessionEntries sorts by the last prompt and labels empty titles", () => {
  const app = paletteHarness({
    state: {
      sessions: [
        { id: "old", title: " Old ", location: { directory: "/a" }, time: { created: 100 } },
        { id: "busy", title: "Busy", time: { created: 50, busy: 200 } },
        { id: "new", title: "   ", location: { directory: "/c" }, time: { created: 300 } },
      ],
    },
  })
  assert.deepEqual(plain(app.context.paletteSessionEntries()), [
    { kind: "session", group: "sessions", id: "new", label: "untitled", detail: "/c" },
    { kind: "session", group: "sessions", id: "busy", label: "Busy", detail: "" },
    { kind: "session", group: "sessions", id: "old", label: "Old", detail: "/a" },
  ])
})

test("paletteCommandEntries keeps local and remote commands with their labels", () => {
  const app = paletteHarness({
    commands: [
      { name: "new", local: true, description: "create a session" },
      { name: "deploy", local: false, description: "deploy the app" },
      { name: "plain", local: true },
    ],
  })
  assert.deepEqual(plain(app.context.paletteCommandEntries()), [
    { kind: "command", group: "commands", name: "new", local: true, label: "new", detail: "create a session" },
    { kind: "command", group: "commands", name: "deploy", local: false, label: "deploy", detail: "deploy the app" },
    { kind: "command", group: "commands", name: "plain", local: true, label: "plain", detail: "" },
  ])
  assert.deepEqual(app.commandCalls, [""])
})

test("paletteFileEntries and paletteSkillEntries map the fields and keywords", () => {
  const app = paletteHarness({
    state: {
      skills: [
        { id: "release", name: "Release", description: "Ship it" },
        { id: "quiet", name: "Quiet" },
      ],
    },
  })
  app.setFiles([{ path: "src/a.js" }, { path: "b.md" }])
  assert.deepEqual(plain(app.context.paletteFileEntries()), [
    { kind: "file", group: "files", path: "src/a.js", label: "src/a.js", detail: "" },
    { kind: "file", group: "files", path: "b.md", label: "b.md", detail: "" },
  ])
  assert.deepEqual(plain(app.context.paletteSkillEntries()), [
    { kind: "skill", group: "skills", id: "release", name: "Release", label: "Release", detail: "release", keywords: ["Ship it"] },
    { kind: "skill", group: "skills", id: "quiet", name: "Quiet", label: "Quiet", detail: "quiet", keywords: [""] },
  ])
})

test("paletteRender groups in order and caps each group at twenty rows", () => {
  const app = paletteHarness({
    state: {
      sessions: Array.from({ length: 25 }, (_, index) => ({ id: `s${index}`, title: `match ${index}` })),
      skills: Array.from({ length: 25 }, (_, index) => ({
        id: `match-skill-${index}`,
        name: `match skill ${index}`,
      })),
    },
    commands: Array.from({ length: 25 }, (_, index) => ({ name: `matchcmd${index}`, local: false })),
  })
  app.setFiles(Array.from({ length: 25 }, (_, index) => ({ path: `match/file-${index}.js` })))
  app.node("#palette-search").value = "match"
  app.context.paletteRender()
  const visible = plain(app.run("paletteVisible"))
  for (const group of ["sessions", "commands", "files", "skills"]) {
    assert.equal(visible.filter((entry) => entry.group === group).length, 20, group)
  }
  assert.equal(visible.length, 80)
  const html = app.node("#palette-list").innerHTML
  assert.ok(html.indexOf("sessions") < html.indexOf("commands"))
  assert.ok(html.indexOf("commands") < html.indexOf("files"))
  assert.ok(html.indexOf("files") < html.indexOf("skills"))
})

test("paletteRender shows the command prefix, tags and a file marker", () => {
  const app = paletteHarness({
    state: {
      sessions: [{ id: "s1", title: "session match" }],
      skills: [{ id: "release", name: "Release match", description: "ship" }],
    },
    commands: [
      { name: "matchcmd", local: true, description: "local command" },
      { name: "matchremote", local: false },
    ],
  })
  app.setFiles([{ path: "match.js" }])
  app.node("#palette-search").value = "match"
  app.context.paletteRender()
  const html = app.node("#palette-list").innerHTML
  assert.match(html, /\/matchcmd/)
  assert.match(html, />client</)
  assert.match(html, />command</)
  assert.match(html, />file</)
  assert.match(html, /palette-row file/)
  assert.match(html, />skill</)
  assert.ok(html.indexOf("sessions") < html.indexOf("commands"))
  assert.ok(html.indexOf("commands") < html.indexOf("files"))
  assert.ok(html.indexOf("files") < html.indexOf("skills"))
})

test("paletteRender shows no matches and clamps the active index", () => {
  const empty = paletteHarness()
  empty.node("#palette-search").value = "zzz"
  empty.context.paletteRender()
  assert.equal(empty.node("#palette-list").innerHTML, `<div class="keys-empty">no matches</div>`)
  assert.equal(empty.run("paletteIndex"), 0)

  const app = paletteHarness({
    state: {
      sessions: Array.from({ length: 25 }, (_, index) => ({ id: `s${index}`, title: `match ${index}` })),
    },
  })
  app.node("#palette-search").value = "match"
  app.run("paletteIndex = 99")
  app.context.paletteRender()
  assert.equal(app.run("paletteIndex"), 19)
  const html = app.node("#palette-list").innerHTML
  assert.equal((html.match(/ active/g) || []).length, 1)
  assert.match(html, /data-palette-index="19">\s*<span class="prompt-name">match 19/)
})

test("paletteSearch debounces the file search and clears files for an empty query", async () => {
  const queries = []
  const app = paletteHarness({
    fetchFileItems: async (query) => {
      queries.push(query)
      return [{ path: "src/a.js" }]
    },
  })
  app.node("#palette-search").value = "src"
  app.context.paletteSearch()
  assert.deepEqual(queries, [])
  assert.deepEqual(app.timers.delays(), [150])
  await app.timers.flush()
  assert.deepEqual(queries, ["src"])
  assert.deepEqual(plain(app.run("paletteFiles")), [{ path: "src/a.js" }])

  app.node("#palette-search").value = ""
  app.context.paletteSearch()
  assert.deepEqual(plain(app.run("paletteFiles")), [])
  assert.equal(app.timers.size, 0)
})

test("paletteSearch ignores a stale file response", async () => {
  const pending = new Map()
  const app = paletteHarness({
    fetchFileItems: (query) => new Promise((resolve) => pending.set(query, resolve)),
  })
  app.node("#palette-search").value = "old"
  app.context.paletteSearch()
  const oldLoad = app.timers.run()[0]
  app.node("#palette-search").value = "new"
  app.context.paletteSearch()
  const newLoad = app.timers.run()[0]

  pending.get("new")([{ path: "new.js" }])
  await newLoad
  assert.deepEqual(plain(app.run("paletteFiles")), [{ path: "new.js" }])

  pending.get("old")([{ path: "old.js" }])
  await oldLoad
  assert.deepEqual(plain(app.run("paletteFiles")), [{ path: "new.js" }])
})

test("paletteMove wraps at both ends and ignores an empty list", () => {
  const app = paletteHarness({
    state: {
      sessions: [
        { id: "a", title: "A" },
        { id: "b", title: "B" },
        { id: "c", title: "C" },
      ],
    },
  })
  app.node("#palette-search").value = ""
  app.context.paletteRender()
  assert.equal(app.run("paletteIndex"), 0)
  app.context.paletteMove(-1)
  assert.equal(app.run("paletteIndex"), 2)
  app.context.paletteMove(1)
  assert.equal(app.run("paletteIndex"), 0)

  app.run("paletteVisible = []; paletteIndex = 5")
  app.context.paletteMove(1)
  assert.equal(app.run("paletteIndex"), 5)
})

test("paletteJump clamps the index to the visible list", () => {
  const app = paletteHarness({
    state: {
      sessions: [
        { id: "a", title: "A" },
        { id: "b", title: "B" },
        { id: "c", title: "C" },
      ],
    },
  })
  app.node("#palette-search").value = ""
  app.context.paletteRender()
  app.context.paletteJump(-5)
  assert.equal(app.run("paletteIndex"), 0)
  app.context.paletteJump(99)
  assert.equal(app.run("paletteIndex"), 2)
})

function keyEvent(key) {
  return {
    key,
    prevented: false,
    stopped: false,
    preventDefault() {
      this.prevented = true
    },
    stopPropagation() {
      this.stopped = true
    },
  }
}

test("paletteHandleKeys moves, jumps, selects and closes with the expected flags", () => {
  const app = paletteHarness({
    state: {
      sessions: [
        { id: "a", title: "A" },
        { id: "b", title: "B" },
        { id: "c", title: "C" },
      ],
    },
  })
  app.node("#palette-search").value = ""
  app.context.paletteRender()
  app.run("paletteIndex = 0")

  const down = keyEvent("ArrowDown")
  app.context.paletteHandleKeys(down)
  assert.equal(down.prevented, true)
  assert.equal(down.stopped, false)
  assert.equal(app.run("paletteIndex"), 1)

  const up = keyEvent("ArrowUp")
  app.context.paletteHandleKeys(up)
  assert.equal(up.prevented, true)
  assert.equal(app.run("paletteIndex"), 0)

  const home = keyEvent("Home")
  app.run("paletteIndex = 2")
  app.context.paletteHandleKeys(home)
  assert.equal(home.prevented, true)
  assert.equal(app.run("paletteIndex"), 0)

  const end = keyEvent("End")
  app.context.paletteHandleKeys(end)
  assert.equal(end.prevented, true)
  assert.equal(app.run("paletteIndex"), 2)

  const enter = keyEvent("Enter")
  app.node("#palette-wrap").hidden = false
  app.context.paletteHandleKeys(enter)
  assert.equal(enter.prevented, true)
  assert.equal(app.node("#palette-wrap").hidden, true)
  assert.deepEqual(app.calls.selectSession, ["c"])

  const escape = keyEvent("Escape")
  app.node("#palette-wrap").hidden = false
  const focusBeforeEscape = app.calls.focusPrompt
  app.context.paletteHandleKeys(escape)
  assert.equal(escape.prevented, true)
  assert.equal(escape.stopped, true)
  assert.equal(app.node("#palette-wrap").hidden, true)
  assert.equal(app.calls.focusPrompt, focusBeforeEscape + 1)
})

test("paletteSelect opens the right action for each row kind", async () => {
  const sessionApp = paletteHarness({ state: { sessions: [{ id: "s1", title: "Match" }] } })
  sessionApp.node("#palette-search").value = "match"
  sessionApp.context.paletteRender()
  sessionApp.context.paletteSelect()
  await Promise.resolve()
  assert.deepEqual(sessionApp.calls.selectSession, ["s1"])
  assert.equal(sessionApp.node("#palette-wrap").hidden, true)

  const commandApp = paletteHarness({ commands: [{ name: "run", local: true, description: "run it" }] })
  commandApp.node("#palette-search").value = "run"
  commandApp.context.paletteRender()
  commandApp.context.paletteSelect()
  assert.equal(commandApp.calls.selectPrompt, 1)
  assert.deepEqual(plain(commandApp.state.prompt.items), [
    { kind: "command", name: "run", local: true, description: "run it" },
  ])
  assert.equal(commandApp.node("#palette-wrap").hidden, true)

  const fileApp = paletteHarness()
  fileApp.setFiles([{ path: "src/a.js" }])
  fileApp.node("#palette-search").value = "a.js"
  fileApp.node("#input").value = "some"
  fileApp.node("#input").selectionStart = 2
  fileApp.context.paletteSearch()
  fileApp.context.paletteRender()
  fileApp.context.paletteSelect()
  assert.deepEqual(fileApp.calls.insertMention, ["src/a.js"])
  assert.deepEqual(plain(fileApp.state.prompt.token), { start: 2, end: 2, range: null })
  assert.equal(fileApp.node("#palette-wrap").hidden, true)

  const skillApp = paletteHarness({
    state: { skills: [{ id: "release", name: "Release match" }] },
  })
  skillApp.node("#palette-search").value = "release"
  skillApp.context.paletteRender()
  skillApp.context.paletteSelect()
  assert.equal(skillApp.calls.closePromptMenu, 1)
  assert.deepEqual(skillApp.calls.insertSkillMention, [{ id: "release", name: "Release match" }])
  assert.equal(skillApp.node("#palette-wrap").hidden, true)
})

test("palettePick sets the index and selects the row", () => {
  const app = paletteHarness()
  app.setVisible([
    { kind: "session", group: "sessions", id: "a", label: "A" },
    { kind: "session", group: "sessions", id: "b", label: "B" },
  ])
  app.state.pickCount = 0
  app.run("paletteSelect = () => { state.pickCount += 1 }")
  app.context.palettePick(1)
  assert.equal(app.run("paletteIndex"), 1)
  assert.equal(app.state.pickCount, 1)
})

function sidebarHarness(options = {}) {
  const document = { documentElement: { style: styleRecorder(), classList: classList() } }
  const appNode = { classList: classList() }
  const sidebarNode = {
    width: options.width ?? 300,
    classList: classList(),
    getBoundingClientRect() {
      return { width: this.width }
    },
    addEventListener() {},
  }
  const captured = new Set()
  const grip = {
    listeners: {},
    addEventListener(type, callback) {
      this.listeners[type] = callback
    },
    setPointerCapture(id) {
      captured.add(id)
    },
    hasPointerCapture(id) {
      return captured.has(id)
    },
    releasePointerCapture(id) {
      captured.delete(id)
    },
  }
  if (options.sidebarOpen) sidebarNode.classList.add("open")
  const nodes = new Map([
    [".app", appNode],
    ["#sidebar", sidebarNode],
    ["#side-grip", grip],
  ])
  const stores = []
  const sidebars = []
  const context = vm.createContext({
    $: (selector) => nodes.get(selector),
    document,
    window: { innerWidth: options.narrow ? 600 : 1200 },
    config: { sidebarVisible: options.sidebarVisible ?? true },
    clampSidebarWidth,
    storeClientSetting(values) {
      stores.push(plain(values))
    },
    setSidebar(open) {
      sidebars.push(open)
    },
  })
  vm.runInContext(read("14d-sidebar.js"), context)
  return {
    context,
    document,
    appNode,
    sidebarNode,
    grip,
    captured,
    stores,
    sidebars,
    run: (code) => vm.runInContext(code, context),
  }
}

function pointerEvent(extra = {}) {
  return { button: 0, pointerId: 1, clientX: 500, currentTarget: null, ...extra }
}

test("applySidebarWidth clamps the CSS property", () => {
  const app = sidebarHarness()
  app.context.applySidebarWidth(999)
  assert.equal(app.document.documentElement.style.properties.get("--sidebar-width"), "640px")
  app.context.applySidebarWidth(100)
  assert.equal(app.document.documentElement.style.properties.get("--sidebar-width"), "200px")
})

test("setSidebarWidth clamps the value and stores it", () => {
  const app = sidebarHarness()
  app.context.setSidebarWidth(150)
  assert.equal(app.document.documentElement.style.properties.get("--sidebar-width"), "200px")
  assert.deepEqual(app.stores, [{ sidebarWidth: 200 }])
})

test("toggleSidebar opens and closes the overlay on a narrow screen", () => {
  const app = sidebarHarness({ narrow: true })
  app.context.toggleSidebar()
  assert.deepEqual(app.sidebars, [true])
  app.sidebarNode.classList.add("open")
  app.context.toggleSidebar()
  assert.deepEqual(app.sidebars, [true, false])
  assert.deepEqual(app.stores, [])
})

test("toggleSidebar toggles the hidden class and stores the state on a wide screen", () => {
  const app = sidebarHarness()
  app.context.toggleSidebar()
  assert.equal(app.appNode.classList.contains("sidebar-hidden"), true)
  assert.deepEqual(app.stores, [{ sidebarVisible: false }])
  app.context.toggleSidebar()
  assert.equal(app.appNode.classList.contains("sidebar-hidden"), false)
  assert.deepEqual(app.stores, [{ sidebarVisible: false }, { sidebarVisible: true }])
})

test("startSidebarDrag ignores a non-left button", () => {
  const app = sidebarHarness()
  const event = pointerEvent({ button: 2, currentTarget: app.grip })
  app.context.startSidebarDrag(event)
  assert.equal(app.captured.size, 0)
  assert.equal(app.document.documentElement.classList.contains("side-dragging"), false)
  assert.equal(app.run("sidebarDrag"), null)
})

test("startSidebarDrag records the pointer, start X and width", () => {
  const app = sidebarHarness({ width: 320 })
  app.context.startSidebarDrag(pointerEvent({ pointerId: 7, clientX: 480, currentTarget: app.grip }))
  assert.deepEqual(plain(app.run("sidebarDrag")), { pointerId: 7, startX: 480, startWidth: 320 })
  assert.equal(app.captured.has(7), true)
  assert.equal(app.document.documentElement.classList.contains("side-dragging"), true)
})

test("moveSidebarDrag ignores another pointer and applies the inverse delta", () => {
  const app = sidebarHarness({ width: 300 })
  app.context.startSidebarDrag(pointerEvent({ pointerId: 7, clientX: 500, currentTarget: app.grip }))
  app.context.moveSidebarDrag(pointerEvent({ pointerId: 8, clientX: 400 }))
  assert.equal(app.document.documentElement.style.properties.get("--sidebar-width"), undefined)
  app.context.moveSidebarDrag(pointerEvent({ pointerId: 7, clientX: 450 }))
  assert.equal(app.document.documentElement.style.properties.get("--sidebar-width"), "350px")
})

test("finishSidebarDrag releases the capture and clears the drag state", () => {
  const app = sidebarHarness()
  app.context.startSidebarDrag(pointerEvent({ pointerId: 7, currentTarget: app.grip }))
  app.context.finishSidebarDrag(pointerEvent({ pointerId: 8, currentTarget: app.grip }))
  assert.deepEqual(plain(app.run("sidebarDrag")), { pointerId: 7, startX: 500, startWidth: 300 })
  app.context.finishSidebarDrag(pointerEvent({ pointerId: 7, currentTarget: app.grip }))
  assert.equal(app.run("sidebarDrag"), null)
  assert.equal(app.captured.size, 0)
  assert.equal(app.document.documentElement.classList.contains("side-dragging"), false)
})

test("saveSidebarDrag saves the current width and resetSidebarWidth restores 272", () => {
  const app = sidebarHarness({ width: 300 })
  app.context.startSidebarDrag(pointerEvent({ pointerId: 7, currentTarget: app.grip }))
  app.sidebarNode.width = 333
  app.context.saveSidebarDrag(pointerEvent({ pointerId: 7, currentTarget: app.grip }))
  assert.deepEqual(app.stores, [{ sidebarWidth: 333 }])

  app.context.resetSidebarWidth()
  assert.deepEqual(app.stores, [{ sidebarWidth: 333 }, { sidebarWidth: 272 }])
  assert.equal(app.document.documentElement.style.properties.get("--sidebar-width"), "272px")
})

test("resizing and resetting the sidebar updates the settings dialog", async () => {
  const app = settingsHarness()
  app.document.documentElement.classList = classList()
  app.node(".app").classList = classList()
  const sidebar = app.node("#sidebar")
  sidebar.getBoundingClientRect = () => ({ width: 333 })
  const grip = app.node("#side-grip")
  grip.setPointerCapture = () => {}
  grip.hasPointerCapture = () => true
  grip.releasePointerCapture = () => {}
  vm.runInContext(read("14d-sidebar.js"), app.context)

  app.context.startSidebarDrag(pointerEvent({ currentTarget: grip }))
  app.context.saveSidebarDrag(pointerEvent({ currentTarget: grip }))
  app.context.openSettings()
  assert.equal(app.node("#settings-sidebar-width").value, "333")
  await app.context.saveSettings()
  assert.equal(JSON.parse(app.storage.get("ocweb.settings")).sidebarWidth, 333)

  app.context.resetSidebarWidth()
  app.context.openSettings()
  assert.equal(app.node("#settings-sidebar-width").value, "272")
})

test("setSidebarHidden toggles the hidden class", () => {
  const app = sidebarHarness()
  app.context.setSidebarHidden(true)
  assert.equal(app.appNode.classList.contains("sidebar-hidden"), true)
  app.context.setSidebarHidden(false)
  assert.equal(app.appNode.classList.contains("sidebar-hidden"), false)
})
