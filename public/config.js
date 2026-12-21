// Client defaults for the browser client. Server settings stay in environment variables.
export const configDefaults = {
  workbarHeight: 18,
  thinkbarHeight: 18,
  stripeRatio: 3,
  recentSessions: 20,
  sessionPageSize: 300,
  recentDirectories: 12,
  historyLimit: 50,
  maxAttachmentBytes: 20 * 1024 * 1024,
  maxTabs: 1,
  maxClosedTabs: 20,
  sidebarWidth: 272,
  sidebarVisible: true,
  theme: "dark",
  desktopNotifications: true,
  opencodeEnabled: true,
  copilotEnabled: true,
}

const STORAGE_KEY = "ocweb.settings"
const THEMES = ["dark", "light"]
const BOOLEAN_SETTINGS = ["desktopNotifications", "sidebarVisible", "opencodeEnabled", "copilotEnabled"]

function isStoredValue(name, value) {
  if (name === "theme") return THEMES.includes(value)
  if (name === "sessionPageSize") return Number.isInteger(value) && value >= 1 && value <= 1000
  if (BOOLEAN_SETTINGS.includes(name)) return typeof value === "boolean"
  return Number.isFinite(value) && value > 0
}

function readOverrides() {
  if (typeof localStorage === "undefined") return {}
  try {
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}")
    if (!stored || typeof stored !== "object") return {}
    const overrides = {}
    for (const name of Object.keys(configDefaults)) {
      if (isStoredValue(name, stored[name])) overrides[name] = stored[name]
    }
    return overrides
  } catch {
    return {}
  }
}

export const config = { ...configDefaults, ...readOverrides() }
