function setSidebar(open) {
  $("#sidebar").classList.toggle("open", open)
  $("#scrim").hidden = !open
}

function focusSessionRow(row) {
  if (!row) return
  row.focus()
  row.scrollIntoView({ block: "nearest" })
}

function focusSessionList() {
  if (window.innerWidth <= 820) setSidebar(true)
  const list = $("#session-list")
  const target = list.querySelector("[data-session].current") || list.querySelector("[data-session]")
  if (target) focusSessionRow(target)
  else list.focus()
}

function focusPrompt() {
  if (window.innerWidth <= 820) setSidebar(false)
  const input = $("#input")
  input.focus()
  input.setSelectionRange(input.value.length, input.value.length)
  input.scrollIntoView({ block: "nearest" })
}

function focusChat() {
  $("#timeline")?.focus?.({ preventScroll: true })
}

function sessionListRows() {
  return [...$("#session-list").querySelectorAll("[data-session]")]
}

function sessionRowIndex(rows, target) {
  const row = target.closest?.("[data-session]")
  if (row) return rows.indexOf(row)
  const wrap = target.closest?.(".session-wrap")
  if (!wrap) return -1
  return rows.findIndex((item) => wrap.contains?.(item))
}

function handleSessionListKeydown(event) {
  const list = $("#session-list")
  const rows = sessionListRows()
  if (!rows.length) return
  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault()
    const step = event.key === "ArrowDown" ? 1 : -1
    const index = sessionRowIndex(rows, event.target)
    if (step < 0 && index === 0 && state.query) {
      $("#session-search").focus()
      return
    }
    const edge = step > 0 ? rows[0] : rows[rows.length - 1]
    focusSessionRow(index === -1 ? edge : rows[index + step] || rows[index])
    return
  }
  if (event.key === "Home" || event.key === "End") {
    event.preventDefault()
    focusSessionRow(event.key === "Home" ? rows[0] : rows[rows.length - 1])
    return
  }
  if (event.key === "Enter" && event.target === list) {
    event.preventDefault()
    focusSessionRow(list.querySelector("[data-session].current") || rows[0])
  }
}

function handleSessionSearchKeydown(event) {
  if (event.key === "Escape") {
    event.preventDefault()
    event.stopPropagation()
    clearSearch()
    return
  }
  if (event.key === "Enter") {
    const first = sessionListRows()[0]
    if (!first) return
    event.preventDefault()
    first.click()
    return
  }
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return
  const rows = sessionListRows()
  if (!rows.length) return
  event.preventDefault()
  focusSessionRow(event.key === "ArrowDown" ? rows[0] : rows[rows.length - 1])
}

function closeTopOverlay() {
  const steps = [
    () => {
      if ($("#session-dialog").hidden) return false
      closeSessionDialog()
      return true
    },
    () => {
      if ($("#connect-wrap").hidden) return false
      closeConnect()
      return true
    },
    () => {
      if ($("#lightbox").hidden) return false
      $("#lightbox").hidden = true
      return true
    },
    () => {
      if ($("#palette-wrap").hidden) return false
      closePalette()
      focusPrompt()
      return true
    },
    () => {
      if ($("#keys-wrap").hidden) return false
      closeKeys()
      return true
    },
    () => {
      if ($("#skills-wrap").hidden) return false
      closeSkills()
      focusPrompt()
      return true
    },
    () => {
      if ($("#stash-wrap").hidden) return false
      closeStash()
      focusPrompt()
      return true
    },
    () => {
      if ($("#btw-wrap").hidden) return false
      closeBtw()
      return true
    },
    () => {
      if ($("#diff-wrap").hidden) return false
      closeDiff()
      return true
    },
    () => {
      if ($("#settings-wrap").hidden) return false
      closeSettings()
      return true
    },
    () => {
      if ($("#mcp-menu").hidden) return false
      $("#mcp-menu").hidden = true
      return true
    },
    () => {
      if ($("#session-menu").hidden) return false
      closeSessionMenu()
      return true
    },
    () => {
      if ($("#model-menu").hidden) return false
      closeModelMenu()
      focusPrompt()
      return true
    },
    () => {
      if ($("#effort-menu").hidden) return false
      closeEffortMenu()
      focusPrompt()
      return true
    },
    () => {
      if ($("#allow-menu").hidden) return false
      closeCopilotPermissionMenu()
      focusPrompt()
      return true
    },
    () => {
      if ($("#away-mode-menu").hidden) return false
      closeAwayModeMenu()
      focusPrompt()
      return true
    },
    () => {
      if ($("#agent-menu").hidden) return false
      closeAgentMenu()
      focusPrompt()
      return true
    },
    () => {
      const menu = $("#backend-menu")
      if (!menu || menu.hidden) return false
      closeBackendMenu()
      focusPrompt()
      return true
    },
    () => {
      if (!dirEditing) return false
      stopDirEdit()
      focusPrompt()
      return true
    },
    () => {
      if ($("#prompt-menu").hidden) return false
      closePromptMenu()
      return true
    },
    () => {
      if (window.innerWidth > 820 || !$("#sidebar").classList.contains("open")) return false
      setSidebar(false)
      return true
    },
  ]
  return steps.some((step) => step())
}

function wire() {
  $("#session-list").addEventListener("click", (event) => {
    if (state.editRunning) return
    const modifierRow = event.target.closest("[data-session]")
    if (modifierRow && (event.ctrlKey || event.metaKey || event.shiftKey)) {
      event.preventDefault()
      event.stopPropagation()
      closeSessionMenu()
      let mode = "toggle"
      if (event.shiftKey) mode = event.ctrlKey || event.metaKey ? "range-add" : "range"
      const sessionID = modifierRow.dataset.session
      updateSessionSelection(
        sessionID,
        mode,
        sessionListRows().map((item) => item.dataset.session),
      )
      focusSessionRow(sessionListRows().find((item) => item.dataset.session === sessionID))
      return
    }
    const loadSessionsButton = event.target.closest("[data-load-sessions]")
    if (loadSessionsButton) {
      event.stopPropagation()
      loadMoreSessions(loadSessionsButton.dataset.loadSessions)
      return
    }
    if (event.target.closest("[data-older]")) {
      event.stopPropagation()
      toggleOlderSessions()
      return
    }
    if (event.target.closest("[data-archived]")) {
      event.stopPropagation()
      toggleArchivedSessions()
      return
    }
    const archiveOlder = event.target.closest("[data-archive-older]")
    if (archiveOlder) {
      event.stopPropagation()
      openArchiveOlderDialog(archiveOlder)
      return
    }
    const archive = event.target.closest("[data-archive]")
    if (archive) {
      event.stopPropagation()
      closeSessionMenu()
      setSessionArchived(archive.dataset.archive, true)
      return
    }
    const restore = event.target.closest("[data-restore]")
    if (restore) {
      event.stopPropagation()
      closeSessionMenu()
      setSessionArchived(restore.dataset.restore, false)
      return
    }
    const fold = event.target.closest("[data-fold]")
    if (fold) {
      event.stopPropagation()
      toggleSessionGroup(fold.dataset.fold)
      return
    }
    const pinButton = event.target.closest("[data-pin]")
    if (pinButton) {
      event.stopPropagation()
      closeSessionMenu()
      togglePin(pinButton.dataset.pin)
      focusSessionRow(
        sessionListRows().find((item) => item.dataset.session === pinButton.dataset.pin),
      )
      return
    }
    const more = event.target.closest("[data-more]")
    if (more) {
      event.stopPropagation()
      if (sessionMenuTarget === more.dataset.more && !$("#session-menu").hidden) closeSessionMenu()
      else openSessionMenu(more.dataset.more, more)
      return
    }
    const row = event.target.closest("[data-session]")
    if (!row) {
      $("#session-list").focus()
      return
    }
    closeSessionMenu()
    const sessionID = row.dataset.session
    resetSessionSelection()
    state.selectionAnchor = sessionID
    selectSession(sessionID)
    setSidebar(false)
    focusPrompt()
  })
  $("#session-list").addEventListener("keydown", handleSessionListKeydown)

  $("#new-session").addEventListener("click", () => createSession().catch((error) => toast(error.message, "error")))
  $("#selection-archive").addEventListener("click", () => archiveSelectedSessions())
  $("#selection-delete").addEventListener("click", (event) => openDeleteSelectedDialog(event.currentTarget))
  $("#selection-clear").addEventListener("click", () => {
    clearSessionSelection()
    $("#session-list").focus()
  })
  $("#toggle-sidebar").addEventListener("click", toggleSidebar)
  $("#scrim").addEventListener("click", () => setSidebar(false))

  $("#tabs").addEventListener("click", (event) => {
    const close = event.target.closest("[data-tab-close]")
    if (close) {
      event.stopPropagation()
      closeTab(close.dataset.tabClose)
      return
    }
    const tab = event.target.closest("[data-tab]")
    if (tab) {
      selectSession(tab.dataset.tab)
      focusPrompt()
    }
  })
  $("#tabs").addEventListener("auxclick", (event) => {
    if (event.button !== 1) return
    const tab = event.target.closest("[data-tab]")
    if (!tab) return
    event.preventDefault()
    closeTab(tab.dataset.tab)
  })

  $("#queue").addEventListener("click", (event) => {
    const edit = event.target.closest("[data-queue-edit]")
    if (edit) {
      cancelQueueItem(edit.dataset.queueEdit, true)
      return
    }
    const delivery = event.target.closest("[data-queue-delivery]")
    if (delivery) {
      changeQueueDelivery(delivery.dataset.queueDelivery)
      return
    }
    const cancel = event.target.closest("[data-queue-cancel]")
    if (cancel) cancelQueueItem(cancel.dataset.queueCancel)
  })
  $("#queue-send").addEventListener("click", () => submitPrompt("queue"))
  $("#undo-btn").addEventListener("click", stageUndo)
  $("#undo-redo").addEventListener("click", redoRevert)

  const search = $("#session-search")
  search.addEventListener("input", (event) => setQuery(event.target.value.trim()))
  search.addEventListener("keydown", handleSessionSearchKeydown)
  $("#search-clear").addEventListener("click", clearSearch)

  $("#session-dir").addEventListener("click", startDirEdit)
  $("#dir-input").addEventListener("keydown", handleDirInputKeys)
  $("#dir-input").addEventListener("blur", handleDirInputBlur)

  $("#dir-menu").addEventListener("keydown", handleDirMenuKeys)
  $("#dir-menu").addEventListener("mousedown", (event) => event.preventDefault())
  $("#dir-pick").addEventListener("click", pickDirectory)
  $("#dir-list").addEventListener("click", (event) => {
    const item = event.target.closest("[data-dir]")
    if (!item) return
    $("#dir-input").value = item.dataset.dir
    applyDirEdit()
  })
  $("#worktree-list").addEventListener("click", (event) => {
    const remove = event.target.closest("[data-worktree-remove]")
    if (remove) {
      event.stopPropagation()
      openRemoveWorktreeDialog(remove.dataset.worktreeRemove)
      return
    }
    const item = event.target.closest("[data-worktree]")
    if (!item) return
    $("#dir-input").value = item.dataset.worktree
    applyDirEdit()
  })
  $("#worktree-new").addEventListener("click", openWorktreeDialog)
  $("#worktree-refresh").addEventListener("click", (event) => {
    event.stopPropagation()
    refreshWorktrees()
  })
  document.addEventListener("click", (event) => {
    if (!event.target.closest(".dir-wrap")) stopDirEdit()
  })

  $("#model-pill").addEventListener("click", (event) => {
    event.stopPropagation()
    toggleModelMenu()
  })
  $("#model-search").addEventListener("input", resetModelSearch)
  $("#model-search").addEventListener("keydown", handleModelSearchKeys)
  $("#model-list").addEventListener("click", (event) => {
    const item = event.target.closest("[data-id]")
    if (item) selectModel(item.dataset.provider, item.dataset.id)
  })
  document.addEventListener("click", (event) => {
    if (!event.target.closest(".model-wrap")) closeModelMenu()
  })

  $("#effort-pill").addEventListener("click", (event) => {
    event.stopPropagation()
    toggleEffortMenu()
  })
  $("#effort-menu").addEventListener("click", (event) => {
    const item = event.target.closest("[data-effort]")
    if (item) selectEffort(item.dataset.effort)
  })
  $("#effort-menu").addEventListener("keydown", (event) =>
    handleMenuKeys(event, () => {
      closeEffortMenu()
      focusPrompt()
    }),
  )
  document.addEventListener("click", (event) => {
    if (!event.target.closest(".effort-wrap")) closeEffortMenu()
  })

  $("#agent-pill").addEventListener("click", (event) => {
    event.stopPropagation()
    toggleAgentMenu()
  })
  $("#agent-menu").addEventListener("click", (event) => {
    const item = event.target.closest("[data-agent]")
    if (item) selectAgent(item.dataset.agent)
  })
  $("#agent-menu").addEventListener("keydown", (event) =>
    handleMenuKeys(event, () => {
      closeAgentMenu()
      focusPrompt()
    }),
  )
  document.addEventListener("click", (event) => {
    if (!event.target.closest(".agent-wrap")) closeAgentMenu()
  })

  $("#allow-pill").addEventListener("click", (event) => {
    event.stopPropagation()
    toggleCopilotPermissionMenu()
  })
  $("#allow-menu").addEventListener("click", (event) => {
    const item = event.target.closest("[data-allow-mode]")
    if (item) selectCopilotPermission(item.dataset.allowMode)
  })
  $("#allow-menu").addEventListener("keydown", (event) =>
    handleMenuKeys(event, () => {
      closeCopilotPermissionMenu()
      focusPrompt()
    }),
  )
  document.addEventListener("click", (event) => {
    if (!event.target.closest(".allow-wrap")) closeCopilotPermissionMenu()
  })

  $("#away-mode-pill").addEventListener("click", (event) => {
    event.stopPropagation()
    toggleAwayModeMenu()
  })
  $("#away-mode-menu").addEventListener("click", (event) => {
    const item = event.target.closest("[data-away-mode]")
    if (item) selectAwayMode(item.dataset.awayMode)
  })
  $("#away-mode-menu").addEventListener("keydown", (event) =>
    handleMenuKeys(event, () => {
      closeAwayModeMenu()
      focusPrompt()
    }),
  )
  document.addEventListener("click", (event) => {
    if (!event.target.closest(".away-mode-wrap")) closeAwayModeMenu()
  })

  $("#changes-pill").addEventListener("click", openDiff)
  $("#related-changes-pill").addEventListener("click", openRelatedDiff)
  $("#diff-wrap").addEventListener("click", (event) => {
    if (event.target === $("#diff-wrap")) closeDiff()
  })

  $("#mcp-btn").addEventListener("click", (event) => {
    event.stopPropagation()
    $("#mcp-menu").hidden = !$("#mcp-menu").hidden
  })
  document.addEventListener("click", (event) => {
    if (!event.target.closest("#mcp-menu") && !event.target.closest("#mcp-btn")) $("#mcp-menu").hidden = true
  })

  $("#todos").addEventListener("click", (event) => {
    if (!event.target.closest("[data-todos-toggle]")) return
    state.todosOpen = !state.todosOpen
    renderTodos()
  })

  $("#session-menu").addEventListener("click", (event) => {
    const action = event.target.closest("[data-action]")
    if (!action) return
    const sessionID = sessionMenuTarget
    const more = sessionID ? document.querySelector(`[data-more="${CSS.escape(sessionID)}"]`) : null
    closeSessionMenu()
    if (!sessionID) return
    if (action.dataset.action === "copy-id") copySessionID(sessionID)
    else if (action.dataset.action === "pin") togglePin(sessionID)
    else if (action.dataset.action === "archive") setSessionArchived(sessionID, true)
    else if (action.dataset.action === "unarchive") setSessionArchived(sessionID, false)
    else if (action.dataset.action === "fork") forkSession(sessionID)
    else if (action.dataset.action === "compact") compactSession(sessionID)
    else openSessionDialog(action.dataset.action, sessionID, more)
  })
  $("#session-menu").addEventListener("keydown", (event) =>
    handleMenuKeys(event, () => {
      const more = sessionMenuTarget
        ? document.querySelector(`[data-more="${CSS.escape(sessionMenuTarget)}"]`)
        : null
      closeSessionMenu()
      more?.focus()
    }),
  )

  $("#session-list").addEventListener("scroll", closeSessionMenu)

  document.addEventListener("click", (event) => {
    if (!event.target.closest("#session-menu") && !event.target.closest("[data-more]")) closeSessionMenu()
  })

  $("#dialog-cancel").addEventListener("click", closeSessionDialog)
  $("#dialog-confirm").addEventListener("click", applySessionDialog)
  $("#session-dialog").addEventListener("click", (event) => {
    if (event.target === $("#session-dialog")) closeSessionDialog()
  })
  $("#session-dialog").addEventListener("keydown", handleDialogKeys)
  $("#dialog-input").addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault()
      applySessionDialog()
    }
  })

  $("#send").addEventListener("click", (event) => {
    // A local command can open a picker. Keep the document click handlers from
    // closing that picker with the same click.
    event.stopPropagation()
    submitPrompt()
  })
  $("#stop").addEventListener("click", stopSession)
  $("#background").addEventListener("click", sendToBackground)

  const input = $("#input")
  input.addEventListener("input", () => {
    state.historyIndex = -1
    autoGrow()
    syncSkillMentions()
    detectPrompt()
  })
  input.addEventListener("keyup", (event) => {
    if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) detectPrompt()
  })
  input.addEventListener("click", detectPrompt)
  input.addEventListener("keydown", (event) => {
    if (state.prompt.mode) {
      if (event.key === "ArrowDown") {
        event.preventDefault()
        event.stopPropagation()
        movePrompt(1)
        return
      }
      if (event.key === "ArrowUp") {
        event.preventDefault()
        event.stopPropagation()
        movePrompt(-1)
        return
      }
      if ((event.key === "Enter" && !event.shiftKey) || event.key === "Tab") {
        event.preventDefault()
        selectPrompt()
        return
      }
      if (event.key === "Escape") {
        event.preventDefault()
        event.stopPropagation()
        closePromptMenu()
        return
      }
    }
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && !event.isComposing) {
      event.preventDefault()
      submitPrompt(state.busy ? "queue" : "steer")
      return
    }
    if (event.key === "ArrowUp" && !event.altKey && !input.value.includes("\n") && input.selectionStart === 0) {
      if (historyStep(1)) {
        event.preventDefault()
        return
      }
    }
    if (
      event.key === "ArrowDown" &&
      !event.altKey &&
      state.historyIndex >= 0 &&
      input.selectionStart === input.value.length
    ) {
      if (historyStep(-1)) {
        event.preventDefault()
        return
      }
    }
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
      event.preventDefault()
      submitPrompt()
    }
  })

  $("#prompt-menu-list").addEventListener("click", (event) => {
    const item = event.target.closest("[data-index]")
    if (!item) return
    state.prompt.index = Number(item.dataset.index)
    selectPrompt()
  })
  $("#prompt-menu-list").addEventListener("mousemove", (event) => {
    const item = event.target.closest("[data-index]")
    if (!item) return
    const index = Number(item.dataset.index)
    if (state.prompt.index === index) return
    state.prompt.index = index
    document.querySelectorAll("#prompt-menu-list [data-index]").forEach((node, position) => {
      node.classList.toggle("active", position === index)
    })
  })

  $("#attach").addEventListener("click", () => $("#file").click())
  $("#file").addEventListener("change", (event) => {
    addFiles(event.target.files)
    event.target.value = ""
  })

  $("#attachments").addEventListener("click", (event) => {
    const skill = event.target.closest("[data-remove-skill]")
    if (skill) {
      const index = Number(skill.dataset.removeSkill)
      const mention = state.skillMentions[index]
      state.skillMentions.splice(index, 1)
      if (mention) {
        const input = $("#input")
        const found = skillMention(input.value, mention.id)
        let occurrence = found
        while (occurrence) {
          let end = occurrence.end
          if (input.value[end] === " ") end += 1
          input.value = input.value.slice(0, occurrence.start) + input.value.slice(end)
          occurrence = skillMention(input.value, mention.id, occurrence.start)
        }
        if (found) {
          const caret = Math.min(found.start, input.value.length)
          input.setSelectionRange(caret, caret)
        }
      }
      renderAttachments()
      autoGrow()
      return
    }
    const remove = event.target.closest("[data-drop]")
    if (!remove) return
    state.attachments.splice(Number(remove.dataset.drop), 1)
    renderAttachments()
    autoGrow()
  })

  document.addEventListener("paste", (event) => {
    if (event.target !== input) return
    const files = [...(event.clipboardData?.files || [])]
    if (!files.length) return
    event.preventDefault()
    addFiles(files)
  })

  const composer = $("#composer")
  composer.addEventListener("dragover", (event) => event.preventDefault())
  composer.addEventListener("drop", (event) => {
    event.preventDefault()
    addFiles([...event.dataTransfer.files])
  })

  $("#workbar").addEventListener("click", jumpToLatestQuestion)
  $("#thinkbar").addEventListener("click", jumpToLatestQuestion)

  const questions = $("#questions")
  questions.addEventListener("click", (event) => {
    const button = event.target.closest("[data-decision]")
    if (button) {
      replyPermission(button.dataset.decision)
      return
    }
    if (event.target.closest("#form-submit")) {
      submitForm()
      return
    }
    if (event.target.closest("#form-cancel")) cancelForm()
  })
  questions.addEventListener("change", (event) => {
    const input = event.target
    if (input.dataset.multi) {
      const key = input.dataset.multi
      const values = new Set(state.formAnswers[key] || [])
      if (input.checked) values.add(input.value)
      else values.delete(input.value)
      state.formAnswers[key] = [...values]
      return
    }
    if (input.type === "radio") {
      state.formAnswers[input.dataset.key] = input.value
      return
    }
    if (input.type === "checkbox") {
      state.formAnswers[input.dataset.key] = input.checked
    }
  })
  questions.addEventListener("input", (event) => {
    const input = event.target
    if (input.dataset.custom) {
      const key = input.dataset.custom
      state.formCustom[key] = input.value
      const radio = document.querySelector(
        `input[type="radio"][data-key="${CSS.escape(key)}"][value="__custom__"]`,
      )
      if (radio?.checked) state.formAnswers[key] = input.value
      return
    }
    if (input.dataset.key) state.formAnswers[input.dataset.key] = input.value
  })

  $("#hotkeys").addEventListener("click", toggleKeys)
  $("#keys-search").addEventListener("input", renderKeys)
  $("#keys-wrap").addEventListener("click", (event) => {
    if (event.target === $("#keys-wrap")) closeKeys()
  })
  $("#palette-search").addEventListener("input", paletteSearch)
  $("#palette-search").addEventListener("keydown", paletteHandleKeys)
  $("#palette-list").addEventListener("click", (event) => {
    const row = event.target.closest("[data-palette-index]")
    if (row) palettePick(Number(row.dataset.paletteIndex))
  })
  $("#palette-wrap").addEventListener("click", (event) => {
    if (event.target === $("#palette-wrap")) closePalette()
  })
  $("#skills-search").addEventListener("input", resetSkillSearch)
  $("#skills-search").addEventListener("keydown", handleSkillSearchKeys)
  $("#skills-list").addEventListener("click", (event) => {
    const row = event.target.closest("[data-skill-index]")
    if (!row) return
    selectSkillRow(Number(row.dataset.skillIndex))
  })
  $("#skills-wrap").addEventListener("click", (event) => {
    if (event.target === $("#skills-wrap")) closeSkills()
  })
  $("#stash-wrap").addEventListener("click", (event) => {
    if (event.target === $("#stash-wrap")) {
      closeStash()
      return
    }
    const row = event.target.closest("[data-stash]")
    if (row) restoreStash(Number(row.dataset.stash))
  })
  $("#stash-list").addEventListener("keydown", (event) =>
    handleMenuKeys(event, () => {
      closeStash()
      focusPrompt()
    }),
  )
  $("#btw-wrap").addEventListener("click", (event) => {
    if (event.target === $("#btw-wrap")) closeBtw()
  })
  $("#btw-close").addEventListener("click", closeBtw)
  $("#btw-copy").addEventListener("click", () => {
    if (!state.btwText) return
    navigator.clipboard.writeText(state.btwText).then(() => toast("copied"))
  })
  $("#btw-body").addEventListener("click", (event) => {
    const copy = event.target.closest("[data-copy]")
    if (!copy) return
    const code = copy.closest(".code")?.querySelector("code")?.innerText || ""
    navigator.clipboard.writeText(code).then(() => toast("copied"))
  })

  document.addEventListener("keydown", (event) => {
    const mod = event.ctrlKey || event.metaKey
    const key = event.key.toLowerCase()
    const dialog = $("#session-dialog")
    if (dialog && !dialog.hidden) return
    const connectWrap = $("#connect-wrap")
    if (connectWrap && !connectWrap.hidden) return
    if (mod && key === ".") {
      event.preventDefault()
      if (state.busy) stopSession()
      return
    }
    if (mod && key === ",") {
      event.preventDefault()
      toggleSettings()
      return
    }
    if (event.altKey && event.shiftKey && key === "p") {
      event.preventDefault()
      togglePalette()
      return
    }
    if (event.altKey && event.shiftKey && !mod && key === "o") {
      event.preventDefault()
      startDirEdit()
      return
    }
    if (event.altKey && event.shiftKey && !mod && !event.isComposing && (key === "g" || event.code === "KeyG")) {
      event.preventDefault()
      cycleCopilotPermission()
      return
    }
    if (event.altKey && event.shiftKey && !mod && !event.isComposing && (key === "y" || event.code === "KeyY")) {
      event.preventDefault()
      cycleAwayMode()
      return
    }
    if (mod && key === "p") {
      event.preventDefault()
      toggleKeys()
      return
    }
    if (mod && key === "k") {
      event.preventDefault()
      togglePalette()
      return
    }
    // Alt/Option can change event.key (for example, to "Dead").
    if (event.altKey && !mod && !event.isComposing && (key === "m" || event.code === "KeyM")) {
      event.preventDefault()
      if (state.currentId) openModelMenu()
      return
    }
    if (mod && key === "b") {
      event.preventDefault()
      sendToBackground()
      return
    }
    if (mod && key === "w") {
      event.preventDefault()
      closeCurrentTab()
      return
    }
    if (event.altKey && key === "w") {
      event.preventDefault()
      closeCurrentTab()
      return
    }
    if (event.altKey && key === "b") {
      event.preventDefault()
      toggleSidebar()
      return
    }
    if (event.altKey && key === "k") {
      event.preventDefault()
      focusSessionSearch()
      return
    }
    if (event.altKey && !event.shiftKey && key === "l") {
      event.preventDefault()
      focusSessionList()
      return
    }
    if (event.altKey && key === "p") {
      event.preventDefault()
      focusPrompt()
      return
    }
    if (event.altKey && key === "n") {
      event.preventDefault()
      createSession().catch((error) => toast(error.message, "error"))
      return
    }
    if (event.altKey && key === "r") {
      event.preventDefault()
      if (state.currentId) openSessionDialog("rename", state.currentId)
      return
    }
    if (event.altKey && event.shiftKey && key === "d") {
      event.preventDefault()
      if (state.currentId) openSessionDialog("delete", state.currentId)
      return
    }
    if (event.altKey && event.shiftKey && !mod && key === "a") {
      event.preventDefault()
      archiveCurrentSession()
      return
    }
    if (event.altKey && event.shiftKey && key === "f") {
      event.preventDefault()
      forkSession(state.currentId)
      return
    }
    if (event.altKey && event.shiftKey && key === "c") {
      event.preventDefault()
      compactSession(state.currentId)
      return
    }
    if (event.altKey && event.shiftKey && key === "i") {
      event.preventDefault()
      if (state.currentId) togglePin(state.currentId)
      return
    }
    if (event.altKey && event.shiftKey && key === "l") {
      event.preventDefault()
      toggleStash()
      return
    }
    if (
      event.altKey &&
      !event.shiftKey &&
      !event.defaultPrevented &&
      (event.key === "ArrowUp" || event.key === "ArrowDown")
    ) {
      event.preventDefault()
      if (document.activeElement === $("#timeline")) jumpBy(event.key === "ArrowUp" ? -1 : 1)
      else focusChat()
      return
    }
    if (event.altKey && event.shiftKey && key === "u") {
      event.preventDefault()
      redoRevert()
      return
    }
    if (event.altKey && !event.shiftKey && key === "u") {
      event.preventDefault()
      stageUndo()
      return
    }
    if (event.altKey && event.shiftKey && key === "s") {
      event.preventDefault()
      stashPrompt()
      return
    }
    if (event.altKey && event.shiftKey && key === "t") {
      event.preventDefault()
      reopenTab()
      return
    }
    if (event.altKey && TABS_LIMIT > 1 && /^Digit[1-9]$/.test(event.code)) {
      event.preventDefault()
      const index = Number(event.code.slice(5)) - 1
      const sessionID = state.tabs.filter((id) => backendEnabled(sessionBackend(id)))[index]
      if (sessionID) selectSession(sessionID)
      return
    }
    // Alt/Option can change event.key (for example, to "Dead").
    // Keep Ctrl+Alt (AltGr) and composition available for text entry.
    if (event.altKey && !mod && !event.isComposing && (key === "e" || event.code === "KeyE")) {
      event.preventDefault()
      openEffortMenu()
      return
    }
    if (event.altKey && !mod && !event.isComposing && (key === "g" || event.code === "KeyG")) {
      event.preventDefault()
      toggleCopilotPermissionMenu()
      return
    }
    if (event.altKey && !mod && !event.isComposing && (key === "y" || event.code === "KeyY")) {
      event.preventDefault()
      toggleAwayModeMenu()
      return
    }
    if (event.altKey && key === "a") {
      event.preventDefault()
      openAgentMenu()
      return
    }
    if (event.altKey && !event.shiftKey && key === "d") {
      event.preventDefault()
      if ($("#diff-wrap").hidden) openDiff()
      else closeDiff()
      return
    }
    if (event.altKey && key === "s") {
      event.preventDefault()
      toggleSkills()
    }
  })

  $("#timeline").addEventListener("click", (event) => {
    const edit = event.target.closest("[data-edit]")
    if (edit) {
      openEdit(edit.dataset.edit)
      return
    }
    const fork = event.target.closest("[data-fork]")
    if (fork) {
      forkSession(state.currentId, fork.dataset.fork)
      return
    }
    if (event.target.closest("[data-load-older]")) {
      loadOlderMessages()
      return
    }
    const run = event.target.closest("[data-edit-run]")
    if (run) {
      runEdit()
      return
    }
    const cancel = event.target.closest("[data-edit-cancel]")
    if (cancel) {
      cancelEdit()
      return
    }
    const image = event.target.closest("img")
    if (image && image.closest("#timeline")) {
      $("#lightbox-img").src = image.currentSrc || image.src
      $("#lightbox").hidden = false
      return
    }
    const copy = event.target.closest("[data-copy]")
    if (copy) {
      const code = copy.closest(".code")?.querySelector("code")?.innerText || ""
      navigator.clipboard.writeText(code).then(() => toast("copied"))
      return
    }
    const tool = event.target.closest("[data-tool]")
    if (tool) {
      const key = tool.dataset.tool
      if (state.expanded.has(key)) {
        state.expanded.delete(key)
        state.closed.add(key)
      } else {
        state.expanded.add(key)
        state.closed.delete(key)
      }
      const message = messageById(tool.dataset.msg)
      if (message) renderMessageNode(message)
      return
    }
    const reason = event.target.closest("[data-reason]")
    if (reason) {
      const key = reason.dataset.reason
      if (state.expanded.has(key)) state.expanded.delete(key)
      else state.expanded.add(key)
      const article = reason.closest("article[data-id]")
      const message = messageById(article?.dataset.id)
      if (message) renderMessageNode(message)
    }
  })

  $("#timeline").addEventListener("input", (event) => {
    const textarea = event.target.closest("[data-edit-text]")
    if (!textarea || !state.edit) return
    state.edit.text = textarea.value
    updateEditRun()
  })

  $("#timeline").addEventListener("keydown", (event) => {
    if (!event.target.closest("[data-edit-text]")) return
    if (event.key === "Escape") {
      event.preventDefault()
      event.stopPropagation()
      cancelEdit()
      return
    }
    if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
      event.preventDefault()
      runEdit()
    }
  })

  let jumpFrame = 0
  $("#timeline").addEventListener("scroll", () => {
    updateTimelineStick()
    if (!jumpFrame) {
      jumpFrame = requestAnimationFrame(() => {
        jumpFrame = 0
        updateJumpCurrent()
      })
    }
  })

  $("#jump-rail").addEventListener("mouseenter", showJumpList)
  $("#jump-rail").addEventListener("mouseleave", scheduleJumpHide)
  $("#jump-list").addEventListener("mouseenter", showJumpList)
  $("#jump-list").addEventListener("mouseleave", scheduleJumpHide)
  $("#jump-rail").addEventListener("focusin", (event) => {
    showJumpList()
    const dot = event.target.closest("[data-jump]")
    if (dot) highlightJump(Number(dot.dataset.jump))
  })
  $("#jump-list").addEventListener("focusin", showJumpList)
  for (const selector of ["#jump-rail", "#jump-list"]) {
    $(selector).addEventListener("focusout", (event) => {
      const next = event.relatedTarget
      if (next instanceof Node && ($("#jump-rail").contains(next) || $("#jump-list").contains(next))) return
      scheduleJumpHide()
    })
  }
  $("#jump-rail").addEventListener("keydown", (event) => {
    const dots = [...$("#jump-rail").querySelectorAll(".jump-dot")]
    if (!dots.length) return
    const index = dots.indexOf(document.activeElement)
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault()
      const step = event.key === "ArrowDown" ? 1 : -1
      const next = index === -1 ? 0 : Math.max(0, Math.min(dots.length - 1, index + step))
      dots[next].focus()
      return
    }
    if (event.key === "Home" || event.key === "End") {
      event.preventDefault()
      dots[event.key === "Home" ? 0 : dots.length - 1].focus()
    }
  })
  $("#jump-rail").addEventListener("mouseover", (event) => {
    const dot = event.target.closest("[data-jump]")
    if (dot) highlightJump(Number(dot.dataset.jump))
  })
  $("#jump-list").addEventListener("mouseover", (event) => {
    const item = event.target.closest("[data-jump]")
    if (item) highlightJump(Number(item.dataset.jump))
  })
  for (const selector of ["#jump-rail", "#jump-list"]) {
    $(selector).addEventListener("click", (event) => {
      const target = event.target.closest("[data-jump]")
      if (target) jumpTo(Number(target.dataset.jump))
    })
  }

  window.addEventListener("resize", () => {
    renderJump()
    closeSessionMenu()
  })

  if (typeof ResizeObserver !== "undefined") {
    new ResizeObserver(() => renderJump()).observe($("#jump"))
  }

  const fitJump = () => {
    $("#jump").style.bottom = `${composer.offsetHeight}px`
    renderJump()
  }
  fitJump()
  if (typeof ResizeObserver !== "undefined") {
    new ResizeObserver(fitJump).observe(composer)
  }

  $("#timeline").addEventListener(
    "load",
    (event) => {
      if (event.target instanceof HTMLImageElement && state.stick) scrollBottom()
    },
    true,
  )

  $("#lightbox").addEventListener("click", () => ($("#lightbox").hidden = true))
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return
    if (closeTopOverlay()) event.preventDefault()
  })

  setInterval(() => {
    frame += 1
    const spin = document.querySelector(".spin")
    if (spin) spin.textContent = frames[frame % frames.length]
  }, 80)

  setInterval(() => {
    if (document.hidden) return
    loadActive()
    loadQuestions()
    loadSessions(false)
    loadMcp()
    if (state.currentId) loadQueue()
  }, 10_000)

  setInterval(() => {
    if (document.hidden) return
    loadLimits()
    loadProjects()
    if (state.currentId) loadVcs()
  }, 60_000)
}

