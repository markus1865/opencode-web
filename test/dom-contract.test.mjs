import test from "node:test"
import assert from "node:assert/strict"
import { fileURLToPath } from "node:url"
import { composeApp, composeIndex } from "../compose.mjs"

const publicDir = fileURLToPath(new URL("../public", import.meta.url))

function elementIDs(html) {
  return [...html.matchAll(/\bid="([^"]*)"/g)].map((match) => match[1])
}

// Collect a selector literal from $("#..."), document.querySelector("#..."),
// and document.querySelectorAll("#..."). A template literal or a computed
// selector does not match, because the call must use a plain quoted string.
function literalSelectors(source) {
  const pattern = /(?:\$|document\.querySelector(?:All)?)\(\s*"([^"]*)"\s*\)/g
  return [...source.matchAll(pattern)].map((match) => match[1])
}

function selectorID(selector) {
  const match = selector.match(/^#([A-Za-z_][\w-]*)/)
  return match ? match[1] : null
}

test("the index has unique element IDs", () => {
  const ids = elementIDs(composeIndex(publicDir))
  assert.ok(ids.length > 0, "the index has no element IDs")

  const seen = new Set()
  const duplicates = []
  for (const id of ids) {
    if (seen.has(id)) duplicates.push(id)
    seen.add(id)
  }
  assert.deepEqual(duplicates, [], `duplicate element IDs: ${duplicates.join(", ")}`)
})

test("the app selectors resolve in the index", () => {
  const html = composeIndex(publicDir)
  const ids = new Set(elementIDs(html))
  const selectors = new Set(literalSelectors(composeApp(publicDir)))

  assert.ok(selectors.has("#input"), "the selector scan missed #input")
  assert.ok(
    [...selectors].some((selector) => selector.startsWith("#session-list")),
    "the selector scan missed #session-list",
  )

  const missing = []
  for (const selector of selectors) {
    if (!selector.startsWith("#") || selector.includes("${")) continue
    const id = selectorID(selector)
    if (id && !ids.has(id)) missing.push(selector)
  }
  assert.deepEqual(missing, [], `selectors with no element in the index: ${missing.join(", ")}`)
})

test("the app ends with the boot call", () => {
  const app = composeApp(publicDir)
  assert.match(app, /\/\/ ---- part: parts\/15-boot\.js ----/)
  assert.match(app, /^boot\(\)$/m)
})
