/* ------------------------------ session actions ----------------------------- */

let sessionMenuTarget = null
let sessionMenuAnchor = null
let dialogMode = null
let dialogSessionID = null
let dialogWorktree = null
let dialogProjectID = null
let dialogBusy = false
let dialogReturnFocus = null

function openSessionMenu(sessionID, anchor) {
  sessionMenuTarget = sessionID
  sessionMenuAnchor = anchor
  const session = state.sessions.find((item) => item.id === sessionID)
  const pin = $("#session-pin")
  pin.hidden = Boolean(session?.parentID)
  pin.textContent = state.pins.has(sessionID) ? "unpin" : "pin"
  const menu = $("#session-menu")
  const rect = anchor.getBoundingClientRect()
  menu.style.top = `${Math.min(Math.round(rect.bottom + 4), window.innerHeight - 150)}px`
  menu.style.right = `${Math.max(8, Math.round(window.innerWidth - rect.right))}px`
  menu.hidden = false
  menu.querySelector("button")?.focus()
}

function closeSessionMenu() {
  const menu = $("#session-menu")
  const hadFocus = menu.contains(document.activeElement)
  sessionMenuTarget = null
  menu.hidden = true
  if (hadFocus) sessionMenuAnchor?.focus()
  sessionMenuAnchor = null
}

function rememberDialogFocus(returnFocus = null) {
  const active = document.activeElement
  dialogReturnFocus =
    returnFocus || (active instanceof HTMLElement && active !== document.body ? active : null)
}

function restoreDialogFocus(mode) {
  const target = dialogReturnFocus
  dialogReturnFocus = null
  if (target && target.isConnected && target.offsetParent !== null) {
    target.focus()
    return
  }
  if (mode === "worktree" || mode === "worktree-remove") {
    $("#session-dir").focus()
    return
  }
  if (state.currentId) {
    $("#input").focus()
    return
  }
  $("#session-list").focus()
}

function dialogFocusables() {
  return [...$("#session-dialog").querySelectorAll("button, input, select, textarea")].filter(
    (node) => !node.disabled && !node.hidden,
  )
}

function handleDialogKeys(event) {
  if (event.key === "Escape") {
    event.preventDefault()
    event.stopPropagation()
    closeSessionDialog()
    return
  }
  if (event.key !== "Tab") return
  const items = dialogFocusables()
  if (!items.length) return
  const last = items.length - 1
  const index = items.indexOf(document.activeElement)
  if (event.shiftKey) {
    if (index <= 0) {
      event.preventDefault()
      items[last].focus()
    }
    return
  }
  if (index === -1 || index === last) {
    event.preventDefault()
    items[0].focus()
  }
}

function openSessionDialog(mode, sessionID, returnFocus = null) {
  const session = state.sessions.find((item) => item.id === sessionID)
  if (!session) return
  closeSessionMenu()
  rememberDialogFocus(returnFocus)
  dialogMode = mode
  dialogSessionID = sessionID
  dialogWorktree = null
  dialogProjectID = null
  $("#session-dialog").hidden = false
  $("#dialog-confirm").disabled = false
  $("#dialog-title").textContent = mode === "rename" ? "rename session" : "delete session"
  const input = $("#dialog-input")
  const text = $("#dialog-text")
  const confirm = $("#dialog-confirm")
  input.placeholder = ""
  if (mode === "rename") {
    input.hidden = false
    text.hidden = true
    input.value = session.title || ""
    confirm.textContent = "save"
    confirm.classList.remove("danger")
    input.focus()
    input.select()
  } else {
    input.hidden = true
    text.hidden = false
    text.textContent = `Delete "${session.title || "untitled"}"? This cannot be undone.`
    confirm.textContent = "delete"
    confirm.classList.add("danger")
    $("#dialog-cancel").focus()
  }
}

function openWorktreeDialog() {
  const projectID = currentSession()?.projectID
  if (!projectID) {
    toast("No project in this session.", "error")
    return
  }
  closeSessionMenu()
  stopDirEdit()
  rememberDialogFocus()
  dialogMode = "worktree"
  dialogSessionID = null
  dialogWorktree = null
  dialogProjectID = projectID
  $("#session-dialog").hidden = false
  $("#dialog-confirm").disabled = false
  $("#dialog-title").textContent = "new worktree"
  const input = $("#dialog-input")
  input.hidden = false
  input.value = ""
  input.placeholder = "worktree name"
  $("#dialog-text").hidden = true
  const confirm = $("#dialog-confirm")
  confirm.textContent = "create"
  confirm.classList.remove("danger")
  input.focus()
}

function openRemoveWorktreeDialog(directory) {
  const projectID = currentSession()?.projectID
  if (!projectID) return
  if (currentSession()?.location?.directory === directory) {
    toast("Move the session out of this worktree first.", "error")
    return
  }
  closeSessionMenu()
  stopDirEdit()
  rememberDialogFocus()
  dialogMode = "worktree-remove"
  dialogSessionID = null
  dialogWorktree = directory
  dialogProjectID = projectID
  $("#session-dialog").hidden = false
  $("#dialog-confirm").disabled = false
  $("#dialog-title").textContent = "remove worktree"
  $("#dialog-input").hidden = true
  const text = $("#dialog-text")
  text.hidden = false
  text.textContent = `Remove ${directory}? Uncommitted work can be lost.`
  const confirm = $("#dialog-confirm")
  confirm.textContent = "remove"
  confirm.classList.add("danger")
  $("#dialog-cancel").focus()
}

function closeSessionDialog() {
  const mode = dialogMode
  dialogMode = null
  dialogSessionID = null
  dialogWorktree = null
  dialogProjectID = null
  $("#session-dialog").hidden = true
  restoreDialogFocus(mode)
}

async function applySessionDialog() {
  const mode = dialogMode
  if (!mode) return
  if (mode === "worktree") {
    if (dialogBusy) return
    const name = $("#dialog-input").value.trim()
    if (!name) {
      $("#dialog-input").focus()
      return
    }
    dialogBusy = true
    $("#dialog-confirm").disabled = true
    try {
      const body = await api("/api/worktree", {
        method: "POST",
        body: JSON.stringify({ projectID: dialogProjectID, name }),
      })
      const info = body.data || body
      const directory = info.directory
      if (!directory) throw new Error("worktree was not created")
      closeSessionDialog()
      rememberDir(directory)
      await loadProjects()
      await loadWorktrees()
      await createSession(directory)
      toast(`Worktree: ${directory}`)
    } catch (error) {
      toast(error.message, "error")
    } finally {
      dialogBusy = false
      $("#dialog-confirm").disabled = false
    }
    return
  }
  if (mode === "worktree-remove") {
    const directory = dialogWorktree
    const projectID = dialogProjectID
    closeSessionDialog()
    try {
      await api("/api/worktree", {
        method: "DELETE",
        body: JSON.stringify({ projectID, directory, force: true }),
      })
      toast("Worktree removed")
      await loadWorktrees()
      await loadSessions(false)
    } catch (error) {
      toast(error.message, "error")
    }
    return
  }
  if (!dialogSessionID) return
  const sessionID = dialogSessionID
  if (mode === "rename") {
    const title = $("#dialog-input").value.trim()
    if (!title) {
      $("#dialog-input").focus()
      return
    }
    try {
      await api(`/api/session/${sessionID}`, { method: "PATCH", body: JSON.stringify({ title }) })
      const session = state.sessions.find((item) => item.id === sessionID)
      if (session) session.title = title
      const result = state.searchResults?.find((item) => item.id === sessionID)
      if (result) result.title = title
      dialogReturnFocus = null // The session list re-renders below and replaces the opener.
      closeSessionDialog()
      renderSessions()
      updateHeader()
      renderTabs()
      toast("Session renamed")
    } catch (error) {
      toast(error.message, "error")
    }
    return
  }
  try {
    await api(`/api/session/${sessionID}`, { method: "DELETE" })
    state.sessions = state.sessions.filter((item) => item.id !== sessionID)
    state.searchResults = state.searchResults?.filter((item) => item.id !== sessionID) ?? null
    state.tabs = state.tabs.filter((id) => id !== sessionID)
    state.closedTabs = state.closedTabs.filter((id) => id !== sessionID)
    state.pins.delete(sessionID)
    state.unread.delete(sessionID)
    persistTabs()
    persistPins()
    updateDocumentTitle()
    dialogReturnFocus = null // The session list re-renders below and removes the opener.
    closeSessionDialog()
    if (state.currentId === sessionID) {
      const nextTab = state.tabs[0] || null
      clearCurrent()
      if (nextTab && state.sessions.some((item) => item.id === nextTab)) await selectSession(nextTab)
      else if (state.sessions.length) await loadSessions(true)
    } else {
      renderSessions()
    }
    toast("Session deleted")
  } catch (error) {
    toast(error.message, "error")
  }
}

