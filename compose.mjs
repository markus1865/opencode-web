import fs from "node:fs"
import path from "node:path"

const INCLUDE = /<!--\s*include\s+([^\s]+)\s*-->/g

function readWithin(base, name) {
  const root = path.resolve(base)
  const file = path.resolve(root, name)
  if (file !== root && !file.startsWith(root + path.sep)) {
    throw new Error(`Path escapes the public directory: ${name}`)
  }
  return fs.readFileSync(file, "utf8")
}

export function composeApp(publicDir) {
  const jsDir = path.join(publicDir, "js")
  const manifest = JSON.parse(readWithin(jsDir, "app.parts.json"))
  if (!Array.isArray(manifest) || !manifest.length) {
    throw new Error("The app parts manifest is empty")
  }
  return (
    manifest
      .map((name) => {
        if (!/^parts\/[A-Za-z0-9._-]+\.js$/.test(name)) {
          throw new Error(`Invalid app part name: ${name}`)
        }
        const body = readWithin(jsDir, name)
        return `// ---- part: ${name} ----\n${body.trimEnd()}\n`
      })
      .join("\n") + "\n"
  )
}

export function composeIndex(publicDir) {
  const shell = readWithin(publicDir, "index.html")
  return (
    shell.replace(INCLUDE, (_, name) => {
      if (!/^partials\/[A-Za-z0-9._-]+\.html$/.test(name)) {
        throw new Error(`Invalid page include: ${name}`)
      }
      return readWithin(publicDir, name).trimEnd()
    }) + "\n"
  )
}
