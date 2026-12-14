import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import vm from "node:vm"

const part = (name) => fs.readFileSync(new URL(`../public/js/parts/${name}`, import.meta.url), "utf8")

function fn(source, name) {
  const start = source.search(new RegExp(`(async )?function ${name}\\(`))
  assert.ok(start >= 0, `${name} not found`)
  const end = source.indexOf("\n}\n", start)
  return source.slice(start, end + 3)
}

function harness({ fail = false } = {}) {
  const calls = []
  const state = {
    currentId: "s1", awayMode: "off", copilot: { permissionMode: "ask" }, agents: [{ id: "build" }, { id: "plan", name: "Plan" }],
    sessions: [{ id: "s1", agent: "build", model: { providerID: "p", id: "m1" } }], messages: [],
  }
  const context = vm.createContext({
    state, calls,
    api: async (url, options) => { if (fail) throw new Error("boom"); return options?.body ? JSON.parse(options.body) : {} },
    toast: (message, kind) => calls.push(`toast:${kind || "info"}:${message}`),
    focusPrompt: () => calls.push("focus"),
    closeModelMenu() {}, closeEffortMenu() {}, closeAgentMenu() {}, closeAwayModeMenu() {}, closeCopilotPermissionMenu() {},
    renderCopilotPermission() {}, COPILOT_PERMISSION_MODES: ["ask", "reads", "edits", "all"],
    updateHeader() {}, updateStatus() {}, renderAwayMode() {}, rememberModel() {}, setModelOverride() {},
    effortLabel: (id) => id, titleCase: (id) => id,
    localStorage: { setItem() {} },
    AWAY_MODES: ["off", "safe", "risky"],
    backendModels: () => [{ providerID: "p", id: "m1", name: "M1" }, { providerID: "p", id: "m2", name: "M2" }],
    currentModel: () => ({ providerID: "p", id: "m1", variant: "low" }),
    currentSession: () => state.sessions[0],
    currentAgent: () => state.sessions[0].agent,
  })
  const models = part("09-models.js")
  vm.runInContext(
    ["selectModel", "selectEffort", "selectAgent", "selectAwayMode", "selectCopilotPermission"].map((name) => fn(models, name)).join("\n"),
    context,
  )
  return { context, calls }
}

test("choosing an effort focuses the prompt", async () => {
  const { context, calls } = harness()
  await context.selectEffort("high")
  assert.ok(calls.includes("focus"))
})

test("choosing a model focuses the prompt", async () => {
  const { context, calls } = harness()
  await context.selectModel("p", "m2")
  assert.ok(calls.includes("focus"))
})

test("choosing an agent focuses the prompt", async () => {
  const { context, calls } = harness()
  await context.selectAgent("plan")
  assert.ok(calls.includes("focus"))
})

test("choosing an away mode focuses the prompt", () => {
  const { context, calls } = harness()
  context.selectAwayMode("safe")
  assert.ok(calls.includes("focus"))
})

test("choosing a Copilot permission mode saves it and focuses the prompt", async () => {
  const { context, calls } = harness()
  await context.selectCopilotPermission("all")
  assert.equal(context.state.copilot.permissionMode, "all")
  assert.ok(calls.includes("focus"))
})

test("failed changes do not focus the prompt", async () => {
  const { context, calls } = harness({ fail: true })
  await context.selectEffort("high")
  await context.selectModel("p", "m2")
  await context.selectAgent("plan")
  await context.selectCopilotPermission("all")
  assert.ok(!calls.includes("focus"))
})

test("folder and session pickers focus the prompt", () => {
  assert.match(fn(part("13-workspace.js"), "switchSessionDirectory"), /Working directory:[^\n]*\n\s*focusPrompt\(\)/)
  assert.match(part("14c-palette.js"), /selectSession\(entry\.id\)[^\n]*\n\s*focusPrompt\(\)/)
  const wiring = part("14-wiring.js")
  assert.match(wiring, /selectSession\(sessionID\)\n\s*setSidebar\(false\)\n\s*focusPrompt\(\)/)
  assert.match(wiring, /selectSession\(tab\.dataset\.tab\)\n\s*focusPrompt\(\)/)
})
