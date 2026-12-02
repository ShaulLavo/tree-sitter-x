import { NONE } from './abi.ts';
import { ScopeCompatError } from './types.ts';
import type {
  CompileThemeOptions,
  ResolveThemeOptions,
  ScopeResult,
  StyledResult,
  VscodeThemeInput,
  VscodeTokenColor,
} from './types.ts';

const DEFAULT_COMPILE_STEPS = 4_000_000;
const DEFAULT_RESOLVE_STEPS = 4_000_000;
const DEFAULT_TRIE_NODES = 131_072;
const DEFAULT_CONTEXT_RULES = 262_144;
const DEFAULT_OWNED_BYTES = 32 * 1024 * 1024;
const DEFAULT_OUTPUT_BYTES = 8 * 1024 * 1024;
const MAX_PATH_CACHE_NODES = 16_384;
const VALID_ATOM = /^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*$/;

const FALLBACK_COLORS = Object.freeze({
  dark: Object.freeze({ foreground: '#bbbbbb', background: '#1e1e1e' }),
  light: Object.freeze({ foreground: '#333333', background: '#fffffe' }),
});

const FONT_BITS: ReadonlyMap<string, number> = new Map([
  ['italic', 1],
  ['bold', 2],
  ['underline', 4],
  ['strikethrough', 8],
  ['normal', 0],
  ['regular', 0],
  ['none', 0],
]);

interface ThemeContextEdge {
  readonly atom: string;
  readonly immediate: boolean;
}

/** @testonly Imported by test/highlight-compat via dist/theme.js. */
export interface ThemeRuleInput {
  readonly tail: string | null;
  readonly contexts: readonly ThemeContextEdge[];
  readonly rule: number;
  readonly alternative: number;
  readonly present: number;
  readonly foreground: number;
  readonly background: number;
  readonly fontMask: number;
}

interface ThemeMatchRecord {
  readonly present: number;
  readonly foreground: number;
  readonly background: number;
  readonly fontMask: number;
  readonly rule: number;
  readonly alternative: number;
}

interface ThemeEffectiveStyle {
  readonly foreground: number;
  readonly background: number;
  readonly fontMask: number;
}

interface Candidate extends ThemeMatchRecord {
  readonly depth: number;
  readonly contexts: readonly ThemeContextEdge[];
  readonly contextSize: number;
}

interface TrieNode {
  children: Map<string, TrieNode> | null;
  main: Candidate;
  contexts: readonly Candidate[];
  ownedContexts: boolean;
}

interface CompiledRule extends ThemeRuleInput {
  readonly contextSize: number;
}

interface PathCacheNode {
  readonly foreground: number;
  readonly background: number;
  readonly fontMask: number;
  children: Map<string, PathCacheNode> | null;
}

export interface CompiledThemeTrie {
  readonly root: TrieNode;
  readonly defaults: ThemeEffectiveStyle;
}

interface StepBudget {
  steps: number;
  readonly limit: number;
  readonly detail: number;
}

const EMPTY_CONTEXTS: readonly ThemeContextEdge[] = Object.freeze([]);
const EMPTY_CANDIDATES: readonly Candidate[] = Object.freeze([]);

const EMPTY_MAIN: Candidate = Object.freeze({
  present: 0,
  foreground: 0,
  background: 0,
  fontMask: 0,
  rule: NONE,
  alternative: NONE,
  depth: 0,
  contexts: EMPTY_CONTEXTS,
  contextSize: 0,
});

function chargeSteps(budget: StepBudget, count: number): void {
  if (count > budget.limit - budget.steps) {
    throw new ScopeCompatError(
      `Theme step budget exceeded (${budget.limit})`,
      2,
      budget.detail,
      budget.limit,
    );
  }
  budget.steps += count;
}

export function parseColorRgba(value: string): number {
  const trimmed = value.trim();
  if (!/^#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i.test(trimmed)) {
    throw new ScopeCompatError(`Invalid hex color: ${value}`, 3, 104);
  }
  const raw = trimmed.slice(1);
  const expanded = raw.length <= 4 ? Array.from(raw, ch => ch + ch).join('') : raw;
  const rgba = expanded.length === 6 ? `${expanded}ff` : expanded;
  return parseInt(rgba, 16) >>> 0;
}

function parseFontStyle(value: string): number {
  const trimmed = value.trim();
  if (!trimmed) return 0;
  let mask = 0;
  for (const word of trimmed.split(/\s+/)) {
    const bit = FONT_BITS.get(word.toLowerCase());
    if (bit === undefined) {
      throw new ScopeCompatError(`Unsupported fontStyle token: ${word}`, 1, 104);
    }
    mask |= bit;
  }
  return mask;
}

function parseSelector(selector: string): {
  readonly tail: string | null;
  readonly contexts: readonly ThemeContextEdge[];
} | undefined {
  if (!selector) return { tail: null, contexts: EMPTY_CONTEXTS };
  if (/[\t\r\n]|[*|&():/]/.test(selector)) return undefined;
  const parts = selector.split(/\s+/).filter(Boolean);
  if (parts.length === 0) return { tail: null, contexts: EMPTY_CONTEXTS };
  if (parts.includes('-')) return undefined;
  const tail = parts.pop()!;
  if (!tail || tail === '>' || parts[0] === '>') return undefined;
  const contexts: ThemeContextEdge[] = [];
  let immediate = false;
  parts.reverse();
  for (const part of parts) {
    if (part === '>') {
      if (immediate) return undefined;
      immediate = true;
      continue;
    }
    contexts.push({ atom: part, immediate });
    immediate = false;
  }
  if (!VALID_ATOM.test(tail) || contexts.some(edge => !VALID_ATOM.test(edge.atom))) return undefined;
  if (tail.split('.').some(part => part === 'hasOwnProperty' || part === '__proto__')) return undefined;
  return { tail, contexts };
}

function extractSelectors(scope: VscodeTokenColor['scope']): readonly string[] {
  if (scope === undefined || scope === '') return [''];
  if (typeof scope === 'string') {
    const stripped = scope.replace(/^,+/, '').replace(/,+$/, '');
    return stripped.split(',').map(item => item.trim());
  }
  const result: string[] = [];
  for (const item of scope) {
    if (typeof item === 'string') result.push(item.trim());
  }
  return result;
}

function isConcreteColor(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.toLowerCase() !== 'inherit';
}

function contextSizeOf(contexts: readonly ThemeContextEdge[]): number {
  let size = contexts.length;
  for (let i = 0; i < contexts.length; i++) {
    if (contexts[i].immediate) size++;
  }
  return size;
}

function nextContextToken(
  contexts: readonly ThemeContextEdge[],
  cursor: { index: number; marker: boolean },
): string {
  const edge = contexts[cursor.index];
  if (!cursor.marker && edge.immediate) {
    cursor.marker = true;
    return '>';
  }
  cursor.marker = false;
  cursor.index++;
  return edge.atom;
}

function compareContexts(
  a: readonly ThemeContextEdge[],
  aSize: number,
  b: readonly ThemeContextEdge[],
  bSize: number,
  budget: StepBudget,
): number {
  if (aSize !== bSize) {
    chargeSteps(budget, 1);
    return aSize - bSize;
  }
  const ac = { index: 0, marker: false };
  const bc = { index: 0, marker: false };
  for (let i = 0; i < aSize; i++) {
    chargeSteps(budget, 1);
    const av = nextContextToken(a, ac);
    const bv = nextContextToken(b, bc);
    if (av !== bv) return av < bv ? -1 : 1;
  }
  return 0;
}

function compareRules(a: CompiledRule, b: CompiledRule, budget: StepBudget): number {
  chargeSteps(budget, 1);
  if (a.tail !== b.tail) {
    if (a.tail === null) return -1;
    if (b.tail === null) return 1;
    return a.tail < b.tail ? -1 : 1;
  }
  const ctx = compareContexts(a.contexts, a.contextSize, b.contexts, b.contextSize, budget);
  if (ctx !== 0) return ctx;
  if (a.rule !== b.rule) return a.rule - b.rule;
  return a.alternative - b.alternative;
}

function overwriteCandidate(base: Candidate, rule: CompiledRule, depth: number): Candidate {
  return {
    foreground: rule.present & 1 ? rule.foreground : base.foreground,
    background: rule.present & 2 ? rule.background : base.background,
    fontMask: rule.present & 4 ? rule.fontMask : base.fontMask,
    present: base.present | rule.present,
    rule: rule.rule,
    alternative: rule.alternative,
    depth,
    contexts: base.contexts,
    contextSize: base.contextSize,
  };
}

function specificity(a: Candidate, b: Candidate, budget: StepBudget): number {
  if (a.depth !== b.depth) return a.depth - b.depth;
  const count = Math.min(a.contexts.length, b.contexts.length);
  for (let i = 0; i < count; i++) {
    chargeSteps(budget, 1);
    const diff = a.contexts[i].atom.length - b.contexts[i].atom.length;
    if (diff !== 0) return diff;
  }
  return a.contextSize - b.contextSize;
}

function scopeMatches(scopeName: string, atom: string): boolean {
  if (!scopeName.startsWith(atom)) return false;
  return scopeName.length === atom.length || scopeName.charCodeAt(atom.length) === 46;
}

function consumeParent(
  atom: string,
  immediate: boolean,
  parentNames: readonly string[],
  cursor: { index: number },
  budget: StepBudget,
): boolean {
  while (cursor.index >= 0) {
    chargeSteps(budget, 1);
    const matched = scopeMatches(parentNames[cursor.index], atom);
    cursor.index--;
    if (matched || immediate) return matched;
  }
  return false;
}

function parentsMatch(
  contexts: readonly ThemeContextEdge[],
  parentNames: readonly string[],
  parentLength: number,
  budget: StepBudget,
): boolean {
  const cursor = { index: parentLength - 1 };
  for (let i = 0; i < contexts.length; i++) {
    const edge = contexts[i];
    if (!consumeParent(edge.atom, edge.immediate, parentNames, cursor, budget)) return false;
  }
  return true;
}

interface CompileCounters {
  nodeCount: number;
  contextCount: number;
  ownedBytes: number;
  readonly maxTrieNodes: number;
  readonly maxContextRules: number;
  readonly maxOwnedBytes: number;
  readonly budget: StepBudget;
}

function chargeOwnedBytes(counters: CompileCounters, bytes: number): void {
  if (bytes > counters.maxOwnedBytes - counters.ownedBytes) {
    throw new ScopeCompatError(
      `Theme owned memory limit exceeded (${counters.maxOwnedBytes})`,
      2,
      115,
      counters.maxOwnedBytes,
    );
  }
  counters.ownedBytes += bytes;
}

function childTrieNode(parent: TrieNode, part: string, counters: CompileCounters): TrieNode {
  const existing = parent.children?.get(part);
  if (existing) return existing;
  if (counters.nodeCount >= counters.maxTrieNodes) {
    throw new ScopeCompatError(
      `Theme trie node limit exceeded (${counters.maxTrieNodes})`,
      2,
      113,
      counters.maxTrieNodes,
    );
  }
  const clonedContexts = parent.contexts.length;
  if (clonedContexts > counters.maxContextRules - counters.contextCount) {
    throw new ScopeCompatError(
      `Theme context rule limit exceeded (${counters.maxContextRules})`,
      2,
      114,
      counters.maxContextRules,
    );
  }
  chargeSteps(counters.budget, 1 + clonedContexts);
  chargeOwnedBytes(counters, 64 + clonedContexts * 48);
  counters.nodeCount++;
  counters.contextCount += clonedContexts;
  const child: TrieNode = {
    children: null,
    main: parent.main,
    contexts: parent.contexts,
    ownedContexts: false,
  };
  if (!parent.children) parent.children = new Map();
  parent.children.set(part, child);
  return child;
}

function insertContextCandidate(
  node: TrieNode,
  rule: CompiledRule,
  depth: number,
  counters: CompileCounters,
): void {
  const list = node.ownedContexts ? (node.contexts as Candidate[]) : node.contexts.slice();
  if (!node.ownedContexts) {
    node.contexts = list;
    node.ownedContexts = true;
  }
  for (let i = 0; i < list.length; i++) {
    if (compareContexts(list[i].contexts, list[i].contextSize, rule.contexts, rule.contextSize, counters.budget) === 0) {
      list[i] = overwriteCandidate(list[i], rule, depth);
      return;
    }
  }
  if (counters.contextCount >= counters.maxContextRules) {
    throw new ScopeCompatError(
      `Theme context rule limit exceeded (${counters.maxContextRules})`,
      2,
      114,
      counters.maxContextRules,
    );
  }
  chargeSteps(counters.budget, 1);
  chargeOwnedBytes(counters, 48);
  counters.contextCount++;
  const base: Candidate = { ...node.main, contexts: rule.contexts, contextSize: rule.contextSize };
  list.push(overwriteCandidate(base, rule, depth));
}

function insertTailRule(root: TrieNode, rule: CompiledRule, counters: CompileCounters): void {
  const tail = rule.tail!;
  let node = root;
  let start = 0;
  let depth = 0;
  while (start <= tail.length) {
    chargeSteps(counters.budget, 1);
    const dot = tail.indexOf('.', start);
    const end = dot < 0 ? tail.length : dot;
    node = childTrieNode(node, tail.slice(start, end), counters);
    depth++;
    start = end + 1;
  }
  if (rule.contexts.length === 0) {
    node.main = overwriteCandidate(node.main, rule, depth);
    return;
  }
  insertContextCandidate(node, rule, depth, counters);
}

/** @testonly Imported by test/highlight-compat via dist/theme.js. */
export function compileThemeRules(
  inputRules: readonly ThemeRuleInput[],
  options?: CompileThemeOptions,
): CompiledThemeTrie {
  const maxSteps = options?.maxSteps ?? DEFAULT_COMPILE_STEPS;
  const maxTrieNodes = options?.maxTrieNodes ?? DEFAULT_TRIE_NODES;
  const maxContextRules = options?.maxContextRules ?? DEFAULT_CONTEXT_RULES;
  const maxOwnedBytes = options?.maxOwnedBytes ?? DEFAULT_OWNED_BYTES;
  const budget: StepBudget = { steps: 0, limit: maxSteps, detail: 112 };
  chargeSteps(budget, 1);
  if (maxTrieNodes < 1) {
    throw new ScopeCompatError(`Theme trie node limit exceeded (${maxTrieNodes})`, 2, 113, maxTrieNodes);
  }
  const counters: CompileCounters = {
    nodeCount: 1,
    contextCount: 0,
    ownedBytes: 0,
    maxTrieNodes,
    maxContextRules,
    maxOwnedBytes,
    budget,
  };
  chargeOwnedBytes(counters, 64 + inputRules.length * 36);
  const rules: CompiledRule[] = Array.from(inputRules, rule => ({
    ...rule,
    contextSize: contextSizeOf(rule.contexts),
  }));
  rules.sort((a, b) => compareRules(a, b, budget));
  const root: TrieNode = { children: null, main: EMPTY_MAIN, contexts: EMPTY_CANDIDATES, ownedContexts: false };
  let defFg = 0x000000ff;
  let defBg = 0xffffffff;
  let defFont = 0;
  for (let i = 0; i < rules.length; i++) {
    chargeSteps(budget, 1);
    const rule = rules[i];
    if (rule.tail === null) {
      if (rule.present & 1) defFg = rule.foreground;
      if (rule.present & 2) defBg = rule.background;
      if (rule.present & 4) defFont = rule.fontMask;
      continue;
    }
    insertTailRule(root, rule, counters);
  }
  return { root, defaults: { foreground: defFg, background: defBg, fontMask: defFont } };
}

function findMatchingNode(root: TrieNode, scopeName: string, budget: StepBudget): TrieNode {
  let node = root;
  let start = 0;
  while (start <= scopeName.length && node.children) {
    chargeSteps(budget, 1);
    const dot = scopeName.indexOf('.', start);
    const end = dot < 0 ? scopeName.length : dot;
    const child = node.children.get(scopeName.slice(start, end));
    if (!child) break;
    node = child;
    start = end + 1;
  }
  return node;
}

/** @testonly Imported by test/highlight-compat via dist/theme.js. */
export function matchThemeStep(
  trie: CompiledThemeTrie,
  scopeName: string,
  parentNames: readonly string[],
  parentLength: number,
  maxSteps = DEFAULT_RESOLVE_STEPS,
): ThemeMatchRecord {
  const budget: StepBudget = { steps: 0, limit: maxSteps, detail: 116 };
  return matchThemeStepWithBudget(trie, scopeName, parentNames, parentLength, budget);
}

function matchThemeStepWithBudget(
  trie: CompiledThemeTrie,
  scopeName: string,
  parentNames: readonly string[],
  parentLength: number,
  budget: StepBudget,
): ThemeMatchRecord {
  chargeSteps(budget, 1);
  const node = findMatchingNode(trie.root, scopeName, budget);
  let best: Candidate | null = null;
  const contexts = node.contexts;
  for (let i = 0; i < contexts.length; i++) {
    chargeSteps(budget, 1);
    const candidate = contexts[i];
    if (best && specificity(candidate, best, budget) <= 0) continue;
    if (parentsMatch(candidate.contexts, parentNames, parentLength, budget)) best = candidate;
  }
  if (!best || specificity(node.main, best, budget) > 0) best = node.main;
  return best;
}

function checkThemeOutputSize(nodes: number, maxOutputBytes: number): void {
  if (nodes > Math.floor(maxOutputBytes / 12)) {
    throw new ScopeCompatError(
      `Theme output limit exceeded (${maxOutputBytes})`,
      2,
      117,
      maxOutputBytes,
    );
  }
}

/** @testonly Imported by test/highlight-compat via dist/theme.js. */
export function resolveThemePathTree(
  trie: CompiledThemeTrie,
  parents: readonly number[],
  scopeNames: readonly string[],
  options?: ResolveThemeOptions,
): readonly ThemeEffectiveStyle[] {
  const count = parents.length;
  const maxOutputBytes = options?.maxOutputBytes ?? DEFAULT_OUTPUT_BYTES;
  checkThemeOutputSize(count, maxOutputBytes);
  const budget: StepBudget = { steps: 0, limit: options?.maxSteps ?? DEFAULT_RESOLVE_STEPS, detail: 116 };
  const styles: ThemeEffectiveStyle[] = [];
  const nameStack: string[] = [];
  for (let i = 0; i < count; i++) {
    chargeSteps(budget, 1);
    if (i === 0) {
      styles.push(Object.freeze({ ...trie.defaults }));
      continue;
    }
    const parentId = parents[i];
    const parentStyle = styles[parentId];
    let depth = 0;
    let cursor = parentId;
    while (cursor > 0) {
      chargeSteps(budget, 1);
      nameStack[depth++] = scopeNames[cursor];
      cursor = parents[cursor];
    }
    chargeSteps(budget, Math.floor(depth / 2));
    for (let left = 0, right = depth - 1; left < right; left++, right--) {
      const swap = nameStack[left];
      nameStack[left] = nameStack[right];
      nameStack[right] = swap;
    }
    const matched = matchThemeStepWithBudget(trie, scopeNames[i], nameStack, depth, budget);
    styles.push(Object.freeze({
      foreground: matched.present & 1 ? matched.foreground : parentStyle.foreground,
      background: matched.present & 2 ? matched.background : parentStyle.background,
      fontMask: matched.present & 4 ? matched.fontMask : parentStyle.fontMask,
    }));
  }
  return Object.freeze(styles);
}

function appendTokenRule(
  rules: ThemeRuleInput[],
  ruleIndex: number,
  entry: VscodeTokenColor,
): void {
  const settings = entry.settings;
  if (!settings) return;
  const hasFg = isConcreteColor(settings.foreground);
  const hasBg = isConcreteColor(settings.background);
  const hasFont = typeof settings.fontStyle === 'string';
  if (!hasFg && !hasBg && !hasFont) return;
  const fg = hasFg ? parseColorRgba(settings.foreground) : 0;
  const bg = hasBg ? parseColorRgba(settings.background) : 0;
  const fontMask = hasFont ? parseFontStyle(settings.fontStyle!) : 0;
  const present = (hasFg ? 1 : 0) | (hasBg ? 2 : 0) | (hasFont ? 4 : 0);
  const selectors = extractSelectors(entry.scope);
  let alternative = 0;
  for (const selector of selectors) {
    const parsed = parseSelector(selector);
    if (!parsed) continue;
    rules.push({
      tail: parsed.tail,
      contexts: parsed.contexts,
      rule: ruleIndex,
      alternative: alternative++,
      present,
      foreground: fg,
      background: bg,
      fontMask,
    });
  }
}

function mergeThemeLayers(layers: readonly VscodeThemeInput[]): {
  readonly defaultForeground: string;
  readonly defaultBackground: string;
  readonly tokenColors: readonly VscodeTokenColor[];
} {
  let themeType: 'dark' | 'light' = 'dark';
  let editorFg: string | undefined;
  let editorBg: string | undefined;
  let fg: string | undefined;
  let bg: string | undefined;
  const tokenColors: VscodeTokenColor[] = [];
  for (const layer of layers) {
    if (layer.type === 'light' || layer.type === 'dark') themeType = layer.type;
    if (typeof layer.fg === 'string') fg = layer.fg;
    if (typeof layer.bg === 'string') bg = layer.bg;
    const colors = layer.colors;
    if (colors && typeof colors['editor.foreground'] === 'string') editorFg = colors['editor.foreground'];
    if (colors && typeof colors['editor.background'] === 'string') editorBg = colors['editor.background'];
    const entries = layer.settings ?? layer.tokenColors;
    if (entries) {
      for (const entry of entries) tokenColors.push(entry);
    }
  }
  const fallback = FALLBACK_COLORS[themeType];
  return {
    defaultForeground: editorFg ?? fg ?? fallback.foreground,
    defaultBackground: editorBg ?? bg ?? fallback.background,
    tokenColors,
  };
}

function parseVscodeRules(input: VscodeThemeInput | readonly VscodeThemeInput[]): readonly ThemeRuleInput[] {
  const layers = Array.isArray(input) ? input : [input];
  if (layers.length === 0) throw new ScopeCompatError('At least one theme layer is required', 3, 100);
  const merged = mergeThemeLayers(layers);
  const rules: ThemeRuleInput[] = [{
    tail: null,
    contexts: EMPTY_CONTEXTS,
    rule: 0,
    alternative: 0,
    present: 3,
    foreground: parseColorRgba(merged.defaultForeground),
    background: parseColorRgba(merged.defaultBackground),
    fontMask: 0,
  }];
  let ruleIndex = 1;
  for (const entry of merged.tokenColors) {
    const before = rules.length;
    appendTokenRule(rules, ruleIndex, entry);
    if (rules.length > before) ruleIndex++;
  }
  return rules;
}

function validScopeName(scopes: readonly string[], scopeId: number): string {
  const name = scopes[scopeId];
  if (!name || /[\x00-\x20\x7f]/.test(name)) {
    throw new ScopeCompatError(`Invalid scope name at index ${scopeId}`, 3, 105, scopeId);
  }
  return name;
}

function coalesceSegments(src: Uint32Array, pathToStyle: Uint32Array): Uint32Array {
  const out = new Uint32Array(src.length);
  let write = 0;
  for (let i = 0; i < src.length; i += 3) {
    const from = src[i];
    const to = src[i + 1];
    const styleId = pathToStyle[src[i + 2]];
    if (write > 0 && out[write - 2] === from && out[write - 1] === styleId) {
      out[write - 2] = to;
      continue;
    }
    out[write++] = from;
    out[write++] = to;
    out[write++] = styleId;
  }
  return write === out.length ? out : out.subarray(0, write).slice();
}

function prefixTreeCount(paths: readonly (readonly number[])[], scopes: readonly string[], budget: StepBudget): number {
  if (paths.length === 0) return 0;
  const prefixes = new Map<string, number>();
  let count = 1;
  for (let i = 0; i < paths.length; i++) {
    const path = paths[i];
    chargeSteps(budget, 1 + path.length);
    let parent = 0;
    for (let j = 0; j < path.length; j++) {
      const name = validScopeName(scopes, path[j]);
      const key = `${parent}\0${name}`;
      let id = prefixes.get(key);
      if (id === undefined) {
        id = count++;
        prefixes.set(key, id);
      }
      parent = id;
    }
  }
  return count;
}

export class ScopeTheme {
  readonly #trie: CompiledThemeTrie;
  readonly defaultForegroundRgba: number;
  readonly defaultBackgroundRgba: number;
  #cacheRoot: PathCacheNode;
  #cacheSize = 0;
  readonly #resultCache = new WeakMap<ScopeResult, StyledResult>();
  #disposed = false;

  private constructor(trie: CompiledThemeTrie) {
    this.#trie = trie;
    this.defaultForegroundRgba = trie.defaults.foreground;
    this.defaultBackgroundRgba = trie.defaults.background;
    this.#cacheRoot = {
      foreground: trie.defaults.foreground,
      background: trie.defaults.background,
      fontMask: trie.defaults.fontMask,
      children: null,
    };
  }

  static compile(
    input: VscodeThemeInput | readonly VscodeThemeInput[],
    options?: CompileThemeOptions,
  ): ScopeTheme {
    return new ScopeTheme(compileThemeRules(parseVscodeRules(input), options));
  }

  get disposed(): boolean {
    return this.#disposed;
  }

  resolve(result: ScopeResult, options?: ResolveThemeOptions): StyledResult {
    if (this.#disposed) throw new Error('Deleted ScopeTheme');
    const maxSteps = options?.maxSteps;
    const explicitOutputBytes = options?.maxOutputBytes;
    const useCache = maxSteps === undefined && explicitOutputBytes === undefined;
    if (useCache) {
      const cached = this.#resultCache.get(result);
      if (cached) return cached;
    }
    const budget: StepBudget = { steps: 0, limit: maxSteps ?? DEFAULT_RESOLVE_STEPS, detail: 116 };
    const maxOutputBytes = explicitOutputBytes ?? DEFAULT_OUTPUT_BYTES;
    if (explicitOutputBytes !== undefined) {
      checkThemeOutputSize(prefixTreeCount(result.paths, result.scopes, budget), maxOutputBytes);
    } else {
      checkThemeOutputSize(result.paths.length, maxOutputBytes);
    }
    chargeSteps(budget, result.paths.length);
    const styled = maxSteps !== undefined
      ? this.resolveWithBudget(result, budget, maxOutputBytes)
      : this.resolveUncached(result, budget);
    if (useCache) this.#resultCache.set(result, styled);
    return styled;
  }

  private resolvePathStep(
    parent: PathCacheNode,
    name: string,
    nameStack: readonly string[],
    depth: number,
    budget: StepBudget,
  ): PathCacheNode {
    const cached = parent.children?.get(name);
    if (cached) return cached;
    const matched = matchThemeStepWithBudget(this.#trie, name, nameStack, depth, budget);
    const next: PathCacheNode = {
      foreground: matched.present & 1 ? matched.foreground : parent.foreground,
      background: matched.present & 2 ? matched.background : parent.background,
      fontMask: matched.present & 4 ? matched.fontMask : parent.fontMask,
      children: null,
    };
    if (this.#cacheSize >= MAX_PATH_CACHE_NODES) return next;
    parent.children ??= new Map();
    parent.children.set(name, next);
    this.#cacheSize++;
    return next;
  }

  private resolvePath(
    path: readonly number[],
    scopes: readonly string[],
    nameStack: string[],
    budget: StepBudget,
  ): PathCacheNode {
    chargeSteps(budget, path.length);
    let cache = this.#cacheRoot;
    for (let j = 0; j < path.length; j++) {
      const name = validScopeName(scopes, path[j]);
      nameStack[j] = name;
      cache = this.resolvePathStep(cache, name, nameStack, j, budget);
    }
    return cache;
  }

  private resolveWithBudget(result: ScopeResult, budget: StepBudget, maxOutputBytes: number): StyledResult {
    const { paths, scopes } = result;
    if (paths.length === 0) {
      return Object.freeze({
        sourceLength: result.sourceLength,
        window: result.window,
        segments: new Uint32Array(0),
        foregroundRgba: new Uint32Array(0),
        backgroundRgba: new Uint32Array(0),
        fontMask: new Uint8Array(0),
        defaultForegroundRgba: this.defaultForegroundRgba,
        defaultBackgroundRgba: this.defaultBackgroundRgba,
      });
    }
    const output = { nodes: 1, maxBytes: maxOutputBytes };
    checkThemeOutputSize(output.nodes, output.maxBytes);
    const localRoot: PathCacheNode = {
      foreground: this.#trie.defaults.foreground,
      background: this.#trie.defaults.background,
      fontMask: this.#trie.defaults.fontMask,
      children: null,
    };
    chargeSteps(budget, 1);
    const styleKeyToId = new Map<string, number>();
    const styleFg: number[] = [];
    const styleBg: number[] = [];
    const styleFont: number[] = [];
    const pathToStyle = new Uint32Array(paths.length);
    const nameStack: string[] = [];
    for (let i = 0; i < paths.length; i++) {
      const style = this.resolveBudgetedPath(localRoot, paths[i], scopes, nameStack, budget, output);
      pathToStyle[i] = internStyleId(styleKeyToId, styleFg, styleBg, styleFont, style);
    }
    return this.freezeStyledResult(result, pathToStyle, styleFg, styleBg, styleFont);
  }

  private resolveBudgetedPath(
    root: PathCacheNode,
    path: readonly number[],
    scopes: readonly string[],
    nameStack: string[],
    budget: StepBudget,
    output: { nodes: number; readonly maxBytes: number },
  ): PathCacheNode {
    chargeSteps(budget, path.length);
    let node = root;
    for (let j = 0; j < path.length; j++) {
      const name = validScopeName(scopes, path[j]);
      nameStack[j] = name;
      let next = node.children?.get(name);
      if (!next) {
        checkThemeOutputSize(++output.nodes, output.maxBytes);
        chargeSteps(budget, 1);
        const matched = matchThemeStepWithBudget(this.#trie, name, nameStack, j, budget);
        next = {
          foreground: matched.present & 1 ? matched.foreground : node.foreground,
          background: matched.present & 2 ? matched.background : node.background,
          fontMask: matched.present & 4 ? matched.fontMask : node.fontMask,
          children: null,
        };
        node.children ??= new Map();
        node.children.set(name, next);
      }
      node = next;
    }
    return node;
  }

  private resolveUncached(result: ScopeResult, budget: StepBudget): StyledResult {
    const { paths, scopes } = result;
    const styleKeyToId = new Map<string, number>();
    const styleFg: number[] = [];
    const styleBg: number[] = [];
    const styleFont: number[] = [];
    const pathToStyle = new Uint32Array(paths.length);
    const nameStack: string[] = [];
    for (let i = 0; i < paths.length; i++) {
      const style = this.resolvePath(paths[i], scopes, nameStack, budget);
      pathToStyle[i] = internStyleId(styleKeyToId, styleFg, styleBg, styleFont, style);
    }
    return this.freezeStyledResult(result, pathToStyle, styleFg, styleBg, styleFont);
  }

  private freezeStyledResult(
    result: ScopeResult,
    pathToStyle: Uint32Array,
    styleFg: readonly number[],
    styleBg: readonly number[],
    styleFont: readonly number[],
  ): StyledResult {
    return Object.freeze({
      sourceLength: result.sourceLength,
      window: result.window,
      segments: coalesceSegments(result.segments, pathToStyle),
      foregroundRgba: Uint32Array.from(styleFg),
      backgroundRgba: Uint32Array.from(styleBg),
      fontMask: Uint8Array.from(styleFont),
      defaultForegroundRgba: this.defaultForegroundRgba,
      defaultBackgroundRgba: this.defaultBackgroundRgba,
    });
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#cacheRoot = {
      foreground: this.defaultForegroundRgba,
      background: this.defaultBackgroundRgba,
      fontMask: 0,
      children: null,
    };
    this.#cacheSize = 0;
  }
}

function internStyleId(
  styleKeyToId: Map<string, number>,
  styleFg: number[],
  styleBg: number[],
  styleFont: number[],
  style: ThemeEffectiveStyle,
): number {
  const key = `${style.foreground}:${style.background}:${style.fontMask}`;
  const existing = styleKeyToId.get(key);
  if (existing !== undefined) return existing;
  const styleId = styleFg.length;
  styleKeyToId.set(key, styleId);
  styleFg.push(style.foreground);
  styleBg.push(style.background);
  styleFont.push(style.fontMask);
  return styleId;
}
