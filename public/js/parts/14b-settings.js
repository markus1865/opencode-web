/* --------------------------------- settings -------------------------------- */

const SETTINGS_STORAGE_KEY = "ocweb.settings"
const THEMES = ["dark", "light"]
const SETTINGS_PAGES = ["general", "opencode", "copilot", "access"]
let settingsLoadId = 0
let settingsCopilotMode = null
let accessLoadId = 0
let sourceRootsLoadId = 0
let sourceRootsSaving = false
let sourceRootsRevision = null

const settingsFields = [
  { selector: "#settings-workbar-height", name: "workbarHeight", label: "overall bar height", scale: 1 },
  { selector: "#settings-thinkbar-height", name: "thinkbarHeight", label: "current session bar height", scale: 1 },
  { selector: "#settings-stripe-ratio", name: "stripeRatio", label: "stripe width ratio", scale: 1 },
  { selector: "#settings-recent-sessions", name: "recentSessions", label: "recent sessions list length", scale: 1 },
  { selector: "#settings-session-page-size", name: "sessionPageSize", label: "session load size", scale: 1, max: 1000 },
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
  $("#settings-save").hidden = page === "access"
  $("#settings-reset").hidden = page === "access"
}

function showAccessSettings(settings) {
  const setup = settings.setupPending === true
  $("#settings-access-enabled").checked = settings.enabled
  $("#settings-access-username").value = settings.username
  $("#settings-access-setup").hidden = !setup
  $("#settings-access-current-row").hidden = setup
  $("#settings-access-current").required = !setup
  $("#settings-access-current-label").textContent = "Current password"
  $("#settings-access-new-label").textContent = setup ? "New password" : "New password (optional)"
  $("#settings-access-new").required = setup
  $("#settings-access-confirm").required = setup
  $("#settings-access-skip").hidden = !setup
  $("#settings-access-save").textContent = setup ? "Set password" : "Save access settings"
  $("#settings-access-logout").hidden = !settings.session
  $("#settings-access-status").textContent = ""
  $("#settings-access-save").disabled = false
  $("#settings-access-skip").disabled = false
}

async function loadAccessSettings() {
  const loadId = ++accessLoadId
  $("#settings-access-save").disabled = true
  $("#settings-access-skip").disabled = true
  $("#settings-access-status").textContent = "Loading access settings…"
  try {
    const settings = await api("/web/access")
    if (loadId === accessLoadId) showAccessSettings(settings)
  } catch (error) {
    if (loadId === accessLoadId) $("#settings-access-status").textContent = error.message
  }
}

function showSourceRoots(result) {
  const allowUntracked = result?.allowUntracked === undefined ? [] : result.allowUntracked
  if (!Array.isArray(result?.roots) || !result.roots.every((root) => typeof root === "string") ||
      !Array.isArray(allowUntracked) || !allowUntracked.every((root) => typeof root === "string") ||
      !Array.isArray(result.inactive) || !result.inactive.every((root) => typeof root === "string") || typeof result.revision !== "string") {
    throw new Error("Invalid source directories from server")
  }
  sourceRootsRevision = result.revision
  $("#settings-source-roots").value = result.roots.join("\n")
  $("#settings-source-roots-untracked").value = allowUntracked.join("\n")
}

async function loadSourceRoots() {
  if (sourceRootsSaving) return
  const loadId = ++sourceRootsLoadId
  const field = $("#settings-source-roots")
  const untrackedField = $("#settings-source-roots-untracked")
  field.disabled = true
  untrackedField.disabled = true
  $("#settings-source-roots-save").disabled = true
  $("#settings-source-roots-status").textContent = "Loading source directories…"
  try {
    const result = await api("/web/source-roots")
    if (loadId !== sourceRootsLoadId) return
    showSourceRoots(result)
    field.disabled = false
    untrackedField.disabled = false
    $("#settings-source-roots-save").disabled = false
    $("#settings-source-roots-status").textContent = result.inactive.length
      ? `Unavailable or changed; disabled until fixed: ${result.inactive.join(", ")}` : ""
  } catch (error) {
    if (loadId === sourceRootsLoadId) $("#settings-source-roots-status").textContent = `Cannot load source directories: ${error.message}`
  }
}

async function saveSourceRoots(event) {
  event.preventDefault()
  const button = $("#settings-source-roots-save")
  const field = $("#settings-source-roots")
  const untrackedField = $("#settings-source-roots-untracked")
  const password = $("#settings-source-roots-password")
  const status = $("#settings-source-roots-status")
  if (button.disabled || sourceRootsSaving) return
  if (!password.value) {
    status.textContent = "Enter your current password."
    password.focus()
    return
  }
  const roots = field.value.split("\n").filter((root) => root !== "")
  if (roots.some((root) => !root.startsWith("/"))) {
    status.textContent = "Each directory must be an absolute path."
    field.focus()
    return
  }
  const allowUntracked = untrackedField.value.split("\n").filter((root) => root !== "")
  if (allowUntracked.some((root) => !root.startsWith("/"))) {
    status.textContent = "Each untracked directory must be an absolute path."
    untrackedField.focus()
    return
  }
  if (allowUntracked.some((directory) => !roots.some((root) => {
    const prefix = root.endsWith("/") ? root : `${root}/`
    return directory === root || directory.startsWith(prefix)
  }))) {
    status.textContent = "Each untracked directory must be inside an approved directory."
    untrackedField.focus()
    return
  }
  const body = JSON.stringify({ roots, allowUntracked, revision: sourceRootsRevision, currentPassword: password.value })
  password.value = ""
  sourceRootsLoadId++
  sourceRootsSaving = true
  button.disabled = field.disabled = untrackedField.disabled = true
  status.textContent = "Saving source directories…"
  try {
    const result = await api("/web/source-roots", { method: "PUT", body })
    showSourceRoots(result)
    status.textContent = "Saved. Changes apply immediately."
  } catch (error) {
    status.textContent = `Cannot save source directories: ${error.message}`
  } finally {
    sourceRootsSaving = false
    button.disabled = field.disabled = untrackedField.disabled = false
  }
}

async function offerWebAccessSetup() {
  try {
    const settings = await api("/web/access")
    if (!settings.setupPending || !$("#settings-wrap").hidden) return
    openSettings()
    showSettingsPage("access")
    showAccessSettings(settings)
    loadSourceRoots()
    $("#settings-access-enabled").focus()
  } catch { /* Older servers and test fixtures can omit this endpoint. */ }
}

const ACCESS_PASSWORD_MISMATCH = "The repeated password must match the new password."

function updateAccessPasswordHint() {
  const confirm = $("#settings-access-confirm")
  const status = $("#settings-access-status")
  if (confirm.value && confirm.value !== $("#settings-access-new").value) {
    status.textContent = ACCESS_PASSWORD_MISMATCH
  } else if (status.textContent === ACCESS_PASSWORD_MISMATCH) {
    status.textContent = ""
  }
}

async function submitAccessSettings(body) {
  const button = $("#settings-access-save")
  const skip = $("#settings-access-skip")
  const current = $("#settings-access-current")
  const next = $("#settings-access-new")
  const confirm = $("#settings-access-confirm")
  current.value = next.value = confirm.value = ""
  button.disabled = skip.disabled = true
  try {
    await api("/web/access", { method: "PUT", body })
    location.reload()
  } catch (error) {
    $("#settings-access-status").textContent = error.message
    button.disabled = false
    skip.disabled = false
  }
}

async function saveAccessSettings(event) {
  event.preventDefault()
  const button = $("#settings-access-save")
  if (button.disabled) return
  const current = $("#settings-access-current")
  const next = $("#settings-access-new")
  const confirm = $("#settings-access-confirm")
  if (next.value !== confirm.value) {
    $("#settings-access-status").textContent = ACCESS_PASSWORD_MISMATCH
    confirm.focus()
    return
  }
  if ($("#settings-access-setup").hidden === false && !next.value) {
    $("#settings-access-status").textContent = "Enter a new password, or choose Skip password for now."
    next.focus()
    return
  }
  await submitAccessSettings(JSON.stringify({
    enabled: $("#settings-access-enabled").checked,
    username: $("#settings-access-username").value,
    currentPassword: current.value,
    newPassword: next.value,
    confirmPassword: confirm.value,
  }))
}

async function skipAccessPassword(event) {
  event.preventDefault()
  if ($("#settings-access-skip").disabled) return
  await submitAccessSettings(JSON.stringify({
    enabled: $("#settings-access-enabled").checked,
    username: $("#settings-access-username").value,
    currentPassword: "",
    newPassword: "",
    confirmPassword: "",
    skipPassword: true,
  }))
}

async function copyDiagnostics() {
  const status = $("#settings-diagnostics-status")
  const box = $("#settings-diagnostics-text")
  status.textContent = "Loading diagnostics…"
  try {
    const body = await api(`/web/diagnostics?browser=${encodeURIComponent(navigator.userAgent)}`)
    if (typeof body.text !== "string" || !body.text) throw new Error("Invalid diagnostics from server")
    box.value = body.text
    box.focus()
    box.select()
    try {
      await navigator.clipboard.writeText(body.text)
      status.textContent = "Diagnostics copied. Paste the text into a bug report."
    } catch {
      status.textContent = "Copy the text from the box into a bug report."
    }
  } catch (error) {
    status.textContent = error.message
  }
}

async function logoutWebAccess() {
  try {
    await api("/web/logout", { method: "POST" })
    location.reload()
  } catch (error) {
    $("#settings-access-status").textContent = error.message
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
  accessLoadId++
  sourceRootsLoadId++
  $("#settings-access-current").value = $("#settings-access-new").value = $("#settings-access-confirm").value = ""
  $("#settings-source-roots-password").value = ""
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
    if (field.max && Number(raw) > field.max) {
      showSettingsPage("general")
      $(field.selector).focus()
      toast(`${field.label} must not exceed ${field.max}`, "error")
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
  $(`#settings-tab-${page}`).addEventListener("click", () => {
    showSettingsPage(page)
    if (page === "access") {
      loadAccessSettings()
      loadSourceRoots()
    }
  })
}
$("#settings-access-form").addEventListener("submit", saveAccessSettings)
$("#settings-access-skip").addEventListener("click", skipAccessPassword)
$("#settings-access-logout").addEventListener("click", logoutWebAccess)
$("#settings-diagnostics-copy").addEventListener("click", copyDiagnostics)
$("#settings-access-new").addEventListener("input", updateAccessPasswordHint)
$("#settings-access-confirm").addEventListener("input", updateAccessPasswordHint)
$("#settings-source-roots-form").addEventListener("submit", saveSourceRoots)
$("#settings-copilot-allow").addEventListener("change", (event) => {
  $("#settings-copilot-allow-hint").textContent = COPILOT_PERMISSION_DETAILS[event.target.value] || ""
})
