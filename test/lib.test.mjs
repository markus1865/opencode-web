import test from "node:test"
import assert from "node:assert/strict"
import {
  addRecentDir,
  ago,
  clampSidebarWidth,
  compareModels,
  contextMeter,
  contextTokens,
  effortLabel,
  effortOptions,
  escapeHtml,
  filterPalette,
  fmtNum,
  formatDuration,
  fullStamp,
  imageTag,
  indexAtOffset,
  isOlderThanWeek,
  markdown,
  mediaUrl,
  mentionAt,
  mentionQuery,
  offsetAt,
  parseLineRange,
  promptFile,
  promptFiles,
  promptPayload,
  promptTime,
  pushHistory,
  rangeUri,
  runBlockedReason,
  selectableModels,
  shouldNotify,
  snippet,
  sortByPrompted,
  thinkbarState,
  visibleRange,
  workbarState,
} from "../public/lib.js"

test("escapeHtml escapes tags and quotes", () => {
  assert.equal(
    escapeHtml(`<img src="x" onerror='alert(1)'>`),
    "&lt;img src=&quot;x&quot; onerror=&#39;alert(1)&#39;&gt;",
  )
})

test("clampSidebarWidth lifts a width below the minimum", () => {
  assert.equal(clampSidebarWidth(120), 200)
  assert.equal(clampSidebarWidth(0), 200)
})

test("clampSidebarWidth caps a width above the maximum", () => {
  assert.equal(clampSidebarWidth(900), 640)
})

test("clampSidebarWidth keeps a width inside the range", () => {
  assert.equal(clampSidebarWidth(272), 272)
  assert.equal(clampSidebarWidth(431.4), 431)
})

test("offsetAt sums the heights before an index", () => {
  const heights = [10, 20, 30]
  assert.equal(offsetAt(heights, 0), 0)
  assert.equal(offsetAt(heights, 1), 10)
  assert.equal(offsetAt(heights, 3), 60)
  assert.equal(offsetAt(heights, 9), 60)
  assert.equal(offsetAt([], 4), 0)
})

test("indexAtOffset finds the row that holds an offset", () => {
  const heights = [10, 20, 30]
  assert.equal(indexAtOffset(heights, 5), 0)
  assert.equal(indexAtOffset(heights, 15), 1)
  assert.equal(indexAtOffset(heights, 40), 2)
})

test("indexAtOffset returns the next row at an exact boundary", () => {
  assert.equal(indexAtOffset([10, 20, 30], 10), 1)
  assert.equal(indexAtOffset([10, 20, 30], 30), 2)
})

test("indexAtOffset clamps both ends and an empty list", () => {
  assert.equal(indexAtOffset([10, 20, 30], -5), 0)
  assert.equal(indexAtOffset([10, 20, 30], 500), 2)
  assert.equal(indexAtOffset([], 5), -1)
})

test("visibleRange returns an empty range for an empty list", () => {
  assert.deepEqual(visibleRange([], 0, 500), { start: 0, end: 0, topHeight: 0, bottomHeight: 0 })
})

test("visibleRange shows all rows that fit in the viewport", () => {
  assert.deepEqual(visibleRange([50, 50], 0, 500), { start: 0, end: 2, topHeight: 0, bottomHeight: 0 })
})

test("visibleRange includes the rows around the middle of a long list", () => {
  const heights = Array.from({ length: 10 }, () => 100)
  assert.deepEqual(visibleRange(heights, 250, 200, 1), {
    start: 1,
    end: 6,
    topHeight: 100,
    bottomHeight: 400,
  })
})

test("visibleRange keeps six rows around the viewport by default", () => {
  const heights = Array.from({ length: 30 }, () => 100)
  assert.deepEqual(visibleRange(heights, 1000, 500), {
    start: 4,
    end: 22,
    topHeight: 400,
    bottomHeight: 800,
  })
})

test("visibleRange puts an exact bottom boundary in the next row", () => {
  const heights = [100, 100, 100, 100]
  assert.deepEqual(visibleRange(heights, 100, 100, 0), {
    start: 1,
    end: 3,
    topHeight: 100,
    bottomHeight: 100,
  })
})

test("visibleRange clamps the range at the top and the bottom", () => {
  const heights = Array.from({ length: 10 }, () => 100)
  assert.deepEqual(visibleRange(heights, -50, 200, 2), {
    start: 0,
    end: 5,
    topHeight: 0,
    bottomHeight: 500,
  })
  assert.deepEqual(visibleRange(heights, 10_000, 200, 2), {
    start: 7,
    end: 10,
    topHeight: 700,
    bottomHeight: 0,
  })
})

test("formatDuration uses a readable unit for each range", () => {
  assert.equal(formatDuration(500), "500ms")
  assert.equal(formatDuration(1500), "1.5s")
  assert.equal(formatDuration(65_000), "1m 5s")
  assert.equal(formatDuration(3_661_000), "1h 1m")
  assert.equal(formatDuration(90_061_000), "1d 1h")
})

test("fullStamp writes a local date and time", () => {
  const value = new Date(2026, 10, 29, 5, 4, 38).getTime()
  assert.equal(fullStamp(value), "2026-11-29 05:04:38")
})

test("empty input gives an empty stamp", () => {
  assert.equal(fullStamp(0), "")
  assert.equal(fullStamp(Number.NaN), "")
})

test("fmtNum shortens large counts", () => {
  assert.equal(fmtNum(999), "999")
  assert.equal(fmtNum(1200), "1.2k")
  assert.equal(fmtNum(1_200_000), "1.2m")
})

test("fmtNum drops a trailing zero", () => {
  assert.equal(fmtNum(200_000), "200k")
  assert.equal(fmtNum(1_000_000), "1m")
})

test("contextTokens sums the request and the reply", () => {
  assert.equal(
    contextTokens({ input: 100, output: 40, reasoning: 5, cache: { read: 20, write: 5 } }),
    170,
  )
  assert.equal(contextTokens({ cache: { read: 30 } }), 30)
  assert.equal(contextTokens(null), 0)
})

test("contextMeter shows the size, the share, and the exact title", () => {
  const tokens = { input: 45_234, cache: { read: 0, write: 0 } }
  const html = contextMeter(tokens, 200_000, "Claude Sonnet")
  assert.match(html, />45\.2k\/200k · 23%</)
  assert.match(html, /title="45234 of 200000 tokens · 23% · Claude Sonnet"/)
})

test("contextMeter hides a share it cannot show", () => {
  assert.equal(contextMeter({ input: 1200 }, 0, "x"), "")
  assert.equal(contextMeter({ input: 1200 }, null, "x"), "")
  assert.equal(contextMeter(null, 200_000, "x"), "")
  assert.equal(contextMeter({ input: 1 }, 200_000, "x"), "")
})

test("contextMeter marks a high share with a tone", () => {
  assert.match(contextMeter({ input: 140 }, 200, "m"), /class="context warn"/)
  assert.match(contextMeter({ input: 180 }, 200, "m"), /class="context bad"/)
})

test("ago gives a short relative time", () => {
  assert.equal(ago(Date.now() - 5 * 60_000), "5m")
  assert.equal(ago(Date.now() - 2 * 86_400_000), "2d")
  assert.equal(ago(Date.now() - 14 * 86_400_000), "2w")
})

test("snippet flattens text and truncates it", () => {
  assert.equal(snippet({ text: "  one\n two   three " }, 20), "one two three")
  const long = snippet({ text: "abcdefghij" }, 5)
  assert.equal(long, "abcd…")
})

test("snippet falls back to file names", () => {
  assert.equal(snippet({ files: [{ name: "a.png" }, { name: "b.png" }] }, 20), "a.png, b.png")
  assert.equal(snippet({}, 20), "attachment")
})

test("effortLabel uses the known names", () => {
  assert.equal(effortLabel("max"), "Max")
  assert.equal(effortLabel("xhigh"), "Extra high")
  assert.equal(effortLabel("custom"), "Custom")
})

test("effortOptions puts default first and keeps the known order", () => {
  assert.deepEqual(effortOptions(["max", "low", "custom"]), ["default", "low", "max", "custom"])
})

test("selectableModels keeps chat models that omit the type", () => {
  const models = [
    { id: "untyped", providerID: "local", name: "Untyped" },
    { id: "chat", providerID: "local", name: "Chat", type: "chat" },
  ]
  assert.deepEqual(selectableModels(models).map((model) => model.id), ["untyped", "chat"])
})

test("selectableModels drops models that are unusable in a session", () => {
  const models = [
    { id: "image", providerID: "local", name: "Image", type: "image" },
    { id: "off", providerID: "local", name: "Off", enabled: false },
    { id: "no-provider", name: "No provider" },
    { providerID: "local", name: "No id" },
  ]
  assert.deepEqual(selectableModels(models), [])
})

test("selectableModels keeps the caller order and the caller list", () => {
  const models = [
    { id: "z", providerID: "local", name: "Zeta" },
    { id: "a", providerID: "local", name: "Alpha" },
  ]
  assert.deepEqual(selectableModels(models).map((model) => model.id), ["z", "a"])
  assert.deepEqual(models.map((model) => model.id), ["z", "a"])
})

test("compareModels sorts by name and falls back to the id", () => {
  const models = [
    { id: "b", name: "Zulu" },
    { id: "aa" },
    { id: "a", name: "Alpha" },
  ]
  assert.deepEqual(models.sort(compareModels).map((model) => model.id), ["aa", "a", "b"])
})

test("promptTime uses the last run and falls back to the creation", () => {
  assert.equal(promptTime({ time: { busy: 30, created: 10, updated: 99 } }), 30)
  assert.equal(promptTime({ time: { created: 10, updated: 99 } }), 10)
  assert.equal(promptTime({ time: {} }), 0)
  assert.equal(promptTime({}), 0)
})

test("sortByPrompted puts the newest prompt first", () => {
  const old = { id: "old", time: { busy: 10, updated: 90 } }
  const recent = { id: "recent", time: { busy: 20, updated: 30 } }
  assert.deepEqual([old, recent].sort(sortByPrompted), [recent, old])
})

test("sortByPrompted uses the creation when a session has no run", () => {
  const quiet = { id: "quiet", time: { created: 40, updated: 90 } }
  const prompted = { id: "prompted", time: { busy: 20, created: 10, updated: 30 } }
  assert.deepEqual([quiet, prompted].sort(sortByPrompted), [quiet, prompted])
})

test("isOlderThanWeek tests the age at the 7 day boundary", () => {
  const now = 2_000_000_000_000
  const week = 7 * 86_400_000
  assert.equal(isOlderThanWeek({ time: { busy: now - week - 1 } }, now), true)
  assert.equal(isOlderThanWeek({ time: { busy: now - week } }, now), false)
  assert.equal(isOlderThanWeek({ time: { created: now - week - 1 } }, now), true)
})

test("isOlderThanWeek ignores a fresh update on an old prompt", () => {
  const now = 2_000_000_000_000
  const week = 7 * 86_400_000
  const session = { time: { busy: now - week - 1, updated: now } }
  assert.equal(isOlderThanWeek(session, now), true)
})

test("addRecentDir keeps the newest twelve directories", () => {
  const dirs = Array.from({ length: 14 }, (_, index) => `/work/${index}`)
  const next = addRecentDir("/work/5", dirs)
  assert.equal(next[0], "/work/5")
  assert.equal(next.length, 12)
  assert.equal(next.filter((directory) => directory === "/work/5").length, 1)
  assert.equal(addRecentDir("relative", dirs), dirs)
})

test("parseLineRange reads one line or a range", () => {
  assert.deepEqual(parseLineRange("20"), { start: 20, end: null })
  assert.deepEqual(parseLineRange("20-45"), { start: 20, end: 45 })
  assert.deepEqual(parseLineRange("L20-L45"), { start: 20, end: 45 })
  assert.deepEqual(parseLineRange("45-20"), { start: 20, end: 45 })
  assert.equal(parseLineRange("0"), null)
  assert.equal(parseLineRange("a-b"), null)
  assert.equal(parseLineRange("20-"), null)
})

test("mentionQuery splits a path from its line range", () => {
  assert.deepEqual(mentionQuery("src/app.ts#20-45"), {
    path: "src/app.ts",
    range: { start: 20, end: 45 },
  })
  assert.deepEqual(mentionQuery("src/app.ts#L7"), {
    path: "src/app.ts",
    range: { start: 7, end: null },
  })
  assert.deepEqual(mentionQuery("src/#app.ts"), { path: "src/#app.ts", range: null })
  assert.deepEqual(mentionQuery("src/app.ts"), { path: "src/app.ts", range: null })
})

test("rangeUri adds the line range to a file uri", () => {
  assert.equal(rangeUri("file:///tmp/a.ts", { start: 20, end: 45 }), "file:///tmp/a.ts?start=20&end=45")
  assert.equal(rangeUri("file:///tmp/a.ts", { start: 20, end: null }), "file:///tmp/a.ts?start=20")
  assert.equal(rangeUri("file:///tmp/a.ts?x=1", { start: 20, end: 45 }), "file:///tmp/a.ts?x=1&start=20&end=45")
  assert.equal(rangeUri("file:///tmp/a.ts", null), "file:///tmp/a.ts")
})

test("mentionAt extends a mention over a line range", () => {
  const text = "review @src/app.ts#L20-45 please"
  assert.deepEqual(mentionAt(text, 7, "src/app.ts"), {
    text: "@src/app.ts#L20-45",
    range: { start: 20, end: 45 },
  })
  assert.deepEqual(mentionAt("review @src/app.ts please", 7, "src/app.ts"), {
    text: "@src/app.ts",
    range: null,
  })
  assert.equal(mentionAt("review @src/app.ts", 8, "src/app.ts"), null)
  assert.equal(mentionAt("review @src/app.tsx", 7, "src/app.ts"), null)
})

test("pushHistory keeps the newest prompt first and removes duplicates", () => {
  assert.deepEqual(pushHistory(["b", "a"], "c", 5), ["c", "b", "a"])
  assert.deepEqual(pushHistory(["b", "a"], "a", 5), ["a", "b"])
  assert.deepEqual(pushHistory(["b", "a"], "  ", 5), ["b", "a"])
  assert.deepEqual(pushHistory(["b", "a"], "c", 2), ["c", "b"])
})

test("markdown renders safe inline text", () => {
  const html = markdown("**bold** and `code`")
  assert.match(html, /<strong>bold<\/strong>/)
  assert.match(html, /<code>code<\/code>/)
})

test("markdown escapes raw HTML", () => {
  const html = markdown("<img src=x onerror=alert(1)>")
  assert.doesNotMatch(html, /<img/)
  assert.match(html, /&lt;img/)
})

test("markdown escapes code blocks", () => {
  const html = markdown("```html\n<script>alert(1)</script>\n```")
  assert.match(html, /<pre><code>/)
  assert.match(html, /&lt;script&gt;/)
  assert.doesNotMatch(html, /<script>/)
})

test("markdown starts an ordered list at its first number", () => {
  const html = markdown("3. three\n4. four")
  assert.match(html, /<ol start="3">/)
})

test("markdown keeps the list number after a code block", () => {
  const html = markdown("1. one\n\n```bash\necho hi\n```\n\n2. two")
  assert.match(html, /<ol>/)
  assert.match(html, /start="2"/)
  assert.match(html, /<div class="code">/)
})

test("markdown renders an indented fence as a code block", () => {
  const source =
    "1. Each athlete has a name.\n\n    ```bash\n    python3 tool.py me.fit\n    ```\n\n2. Each athlete has a label."
  const html = markdown(source)
  assert.match(html, /<div class="code">/)
  assert.match(html, /python3 tool\.py me\.fit/)
  assert.doesNotMatch(html, /<code>bash/)
  assert.match(html, /start="2"/)
})

test("markdown allows http links and rejects javascript links", () => {
  const safe = markdown("[site](https://example.com)")
  assert.match(safe, /href="https:\/\/example.com"/)
  const unsafe = markdown("[run](javascript:alert(1))")
  assert.doesNotMatch(unsafe, /href=/)
  assert.match(unsafe, /run/)
})

test("markdown maps media and file images to local routes", () => {
  const hash = "a".repeat(64)
  const media = markdown(`![shot](media:${hash})`)
  assert.match(media, new RegExp(`/api/experimental/media/${hash}`))
  const file = markdown("![shot](file:///tmp/shot.png)")
  assert.match(file, /\/file\?uri=/)
  assert.match(file, /<figcaption>shot<\/figcaption>/)
})

test("markdown serves an absolute local image path from the file route", () => {
  const html = markdown("![shot](/tmp/shot.PNG)")
  assert.match(html, /src="\/file\?uri=file%3A%2F%2F%2Ftmp%2Fshot\.PNG"/)
  assert.match(html, /<figcaption>shot<\/figcaption>/)
})

test("markdown keeps server image routes and plain links", () => {
  const file = markdown("![shot](/file?uri=file%3A%2F%2F%2Ftmp%2Fshot.png)")
  assert.match(file, /src="\/file\?uri=file%3A%2F%2F%2Ftmp%2Fshot\.png"/)
  const hash = "c".repeat(64)
  const media = markdown(`![shot](/api/experimental/media/${hash})`)
  assert.match(media, new RegExp(`/api/experimental/media/${hash}`))
  const remote = markdown("![shot](//cdn.test/shot.png)")
  assert.match(remote, /src="\/\/cdn\.test\/shot\.png"/)
})

test("markdown does not render an unsafe image", () => {
  const html = markdown("![x](javascript:alert(1))")
  assert.doesNotMatch(html, /<img/)
})

test("markdown renders a table with a header and a body", () => {
  const html = markdown("| name | score |\n| --- | ---: |\n| Ada | 9 |\n| Lin | 10 |")
  assert.match(html, /<div class="table-wrap"><table><thead><tr>/)
  assert.match(html, /<th>name<\/th><th style="text-align: right">score<\/th>/)
  assert.match(html, /<td>Ada<\/td><td style="text-align: right">9<\/td>/)
  assert.match(html, /<td>Lin<\/td><td style="text-align: right">10<\/td>/)
})

test("markdown keeps pipes in table cells that are escaped or in code", () => {
  const html = markdown("| code | note |\n| --- | --- |\n| `a|b` | x \\| y |")
  assert.match(html, /<code>a\|b<\/code>/)
  assert.match(html, /x \| y/)
  assert.equal((html.match(/<td/g) || []).length, 2)
})

test("markdown starts a table after a paragraph and pads short rows", () => {
  const html = markdown("intro\n| a | b |\n| --- | --- |\n| one |\n| one | two | three |")
  assert.ok(html.indexOf("<p>intro</p>") >= 0)
  assert.ok(html.indexOf("<p>intro</p>") < html.indexOf("<table>"))
  assert.match(html, /<tr><td>one<\/td><td><\/td><\/tr>/)
  assert.doesNotMatch(html, /three/)
})

test("markdown does not treat a thematic break as a table", () => {
  const html = markdown("intro\n\n---")
  assert.match(html, /<p>intro<\/p><hr \/>/)
})

test("mediaUrl maps each supported source", () => {
  const hash = "b".repeat(64)
  assert.equal(mediaUrl(`media:${hash}`), `/api/experimental/media/${hash}`)
  assert.equal(mediaUrl("file:///tmp/a.png"), "/file?uri=file%3A%2F%2F%2Ftmp%2Fa.png")
  assert.equal(mediaUrl("data:image/png;base64,abc"), "data:image/png;base64,abc")
  assert.equal(mediaUrl("https://x.test/a.png?a=1&b=2"), "https://x.test/a.png?a=1&amp;b=2")
  assert.equal(mediaUrl("relative.png"), null)
})

test("imageTag escapes the caption", () => {
  const html = imageTag("/file?uri=x", `<bad>"`)
  assert.match(html, /&lt;bad&gt;&quot;/)
  assert.doesNotMatch(html, /<bad>/)
})

test("promptFile maps an inline image to a data uri", () => {
  const file = {
    data: "aW1n",
    mime: "image/png",
    source: { type: "inline" },
    name: "pixel.png",
  }
  assert.deepEqual(promptFile(file), {
    uri: "data:image/png;base64,aW1n",
    name: "pixel.png",
  })
})

test("promptFile maps a uri file to its source uri", () => {
  const file = {
    data: "aW1n",
    mime: "image/png",
    source: { type: "uri", uri: "file:///tmp/pixel.png" },
    name: "pixel.png",
  }
  assert.deepEqual(promptFile(file), {
    uri: "file:///tmp/pixel.png",
    name: "pixel.png",
  })
})

test("promptFile keeps a plain file uri and its line range", () => {
  const file = { uri: "file:///tmp/app.ts?start=10&end=20", name: "app.ts#10-20" }
  assert.deepEqual(promptFile(file), {
    uri: "file:///tmp/app.ts?start=10&end=20",
    name: "app.ts#10-20",
  })
})

test("promptFiles drops a file it cannot map", () => {
  const files = [{ name: "no-source" }, { data: "aW1n", mime: "image/png" }]
  assert.deepEqual(promptFiles(files), [
    { uri: "data:image/png;base64,aW1n", name: "" },
  ])
})

test("promptPayload keeps the text, files, agents, and skills", () => {
  const message = {
    text: "old",
    files: [{ data: "aW1n", mime: "image/png", name: "pixel.png" }],
    agents: [{ name: "general" }],
    skills: [{ id: "review" }],
  }
  assert.deepEqual(promptPayload(message, "  new  "), {
    text: "new",
    files: [{ uri: "data:image/png;base64,aW1n", name: "pixel.png" }],
    agents: [{ name: "general" }],
    skills: [{ id: "review" }],
  })
})

test("promptPayload maps a non-image data file", () => {
  const message = { text: "see notes", files: [{ data: "aGVsbG8=", mime: "text/plain", name: "notes.txt" }] }
  assert.deepEqual(promptPayload(message, "see notes").files, [
    { uri: "data:text/plain;base64,aGVsbG8=", name: "notes.txt" },
  ])
})

test("promptPayload drops a skill that is no longer available", () => {
  const message = { text: "old", skills: [{ id: "gone" }, { id: "here" }] }
  assert.deepEqual(promptPayload(message, "new", [{ id: "here" }]).skills, [{ id: "here" }])
  assert.equal(promptPayload(message, "new", []).skills, undefined)
})

test("runBlockedReason tells why the run button is off", () => {
  assert.equal(runBlockedReason("  ", false), "Type a prompt to run.")
  assert.equal(runBlockedReason("  ", false, true), "")
  assert.match(runBlockedReason("text", true), /busy/)
  assert.equal(runBlockedReason(" text ", false), "")
})

test("thinkbarState is thinking only while the open session is busy", () => {
  assert.equal(thinkbarState(true), "thinking")
  assert.equal(thinkbarState(false), "idle")
})

test("thinkbarState waits when a question is open", () => {
  assert.equal(thinkbarState(false, true), "waiting")
})

test("thinkbarState lets waiting win over thinking", () => {
  assert.equal(thinkbarState(true, true), "waiting")
})

test("workbarState is idle when no session is active and no question waits", () => {
  assert.equal(workbarState(0, false), "idle")
})

test("workbarState waits when the current session asks a question", () => {
  assert.equal(workbarState(0, true), "waiting")
})

test("workbarState works when another session is active", () => {
  assert.equal(workbarState(2, false), "working")
})

test("workbarState lets waiting win over working", () => {
  assert.equal(workbarState(2, true), "waiting")
})

test("shouldNotify allows a background session when notifications are on", () => {
  const decision = { enabled: true, permission: "granted", sessionID: "a", currentId: "b", hidden: false }
  assert.equal(shouldNotify(decision), true)
})

test("shouldNotify blocks the open session on a visible page", () => {
  const decision = { enabled: true, permission: "granted", sessionID: "a", currentId: "a", hidden: false }
  assert.equal(shouldNotify(decision), false)
})

test("shouldNotify blocks a session when the setting is off", () => {
  const decision = { enabled: false, permission: "granted", sessionID: "a", currentId: "b", hidden: false }
  assert.equal(shouldNotify(decision), false)
})

test("shouldNotify blocks a session when the browser has not granted permission", () => {
  const decision = { enabled: true, permission: "default", sessionID: "a", currentId: "b", hidden: false }
  assert.equal(shouldNotify(decision), false)
})

test("shouldNotify allows the open session on a hidden page", () => {
  const decision = { enabled: true, permission: "granted", sessionID: "a", currentId: "a", hidden: true }
  assert.equal(shouldNotify(decision), true)
})

const paletteEntries = [
  { group: "sessions", label: "Fix login", detail: "/repo/app" },
  { group: "commands", label: "compact", detail: "compact the session history" },
  { group: "files", label: "src/app.js", detail: "" },
  { group: "skills", label: "Review", detail: "review", keywords: ["check a diff"] },
]

test("filterPalette shows only sessions and commands for an empty query", () => {
  const groups = filterPalette(paletteEntries, "")
  assert.deepEqual(
    groups.map((group) => group.group),
    ["sessions", "commands"],
  )
})

test("filterPalette matches the label without case", () => {
  const groups = filterPalette(paletteEntries, "FIX")
  assert.deepEqual(
    groups.map((group) => group.items.map((entry) => entry.label)),
    [["Fix login"]],
  )
})

test("filterPalette matches the detail", () => {
  const groups = filterPalette(paletteEntries, "history")
  assert.deepEqual(
    groups.map((group) => group.items.map((entry) => entry.label)),
    [["compact"]],
  )
})

test("filterPalette returns no group when nothing matches", () => {
  assert.deepEqual(filterPalette(paletteEntries, "no-such-entry"), [])
})

test("filterPalette keeps the fixed group order", () => {
  const entries = [
    { group: "skills", label: "match skill" },
    { group: "files", label: "match file" },
    { group: "commands", label: "match command" },
    { group: "sessions", label: "match session" },
  ]
  const groups = filterPalette(entries, "match")
  assert.deepEqual(
    groups.map((group) => group.group),
    ["sessions", "commands", "files", "skills"],
  )
})

test("filterPalette caps each group at 20 rows", () => {
  const entries = Array.from({ length: 25 }, (_, index) => ({
    group: "sessions",
    label: `session ${index + 1}`,
  }))
  const [sessions] = filterPalette(entries, "session")
  assert.equal(sessions.items.length, 20)
  assert.equal(sessions.items[0].label, "session 1")
  assert.equal(sessions.items[19].label, "session 20")
})

test("filterPalette matches a skill description", () => {
  const groups = filterPalette(paletteEntries, "diff")
  assert.deepEqual(
    groups.map((group) => group.items.map((entry) => entry.label)),
    [["Review"]],
  )
})

test("markdown maps local html report links to the file route", () => {
  const linked = markdown("[report](file:///home/u/public_html/r.html)")
  assert.match(linked, /href="\/open-local\?uri=file%3A%2F%2F%2Fhome%2Fu%2Fpublic_html%2Fr.html"/)
  const bare = markdown("see file:///home/u/public_html/r.html.")
  assert.match(bare, /<a href="\/open-local\?uri=file%3A[^"]+r.html"[^>]*>file:\/\/\/home\/u\/public_html\/r.html<\/a>\./)
  assert.match(markdown("[x](file:///etc/passwd)"), /href="\/source\?path=%2Fetc%2Fpasswd"/)
})
