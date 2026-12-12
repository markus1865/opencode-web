function renderDirMenu() {
  const menu = $("#dir-menu")
  const list = $("#dir-list")
  const current = state.sessions.find((item) => item.id === state.currentId)?.location?.directory
  const dirs = state.recentDirs.filter((directory) => directory !== current)
  $("#dir-label").hidden = !dirs.length
  list.innerHTML = dirs
    .map((directory) => {
      const name = baseName(directory) || directory
      return `<button class="dir-item" data-dir="${esc(directory)}" title="${esc(directory)}">
        <span class="dir-item-name">${esc(name)}</span>
        <span class="dir-item-path">${esc(directory)}</span>
      </button>`
    })
    .join("")
  renderWorktrees()
  menu.hidden = false
}

let dirEditing = false
let dirBusy = false
let dirPicking = false

const DIR_MENU_ITEM = "[data-dir], [data-worktree], #dir-pick, #worktree-new, #worktree-refresh"

function dirMenuItems() {
  return menuButtons($("#dir-menu"), DIR_MENU_ITEM)
}

function focusDirMenuItem(step) {
  const items = dirMenuItems()
  if (!items.length) return
  const index = items.indexOf(document.activeElement)
  if (index === -1) {
    items[step > 0 ? 0 : items.length - 1].focus()
    return
  }
  items[(index + step + items.length) % items.length].focus()
}

function handleDirMenuKeys(event) {
  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault()
    focusDirMenuItem(event.key === "ArrowDown" ? 1 : -1)
    return
  }
  if (event.key === "Enter") {
    const item = event.target.closest(DIR_MENU_ITEM)
    if (!item) return
    event.preventDefault()
    item.click()
    return
  }
  if (event.key === "Escape") {
    event.preventDefault()
    event.stopPropagation()
    $("#dir-input").focus()
  }
}

function handleDirInputKeys(event) {
  if (event.key === "Enter") {
    event.preventDefault()
    applyDirEdit()
    return
  }
  if (event.key === "Escape") {
    event.preventDefault()
    event.stopPropagation()
    stopDirEdit()
    $("#session-dir").focus()
    return
  }
  if (event.key === "ArrowDown") {
    event.preventDefault()
    focusDirMenuItem(1)
    return
  }
  if (event.key === "ArrowUp") {
    event.preventDefault()
    focusDirMenuItem(-1)
  }
}

function startDirEdit() {
  if (!state.currentId || dirBusy) return
  if (dirEditing) {
    $("#dir-input").focus()
    return
  }
  const session = state.sessions.find((item) => item.id === state.currentId)
  const input = $("#dir-input")
  input.value = session?.location?.directory || ""
  input.hidden = false
  $("#session-dir").hidden = true
  dirEditing = true
  input.focus()
  input.select()
  renderDirMenu()
  loadWorktrees()
}

function stopDirEdit() {
  if (!dirEditing) return
  dirEditing = false
  $("#dir-input").hidden = true
  $("#session-dir").hidden = false
  $("#dir-menu").hidden = true
}

function handleDirInputBlur(event) {
  if (dirBusy || dirPicking) return
  const next = event.relatedTarget
  if (next?.closest?.("#dir-menu") || next?.closest?.(".dir-wrap")) return
  stopDirEdit()
}

async function moveSessionDirectory(directory) {
  const input = $("#dir-input")
  dirBusy = true
  input.disabled = true
  try {
    const moved = await api(`/api/session/${state.currentId}/move`, {
      method: "POST",
      body: JSON.stringify({ directory }),
    })
    stopDirEdit()
    rememberDir(directory)
    await loadSessions(false)
    // A Copilot session cannot change directory, so the server answers with a new session.
    const movedId = moved?.data?.id
    if (movedId && movedId !== state.currentId) await selectSession(movedId)
    await Promise.all([loadCommands(directory), loadSkills(directory), loadAgents(directory), loadVcs()])
    loadMcp()
    loadWorktrees()
    updateHeader()
    scheduleReload(120)
    toast(`Working directory: ${directory}`)
    focusPrompt()
  } catch (error) {
    toast(error.message, "error")
    if (dirEditing) input.focus()
  } finally {
    dirBusy = false
    input.disabled = false
  }
}

async function applyDirEdit() {
  if (!dirEditing || dirBusy) return
  const input = $("#dir-input")
  const directory = input.value.trim()
  const session = state.sessions.find((item) => item.id === state.currentId)
  if (!state.currentId || !directory) return stopDirEdit()
  if (directory === session?.location?.directory) return stopDirEdit()
  if (!directory.startsWith("/")) {
    toast("Use an absolute path", "error")
    input.focus()
    return
  }
  await moveSessionDirectory(directory)
}

async function pickDirectory() {
  if (!state.currentId || dirBusy || dirPicking) return
  const button = $("#dir-pick")
  dirPicking = true
  button.disabled = true
  button.textContent = "opening…"
  try {
    const body = await api("/picker/directory", { method: "POST" })
    const directory = body?.data?.directory
    if (typeof directory !== "string" || !directory) return
    $("#dir-input").value = directory
    const session = state.sessions.find((item) => item.id === state.currentId)
    if (directory === session?.location?.directory) {
      stopDirEdit()
      return
    }
    await moveSessionDirectory(directory)
  } catch (error) {
    toast(error.message, "error")
  } finally {
    dirPicking = false
    button.disabled = false
    button.textContent = "browse…"
    if (dirEditing) $("#dir-input").focus()
  }
}

