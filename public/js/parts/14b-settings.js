/* --------------------------------- settings -------------------------------- */

const SETTINGS_STORAGE_KEY = "ocweb.settings"
const THEMES = ["dark", "light"]
const SETTINGS_PAGES = ["general", "opencode", "copilot"]
let settingsLoadId = 0
let settingsCopilotMode = null

const settingsFields = [
  { selector: "#settings-workbar-height", name: "workbarHeight", label: "overall bar height", scale: 1 },
  { selector: "#settings-thinkbar-height", name: "thinkbarHeight", label: "current session bar height", scale: 1 },
  { selector: "#settings-stripe-ratio", name: "stripeRatio", label: "stripe width ratio", scale: 1 },
  { selector: "#settings-recent-sessions", name: "recentSessions", label: "recent sessions list length", scale: 1 },
  { selector: "#settings-recent-directories", name: "recentDirectories", label: "recent directories", scale: 1 },
  { selector: "#settings-history-limit", name: "historyLimit", label: "prompt history limit", scale: 1 },
  { selector: "#settings-attachment-mb", name: "maxAttachmentBytes", label: "max attachment size", scale: 1024 * 1024 },
  { selector: "#settings-max-tabs", name: "maxTabs", label: "max amount of tabs", scale: 1 },
  { selector: "#settings-closed-tabs", name: "maxClosedTabs", label: "closed-tab history", scale: 1 },
  { selector: "#settings-sidebar-width", name: "sidebarWidth", label: "sidebar width", scale: 1 },
]

function applyLayout() {
  const style = document.documentElement.style
  style.setProperty("--workbar-height", `${config.workbarHeight}px`)
  style.setProperty("--thinkbar-height", `${config.thinkbarHeight}px`)
  style.setProperty("--stripe-ratio", String(config.stripeRatio))
  style.setProperty("--sidebar-width", `${clampSidebarWidth(config.sidebarWidth)}px`)
}

function applyTheme(name) {
  const theme = THEMES.includes(name) ? name : "dark"
  document.documentElement.dataset.theme = theme
  document.documentElement.style.colorScheme = theme
}

function openSettings() {
  for (const field of settingsFields) {
    $(field.selector).value = String(config[field.name] / field.scale)
  }
  $("#settings-theme").value = config.theme
  $("#settings-opencode-enabled").checked = config.opencodeEnabled
  $("#settings-copilot-enabled").checked = config.copilotEnabled
  $("#settings-notifications").checked = config.desktopNotifications
  $("#settings-sidebar-visible").checked = config.sidebarVisible
  $("#settings-wrap").hidden = false
  showSettingsPage("general")
  loadSettingsCopilotMode()
  $("#settings-workbar-height").focus()
}

function showSettingsPage(page) {
  for (const name of SETTINGS_PAGES) {
    const selected = name === page
    $(`#settings-page-${name}`).hidden = !selected
    $(`#settings-tab-${name}`).setAttribute("aria-pressed", String(selected))
  }
}

async function loadSettingsCopilotMode() {
  const loadId = ++settingsLoadId
  const select = $("#settings-copilot-allow")
  const hint = $("#settings-copilot-allow-hint")
  settingsCopilotMode = null
  select.disabled = true
  hint.textContent = "Loading the server setting..."
  try {
    const body = await api("/web/copilot/permission-mode")
    if (!COPILOT_PERMISSION_MODES.includes(body.mode)) throw new Error("Invalid allow mode from server")
    if (loadId !== settingsLoadId) return
    settingsCopilotMode = body.mode
    select.value = body.mode
    select.disabled = false
    hint.textContent = COPILOT_PERMISSION_DETAILS[body.mode]
  } catch (error) {
    if (loadId !== settingsLoadId) return
    hint.textContent = `Cannot load the Copilot allow mode: ${error.message}`
  }
}

function closeSettings() {
  settingsLoadId++
  const wrap = $("#settings-wrap")
  const hadFocus = wrap.contains(document.activeElement)
  wrap.hidden = true
  if (hadFocus) $("#settings-btn").focus()
}

function toggleSettings() {
  if ($("#settings-wrap").hidden) openSettings()
  else closeSettings()
}

function readNumberSettings() {
  const values = {}
  for (const field of settingsFields) {
    const raw = $(field.selector).value.trim()
    if (!/^\d+$/.test(raw) || Number(raw) <= 0) {
      showSettingsPage("general")
      $(field.selector).focus()
      toast(`${field.label} must be a positive number`, "error")
      return null
    }
    values[field.name] = Number(raw) * field.scale
  }
  return values
}

function readTheme() {
  const value = $("#settings-theme").value
  return THEMES.includes(value) ? value : "dark"
}

function readDesktopNotifications() {
  return $("#settings-notifications").checked
}

function readSidebarVisible() {
  return $("#settings-sidebar-visible").checked
}

function numericLimit(value, fallback) {
  if (value === "" || value === undefined) return fallback
  const number = Number(value)
  return Number.isFinite(number) ? number : fallback
}

function stepSettingsNumber(input, direction) {
  const step = numericLimit(input.step, 1) || 1
  const min = numericLimit(input.min, -Infinity)
  const max = numericLimit(input.max, Infinity)
  const current = Number(input.value)
  if (!Number.isFinite(current)) return
  input.value = String(Math.min(max, Math.max(min, current + step * direction)))
}

function handleSettingsWheel(event) {
  const input = event.target
  if (!input || input.type !== "number" || input.disabled || !event.deltaY) return
  event.preventDefault()
  stepSettingsNumber(input, event.deltaY < 0 ? 1 : -1)
}

function storeClientSetting(values) {
  let stored = {}
  try {
    stored = JSON.parse(localStorage.getItem(SETTINGS_STORAGE_KEY) || "{}")
  } catch {
    stored = {}
  }
  const settings = stored && typeof stored === "object" ? stored : {}
  localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ ...settings, ...values }))
}

async function requestNotifications(enabled) {
  if (!enabled) return
  const permission = notificationPermission()
  if (permission === "denied") {
    toast("The browser blocks notifications. Allow them in the browser site settings.", "error")
    return
  }
  if (permission === "granted" || permission === "unsupported") return
  await Notification.requestPermission()
}

async function saveSettings() {
  const values = readNumberSettings()
  if (!values) return
  values.sidebarWidth = clampSidebarWidth(values.sidebarWidth)
  values.theme = readTheme()
  values.desktopNotifications = readDesktopNotifications()
  values.sidebarVisible = readSidebarVisible()
  values.opencodeEnabled = $("#settings-opencode-enabled").checked
  values.copilotEnabled = $("#settings-copilot-enabled").checked
  if (!values.opencodeEnabled && !values.copilotEnabled) {
    toast("Enable at least one backend", "error")
    return
  }
  const mode = $("#settings-copilot-allow").value
  if (settingsCopilotMode !== null && mode !== settingsCopilotMode) {
    if (!COPILOT_PERMISSION_MODES.includes(mode)) {
      showSettingsPage("copilot")
      toast("Choose a valid Copilot allow mode", "error")
      return
    }
    try {
      await api("/web/copilot/permission-mode", { method: "PUT", body: JSON.stringify({ mode }) })
    } catch (error) {
      showSettingsPage("copilot")
      toast(`Cannot save the Copilot allow mode: ${error.message}`, "error")
      return
    }
  }
  localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(values))
  await requestNotifications(values.desktopNotifications)
  location.reload()
}

function resetSettings() {
  localStorage.removeItem(SETTINGS_STORAGE_KEY)
  location.reload()
}

applyLayout()
applyTheme(config.theme)

$("#settings-btn").addEventListener("click", openSettings)
$("#settings-save").addEventListener("click", saveSettings)
$("#settings-reset").addEventListener("click", resetSettings)
$("#settings-cancel").addEventListener("click", closeSettings)
$("#settings-wrap").addEventListener("click", (event) => {
  if (event.target === $("#settings-wrap")) closeSettings()
})
$("#settings-wrap").addEventListener("wheel", handleSettingsWheel, { passive: false })
for (const page of SETTINGS_PAGES) {
  $(`#settings-tab-${page}`).addEventListener("click", () => showSettingsPage(page))
}
$("#settings-copilot-allow").addEventListener("change", (event) => {
  $("#settings-copilot-allow-hint").textContent = COPILOT_PERMISSION_DETAILS[event.target.value] || ""
})
