import { execFileSync } from 'node:child_process'
import { dirname, join, normalize, relative, resolve } from 'node:path'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
// Statements only: the extraction tests build fixture modules from import text inside strings.
const IMPORT = /^\s*(?:import|export)\b[^'\n]*\bfrom '(\.{1,2}\/[^']+)'/gm

/** Files git would put in a fresh clone, relative to the harness root. */
function tracked(): { readonly harness: Set<string>; readonly all: Set<string> } {
  const repoRoot = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: ROOT, encoding: 'utf8' }).trim()
  const harnessListing = execFileSync('git', ['ls-files', '-z', '--', '.'], { cwd: ROOT, encoding: 'utf8' })
  const repoListing = execFileSync('git', ['ls-files', '-z', '--full-name', '--', ':/'], { cwd: ROOT, encoding: 'utf8' })
  const harness = new Set(harnessListing.split('\0').filter(Boolean).map((path) => normalize(path)))
  const all = new Set(
    repoListing
      .split('\0')
      .filter(Boolean)
      .map((path) => normalize(relative(ROOT, resolve(repoRoot, path)))),
  )
  const generated = JSON.parse(readFileSync(join(ROOT, 'generated-inputs.json'), 'utf8')) as {
    readonly inputs: readonly { readonly path: string }[]
  }
  for (const input of generated.inputs) all.add(normalize(input.path))
  return { harness, all }
}

describe('the committed tree', () => {
  it('holds every file a tracked source imports by relative path', () => {
    const { harness, all } = tracked()
    const missing = [...harness]
      .filter((path) => /\.(ts|mjs)$/.test(path))
      .flatMap((path) =>
        [...readFileSync(join(ROOT, path), 'utf8').matchAll(IMPORT)]
          .map((match) => normalize(join(dirname(path), match[1] ?? '')))
          .filter((target) => !all.has(target))
          .map((target) => `${path} imports ${target}, which git does not track`),
      )
    expect(missing).toEqual([])
  })
})
