import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import vm from "node:vm"
import { escapeHtml, mentionQuery, skillMention } from "../public/lib.js"

const source = ["05-data.js", "07-prompt-menu.js"]
  .map((name) => fs.readFileSync(new URL(`../public/js/parts/${name}`, import.meta.url), "utf8"))
  .join("\n")

function harness(api = async () => ({ data: [] })) {
  const nodes = new Map()
  const $ = (selector) => {
    if (!nodes.has(selector)) nodes.set(selector, {
      hidden: true, value: "", innerHTML: "", textContent: "", selectionStart: 0,
      listeners: {}, addEventListener(type, callback) { this.listeners[type] = callback },
      focus() {}, setSelectionRange(start, end) { this.selectionStart = start; this.selectionEnd = end },
      querySelector() { return null },
    })
    return nodes.get(selector)
  }
  const state = {
    sessions: [{ id: "session-a", location: { directory: "/project/a" } }],
    currentId: "session-a", recentDirs: ["/recent"],
    skills: [], skillDirectory: null, skillLoadToken: 0, skillMentions: [],
    prompt: { mode: null, items: [], index: 0, token: null }, promptToken: 1,
  }
  const context = vm.createContext({
    state, $, api, URLSearchParams, mentionQuery, skillMention, esc: escapeHtml,
    clearTimeout, setTimeout, autoGrow() {}, renderAttachments() {}, TABS_LIMIT: 9,
    focusPrompt() { $("#input").focused = true },
  })
  vm.runInContext(source, context)
  return { context, state, $, run: (code) => vm.runInContext(code, context) }
}

const plain = (value) => JSON.parse(JSON.stringify(value))
const skill = { id: "release", name: "Git Release", description: "Prepare releases", autoinvoke: false, path: "/project/.opencode/skills/teams/release/SKILL.md" }

test("Escape closes the skill picker and focuses the prompt", () => {
  const app = harness()
  app.$("#skills-wrap").hidden = false
  const event = { key: "Escape", preventDefault() { this.prevented = true }, stopPropagation() { this.stopped = true } }
  app.context.handleSkillSearchKeys(event)
  assert.equal(event.prevented, true)
  assert.equal(event.stopped, true)
  assert.equal(app.$("#skills-wrap").hidden, true)
  assert.equal(app.$("#input").focused, true)
})

test("skill discovery uses the active directory and preserves the backend ID, display name and manual skills", async () => {
  const calls = []
  const app = harness(async (url) => { calls.push(url); return { location: { directory: "/project/a" }, data: [skill] } })
  await app.run("loadSkills()")
  const url = new URL(calls[0], "http://localhost")
  assert.equal(url.pathname, "/api/skill")
  assert.equal(url.searchParams.get("location[directory]"), "/project/a")
  assert.deepEqual(plain(app.state.skills), [skill])
})

test("skill discovery falls back to a recent directory or the backend default without a session", async () => {
  const calls = []
  const app = harness(async (url) => { calls.push(url); return { data: [] } })
  app.state.currentId = null
  await app.run("loadSkills()")
  assert.equal(new URL(calls[0], "http://localhost").searchParams.get("location[directory]"), "/recent")
  app.state.recentDirs = []
  await app.run("loadSkills()")
  assert.equal(calls[1], "/api/skill")
})

test("changing directories clears stale skills and ignores an older discovery response", async () => {
  const pending = []
  const app = harness(() => new Promise((resolve) => pending.push(resolve)))
  app.state.skills = [skill]
  app.state.skillDirectory = "/project/a"
  const first = app.run('loadSkills("/project/a")')
  const second = app.run('loadSkills("/project/b")')
  assert.deepEqual(plain(app.state.skills), [])
  pending[1]({ data: [{ ...skill, id: "b-only" }] })
  await second
  pending[0]({ data: [skill] })
  await first
  assert.equal(app.state.skills[0].id, "b-only")
  assert.equal(app.state.skillDirectory, "/project/b")
})

test("failed or malformed discovery does not leave stale skills selectable", async () => {
  const app = harness(async () => { throw new Error("offline") })
  app.state.skills = [skill]
  app.state.skillDirectory = "/project/a"
  await app.run("loadSkills()")
  assert.deepEqual(plain(app.state.skills), [])
  app.context.api = async () => ({ data: [null, { name: "Missing ID" }, { id: "valid" }] })
  await app.run("loadSkills()")
  assert.equal(app.state.skills.length, 1)
  assert.equal(app.state.skills[0].name, "valid")
})

test("@ completion refreshes directory-local skills even when file search fails and displays the exact ID", async () => {
  const calls = []
  const app = harness(async (url) => {
    calls.push(url)
    if (url.startsWith("/api/fs/")) throw new Error("file search unavailable")
    return { data: [skill] }
  })
  await app.run('searchMentions("Git", 0, 4, 1)')
  assert.equal(app.state.prompt.items[0].id, "release")
  assert.equal(app.state.prompt.items[0].autoinvoke, false)
  assert.match(app.$("#prompt-menu-list").innerHTML, /@release · Git Release/)
  assert.equal(calls.length, 2)
  for (const url of calls) assert.equal(new URL(url, "http://localhost").searchParams.get("location[directory]"), "/project/a")
})

test("file line-range completion does not offer skills with the same name", async () => {
  const app = harness(async (url) => ({ data: url.startsWith("/api/skill") ? [skill] : [{ type: "file", path: "release.md" }] }))
  await app.run('searchMentions("release#20-45", 0, 14, 1)')
  assert.equal(app.state.prompt.items.length, 1)
  assert.equal(app.state.prompt.items[0].kind, "file")
  assert.deepEqual(plain(app.state.prompt.token.range), { start: 20, end: 45 })
})

test("late mention searches cannot open a menu after the prompt or directory changes", async () => {
  for (const change of ["token", "directory"]) {
    let resolve
    const app = harness(async (url) => url.startsWith("/api/skill") ? new Promise((done) => { resolve = done }) : { data: [] })
    const search = app.run('searchMentions("release", 0, 8, 1)')
    if (change === "token") app.state.promptToken += 1
    else app.state.sessions[0].location.directory = "/project/b"
    resolve({ data: [skill] })
    await search
    assert.equal(app.state.prompt.mode, null)
  }
})

test("selecting a skill replaces only the completion token and sends its ID with exact mention offsets", () => {
  const app = harness()
  app.$("#input").value = "Use @Git then continue"
  app.state.prompt = { mode: "mention", items: [{ kind: "skill", ...skill }], index: 0, token: { start: 4, end: 8 } }
  app.run("selectPrompt()")
  assert.equal(app.$("#input").value, "Use @release  then continue")
  assert.equal(app.$("#input").selectionStart, 13)
  assert.deepEqual(plain(app.state.skillMentions), [{ id: "release", name: "Git Release" }])
  assert.deepEqual(plain(app.run('collectSkillMentions("Use @release then continue")')), [
    { id: "release", mention: { start: 4, end: 12, text: "@release" } },
  ])
  app.run('insertSkillMention("release", "Git Release")')
  assert.equal(app.state.skillMentions.length, 1)
})

test("the skill picker clears a stale completion token before inserting at the caret", async () => {
  const app = harness(async () => ({ data: [skill] }))
  app.$("#input").value = "Keep this text"
  app.$("#input").selectionStart = 14
  app.state.prompt.token = { start: 0, end: 4 }
  await app.run("openSkills()")
  app.run("selectSkillRow(0)")
  assert.equal(app.$("#input").value, "Keep this text @release ")
})

test("editing away a selected skill, extending its ID or using a file path removes the skill attachment", () => {
  for (const text of ["@release-notes", "@release.md", "@release/notes", "email@release", "@release#20"]) {
    const app = harness()
    app.state.skillMentions = [{ id: "release", name: "Git Release" }]
    app.$("#input").value = text
    assert.deepEqual(plain(app.run("collectSkillMentions($('#input').value)")), [])
    app.run("syncSkillMentions()")
    assert.deepEqual(plain(app.state.skillMentions), [])
  }
})

test("removing a skill chip removes every exact mention without changing longer IDs or file paths", () => {
  const app = harness()
  const wiring = fs.readFileSync(new URL("../public/js/parts/14-wiring.js", import.meta.url), "utf8")
  const start = wiring.indexOf('  $("#attachments").addEventListener("click"')
  const end = wiring.indexOf('  document.addEventListener("paste"', start)
  vm.runInContext(wiring.slice(start, end), app.context)
  app.state.skillMentions = [{ id: "release", name: "Git Release" }]
  app.$("#input").value = "@release.md @release @release-notes @release end"
  app.$("#attachments").listeners.click({ target: { closest: () => ({ dataset: { removeSkill: "0" } }) } })
  assert.equal(app.$("#input").value, "@release.md @release-notes end")
  assert.deepEqual(plain(app.state.skillMentions), [])
})

test("skill mention matching is case-sensitive, boundary-aware and skips invalid earlier occurrences", () => {
  assert.deepEqual(skillMention("@release-notes and @release!", "release"), { start: 19, end: 27, text: "@release" })
  assert.equal(skillMention("@Release", "release"), null)
  assert.equal(skillMention("@releaseα", "release"), null)
  assert.deepEqual(skillMention("@team.release", "team.release"), { start: 0, end: 13, text: "@team.release" })
})
