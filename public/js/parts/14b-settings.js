/* --------------------------------- settings -------------------------------- */

const SETTINGS_STORAGE_KEY = "ocweb.settings"

const settingsFields = [
  { selector: "#settings-recent-sessions", name: "recentSessions", label: "recent sessions", scale: 1 },
  { selector: "#settings-recent-directories", name: "recentDirectories", label: "recent directories", scale: 1 },
  { selector: "#settings-history-limit", name: "historyLimit", label: "prompt history limit", scale: 1 },
  { selector: "#settings-attachment-mb", name: "maxAttachmentBytes", label: "max attachment size", scale: 1024 * 1024 },
  { selector: "#settings-closed-tabs", name: "maxClosedTabs", label: "closed-tab history", scale: 1 },
]

function openSettings() {
  for (const field of settingsFields) {
    $(field.selector).value = String(config[field.name] / field.scale)
  }
  $("#settings-wrap").hidden = false
  $("#settings-recent-sessions").focus()
}

function closeSettings() {
  $("#settings-wrap").hidden = true
}

function readSettings() {
  const values = {}
  for (const field of settingsFields) {
    const raw = $(field.selector).value.trim()
    if (!/^\d+$/.test(raw) || Number(raw) <= 0) {
      toast(`${field.label} must be a positive number`, "error")
      return null
    }
    values[field.name] = Number(raw) * field.scale
  }
  return values
}

function saveSettings() {
  const values = readSettings()
  if (!values) return
  localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(values))
  location.reload()
}

function resetSettings() {
  localStorage.removeItem(SETTINGS_STORAGE_KEY)
  location.reload()
}

$("#settings-btn").addEventListener("click", openSettings)
$("#settings-save").addEventListener("click", saveSettings)
$("#settings-reset").addEventListener("click", resetSettings)
$("#settings-cancel").addEventListener("click", closeSettings)
$("#settings-wrap").addEventListener("click", (event) => {
  if (event.target === $("#settings-wrap")) closeSettings()
})
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !$("#settings-wrap").hidden) closeSettings()
})
