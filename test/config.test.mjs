import test from "node:test"
import assert from "node:assert/strict"
import { config, configDefaults } from "../public/config.js"

const defaults = {
  workbarHeight: 18,
  thinkbarHeight: 18,
  recentSessions: 20,
  recentDirectories: 12,
  historyLimit: 50,
  maxAttachmentBytes: 20 * 1024 * 1024,
  maxClosedTabs: 20,
}

test("config values are positive numbers", () => {
  for (const [name, value] of Object.entries(config)) {
    assert.equal(typeof value, "number", `${name} is not a number`)
    assert.ok(Number.isFinite(value), `${name} is not finite`)
    assert.ok(value > 0, `${name} is not positive`)
  }
})

test("config holds the default values", () => {
  assert.deepEqual(config, defaults)
  assert.deepEqual(configDefaults, defaults)
})
