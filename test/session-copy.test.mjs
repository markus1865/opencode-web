import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import vm from "node:vm"

const actions = fs.readFileSync(new URL("../public/js/parts/11-session-actions.js", import.meta.url), "utf8")
const overlays = fs.readFileSync(new URL("../public/partials/overlays.html", import.meta.url), "utf8")
const start = actions.indexOf("async function copySessionID(")
const end = actions.indexOf("function rememberDialogFocus(")
assert.ok(start >= 0 && end > start, "the session ID copy action exists")

test("copySessionID copies the targeted ID and confirms success", async () => {
  const copied = []
  const toasts = []
  const context = vm.createContext({
    navigator: { clipboard: { writeText: async (value) => copied.push(value) } },
    toast: (message, kind = "") => toasts.push({ message, kind }),
  })
  vm.runInContext(actions.slice(start, end), context)
  await context.copySessionID("session-123")
  assert.deepEqual(copied, ["session-123"])
  assert.deepEqual(toasts, [{ message: "copied", kind: "" }])
  assert.match(overlays, /<button data-action="copy-id">copy session id<\/button>/)
})
