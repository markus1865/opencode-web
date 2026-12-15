import fs from "node:fs"
import path from "node:path"
import { randomBytes } from "node:crypto"
import { readPrivateCredential } from "./source-viewer.mjs"

function normalizedRoots(roots) {
  if (!Array.isArray(roots) || roots.length > 128) throw new Error("Use a list of at most 128 directories")
  return roots.map((root) => {
    if (typeof root !== "string" || !path.isAbsolute(root) || /[\x00-\x1f\x7f]/.test(root) || root.split(path.sep).includes("..")) {
      throw new Error("Each source directory must be an absolute single-line path without '..'")
    }
    return path.resolve(root)
  }).filter((root, index, list) => list.indexOf(root) === index)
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
  let targets
  try {
    const saved = JSON.parse(readPrivateCredential(file, 65536))
    roots = normalizedRoots(saved.roots)
    // Older saved lists have no approved targets; keep them inactive until saved again.
    targets = Array.isArray(saved.targets) && saved.targets.length === roots.length ? saved.targets : []
  } catch (error) {
    if (error.code !== "ENOENT") throw error
    roots = normalizedRoots(defaults)
    targets = roots.map((root) => { try { return resolveRoot(root) } catch { return null } })
  }
  let revision = randomBytes(16).toString("hex")
  return {
    settings: () => ({ roots: [...roots], inactive: inspectRoots(roots, targets).inactive, revision }),
    activeRoots: () => inspectRoots(roots, targets).active,
    update(value, expectedRevision) {
      if (expectedRevision !== revision) throw Object.assign(new Error("Source directories changed; reload settings and try again"), { status: 409 })
      let next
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
      } catch (error) { throw Object.assign(error, { status: 400 }) }
      const temp = `${file}.${randomBytes(8).toString("hex")}.tmp`
      try {
        fs.writeFileSync(temp, JSON.stringify({ roots: next, targets: resolved }), { mode: 0o600, flag: "wx" })
        fs.renameSync(temp, file)
      } finally { fs.rmSync(temp, { force: true }) }
      roots = next
      targets = resolved
      revision = randomBytes(16).toString("hex")
    },
  }
}
