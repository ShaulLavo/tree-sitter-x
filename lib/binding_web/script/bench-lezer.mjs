// Run from lib/binding_web after building the CLI and web package. All timed code comes from
// the same minified browser bundles whose transfer costs we report.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { cpus, tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { Worker } from 'node:worker_threads';
import { once } from 'node:events';
import { roundOrder, trial } from './bench/trial.mjs';
import { parseArgs } from 'node:util';
import { brotliCompressSync, gzipSync } from 'node:zlib';
import { buildSync } from 'esbuild';

const { values } = parseArgs({ options: {
  rounds: { type: 'string', default: '6' },
  edits: { type: 'string', default: '12' },
  units: { type: 'string', default: '1048576' },
  corpus: { type: 'string', multiple: true },
  file: { type: 'string', multiple: true },
  browser: { type: 'string' },
  executable: { type: 'string' },
  sizes: { type: 'boolean' },
  cold: { type: 'boolean' },
  chunked: { type: 'boolean' },
  grammar: { type: 'string' },
  baseline: { type: 'string' },
  'baseline-grammar': { type: 'string' },
} });

const require = createRequire(import.meta.url);
const rounds = Number(values.rounds);
const edits = Number(values.edits);
const units = Number(values.units);
const cycle = values.baseline ? 6 : 2;
assert(Number.isSafeInteger(rounds) && rounds > 0 && rounds % cycle === 0,
  `Use a positive multiple of ${cycle} rounds to balance engine order`);
assert(Number.isInteger(edits) && edits > 0 && Number.isSafeInteger(units) && units > 0);
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const read = file => readFileSync(file, 'utf8');

// Singapore bench/compare/fixture.mjs at dd46c56. Sizes are UTF-16 units.
// The final block can be truncated, including in the realistic fixture.
const samples = {
  repeated: 'export const value: number = 123; // deterministic TypeScript fixture\n',
  realistic: 'export function total(items: readonly { price: number; count: number }[]): number {\n  return items.reduce((sum, item) => sum + item.price * item.count, 0);\n}\n',
  unicode: 'export const привет = "🙂 café 日本語"; // λ 😀\n',
  'long-line': 'export const values = [' + '123, '.repeat(209710) + '];\n',
  malformed: 'export const broken: number = ;\nconst value = (1 + );\n',
};

function mixedLines() {
  const lines = Array.from({ length: 96 }, (_, i) =>
    'export const item' + i + ' = "' + 'x'.repeat(i) + '"\n');
  const output = [];
  let state = 451;
  let remaining = units;
  while (remaining > 0) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    const line = lines[Math.floor(state / 2 ** 32 * lines.length)];
    output.push(line.slice(0, remaining));
    remaining -= line.length;
  }
  return output.join('');
}

function fixture(name) {
  if (name === 'mixed') return mixedLines();
  if (name === 'source') {
    return readdirSync('src').sort().filter(file => file.endsWith('.ts'))
      .map(file => read('src/' + file)).join('\n');
  }
  if (!Object.hasOwn(samples, name)) throw new RangeError('Unknown corpus ' + name);
  const line = samples[name];
  const text = line.repeat(Math.ceil(units / line.length)).slice(0, units);
  return /[\uD800-\uDBFF]$/.test(text) ? text.slice(0, -1) + ' ' : text;
}

function bundle(contents, resolveDir = process.cwd()) {
  const build = buildSync({
    stdin: { contents, resolveDir },
    platform: 'browser', format: 'esm', bundle: true, minify: true, write: false, target: 'es2022',
    metafile: true,
  });
  assert.equal(build.outputFiles.length, 1);
  assert.deepEqual(Object.values(build.metafile.outputs)[0].imports, []);
  return Buffer.from(build.outputFiles[0].contents);
}

function size(bytes) {
  return {
    raw: bytes.length,
    gzip: gzipSync(bytes, { level: 9 }).length,
    brotli: brotliCompressSync(bytes).length,
    sha256: sha256(bytes),
  };
}

// Build the pinned grammar in a scratch directory with this checkout's
// ordinary generator and Wasm toolchain. Leave node_modules untouched.
function buildGrammar() {
  const dir = mkdtempSync(join(tmpdir(), 'ts-grammar-'));
  const pkg = dirname(require.resolve('tree-sitter-typescript/package.json'));
  const cli = resolve('../../target/release/tree-sitter' + (process.platform === 'win32' ? '.exe' : ''));
  const cwd = join(dir, 'typescript');
  try {
    for (const path of ['tree-sitter.json', 'common', 'typescript/src']) {
      cpSync(join(pkg, path), join(dir, path), { recursive: true });
    }
    execFileSync(cli, ['generate', 'src/grammar.json', '--abi=latest'], { cwd });
    execFileSync(cli, ['build', '--wasm', '-o', 'grammar.wasm'], { cwd });
    return readFileSync(join(cwd, 'grammar.wasm'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// Resolve the public package root from a consumer so browser field mappings,
// licensing and tree-shaking apply just as they do to the Lezer bundle.
function publicBundle(path) {
  const root = mkdtempSync(join(tmpdir(), 'ts-consumer-'));
  const pkg = join(root, 'node_modules', '@shaulavo', 'web-tree-sitter-x');
  try {
    mkdirSync(pkg, { recursive: true });
    copyFileSync(join(path, 'package.json'), join(pkg, 'package.json'));
    copyFileSync(join(path, 'web-tree-sitter.js'), join(pkg, 'web-tree-sitter.js'));
    return bundle("export {Parser, Language, Query, Edit} from '@shaulavo/web-tree-sitter-x'", root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const moduleUrl = bytes => 'data:text/javascript;base64,' + bytes.toString('base64');
// Imports are cached by URL, and each module holds one initialized runtime. Builds
// can differ only in their Wasm, so the name gives every engine its own module.
const engineUrl = (name, js) => moduleUrl(Buffer.concat([js, Buffer.from('\n// ' + name)]));
const lezer = bundle(`
export { parser } from '@lezer/javascript';
export { TreeFragment } from '@lezer/common';
export { classHighlighter, highlightTree } from '@lezer/highlight';
`);
const grammar = values.grammar ? readFileSync(values.grammar) : buildGrammar();
const query = ['typescript', 'javascript'].map(name =>
  read(`../../test/highlight-compat/vendor/baselines/queries/${name}-highlights.scm`)).join('\n');
const sizes = { lezer: { total: size(lezer) } };
const engines = [{ name: 'lezer', url: moduleUrl(lezer) }];

function addTreeSitter(name, path, language) {
  const js = publicBundle(path);
  const wasm = readFileSync(join(path, 'web-tree-sitter.wasm'));
  const files = { js: size(js), wasm: size(wasm), grammar: size(language), query: size(Buffer.from(query)) };
  const total = {};
  for (const key of ['raw', 'gzip', 'brotli']) {
    total[key] = Object.values(files).reduce((sum, part) => sum + part[key], 0);
  }
  sizes[name] = { ...files, total };
  engines.push({ name, url: engineUrl(name, js), runtime: Uint8Array.from(wasm), grammar: Uint8Array.from(language), query });
}

addTreeSitter('treeSitterX', '.', grammar);
if (values.baseline) {
  const original = values['baseline-grammar'];
  addTreeSitter('baseline', values.baseline, original ? readFileSync(original) : grammar);
}

function median(values) {
  const ordered = values.toSorted((a, b) => a - b);
  const mid = Math.floor(ordered.length / 2);
  return (ordered[mid] + ordered[ordered.length - 1 - mid]) / 2;
}

function summarize(rows, key) {
  const samples = rows.map(row => row.samples[key]);
  const medianMs = median(samples.map(pair => pair.wallMs));
  const summary = { medianMs: Number(medianMs.toFixed(4)) };
  if (samples[0].cpuMs === undefined) return summary;
  const cpu = samples.reduce((sum, pair) => sum + pair.cpuMs, 0) / samples.length;
  return { ...summary, meanCpuMs: Number(cpu.toFixed(4)) };
}

async function coldPair(text, measure) {
  const rows = [];
  for (let i = 0; i < rounds; i++) {
    const order = roundOrder(engines, i);
    for (const engine of order) rows.push(await measure({ engine, text, chunked: values.chunked }));
  }
  return rows;
}

async function nodeFirstUse(input) {
  const worker = new Worker(new URL('./bench/worker.mjs', import.meta.url), { workerData: input });
  try {
    return (await once(worker, 'message'))[0];
  } finally {
    await worker.terminate();
  }
}

async function compare(name, text, measure) {
  const results = values.cold ? await coldPair(text, measure) : await measure({ engines, text, rounds, edits, chunked: values.chunked });
  const summary = {};
  for (const { name: engine } of engines) {
    const rows = results.filter(r => r.engine === engine);
    assert.equal(rows.length, rounds);
    for (const row of rows) assert.deepEqual(row.result, rows[0].result);
    const metrics = Object.keys(rows[0].samples);
    summary[engine] = Object.fromEntries(metrics.map(key => [key, summarize(rows, key)]));
  }
  if (values.baseline) {
    const output = engine => results.find(row => row.engine === engine).result;
    assert.deepEqual(output('treeSitterX'), output('baseline'), 'Tree-sitter output changed');
  }
  console.error(name, text.length, JSON.stringify(summary));
  return { name, units: text.length, sha256: sha256(text), summary, results };
}

async function runCases(report, measure) {
  const defaults = values.file ? [] : [...Object.keys(samples), 'mixed', 'source'];
  const names = values.corpus ?? defaults;
  for (const name of names) report.cases.push(await compare(name, fixture(name), measure));
  for (const path of values.file ?? []) report.cases.push(await compare(path, read(path), measure));
}

async function browserTrial({ url, input }) {
  const runtime = await import(url);
  if (input.engine) return runtime.firstUse(input);
  return runtime.trial(input);
}

async function browserFirstUse(browser, url, input) {
  const page = await browser.newPage();
  try {
    return await page.evaluate(browserTrial, { url, input });
  } finally {
    await page.close();
  }
}

async function browserCases(report, name) {
  assert(['chromium', 'firefox', 'webkit'].includes(name), 'Unknown browser');
  const playwright = await import('playwright-core');
  const browser = await playwright[name].launch({ executablePath: values.executable });
  try {
    report.browser = { name, version: browser.version() };
    const url = moduleUrl(readFileSync('script/bench/trial.mjs'));
    if (values.cold) return await runCases(report, browserFirstUse.bind(null, browser, url));
    const page = await browser.newPage();
    await runCases(report, input => page.evaluate(browserTrial, { url, input }));
  } finally {
    await browser.close();
  }
}

const paths = [
  require.resolve('@lezer/common'), require.resolve('@lezer/highlight'),
  require.resolve('@lezer/javascript'), require.resolve('@lezer/lr'),
];
const manifests = paths.map(path => join(dirname(path), '../package.json'));
manifests.push(require.resolve('tree-sitter-typescript/package.json'));
const versions = Object.fromEntries(manifests.map(path => {
  const { name, version } = JSON.parse(read(path));
  return [name, version];
}));
const report = {
  node: process.version, cpu: cpus()[0].model, platform: process.platform,
  architecture: process.arch, versions, sizes, rounds, cold: Boolean(values.cold),
  input: values.chunked ? 'chunks' : 'string', edits, cases: [],
};
if (!values.sizes && values.browser) await browserCases(report, values.browser);
if (!values.sizes && !values.browser) await runCases(report, values.cold ? nodeFirstUse : trial);
console.log(JSON.stringify(report));
