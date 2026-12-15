import fs from "node:fs"
import path from "node:path"
import { randomBytes } from "node:crypto"
import { readPrivateCredential } from "./source-viewer.mjs"

function normalizedDirectories(directories, kind) {
  if (!Array.isArray(directories) || directories.length > 128) throw new Error(`Use a list of at most 128 ${kind} directories`)
  return directories.map((directory) => {
    if (typeof directory !== "string" || !path.isAbsolute(directory) || /[\x00-\x1f\x7f]/.test(directory) || directory.split(path.sep).includes("..")) {
      throw new Error(`Each ${kind} directory must be an absolute single-line path without '..'`)
    }
    return path.resolve(directory)
  }).filter((directory, index, list) => list.indexOf(directory) === index)
}

function normalizedRoots(roots) {
  return normalizedDirectories(roots, "source")
}

function contains(directory, target) {
  return target === directory || target.startsWith(directory + path.sep)
}

function normalizedAllowUntracked(allowUntracked, roots, targets = []) {
  const normalized = normalizedDirectories(allowUntracked, "untracked")
  if (normalized.some((directory) => !roots.some((root, index) =>
    contains(root, directory) || (targets[index] && contains(targets[index], directory))))) {
    throw new Error("Each untracked directory must be inside an approved directory")
  }
  return normalized
}

function resolveAllowTargets(allowUntracked, rootTargets) {
  return allowUntracked.map((directory) => {
    let real
    try { real = resolveRoot(directory) }
    catch { throw new Error(`Untracked directory is unavailable or invalid: ${directory}`) }
    if (!rootTargets.some((root) => contains(root, real))) {
      throw new Error(`Untracked directory is outside the approved directories: ${directory}`)
    }
    return real
  })
}

function resolveRoot(input) {
  const real = fs.realpathSync(input)
  if (real === path.parse(real).root || !fs.statSync(real).isDirectory()) {
    throw new Error("must be a directory other than the filesystem root")
  }
  return real
}

function inspectRoots(roots, targets) {
  const active = []
  const inactive = []
  roots.forEach((root, index) => {
    try {
      const real = resolveRoot(root)
      if (!targets[index] || real !== targets[index]) throw new Error("target changed or was not approved")
      active.push({ input: root, real })
    } catch { inactive.push(root) }
  })
  return { active, inactive }
}

export function openSourceRoots(directory, defaults = []) {
  const file = path.join(directory, "source-roots.json")
  let roots
  let allowUntracked
  let allowUntrackedTargets
  let targets
  try {
    const saved = JSON.parse(readPrivateCredential(file, 65536))
    roots = normalizedRoots(saved.roots)
    // Older saved lists have no approved targets; keep them inactive until saved again.
    targets = Array.isArray(saved.targets) && saved.targets.length === roots.length ? saved.targets : []
    allowUntracked = normalizedAllowUntracked(saved.allowUntracked === undefined ? [] : saved.allowUntracked, roots, targets)
    if (Array.isArray(saved.allowUntrackedTargets) && saved.allowUntrackedTargets.length === allowUntracked.length) {
      if (!saved.allowUntrackedTargets.every((target) => typeof target === "string")) throw new Error("Untracked directory targets must be paths")
      allowUntrackedTargets = saved.allowUntrackedTargets
    } else if (allowUntracked.length && targets.length === roots.length) {
      allowUntrackedTargets = resolveAllowTargets(allowUntracked, targets)
    } else {
      allowUntrackedTargets = allowUntracked.map(() => null)
    }
  } catch (error) {
    if (error.code !== "ENOENT") throw error
    roots = normalizedRoots(defaults)
    allowUntracked = []
    allowUntrackedTargets = []
    targets = roots.map((root) => { try { return resolveRoot(root) } catch { return null } })
  }
  let revision = randomBytes(16).toString("hex")
  function activeRootList() {
    return inspectRoots(roots, targets).active
  }
  return {
    settings: () => ({ roots: [...roots], allowUntracked: [...allowUntracked], inactive: inspectRoots(roots, targets).inactive, revision }),
    activeRoots: () => activeRootList(),
    activeAllowUntracked: () => {
      const active = activeRootList()
      return allowUntracked.flatMap((input, index) => {
        const target = allowUntrackedTargets[index]
        if (!target) return []
        let real
        try { real = resolveRoot(input) } catch { return [] }
        if (real !== target) return []
        if (!active.some((root) => contains(root.real, real))) return []
        return [{ input, real }]
      })
    },
    update(value, expectedRevision, allowUntrackedValue = []) {
      if (expectedRevision !== revision) throw Object.assign(new Error("Source directories changed; reload settings and try again"), { status: 409 })
      let next
      let nextAllowUntracked
      let nextAllowUntrackedTargets
      let resolved
      try {
        next = normalizedRoots(value)
        resolved = next.map((root) => {
          let real
          try { real = resolveRoot(root) }
          catch { throw new Error(`Source directory is unavailable or invalid: ${root}`) }
          const previous = roots.indexOf(root)
          if (previous >= 0 && targets[previous] && targets[previous] !== real) {
            throw new Error(`Source directory target changed: ${root}. Remove and save it before adding it again`)
          }
          return real
        })
        nextAllowUntracked = normalizedAllowUntracked(allowUntrackedValue, next, resolved)
        nextAllowUntrackedTargets = resolveAllowTargets(nextAllowUntracked, resolved)
      } catch (error) { throw Object.assign(error, { status: error.status || 400 }) }
      const temp = `${file}.${randomBytes(8).toString("hex")}.tmp`
      try {
        fs.writeFileSync(temp, JSON.stringify({
          roots: next,
          targets: resolved,
          allowUntracked: nextAllowUntracked,
          allowUntrackedTargets: nextAllowUntrackedTargets,
        }), { mode: 0o600, flag: "wx" })
        fs.renameSync(temp, file)
      } finally { fs.rmSync(temp, { force: true }) }
      roots = next
      allowUntracked = nextAllowUntracked
      allowUntrackedTargets = nextAllowUntrackedTargets
      targets = resolved
      revision = randomBytes(16).toString("hex")
    },
  }
}
