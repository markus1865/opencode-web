// Client defaults for the browser client. Server settings stay in environment variables.
export const configDefaults = {
  workbarHeight: 18,
  thinkbarHeight: 18,
  recentSessions: 20,
  recentDirectories: 12,
  historyLimit: 50,
  maxAttachmentBytes: 20 * 1024 * 1024,
  maxClosedTabs: 20,
}

const STORAGE_KEY = "ocweb.settings"

function readOverrides() {
  if (typeof localStorage === "undefined") return {}
  try {
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}")
    if (!stored || typeof stored !== "object") return {}
    const overrides = {}
    for (const name of Object.keys(configDefaults)) {
      if (Number.isFinite(stored[name]) && stored[name] > 0) overrides[name] = stored[name]
    }
    return overrides
  } catch {
    return {}
  }
}

export const config = { ...configDefaults, ...readOverrides() }
