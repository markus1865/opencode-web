import os from "node:os"
import path from "node:path"

// One place builds every server settings path. Tests point the two
// override variables at a temp folder and never touch real user settings.
function xdgHome(env, name, fallbackParts, homeDir) {
  const dir = env[name]
  // The XDG spec says to ignore a relative directory.
  if (dir && path.isAbsolute(dir)) return dir
  return path.join(homeDir, ...fallbackParts)
}

function overrideDir(env, name) {
  const dir = env[name]
  return dir && path.isAbsolute(dir) ? dir : null
}

export function configHome(env = process.env, homeDir = os.homedir()) {
  return xdgHome(env, "XDG_CONFIG_HOME", [".config"], homeDir)
}

export function stateHome(env = process.env, homeDir = os.homedir()) {
  return xdgHome(env, "XDG_STATE_HOME", [".local", "state"], homeDir)
}

export function webSettingsDir(env = process.env, homeDir = os.homedir()) {
  return overrideDir(env, "OPENCODE_WEB_CONFIG_DIR") || path.join(homeDir, ".config", "opencode-web")
}

export function webStateDir(env = process.env, homeDir = os.homedir()) {
  return overrideDir(env, "OPENCODE_WEB_STATE_DIR") || path.join(stateHome(env, homeDir), "opencode-web")
}

export function webSettingsFile(name, env = process.env, homeDir = os.homedir()) {
  return path.join(webSettingsDir(env, homeDir), name)
}

export function webStateFile(name, env = process.env, homeDir = os.homedir()) {
  return path.join(webStateDir(env, homeDir), name)
}

export function settingsPaths(env = process.env, homeDir = os.homedir()) {
  return {
    settingsDir: webSettingsDir(env, homeDir),
    stateDir: webStateDir(env, homeDir),
    webAccess: webSettingsFile("web-access.json", env, homeDir),
    sourceRoots: webSettingsFile("source-roots.json", env, homeDir),
    frameAncestor: webSettingsFile("frame-ancestor", env, homeDir),
    copilot: webStateFile("copilot.json", env, homeDir),
    pins: webStateFile("pins.json", env, homeDir),
  }
}
