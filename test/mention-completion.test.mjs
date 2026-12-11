import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import vm from "node:vm"
import { mentionAt, mentionToken } from "../public/lib.js"

const part = (name) => fs.readFileSync(new URL(`../public/js/parts/${name}`, import.meta.url), "utf8")

function harness() {
  const input = { value: "", selectionStart: 0 }
  const searches = []
  const state = { prompt: { mode: null }, promptToken: 0, promptTimer: null }
  const context = vm.createContext({
    $: () => input, state, searches, setTimeout: (fn) => { fn(); return 1 }, clearTimeout() {},
    commandItems: () => [], openPromptMenu() {},
    closePromptMenu() { state.prompt = { mode: null } },
    searchMentions: (query) => searches.push(query),
  })
  const source = part("07-prompt-menu.js")
  const start = source.indexOf("function detectPrompt(")
  vm.runInContext(source.slice(start, source.indexOf("\n}\n", start) + 3), context)
  return {
    searches,
    type(value, caret = value.length) {
      input.value = value
      input.selectionStart = caret
      searches.length = 0
      context.detectPrompt()
      return [...searches]
    },
  }
}

test("typing right after @ searches mentions", () => {
  const app = harness()
  assert.deepEqual(app.type("hello @sk"), ["sk"])
  assert.deepEqual(app.type("@"), [""])
})

test("text typed after an inserted skill mention does not reopen completion", () => {
  const app = harness()
  assert.deepEqual(app.type("@my-skill "), [])
  assert.deepEqual(app.type("@my-skill and then more"), [])
  assert.deepEqual(app.type("use @my-skill\nnext line"), [])
})

test("a new @ after a finished mention still completes", () => {
  const app = harness()
  assert.deepEqual(app.type("@my-skill see @src"), ["src"])
})

test("moving the caret back into a mention completes only up to the caret", () => {
  const app = harness()
  assert.deepEqual(app.type("@my-skill tail", 3), ["my"])
})

test("a quoted mention keeps completing across spaces until it is closed", () => {
  const app = harness()
  assert.deepEqual(app.type('@"my di'), ["my di"])
  assert.deepEqual(app.type('see @"my dir/fi'), ["my dir/fi"])
  assert.deepEqual(app.type('@"'), [""])
})

test("a closed quoted mention does not reopen completion", () => {
  const app = harness()
  assert.deepEqual(app.type('@"my dir/a.txt" and more text'), [])
  assert.deepEqual(app.type('@"my dir/a.txt"#3-5 more'), [])
  assert.deepEqual(app.type('@"my dir/a.txt" see @src'), ["src"])
})

test("an unclosed quote does not span lines", () => {
  const app = harness()
  assert.deepEqual(app.type('@"my dir\nnext'), [])
})

test("paths with whitespace are inserted and recognised in quotes", () => {
  assert.equal(mentionToken("src/app.ts"), "@src/app.ts")
  assert.equal(mentionToken("my dir/a.txt"), '@"my dir/a.txt"')
  assert.equal(mentionToken('odd "name" file'), '@odd "name" file')
  assert.deepEqual(mentionAt('see @"my dir/a.txt" ok', 4, "my dir/a.txt"), { text: '@"my dir/a.txt"', range: null })
  assert.deepEqual(mentionAt('see @"my dir/a.txt"#3-5 ok', 4, "my dir/a.txt"), {
    text: '@"my dir/a.txt"#3-5',
    range: { start: 3, end: 5 },
  })
  assert.deepEqual(mentionAt("see @my dir/a.txt ok", 4, "my dir/a.txt"), { text: "@my dir/a.txt", range: null })
  assert.equal(mentionAt('see @"my dir/a.txtx"', 4, "my dir/a.txt"), null)
})

test("collectMentions attaches quoted and legacy unquoted spaced paths", () => {
  const source = part("07-prompt-menu.js")
  const start = source.indexOf("function collectMentions(")
  const context = vm.createContext({
    state: { mentions: [{ path: "my dir/a.txt", uri: "file:///p/my dir/a.txt", name: "a.txt" }] },
    mentionAt, mentionToken, rangeUri: (uri) => uri,
  })
  vm.runInContext(source.slice(start, source.indexOf("\n}\n", start) + 3), context)
  const found = (text) => [...context.collectMentions(text)].map((file) => file.mention.text)
  assert.deepEqual(found('read @"my dir/a.txt" now'), ['@"my dir/a.txt"'])
  assert.deepEqual(found("read @my dir/a.txt now"), ["@my dir/a.txt"])
  assert.deepEqual(found("read nothing"), [])
})
