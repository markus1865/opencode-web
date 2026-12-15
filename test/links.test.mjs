import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { checkLinks, headingSlugs, slugifyHeading } from "../scripts/check-links.mjs"

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))

test("heading slugs follow the GitHub anchor rule", () => {
  assert.equal(slugifyHeading("Local source viewer"), "local-source-viewer")
  assert.equal(slugifyHeading("Run"), "run")
  assert.equal(slugifyHeading("What's new in v1.2?"), "whats-new-in-v12")
  const slugs = headingSlugs("# Repeat\n\n## Repeat\n")
  assert.equal(slugs.has("repeat"), true)
  assert.equal(slugs.has("repeat-1"), true)
})

test("all internal links in the repository documents are valid", () => {
  const result = checkLinks(root)
  assert.deepEqual(result.errors, [])
  assert.ok(result.checked > 0, "the link scan missed every link")
})

test("a broken anchor and a missing file fail the check", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "opencode-web-links-"))
  try {
    fs.writeFileSync(path.join(dir, "README.md"), "# Title\n\n[bad](guide.md#nope) [missing](gone.md)\n")
    fs.writeFileSync(path.join(dir, "guide.md"), "# Guide\n")
    const result = checkLinks(dir)
    assert.equal(result.errors.length, 2)
    assert.match(result.errors[0], /missing anchor/)
    assert.match(result.errors[1], /missing target/)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
