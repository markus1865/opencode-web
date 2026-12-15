import fs from "node:fs"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

// Checks internal Markdown links and heading anchors. External links are
// out of scope. The checker needs no dependency and no network access.
function stripInline(text) {
  return text
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<[^>]*>/g, "")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]*)\]\[[^\]]*\]/g, "$1")
    .replace(/(\*\*|__)([\s\S]*?)\1/g, "$2")
    .replace(/(\*|_)([\s\S]*?)\1/g, "$2")
    .replace(/`+([^`]*)`+/g, "$1")
    .replace(/~~([^~]*)~~/g, "$1")
    .replace(/\\([\\`*{}\[\]()#+\-.!_>])/g, "$1")
    .trim()
}

export function slugifyHeading(text) {
  return stripInline(text)
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\p{Pc}\s-]/gu, "")
    .trim()
    .replace(/\s+/g, "-")
}

export function headingSlugs(markdown) {
  const slugs = new Map()
  const counts = new Map()
  for (const match of markdown.matchAll(/^(#{1,6})\s+(.+?)\s*#*\s*$/gm)) {
    const base = slugifyHeading(match[2])
    const seen = counts.get(base) || 0
    counts.set(base, seen + 1)
    slugs.set(seen ? `${base}-${seen}` : base, true)
  }
  return slugs
}

export function extractLinks(markdown) {
  const links = []
  for (const match of markdown.matchAll(/!?\[[^\]]*\]\(([^)]+)\)/g)) {
    const raw = match[1].trim().replace(/^<([^>]*)>$/, "$1")
    const target = raw.split(/\s+/)[0]
    if (!target) continue
    links.push({ target, line: markdown.slice(0, match.index).split("\n").length })
  }
  return links
}

export function collectMarkdownFiles(root) {
  const files = []
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === ".git" || entry.name === "node_modules") continue
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (entry.isFile() && entry.name.endsWith(".md")) files.push(full)
    }
  }
  walk(path.resolve(root))
  return files.sort()
}

function isExternal(target) {
  return /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(target) || target.startsWith("//")
}

export function checkLinks(root) {
  const base = path.resolve(root)
  const files = collectMarkdownFiles(base)
  const slugsByFile = new Map()
  const slugsFor = (file) => {
    if (!slugsByFile.has(file)) slugsByFile.set(file, headingSlugs(fs.readFileSync(file, "utf8")))
    return slugsByFile.get(file)
  }
  const errors = []
  let checked = 0
  for (const file of files) {
    const markdown = fs.readFileSync(file, "utf8")
    const relative = path.relative(base, file)
    for (const { target, line } of extractLinks(markdown)) {
      if (isExternal(target) || target.startsWith("/")) continue
      checked += 1
      let decoded = target
      try { decoded = decodeURIComponent(target) } catch { /* keep the raw target */ }
      const split = decoded.indexOf("#")
      const pathPart = split === -1 ? decoded : decoded.slice(0, split)
      const anchor = split === -1 ? "" : decoded.slice(split + 1)
      const resolved = pathPart ? path.resolve(path.dirname(file), pathPart) : file
      if (!fs.existsSync(resolved)) {
        errors.push(`${relative}:${line}: missing target ${target}`)
        continue
      }
      if (!anchor) continue
      let targetFile = null
      if (fs.statSync(resolved).isDirectory()) {
        const readme = path.join(resolved, "README.md")
        if (fs.existsSync(readme)) targetFile = readme
      } else if (resolved.endsWith(".md")) {
        targetFile = resolved
      }
      if (targetFile && !slugsFor(targetFile).has(anchor)) {
        errors.push(`${relative}:${line}: missing anchor ${target}`)
      }
    }
  }
  return { files: files.length, checked, errors }
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
if (isMain) {
  const root = process.argv[2] || path.dirname(path.dirname(fileURLToPath(import.meta.url)))
  const result = checkLinks(root)
  for (const error of result.errors) console.error(error)
  if (result.errors.length) {
    console.error(`check-links: ${result.errors.length} broken internal link(s) in ${result.files} files`)
    process.exitCode = 1
  } else {
    console.log(`check-links: ${result.checked} internal links in ${result.files} files are valid`)
  }
}
