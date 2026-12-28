import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const web = fileURLToPath(new URL('..', import.meta.url));
const old = new Date('2020-01-01');
const manifest: unknown = JSON.parse(readFileSync(join(web, 'package.json'), 'utf8'));
assert(manifest && typeof manifest === 'object' && 'files' in manifest);
assert(Array.isArray(manifest.files));
const artifacts = manifest.files.map((file: unknown) => {
  assert(typeof file === 'string');
  return file;
});

let scratch: string;
beforeEach(() => { scratch = mkdtempSync(join(tmpdir(), 'tree-sitter-package-scripts-')); });
afterEach(() => { rmSync(scratch, { recursive: true, force: true }); });

function run(script: string, cwd: string) {
  return spawnSync(process.execPath, [script], { cwd, encoding: 'utf8', timeout: 20_000 });
}

it('rejects incomplete three-engine benchmark cycles before building the grammar', () => {
  const result = spawnSync(process.execPath, [
    join(web, 'script/bench-lezer.mjs'), '--baseline', '.', '--rounds', '4',
  ], { cwd: scratch, encoding: 'utf8', timeout: 20_000 });
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('positive multiple of 6 rounds');
});

// The baseline differs from this build only in its Wasm, which cannot compile.
// Results for it would come from another engine's runtime.
it.each([{ mode: 'warm', flags: [] }, { mode: 'cold', flags: ['--cold'] }])(
  'loads the baseline runtime in a $mode benchmark with identical JavaScript', ({ flags }) => {
    for (const file of ['package.json', 'web-tree-sitter.js']) cpSync(join(web, file), join(scratch, file));
    writeFileSync(join(scratch, 'web-tree-sitter.wasm'), 'invalid wasm');
    const result = spawnSync(process.execPath, [
      'script/bench-lezer.mjs', '--baseline', scratch,
      '--grammar', '../../target/release/tree-sitter-typescript.wasm',
      '--corpus', 'repeated', '--units', '1024', '--edits', '1', ...flags,
    ], { cwd: web, encoding: 'utf8', timeout: 60_000 });
    expect(result.stderr).toContain('WebAssembly.compile(): expected magic word');
    expect(result.stdout).toBe('');
    expect(result.status).toBe(1);
  }, 60_000);

describe('web bundle subprocess', () => {
  it('fails when the real bundler cannot resolve its entry point', () => {
    const result = run(join(web, 'script/build.ts'), scratch);
    expect(result.error).toBeUndefined();
    expect(result.stderr).toContain('Could not resolve "src/index.ts"');
    expect(result.status).toBe(1);
  });

  it('preserves the copy error when the runtime Wasm is missing', () => {
    mkdirSync(join(scratch, 'src'));
    writeFileSync(join(scratch, 'src/index.ts'), 'export const value = 1;');
    const result = run(join(web, 'script/build.ts'), scratch);
    expect(result.error).toBeUndefined();
    expect(result.stderr).toContain('ENOENT');
    expect(result.stderr).toContain('lib/web-tree-sitter.wasm');
    expect(result.status).toBe(1);
  });
});

function setTime(file: string, time: Date) {
  utimesSync(file, time, time);
}

function fixture() {
  const pkg = join(scratch, 'lib/binding_web');
  for (const relative of ['src', 'script', 'tsconfig.json', 'package.json', 'bun.lock', 'lib/tree-sitter.c', 'lib/wasm-allocator.c', 'lib/exports.txt', 'lib/extra-exports.txt', 'lib/wasm-memory.d.ts', 'lib/web-tree-sitter.d.ts', '../src', '../include', '../../crates/xtask/src/build_wasm.rs', '../../crates/loader/wasi-sdk-version', '../../crates/loader/binaryen-version']) {
    const target = join(pkg, relative);
    mkdirSync(dirname(target), { recursive: true });
    cpSync(join(web, relative), target, { recursive: true });
  }
  for (const artifact of artifacts) {
    const target = join(pkg, artifact);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, 'artifact');
    setTime(target, new Date(Date.now() + 60_000));
  }
  return pkg;
}

function check(pkg: string) {
  return run(join(pkg, 'script/check-artifacts-fresh.ts'), pkg);
}

describe('package freshness', () => {
  it('accepts fresh artifacts', () => {
    const pkg = fixture();
    expect(check(pkg).status).toBe(0);
  });

  it.each(artifacts)('rejects the missing advertised artifact %s', artifact => {
    const pkg = fixture();
    rmSync(join(pkg, artifact));
    expect(check(pkg).status).not.toBe(0);
  });

  it.each(artifacts)('rejects the stale advertised artifact %s', artifact => {
    const pkg = fixture();
    setTime(join(pkg, artifact), old);
    expect(check(pkg).status).not.toBe(0);
  });

  it.each(['../src/wasm-stdlib/libc/string/strcmp.c', 'src/nested/input.ts', '../include/tree_sitter/nested/input.h'])('rejects changed nested input %s', inputPath => {
    const pkg = fixture();
    const input = join(pkg, inputPath);
    mkdirSync(dirname(input), { recursive: true });
    writeFileSync(input, 'changed input');
    setTime(input, new Date(Date.now() + 120_000));
    expect(check(pkg).status).not.toBe(0);
  });

  it('rejects a missing required source directory', () => {
    const pkg = fixture();
    rmSync(join(pkg, '../include'), { recursive: true });
    expect(check(pkg).status).not.toBe(0);
  });

  it('rejects a missing explicit build input', () => {
    const pkg = fixture();
    rmSync(join(pkg, 'lib/exports.txt'));
    expect(check(pkg).status).not.toBe(0);
  });

  it('rejects deletion of a nested input through its parent directory timestamp', () => {
    const pkg = fixture();
    const input = join(pkg, '../src/wasm-stdlib/libc/string/strcmp.c');
    rmSync(input);
    setTime(dirname(input), new Date(Date.now() + 120_000));
    expect(check(pkg).status).not.toBe(0);
  });

  it('requires export targets even when they are absent from the files list', () => {
    const pkg = fixture();
    const packageFile = join(pkg, 'package.json');
    assert('exports' in manifest);
    writeFileSync(packageFile, JSON.stringify({ ...manifest, exports: { '.': manifest.exports, './extra': './nested/extra.js' } }));
    setTime(packageFile, old);
    expect(check(pkg).status).not.toBe(0);
  });

  it('requires the types target even when it is absent from files and exports', () => {
    const pkg = fixture();
    const packageFile = join(pkg, 'package.json');
    writeFileSync(packageFile, JSON.stringify({ ...manifest, types: 'nested/extra.d.ts' }));
    setTime(packageFile, old);
    expect(check(pkg).status).not.toBe(0);
  });

  it('rejects a directory in place of an advertised artifact', () => {
    const pkg = fixture();
    const output = join(pkg, 'debug/web-tree-sitter.cjs');
    rmSync(output);
    mkdirSync(output);
    setTime(output, new Date(Date.now() + 60_000));
    expect(check(pkg).status).not.toBe(0);
  });
});
