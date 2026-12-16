/* -------------------------------- prompt menu ------------------------------- */

const LOCAL_COMMANDS = [
  { name: "new", description: "create a new session" },
  { name: "models", description: "select the model" },
  { name: "reload", description: "reload the config and the model list" },
  { name: "connect", description: "connect an integration" },
  { name: "effort", description: "select the effort level" },
  { name: "agent", description: "select the agent" },
  { name: "stop", description: "interrupt the current run" },
  { name: "background", description: "send blocking tools to the background" },
  { name: "compact", description: "compact the session history" },
  { name: "fork", description: "fork the current session" },
  { name: "undo", description: "stage a rollback of the last prompt" },
  { name: "redo", description: "cancel a staged rollback" },
  { name: "diff", description: "show the files this session changed" },
  { name: "mcp", description: "show the MCP server status" },
  { name: "rename", description: "rename the current session" },
  { name: "delete", description: "delete the current session" },
  { name: "dir", description: "change the working directory" },
  { name: "help", description: "show keyboard shortcuts" },
  { name: "skills", description: "attach a skill to the prompt" },
  { name: "stash", description: "stash, pop, or list prompts" },
  { name: "btw", description: "ask a side question" },
  { name: "clear", description: "clear the prompt" },
]

async function stopSession() {
  if (!state.currentId) return
  try {
    await api(`/api/session/${state.currentId}/interrupt`, { method: "POST" })
  } catch (error) {
    toast(error.message, "error")
  }
}

async function sendToBackground() {
  if (!state.currentId) return
  try {
    await api(`/api/session/${state.currentId}/background`, { method: "POST" })
    toast("Moved to background")
  } catch (error) {
    toast(error.message, "error")
  }
}

function runLocalCommand(name, args = "") {
  const input = $("#input")
  switch (name) {
    case "new":
      createSession().catch((error) => toast(error.message, "error"))
      return true
    case "model":
    case "models":
      if (state.currentId) openModelMenu()
      return true
    case "reload":
      reloadConfig()
      return true
    case "connect":
      openConnect(args).catch((error) => toast(error.message, "error"))
      return true
    case "effort":
      if (state.currentId) openEffortMenu()
      return true
    case "stop":
      stopSession()
      return true
    case "background":
      sendToBackground()
      return true
    case "agent":
      if (state.currentId) openAgentMenu()
      return true
    case "compact":
      compactSession(state.currentId)
      return true
    case "fork":
      forkSession(state.currentId)
      return true
    case "undo":
      stageUndo()
      return true
    case "redo":
      redoRevert()
      return true
    case "diff":
      openDiff()
      return true
    case "mcp":
      openMcpMenu()
      return true
    case "rename":
      if (state.currentId) openSessionDialog("rename", state.currentId)
      return true
    case "delete":
      if (state.currentId) openSessionDialog("delete", state.currentId)
      return true
    case "dir":
      startDirEdit()
      return true
    case "help":
      openKeys()
      return true
    case "skills":
      openSkills()
      return true
    case "stash": {
      const action = String(args || "").trim().toLowerCase()
      if (action === "pop") popStash()
      else if (action === "list") openStash()
      else stashPrompt()
      return true
    }
    case "btw":
      askSideQuestion(args)
      return true
    case "clear":
      input.value = ""
      state.attachments = []
      state.mentions = []
      state.skillMentions = []
      closePromptMenu()
      renderAttachments()
      autoGrow()
      return true
    default:
      return false
  }
}

function commandItems(query) {
  const q = query.toLowerCase()
  const local = LOCAL_COMMANDS.map((command) => ({ ...command, local: true }))
  const names = new Set(local.map((command) => command.name))
  const server = state.commands.map((command) => ({ ...command, local: false }))
  return [...local, ...server.filter((command) => !names.has(command.name))].filter(
    (command) =>
      !q ||
      command.name.toLowerCase().includes(q) ||
      (command.description || "").toLowerCase().includes(q),
  )
}

function renderPromptMenu() {
  const menu = $("#prompt-menu")
  const prompt = state.prompt
  if (!prompt.mode) {
    menu.hidden = true
    return
  }
  $("#prompt-menu-head").textContent =
    { command: "commands", mention: "skills & files", skill: "skills", file: "files" }[prompt.mode] || ""
  const list = $("#prompt-menu-list")
  if (!prompt.items.length) {
    list.innerHTML = `<div class="prompt-empty">no matches</div>`
    menu.hidden = false
    return
  }
  list.innerHTML = prompt.items
    .map((item, index) => {
      const active = index === prompt.index ? " active" : ""
      if (item.kind === "file") {
        return `<button class="prompt-item file${active}" data-index="${index}">
          <span class="prompt-name">${esc(item.path)}</span>
          <span class="prompt-tag">file</span>
        </button>`
      }
      if (item.kind === "skill") {
        return `<button class="prompt-item skill${active}" data-index="${index}">
          <span class="prompt-name">@${esc(item.id)}${item.name !== item.id ? ` · ${esc(item.name)}` : ""}</span>
          <span class="prompt-desc">${esc(item.description || "")}</span>
          <span class="prompt-tag">skill</span>
        </button>`
      }
      return `<button class="prompt-item${active}" data-index="${index}">
        <span class="prompt-name">/${esc(item.name)}</span>
        <span class="prompt-desc">${esc(item.description || "")}</span>
        <span class="prompt-tag">${item.local ? "client" : "command"}</span>
      </button>`
    })
    .join("")
  menu.hidden = false
}

function openPromptMenu(mode, items, token = null) {
  state.prompt = { mode, items, index: 0, token }
  renderPromptMenu()
}

function closePromptMenu() {
  state.promptToken += 1
  clearTimeout(state.promptTimer)
  state.prompt = { mode: null, items: [], index: 0, token: null }
  $("#prompt-menu").hidden = true
}

function movePrompt(delta) {
  const prompt = state.prompt
  if (!prompt.mode || !prompt.items.length) return
  prompt.index = (prompt.index + delta + prompt.items.length) % prompt.items.length
  renderPromptMenu()
}

function currentSession() {
  return (
    state.sessions.find((item) => item.id === state.currentId) ||
    (state.archivedSessions || []).find((item) => item.id === state.currentId) ||
    null
  )
}

async function fetchFileItems(query, directory = currentSession()?.location?.directory || state.recentDirs[0] || "") {
  let body
  if (query) {
    const params = new URLSearchParams({ query, type: "file", limit: "20" })
    if (directory) params.set("location[directory]", directory)
    body = await api(`/api/fs/find?${params}`)
  } else {
    const params = new URLSearchParams({ path: "." })
    if (directory) params.set("location[directory]", directory)
    body = await api(`/api/fs/list?${params}`)
  }
  return (body.data || [])
    .filter((entry) => entry.type === "file")
    .map((entry) => ({ kind: "file", path: entry.path }))
}

function skillMatches(query) {
  const q = query.toLowerCase()
  return state.skills.filter(
    (skill) =>
      !q ||
      skill.id.toLowerCase().includes(q) ||
      skill.name.toLowerCase().includes(q) ||
      skill.description.toLowerCase().includes(q),
  )
}

async function searchMentions(query, start, end, token) {
  const parsed = mentionQuery(query)
  const directory = currentSession()?.location?.directory || state.recentDirs[0] || ""
  const [, files] = await Promise.all([
    loadSkills(directory),
    fetchFileItems(parsed.path, directory).catch(() => []),
  ])
  if (token !== state.promptToken || directory !== (currentSession()?.location?.directory || state.recentDirs[0] || "")) return
  const skills = parsed.range ? [] : skillMatches(parsed.path).map((skill) => ({ kind: "skill", ...skill }))
  const items = [...skills, ...files]
  if (items.length) openPromptMenu("mention", items, { start, end, range: parsed.range })
  else closePromptMenu()
}

function detectPrompt() {
  const input = $("#input")
  const text = input.value
  const caret = input.selectionStart ?? text.length
  const before = text.slice(0, caret)
  if (text.startsWith("/") && !/\s/.test(text.slice(0, caret))) {
    const items = commandItems(text.slice(1, caret)).map((command) => ({ kind: "command", ...command }))
    if (items.length) openPromptMenu("command", items)
    else closePromptMenu()
    return
  }
  const at = before.lastIndexOf("@")
  const rest = at === -1 ? "" : before.slice(at + 1)
  const quoted = rest.startsWith('"')
  const open = quoted ? !rest.slice(1).includes('"') && !rest.includes("\n") : !/\s/.test(rest)
  if (at !== -1 && (at === 0 || /\s/.test(before[at - 1])) && open) {
    const query = quoted ? rest.slice(1) : rest
    clearTimeout(state.promptTimer)
    const token = ++state.promptToken
    state.promptTimer = setTimeout(() => searchMentions(query, at, caret, token), 120)
    return
  }
  closePromptMenu()
}

function insertCommand(name) {
  const input = $("#input")
  input.value = `/${name} `
  input.focus()
  autoGrow()
  closePromptMenu()
}

function insertMention(path) {
  const prompt = state.prompt
  if (!prompt.token) return
  const range = prompt.token.range || null
  const suffix = range ? `#${range.start}${range.end ? `-${range.end}` : ""}` : ""
  const input = $("#input")
  const value = input.value
  const token = `${mentionToken(path)}${suffix}`
  const start = prompt.token.start
  const end = prompt.token.end
  input.value = `${value.slice(0, start)}${token} ${value.slice(end)}`
  const caret = start + token.length + 1
  input.setSelectionRange(caret, caret)
  const directory = currentSession()?.location?.directory || state.recentDirs[0] || ""
  const absolute = path.startsWith("/") ? path : `${directory}/${path}`.replace(/\/+/g, "/")
  const parts = path.split("/").filter(Boolean)
  const name = parts[parts.length - 1] || path
  if (!state.mentions.some((mention) => mention.path === path)) {
    state.mentions.push({ path, uri: `file://${absolute}`, name })
  }
  closePromptMenu()
  input.focus()
  autoGrow()
}

function syncSkillMentions() {
  const text = $("#input").value
  const next = state.skillMentions.filter((skill) => skillMention(text, skill.id))
  if (next.length === state.skillMentions.length) return
  state.skillMentions = next
  renderAttachments()
}

function insertSkillMention(id, name) {
  const prompt = state.prompt
  const input = $("#input")
  const token = `@${id}`
  const value = input.value
  if (prompt.token) {
    const start = prompt.token.start
    const end = prompt.token.end
    input.value = `${value.slice(0, start)}${token} ${value.slice(end)}`
    const caret = start + token.length + 1
    input.setSelectionRange(caret, caret)
  } else {
    const caret = input.selectionStart ?? value.length
    const before = value.slice(0, caret)
    const after = value.slice(caret)
    const prefix = before && !/\s$/.test(before) ? " " : ""
    input.value = `${before}${prefix}${token} ${after}`
    const next = caret + prefix.length + token.length + 1
    input.setSelectionRange(next, next)
  }
  if (!state.skillMentions.some((skill) => skill.id === id)) {
    state.skillMentions.push({ id, name: name || id })
  }
  closePromptMenu()
  input.focus()
  autoGrow()
  renderAttachments()
}

function selectPrompt() {
  const prompt = state.prompt
  const item = prompt.items[prompt.index]
  if (!item) return
  if (item.kind === "file") {
    insertMention(item.path)
    return
  }
  if (item.kind === "skill") {
    insertSkillMention(item.id, item.name)
    return
  }
  closePromptMenu()
  if (item.local) {
    runLocalCommand(item.name)
    return
  }
  insertCommand(item.name)
}

async function runServerCommand(name, text) {
  if (!state.currentId) {
    try {
      await createSession()
    } catch (error) {
      toast(error.message, "error")
      return
    }
  }
  try {
    await api(`/api/session/${state.currentId}/command`, {
      method: "POST",
      body: JSON.stringify({ name, text }),
    })
    setBusy(true)
    scheduleReload(200)
  } catch (error) {
    toast(error.message, "error")
  }
}

function collectMentions(text) {
  const files = []
  for (const mention of state.mentions) {
    const tokens = [...new Set([mentionToken(mention.path), `@${mention.path}`])]
    const seen = new Set()
    for (const token of tokens) {
      let from = 0
      while (from < text.length) {
        const start = text.indexOf(token, from)
        if (start === -1) break
        from = start + token.length
        if (seen.has(start)) continue
        const found = mentionAt(text, start, mention.path)
        if (!found) continue
        seen.add(start)
        const suffix = found.range
          ? `#${found.range.start}${found.range.end ? `-${found.range.end}` : ""}`
          : ""
        files.push({
          uri: rangeUri(mention.uri, found.range),
          name: `${mention.name}${suffix}`,
          mention: { start, end: start + found.text.length, text: found.text },
        })
      }
    }
  }
  return files
}

function collectSkillMentions(text) {
  const skills = []
  for (const skill of state.skillMentions) {
    const mention = skillMention(text, skill.id)
    if (!mention) continue
    skills.push({ id: skill.id, mention })
  }
  return skills
}

function submitPrompt(delivery = "steer") {
  const input = $("#input")
  const text = input.value.trim()
  if (!text && state.attachments.length === 0) return
  if (text.startsWith("/")) {
    const match = text.match(/^\/([^\s]+)(?:\s+([\s\S]*))?$/)
    if (!match) {
      toast("Unknown command", "error")
      return
    }
    const name = match[1]
    const args = match[2] || ""
    if (runLocalCommand(name, args)) {
      closePromptMenu()
      const keepInput =
        name === "clear" ||
        (name === "stash" && /^pop\b/i.test(String(args).trim()))
      if (!keepInput) {
        input.value = ""
        autoGrow()
      }
      return
    }
    if (state.commands.some((command) => command.name === name)) {
      input.value = ""
      autoGrow()
      runServerCommand(name, args)
      return
    }
    toast(`Unknown command: /${name}`, "error")
    return
  }
  send(delivery)
}

/* --------------------------------- shortcuts -------------------------------- */

const HOTKEYS = [
  { combo: "Ctrl P", action: "Toggle the keyboard shortcuts", group: "general" },
  { combo: "Alt Shift P", action: "Open the command palette", group: "general" },
  { combo: "Ctrl K", action: "Open the command palette in browsers that allow it", group: "general" },
  { combo: "Ctrl ,", action: "Open the settings", group: "general" },
  { combo: "Alt K", action: "Focus the session search", group: "general" },
  { combo: "Alt B", action: "Show or hide the sidebar", group: "general" },
  { combo: "Alt Shift O", action: "Open the working directory picker", group: "general" },
  { combo: "Alt L", action: "Focus the session list", group: "session" },
  { combo: "Alt N", action: "Create a new session", group: "session" },
  { combo: "Alt R", action: "Rename the current session", group: "session" },
  { combo: "Alt Shift D", action: "Delete the current session", group: "session" },
  { combo: "Alt Shift A", action: "Archive the current session", group: "session" },
  { combo: "Alt Shift F", action: "Fork the current session", group: "session" },
  { combo: "Alt Shift C", action: "Compact the current session", group: "session" },
  { combo: "Alt Shift I", action: "Pin or unpin the current session", group: "session" },
  { combo: "Alt U", action: "Undo the last prompt", group: "session" },
  { combo: "Alt Shift U", action: "Redo a staged undo", group: "session" },
  { combo: "Alt 1…9", action: "Switch to an open tab", group: "session", tabs: true },
  { combo: "Up / Down", action: "Move in the focused session list", group: "session" },
  { combo: "Alt Shift T", action: "Reopen the last closed tab", group: "session" },
  { combo: "Ctrl W", action: "Close the current tab", group: "session" },
  { combo: "Alt W", action: "Close the current tab", group: "session" },
  { combo: "Ctrl B", action: "Send blocking tools to the background", group: "session" },
  { combo: "Ctrl .", action: "Stop the current run", group: "session" },
  { combo: "Alt Up / Alt Down", action: "Focus chat first, then jump between prompts, the chat end, and the prompt", group: "session" },
  { combo: "Alt M", action: "Select the model", group: "model" },
  { combo: "Alt E", action: "Open the effort picker", group: "model" },
  { combo: "Alt Shift E", action: "Open the effort picker (browser menu alternative)", group: "model" },
  { combo: "Alt A", action: "Open the agent picker", group: "model" },
  { combo: "Alt Y", action: "Open the away-mode picker", group: "model" },
  { combo: "Alt Shift Y", action: "Cycle away mode", group: "model" },
  { combo: "Alt G", action: "Open the Copilot permission picker", group: "model" },
  { combo: "Alt Shift G", action: "Cycle Copilot permissions", group: "model" },
  { combo: "Alt D", action: "Show the changed files", group: "session" },
  { combo: "Alt P", action: "Focus the prompt", group: "prompt" },
  { combo: "Alt S", action: "Attach a skill to the prompt", group: "prompt" },
  { combo: "Alt Shift S", action: "Stash the current prompt", group: "prompt" },
  { combo: "Alt Shift L", action: "Show or hide the stash list", group: "prompt" },
  { combo: "Enter", action: "Send the prompt", group: "prompt" },
  { combo: "Ctrl Enter", action: "Queue the prompt while a run is active", group: "prompt" },
  { combo: "Shift Enter", action: "New line", group: "prompt" },
  { combo: "Up / Down", action: "Recall the prompt history, or move in a menu", group: "prompt" },
  { combo: "/", action: "List commands", group: "prompt" },
  { combo: "@", action: "Mention a file or skill", group: "prompt" },
  { combo: "Tab", action: "Complete a menu item", group: "prompt" },
  { combo: "Esc", action: "Close the topmost menu or dialog", group: "general" },
]

function renderKeys() {
  const query = $("#keys-search").value.trim().toLowerCase()
  const list = $("#keys-list")
  const rows = HOTKEYS.filter(
    (item) =>
      (!item.tabs || TABS_LIMIT > 1) &&
      (!query ||
      item.combo.toLowerCase().includes(query) ||
      item.action.toLowerCase().includes(query) ||
      item.group.toLowerCase().includes(query)),
  )
  if (!rows.length) {
    list.innerHTML = `<div class="keys-empty">no shortcuts</div>`
    return
  }
  list.innerHTML = rows
    .map(
      (item) => `<div class="key-row">
        <span class="key-combo"><kbd>${esc(item.combo)}</kbd></span>
        <span class="key-action">${esc(item.action)}</span>
      </div>`,
    )
    .join("")
}

function openKeys() {
  $("#keys-search").value = ""
  renderKeys()
  $("#keys-wrap").hidden = false
  $("#keys-search").focus()
}

function closeKeys() {
  $("#keys-wrap").hidden = true
}

function toggleKeys() {
  if ($("#keys-wrap").hidden) openKeys()
  else closeKeys()
}

let skillIndex = 0

function skillSearchMatches() {
  const query = $("#skills-search").value.trim().toLowerCase()
  return state.skills.filter(
    (skill) =>
      !query ||
      skill.id.toLowerCase().includes(query) ||
      skill.name.toLowerCase().includes(query) ||
      skill.description.toLowerCase().includes(query),
  )
}

function renderSkillPicker() {
  const list = $("#skills-list")
  const skills = skillSearchMatches()
  if (!skills.length) {
    skillIndex = 0
    list.innerHTML = `<div class="keys-empty">no skills</div>`
    return
  }
  skillIndex = Math.min(skillIndex, skills.length - 1)
  list.innerHTML = skills
    .map(
      (skill, index) => `<button class="skill-row${index === skillIndex ? " active" : ""}" data-skill-index="${index}" data-skill-id="${esc(skill.id)}" data-skill-name="${esc(skill.name)}">
        <span class="skill-name">${esc(skill.name)}<span class="skill-id">@${esc(skill.id)}</span></span>
        <span class="skill-desc">${esc(skill.description || "")}</span>
        ${skill.autoinvoke ? "" : `<span class="skill-tag">manual</span>`}
      </button>`,
    )
    .join("")
  list.querySelector(".skill-row.active")?.scrollIntoView({ block: "nearest" })
}

function openSkills() {
  closePromptMenu()
  $("#skills-search").value = ""
  skillIndex = 0
  $("#skills-wrap").hidden = false
  const loading = loadSkills()
  renderSkillPicker()
  $("#skills-search").focus()
  return loading
}

function resetSkillSearch() {
  skillIndex = 0
  renderSkillPicker()
}

function moveSkillSelection(step) {
  const skills = skillSearchMatches()
  if (!skills.length) return
  skillIndex = (skillIndex + step + skills.length) % skills.length
  renderSkillPicker()
}

function selectSkillRow(index) {
  const skill = skillSearchMatches()[index]
  if (!skill) return
  closeSkills()
  insertSkillMention(skill.id, skill.name)
}

function handleSkillSearchKeys(event) {
  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault()
    moveSkillSelection(event.key === "ArrowDown" ? 1 : -1)
    return
  }
  if (event.key === "Enter") {
    event.preventDefault()
    selectSkillRow(skillIndex)
    return
  }
  if (event.key === "Escape") {
    event.preventDefault()
    event.stopPropagation()
    closeSkills()
    $("#input").focus()
  }
}

function closeSkills() {
  $("#skills-wrap").hidden = true
}

function toggleSkills() {
  if ($("#skills-wrap").hidden) openSkills()
  else closeSkills()
}

function focusSessionSearch() {
  if (window.innerWidth <= 820) setSidebar(true)
  const search = $("#session-search")
  search.focus()
  search.select()
}

