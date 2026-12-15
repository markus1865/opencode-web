import test from "node:test"
import assert from "node:assert/strict"
import path from "node:path"
import { configHome, settingsPaths, stateHome, webSettingsDir, webStateDir } from "../settings.mjs"

const home = path.join(path.sep, "home", "test-user")

test("the XDG homes need an absolute path", () => {
  assert.equal(configHome({}, home), path.join(home, ".config"))
  assert.equal(stateHome({}, home), path.join(home, ".local", "state"))
  assert.equal(configHome({ XDG_CONFIG_HOME: path.join(path.sep, "xdg") }, home), path.join(path.sep, "xdg"))
  assert.equal(configHome({ XDG_CONFIG_HOME: "relative" }, home), path.join(home, ".config"))
  assert.equal(stateHome({ XDG_STATE_HOME: "relative" }, home), path.join(home, ".local", "state"))
})

test("the override variables win over the default folders", () => {
  const configDir = path.join(path.sep, "tmp", "web-config")
  const stateDir = path.join(path.sep, "tmp", "web-state")
  const env = { OPENCODE_WEB_CONFIG_DIR: configDir, OPENCODE_WEB_STATE_DIR: stateDir, XDG_CONFIG_HOME: path.join(path.sep, "xdg") }
  assert.equal(webSettingsDir(env, home), configDir)
  assert.equal(webStateDir(env, home), stateDir)
  assert.equal(webSettingsDir({ OPENCODE_WEB_CONFIG_DIR: "relative" }, home), path.join(home, ".config", "opencode-web"))
})

test("all settings paths come from the one accessor", () => {
  const paths = settingsPaths({}, home)
  assert.deepEqual(paths, {
    settingsDir: path.join(home, ".config", "opencode-web"),
    stateDir: path.join(home, ".local", "state", "opencode-web"),
    webAccess: path.join(home, ".config", "opencode-web", "web-access.json"),
    sourceRoots: path.join(home, ".config", "opencode-web", "source-roots.json"),
    frameAncestor: path.join(home, ".config", "opencode-web", "frame-ancestor"),
    copilot: path.join(home, ".local", "state", "opencode-web", "copilot.json"),
    pins: path.join(home, ".local", "state", "opencode-web", "pins.json"),
  })
})
