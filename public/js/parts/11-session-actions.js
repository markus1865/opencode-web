/* ------------------------------ session actions ----------------------------- */

let sessionMenuTarget = null
let sessionMenuAnchor = null
let dialogMode = null
let dialogSessionID = null
let dialogWorktree = null
let dialogProjectID = null
let dialogSessionIDs = []
let dialogBusy = false
let dialogReturnFocus = null
const sessionArchivePending = new Set()

function openSessionMenu(sessionID, anchor) {
  sessionMenuTarget = sessionID
  sessionMenuAnchor = anchor
  const session = findLoadedSession(sessionID)
  const archived = isArchivedSession(sessionID)
  const archive = $("#session-archive")
  archive.dataset.action = archived ? "unarchive" : "archive"
  archive.textContent = archived ? "restore" : "archive"
  const pin = $("#session-pin")
  pin.hidden = Boolean(session?.parentID) || archived
  pin.textContent = state.pins.has(sessionID) ? "unpin" : "pin"
  const copilotSession = String(sessionID).startsWith("cop_")
  $("#session-fork").hidden = copilotSession
  $("#session-compact").hidden = copilotSession
  const menu = $("#session-menu")
  const rect = anchor.getBoundingClientRect()
  menu.hidden = false
  const maxTop = Math.max(8, window.innerHeight - menu.getBoundingClientRect().height - 8)
  menu.style.top = `${Math.min(Math.round(rect.bottom + 4), maxTop)}px`
  menu.style.right = `${Math.max(8, Math.round(window.innerWidth - rect.right))}px`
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

async function copySessionID(sessionID) {
  try {
    await navigator.clipboard.writeText(sessionID)
    toast("copied")
  } catch (error) {
    toast(error.message, "error")
  }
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

function dialogActionButtons() {
  return dialogFocusables().filter((node) => node.tagName === "BUTTON")
}

function moveDialogSelection(step) {
  const buttons = dialogActionButtons()
  const index = buttons.indexOf(document.activeElement)
  if (buttons.length < 2 || index === -1) return false
  const next = (index + step + buttons.length) % buttons.length
  buttons[next].focus()
  return true
}

function handleDialogKeys(event) {
  if (event.key === "Escape") {
    event.preventDefault()
    event.stopPropagation()
    closeSessionDialog()
    return
  }
  const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -1, ArrowDown: 1 }[event.key]
  if (step && moveDialogSelection(step)) {
    event.preventDefault()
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
  const session =
    state.sessions.find((item) => item.id === sessionID) ||
    (state.archivedSessions || []).find((item) => item.id === sessionID)
  if (!session) return
  closeSessionMenu()
  rememberDialogFocus(returnFocus)
  dialogMode = mode
  dialogSessionID = sessionID
  dialogSessionIDs = []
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
    const subagents = descendantSessionIDs(sessionID).length
    const title = session.title || "untitled"
    input.hidden = true
    text.hidden = false
    text.textContent = subagents
      ? `Delete "${title}" and its ${subagents} subagent${subagents === 1 ? "" : "s"}? This cannot be undone.`
      : `Delete "${title}"? This cannot be undone.`
    confirm.textContent = "delete"
    confirm.classList.add("danger")
    $("#dialog-cancel").focus()
  }
}

function openArchiveOlderDialog(returnFocus = null) {
  const sessionIDs = olderSessionIDs()
  if (!sessionIDs.length) return
  rememberDialogFocus(returnFocus)
  dialogMode = "archive-older"
  dialogSessionID = null
  dialogSessionIDs = sessionIDs
  dialogWorktree = null
  dialogProjectID = null
  $("#session-dialog").hidden = false
  $("#dialog-confirm").disabled = false
  $("#dialog-title").textContent = "archive older sessions"
  $("#dialog-input").hidden = true
  const text = $("#dialog-text")
  text.hidden = false
  text.textContent = `Archive ${sessionIDs.length} loaded older sessions, including their loaded subagent sessions? You can restore them from Archived.`
  const confirm = $("#dialog-confirm")
  confirm.textContent = "archive loaded"
  confirm.classList.remove("danger")
  $("#dialog-cancel").focus()
}

function openDeleteSelectedDialog(returnFocus = null) {
  const sessionIDs = [...state.selectedSessions]
  if (!sessionIDs.length) return
  rememberDialogFocus(returnFocus)
  dialogMode = "delete-selected"
  dialogSessionID = null
  dialogSessionIDs = sessionIDs
  dialogWorktree = null
  dialogProjectID = null
  $("#session-dialog").hidden = false
  $("#dialog-confirm").disabled = false
  $("#dialog-title").textContent = "delete sessions"
  $("#dialog-input").hidden = true
  const subagents = familySessionIDs(sessionIDs).length - sessionIDs.length
  const sessionsLabel = `${sessionIDs.length} selected session${sessionIDs.length === 1 ? "" : "s"}`
  const subagentsLabel = `${subagents} subagent${subagents === 1 ? "" : "s"}`
  const text = $("#dialog-text")
  text.hidden = false
  text.textContent = subagents
    ? `Delete ${sessionsLabel} and ${subagentsLabel}? This cannot be undone.`
    : `Delete ${sessionsLabel}? This cannot be undone.`
  const confirm = $("#dialog-confirm")
  confirm.textContent = "delete"
  confirm.classList.add("danger")
  $("#dialog-cancel").focus()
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
  dialogSessionIDs = []
  dialogWorktree = null
  dialogProjectID = null
  $("#session-dialog").hidden = true
  restoreDialogFocus(mode)
}

function descendantSessionIDs(sessionID) {
  const sessions = [...state.sessions, ...(state.archivedSessions || [])]
  const ids = []
  const pending = [sessionID]
  const seen = new Set([sessionID])
  while (pending.length) {
    const parentID = pending.shift()
    for (const session of sessions) {
      if (session.parentID !== parentID || seen.has(session.id)) continue
      seen.add(session.id)
      ids.push(session.id)
      pending.push(session.id)
    }
  }
  return ids
}

function familySessionIDs(sessionIDs) {
  const family = new Set()
  for (const sessionID of sessionIDs) {
    family.add(sessionID)
    for (const childID of descendantSessionIDs(sessionID)) family.add(childID)
  }
  return [...family]
}

function hasSelectedAncestor(sessionID, selected) {
  const seen = new Set()
  let parentID = findLoadedSession(sessionID)?.parentID
  while (parentID) {
    if (selected.has(parentID)) return true
    if (seen.has(parentID)) return false
    seen.add(parentID)
    parentID = findLoadedSession(parentID)?.parentID
  }
  return false
}

function findLoadedSession(sessionID) {
  return (
    state.sessions.find((item) => item.id === sessionID) ||
    (state.archivedSessions || []).find((item) => item.id === sessionID) ||
    (state.searchResults || []).find((item) => item.id === sessionID) ||
    null
  )
}

function isArchivedSession(sessionID) {
  if ((state.archivedSessions || []).some((session) => session.id === sessionID)) return true
  return findLoadedSession(sessionID)?.time?.archived != null
}

function archivedTabIDs(family) {
  return family.filter(
    (id) => state.tabs.includes(id) && state.archivedSessions.some((session) => session.id === id),
  )
}

function nextActiveTabID() {
  const parents = state.sessions.filter((session) => !session.parentID)
  return (
    state.tabs.find((id) => parents.some((session) => session.id === id)) ||
    parents.sort(sortByPrompted)[0]?.id ||
    null
  )
}

async function closeArchivedTabs(family, currentID) {
  closeTabs(archivedTabIDs(family))
  if (!currentID || state.currentId !== currentID || !family.includes(currentID)) return
  if (state.sessions.some((session) => session.id === currentID)) return
  const nextID = nextActiveTabID()
  if (!nextID) return clearCurrent()
  if (!state.collapsedSessions.has(nextID)) {
    state.collapsedSessions.add(nextID)
    persistCollapsedSessions()
  }
  await selectSession(nextID)
}

function removeDeletedSessions(sessionIDs) {
  const deleted = new Set(sessionIDs)
  state.sessions = state.sessions.filter((item) => !deleted.has(item.id))
  state.archivedSessions = (state.archivedSessions || []).filter((item) => !deleted.has(item.id))
  state.searchResults = state.searchResults?.filter((item) => !deleted.has(item.id)) ?? null
  state.tabs = state.tabs.filter((id) => !deleted.has(id))
  state.closedTabs = state.closedTabs.filter((id) => !deleted.has(id))
  for (const id of deleted) {
    state.pins.delete(id)
    state.unread.delete(id)
  }
  persistTabs()
  persistPins([], [...deleted])
  updateDocumentTitle()
}

async function deleteSessionWithSubagents(sessionID) {
  const descendants = descendantSessionIDs(sessionID)
  let deleted = 0
  let failed = false
  for (const id of [...descendants].reverse()) {
    try {
      await api(`/api/session/${id}`, { method: "DELETE" })
      deleted += 1
    } catch {
      failed = true
      break
    }
  }
  if (failed) {
    await loadSessions(false)
    throw new Error(`Deleted ${deleted} of ${descendants.length} subagents; the session was kept.`)
  }
  try {
    await api(`/api/session/${sessionID}`, { method: "DELETE" })
  } catch (error) {
    await loadSessions(false)
    throw error
  }
  return [sessionID, ...descendants]
}

async function deleteSessionsWithSubagents(sessionIDs) {
  const selected = new Set(sessionIDs)
  const deleted = []
  for (const sessionID of sessionIDs) {
    if (hasSelectedAncestor(sessionID, selected)) continue
    deleted.push(...(await deleteSessionWithSubagents(sessionID)))
  }
  return deleted
}

function archiveCurrentSession() {
  const sessionID = state.currentId
  if (!sessionID) return
  setSessionArchived(sessionID, true)
}

async function setSessionArchived(sessionID, archived) {
  const family = [sessionID, ...descendantSessionIDs(sessionID)]
  if (family.some((id) => sessionArchivePending.has(id))) return
  const targets = family.filter((id) => {
    if (!findLoadedSession(id)) return false
    return archived ? !isArchivedSession(id) : isArchivedSession(id)
  })
  if (!targets.length) {
    toast(archived ? "Session is already archived" : "Session is already active")
    return
  }
  for (const id of family) sessionArchivePending.add(id)
  try {
    const results = await Promise.allSettled(
      targets.map((id) =>
        api(`/api/session/${id}`, {
          method: "PATCH",
          body: JSON.stringify({ archived }),
        }),
      ),
    )
    const failed = results.filter((result) => result.status === "rejected").length
    const currentID = state.currentId
    await loadSessions(false, { preserveCurrent: true })
    if (state.query) {
      state.searchResults = null
      await searchSessions(state.query)
    }
    if (archived) await closeArchivedTabs(family, currentID)
    const verb = archived ? "Archived" : "Restored"
    if (failed) {
      toast(`${verb} ${targets.length - failed} of ${targets.length} sessions; ${failed} failed.`, "error")
      return
    }
    if (targets.length === 1) {
      toast(archived ? "Session archived" : "Session restored")
      return
    }
    const subagents = targets.length - 1
    const label = subagents === 1 ? "1 subagent" : `${subagents} subagents`
    toast(archived ? `Session and ${label} archived` : `Session and ${label} restored`)
  } catch (error) {
    toast(error.message, "error")
  } finally {
    for (const id of family) sessionArchivePending.delete(id)
  }
}

async function archiveSelectedSessions() {
  if (!state.selectedSessions.size) return
  const family = familySessionIDs([...state.selectedSessions])
  if (family.some((id) => sessionArchivePending.has(id))) return
  const targets = family.filter((id) => findLoadedSession(id) && !isArchivedSession(id))
  if (!targets.length) {
    toast("Selected sessions are already archived")
    return
  }
  for (const id of family) sessionArchivePending.add(id)
  try {
    const results = await Promise.allSettled(
      targets.map((id) =>
        api(`/api/session/${id}`, {
          method: "PATCH",
          body: JSON.stringify({ archived: true }),
        }),
      ),
    )
    const failed = results.filter((result) => result.status === "rejected").length
    const currentID = state.currentId
    await loadSessions(false, { preserveCurrent: true })
    if (state.query) {
      state.searchResults = null
      await searchSessions(state.query)
    }
    await closeArchivedTabs(family, currentID)
    resetSessionSelection()
    renderSessions()
    if (failed) {
      toast(`Archived ${targets.length - failed} of ${targets.length} sessions; ${failed} failed.`, "error")
      return
    }
    if (targets.length === 1) toast("Session archived")
    else toast(`Archived ${targets.length} sessions`)
  } catch (error) {
    toast(error.message, "error")
  } finally {
    for (const id of family) sessionArchivePending.delete(id)
  }
}

async function applySessionDialog() {
  const mode = dialogMode
  if (!mode) return
  if (mode === "archive-older") {
    if (dialogBusy) return
    const sessionIDs = [...dialogSessionIDs]
    const currentID = state.currentId
    dialogBusy = true
    $("#dialog-confirm").disabled = true
    try {
      const results = await Promise.allSettled(
        sessionIDs.map((sessionID) =>
          api(`/api/session/${sessionID}`, {
            method: "PATCH",
            body: JSON.stringify({ archived: true }),
          }),
        ),
      )
      await loadSessions(false, { preserveCurrent: true })
      const family = sessionIDs.flatMap((id) => [id, ...descendantSessionIDs(id)])
      await closeArchivedTabs(family, currentID)
      dialogReturnFocus = null
      closeSessionDialog()
      const failed = results.filter((result) => result.status === "rejected").length
      if (failed) toast(`Archived ${sessionIDs.length - failed} of ${sessionIDs.length}; ${failed} failed.`, "error")
      else toast(`Archived ${sessionIDs.length} older sessions`)
    } catch (error) {
      toast(error.message, "error")
    } finally {
      dialogBusy = false
      $("#dialog-confirm").disabled = false
    }
    return
  }
  if (mode === "delete-selected") {
    if (dialogBusy) return
    const sessionIDs = [...dialogSessionIDs]
    dialogBusy = true
    $("#dialog-confirm").disabled = true
    try {
      const deletedIDs = await deleteSessionsWithSubagents(sessionIDs)
      const wasCurrent = deletedIDs.includes(state.currentId)
      removeDeletedSessions(deletedIDs)
      resetSessionSelection()
      dialogReturnFocus = null
      closeSessionDialog()
      if (wasCurrent) {
        const nextTab = state.tabs[0] || null
        clearCurrent()
        if (nextTab && state.sessions.some((item) => item.id === nextTab)) await selectSession(nextTab)
        else if (state.sessions.length) await loadSessions(true)
      } else {
        renderSessions()
      }
      const subagents = deletedIDs.length - sessionIDs.length
      if (sessionIDs.length === 1) {
        if (!subagents) toast("Session deleted")
        else toast(`Session and ${subagents === 1 ? "1 subagent" : `${subagents} subagents`} deleted`)
      } else if (subagents) {
        toast(
          `Deleted ${sessionIDs.length} sessions and ${subagents} subagent${subagents === 1 ? "" : "s"}`,
        )
      } else {
        toast(`Deleted ${sessionIDs.length} sessions`)
      }
    } catch (error) {
      resetSessionSelection()
      dialogReturnFocus = null
      closeSessionDialog()
      renderSessions()
      toast(error.message, "error")
    } finally {
      dialogBusy = false
      $("#dialog-confirm").disabled = false
    }
    return
  }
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
      const session =
        state.sessions.find((item) => item.id === sessionID) ||
        (state.archivedSessions || []).find((item) => item.id === sessionID)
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
    const deletedIDs = await deleteSessionWithSubagents(sessionID)
    const wasCurrent = deletedIDs.includes(state.currentId)
    removeDeletedSessions(deletedIDs)
    dialogReturnFocus = null // The session list re-renders below and removes the opener.
    closeSessionDialog()
    if (wasCurrent) {
      const nextTab = state.tabs[0] || null
      clearCurrent()
      if (nextTab && state.sessions.some((item) => item.id === nextTab)) await selectSession(nextTab)
      else if (state.sessions.length) await loadSessions(true)
    } else {
      renderSessions()
    }
    const subagents = deletedIDs.length - 1
    if (!subagents) toast("Session deleted")
    else toast(`Session and ${subagents === 1 ? "1 subagent" : `${subagents} subagents`} deleted`)
  } catch (error) {
    toast(error.message, "error")
  }
}
