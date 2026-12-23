/* -------------------------------- palette ---------------------------------- */

let paletteIndex = 0
let paletteVisible = []
let paletteFiles = []
let paletteFileTimer = null
let paletteFileToken = 0

function paletteSearchValue() {
  return $("#palette-search").value.trim()
}

function paletteSessionEntries() {
  return [...state.sessions].sort(sortByPrompted).map((session) => ({
    kind: "session",
    group: "sessions",
    id: session.id,
    label: session.title?.trim() || "untitled",
    detail: session.location?.directory || "",
  }))
}

function paletteCommandEntries() {
  return commandItems("").map((command) => ({
    kind: "command",
    group: "commands",
    name: command.name,
    local: command.local,
    label: command.name,
    detail: command.description || "",
  }))
}

function paletteFileEntries() {
  return paletteFiles.map((file) => ({
    kind: "file",
    group: "files",
    path: file.path,
    label: file.path,
    detail: "",
  }))
}

function paletteSkillEntries() {
  return state.skills.map((skill) => ({
    kind: "skill",
    group: "skills",
    id: skill.id,
    name: skill.name,
    label: skill.name,
    detail: skill.id,
    keywords: [skill.description || ""],
  }))
}

function paletteEntries() {
  return [
    ...paletteSessionEntries(),
    ...paletteCommandEntries(),
    ...paletteFileEntries(),
    ...paletteSkillEntries(),
  ]
}

function paletteRow(entry, index) {
  const active = index === paletteIndex ? " active" : ""
  const file = entry.kind === "file" ? " file" : ""
  const name = entry.kind === "command" ? `/${entry.label}` : entry.label
  const tag = entry.kind === "command" && entry.local ? "client" : entry.kind
  return `<button class="prompt-item palette-row${file}${active}" data-palette-index="${index}">
    <span class="prompt-name">${esc(name)}</span>
    <span class="prompt-desc">${esc(entry.detail)}</span>
    <span class="prompt-tag">${tag}</span>
  </button>`
}

function paletteRender() {
  const groups = filterPalette(paletteEntries(), paletteSearchValue())
  paletteVisible = groups.flatMap((group) => group.items)
  const list = $("#palette-list")
  if (!paletteVisible.length) {
    paletteIndex = 0
    list.innerHTML = `<div class="keys-empty">no matches</div>`
    return
  }
  paletteIndex = Math.min(paletteIndex, paletteVisible.length - 1)
  let position = 0
  list.innerHTML = groups
    .map(
      (group) => `<div class="palette-group">
        <div class="palette-group-head">${esc(group.group)}</div>
        ${group.items.map((entry) => paletteRow(entry, position++)).join("")}
      </div>`,
    )
    .join("")
  list.querySelector(".palette-row.active")?.scrollIntoView({ block: "nearest" })
}

async function paletteLoadFiles(query, token) {
  let files = []
  try {
    files = await fetchFileItems(query)
  } catch {
    files = []
  }
  if (token !== paletteFileToken) return
  paletteFiles = files
  paletteRender()
}

function paletteSearch() {
  paletteIndex = 0
  clearTimeout(paletteFileTimer)
  const token = ++paletteFileToken
  const query = paletteSearchValue()
  if (!query) paletteFiles = []
  paletteRender()
  if (query) paletteFileTimer = setTimeout(() => paletteLoadFiles(query, token), 150)
}

function showPalette() {
  clearTimeout(paletteFileTimer)
  paletteFileToken += 1
  paletteFiles = []
  paletteIndex = 0
  $("#palette-search").value = ""
  paletteRender()
  $("#palette-wrap").hidden = false
  $("#palette-search").focus()
}

function closePalette() {
  clearTimeout(paletteFileTimer)
  paletteFileToken += 1
  $("#palette-wrap").hidden = true
}

function togglePalette() {
  if ($("#palette-wrap").hidden) showPalette()
  else closePalette()
}

function paletteMove(delta) {
  if (!paletteVisible.length) return
  paletteIndex = (paletteIndex + delta + paletteVisible.length) % paletteVisible.length
  paletteRender()
}

function paletteJump(index) {
  if (!paletteVisible.length) return
  paletteIndex = Math.max(0, Math.min(index, paletteVisible.length - 1))
  paletteRender()
}

function paletteHandleKeys(event) {
  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault()
    paletteMove(event.key === "ArrowDown" ? 1 : -1)
    return
  }
  if (event.key === "Home" || event.key === "End") {
    event.preventDefault()
    paletteJump(event.key === "Home" ? 0 : paletteVisible.length - 1)
    return
  }
  if (event.key === "Enter") {
    event.preventDefault()
    paletteSelect()
    return
  }
  if (event.key === "Escape") {
    event.preventDefault()
    event.stopPropagation()
    closePalette()
    focusPrompt()
  }
}

function paletteRunCommand(entry) {
  state.prompt = {
    mode: "command",
    items: [{ kind: "command", name: entry.name, local: entry.local, description: entry.detail }],
    index: 0,
    token: null,
  }
  selectPrompt()
}

function paletteInsertFile(path) {
  const input = $("#input")
  const caret = input.selectionStart ?? input.value.length
  state.prompt = {
    mode: "mention",
    items: [],
    index: 0,
    token: { start: caret, end: caret, range: null },
  }
  insertMention(path)
}

function paletteSelect() {
  const entry = paletteVisible[paletteIndex]
  if (!entry) return
  if (entry.kind === "session") {
    closePalette()
    selectSession(entry.id).catch((error) => toast(error.message, "error"))
    focusPrompt()
    return
  }
  if (entry.kind === "command") {
    paletteRunCommand(entry)
    closePalette()
    return
  }
  if (entry.kind === "file") {
    paletteInsertFile(entry.path)
    closePalette()
    return
  }
  if (entry.kind === "skill") {
    closePromptMenu()
    insertSkillMention(entry.id, entry.name)
    closePalette()
  }
}

function palettePick(index) {
  paletteIndex = index
  paletteSelect()
}
