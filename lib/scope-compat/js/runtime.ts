import {
  DEFAULT_THEME_COMPILE_STEPS,
  DEFAULT_THEME_CONTEXT_RULES,
  DEFAULT_THEME_OWNED_BYTES,
  DEFAULT_THEME_PACKET_BYTES,
  DEFAULT_THEME_TRIE_NODES,
  NEED_SPANS,
  SCOPE_SPAN_BYTES,
  address,
  checkSourceSpan,
  checkSpan,
  decodeMissingSpans,
  decodeScopeResult,
  readCString,
  scopeResultHeader,
  u32,
  validateScopeLayout,
  validateThemeLayout,
} from './abi.ts';
import { ScopeHighlightSession } from './session.ts';
import { ScopeTheme, buildThemePacket } from './theme.ts';
import type { ThemeHost } from './theme.ts';
import { ScopeCompatError } from './types.ts';
import type {
  CompileThemeOptions,
  HighlightOptions,
  PackDefinition,
  ScopeResult,
  ScopeLimits,
  ScopeSourceReader,
  ScopeWindow,
  TreeSitterBinding,
  TreeSitterLanguage,
  TreeSitterTextBuffer,
  TreeSitterTree,
  VscodeThemeInput,
} from './types.ts';

const encoder = new TextEncoder();
const MAX_WINDOW_SCRATCH_BYTES = 256 * 1024;

interface SourceSpan extends ScopeWindow {
  readonly text: string;
}

interface WindowRun {
  readonly pack: ScopePack;
  readonly packPtr: number;
  readonly treePtr: number;
  readonly sourceLength: number;
  readonly window: ScopeWindow;
  readonly limits: Required<ScopeLimits>;
}

type WindowPass =
  | { readonly kind: 'complete'; readonly result: ScopeResult }
  | { readonly kind: 'missing'; readonly ranges: readonly ScopeWindow[] };

function highlightWindow(sourceLength: number, requested?: ScopeWindow): ScopeWindow {
  const start = requested ? u32(requested.start) : 0;
  const end = requested ? u32(requested.end) : sourceLength;
  if (start > end || end > sourceLength) {
    throw new RangeError(`Invalid highlight window [${start}, ${end}) for length ${sourceLength}`);
  }
  return Object.freeze({ start, end });
}

function readSourceSpan(read: ScopeSourceReader['readSlice'], start: number, end: number): string {
  const text = read(start, end);
  if (typeof text !== 'string' || text.length !== end - start) {
    throw new RangeError(`readSlice did not return ${end - start} UTF-16 units for [${start}, ${end})`);
  }
  return text;
}

function mergeSourceRanges(window: ScopeWindow, missing: readonly ScopeWindow[]): ScopeWindow[] {
  const ranges = missing.concat(window);
  ranges.sort((a, b) => a.start - b.start || b.end - a.end);
  const merged: ScopeWindow[] = [];
  for (const range of ranges) {
    const last = merged.at(-1);
    if (!last || last.end < range.start) {
      merged.push(range);
      continue;
    }
    if (last.end < range.end) merged[merged.length - 1] = { start: last.start, end: range.end };
  }
  return merged;
}

function readMergedSpan(
  read: ScopeSourceReader['readSlice'],
  { start, end }: ScopeWindow,
  first: SourceSpan,
): SourceSpan {
  if (end <= first.start || start >= first.end) return { start, end, text: readSourceSpan(read, start, end) };
  const prefix = start < first.start ? readSourceSpan(read, start, first.start) : '';
  const suffix = end > first.end ? readSourceSpan(read, first.end, end) : '';
  return { start, end, text: prefix + first.text + suffix };
}

function writeSpans(heap: Uint8Array, pointer: number, spans: readonly SourceSpan[]): void {
  const tableBytes = checkSpan(heap, pointer, spans.length, SCOPE_SPAN_BYTES);
  const view = new DataView(heap.buffer, heap.byteOffset, heap.byteLength);
  let descriptor = pointer;
  let units = pointer + tableBytes;
  for (const span of spans) {
    checkSpan(heap, units, span.text.length, 2, 2);
    view.setUint32(descriptor, span.start, true);
    view.setUint32(descriptor + 4, span.end, true);
    view.setUint32(descriptor + 8, units, true);
    for (let i = 0; i < span.text.length; i++) view.setUint16(units + i * 2, span.text.charCodeAt(i), true);
    descriptor += SCOPE_SPAN_BYTES;
    units += span.text.length * 2;
  }
}

function internalAddress(target: object, label: string): number {
  const pointer = address((target as Record<PropertyKey, unknown>)[0]);
  if (!pointer) throw new Error(`Deleted ${label}`);
  return pointer;
}

function internalProperty(target: object, key: PropertyKey): unknown {
  return (target as Record<PropertyKey, unknown>)[key];
}

export class ScopePack {
  readonly #compat: ScopeCompat;
  #pointer: number;
  readonly language: TreeSitterLanguage;
  readonly languageId: string;
  readonly rootScope: string;
  readonly scopeSuffix: string;
  readonly localInvalidation: boolean;
  /** @internal */
  readonly independentAttachments: boolean;
  readonly scopes: readonly string[];
  readonly patternCount: number;

  constructor(
    compat: ScopeCompat,
    pointer: number,
    language: TreeSitterLanguage,
    definition: PackDefinition,
    scopes: readonly string[],
    patternCount: number,
  ) {
    this.#compat = compat;
    this.#pointer = pointer;
    this.language = language;
    this.languageId = definition.languageId;
    this.rootScope = definition.rootScope;
    this.scopeSuffix = definition.scopeSuffix;
    this.localInvalidation = Boolean(definition.localInvalidation);
    this.independentAttachments = definition.localInvalidation === 'independent-attachments';
    this.scopes = Object.freeze(Array.from(scopes));
    this.patternCount = patternCount;
  }

  get disposed(): boolean {
    return this.#pointer === 0;
  }

  /** @internal */
  ownedBy(compat: ScopeCompat): boolean {
    return this.#compat === compat;
  }

  /** @internal */
  pointer(): number {
    if (!this.#pointer) throw new Error('Deleted ScopePack');
    return this.#pointer;
  }

  dispose(): void {
    if (!this.#pointer) return;
    const pointer = this.#pointer;
    this.#pointer = 0;
    this.#compat.call('scope_compat_pack_delete', [pointer]);
  }
}

export class ScopeCompat implements ThemeHost {
  readonly #binding: TreeSitterBinding;
  readonly #exports: Record<PropertyKey, unknown>;
  #windowScratch: { readonly pointer: number; readonly size: number } | undefined;
  #windowScratchInUse = false;
  #disposed = false;

  private constructor(binding: TreeSitterBinding, exports: Record<PropertyKey, unknown>) {
    this.#binding = binding;
    this.#exports = exports;
  }

  static async load(binding: TreeSitterBinding, wasm: WebAssembly.Module | BufferSource): Promise<ScopeCompat> {
    const module = wasm instanceof WebAssembly.Module ? wasm : await WebAssembly.compile(wasm);
    const exports = await binding.loadExtension(module);
    const compat = new ScopeCompat(binding, exports);
    if (compat.number('scope_compat_abi_version') !== 1) {
      throw new Error('Unsupported scope-compat ABI version');
    }
    validateScopeLayout(compat.heap(), compat.number('scope_compat_layout'));
    if (compat.number('scope_compat_theme_abi_version') !== 1) {
      throw new Error('Unsupported scope-compat theme ABI version');
    }
    validateThemeLayout(compat.heap(), compat.number('scope_compat_theme_layout'));
    return compat;
  }

  heap(): Uint8Array {
    const raw = this.#binding.heap();
    if (!(raw instanceof Uint8Array)) throw new TypeError('Invalid web-tree-sitter heap');
    return raw;
  }

  call(name: string, args: readonly number[] = []): unknown {
    for (const arg of args) u32(arg);
    const fn = this.#exports[name];
    if (typeof fn !== 'function') throw new TypeError(`Missing scope-compat export: ${name}`);
    return Reflect.apply(fn, this.#exports, args);
  }

  number(name: string, args: readonly number[] = []): number {
    return address(this.call(name, args));
  }

  liveAllocations(): number {
    return this.number('scope_compat_live_allocations');
  }

  get disposed(): boolean {
    return this.#disposed;
  }

  dispose(): void {
    this.#disposed = true;
    if (!this.#windowScratchInUse) this.freeWindowScratch();
  }

  private assertOpen(): void {
    if (this.#disposed) throw new Error('Disposed ScopeCompat');
  }

  private freeWindowScratch(): void {
    if (!this.#windowScratch) return;
    const { pointer } = this.#windowScratch;
    this.#windowScratch = undefined;
    this.call('scope_compat_bytes_delete', [pointer]);
  }

  private allocateScratch(size: number): number {
    const pointer = this.number('scope_compat_bytes_new', [size]);
    if (!pointer) throw new ScopeCompatError('Native scratch allocation failed', 4, 0);
    return pointer;
  }

  private withTemporaryScratch<T>(size: number, action: (pointer: number) => T): T {
    const pointer = this.allocateScratch(size);
    try {
      return action(pointer);
    } finally {
      this.call('scope_compat_bytes_delete', [pointer]);
    }
  }

  private withWindowScratch<T>(size: number, action: (pointer: number) => T): T {
    if (this.#windowScratchInUse || size > MAX_WINDOW_SCRATCH_BYTES) return this.withTemporaryScratch(size, action);
    this.#windowScratchInUse = true;
    try {
      if (!this.#windowScratch || this.#windowScratch.size < size) {
        this.freeWindowScratch();
        this.#windowScratch = { pointer: this.allocateScratch(size), size };
      }
      return action(this.#windowScratch.pointer);
    } finally {
      this.#windowScratchInUse = false;
      if (this.#disposed) this.freeWindowScratch();
    }
  }

  withBytes<T>(bytes: Uint8Array, action: (pointer: number, length: number) => T): T {
    this.assertOpen();
    return this.withTemporaryScratch(bytes.length, pointer => {
      const heap = this.heap();
      checkSpan(heap, pointer, bytes.length, 1, 1);
      heap.set(bytes, pointer);
      return action(pointer, bytes.length);
    });
  }

  private withString<T>(text: string, action: (pointer: number, length: number) => T): T {
    return this.withBytes(encoder.encode(text), action);
  }

  compilePack(language: TreeSitterLanguage, definition: PackDefinition): ScopePack {
    const langPtr = internalAddress(language, 'Tree-sitter Language');
    const pointer = this.withString(definition.query, (qPtr, qLen) =>
      this.withString(definition.rootScope, (rPtr, rLen) =>
        this.withString(definition.scopeSuffix, (sPtr, sLen) =>
          this.number('scope_compat_pack_new', [langPtr, qPtr, qLen, rPtr, rLen, sPtr, sLen]))));
    if (!pointer) throw new ScopeCompatError('Native pack allocation failed', 4, 0);
    let kept = false;
    try {
      this.assertPackCompiled(pointer, definition.languageId);
      const scopeCount = this.number('scope_compat_pack_scope_count', [pointer]);
      const scopes = Array.from({ length: scopeCount }, (_, id) =>
        readCString(this.heap(), this.number('scope_compat_pack_scope_name', [pointer, id]), 256, false));
      const patternCount = this.number('scope_compat_pack_pattern_count', [pointer]);
      const pack = new ScopePack(this, pointer, language, definition, scopes, patternCount);
      kept = true;
      return pack;
    } finally {
      if (!kept) this.call('scope_compat_pack_delete', [pointer]);
    }
  }

  private assertPackCompiled(pointer: number, languageId: string): void {
    const status = this.number('scope_compat_pack_status', [pointer]);
    if (status === 0) return;
    const detail = this.number('scope_compat_pack_detail', [pointer]);
    const value = this.number('scope_compat_pack_error_value', [pointer]);
    const pattern = this.number('scope_compat_pack_error_pattern', [pointer]);
    const offset = this.number('scope_compat_pack_error_offset', [pointer]);
    const namePtr = this.number('scope_compat_pack_error_name', [pointer]);
    const operator = readCString(this.heap(), namePtr, 256, true);
    throw new ScopeCompatError(
      `Pack compile failed (${languageId}, ${operator || 'query'}): status ${status}, detail ${detail}, value ${value}, pattern ${pattern}, offset ${offset}`,
      status,
      detail,
      value,
    );
  }

  private assertThemeCompiled(handle: number): void {
    const status = this.number('scope_compat_theme_status', [handle]);
    if (status === 0) return;
    const detail = this.number('scope_compat_theme_detail', [handle]);
    const value = this.number('scope_compat_theme_detail_value', [handle]);
    throw new ScopeCompatError(
      `Theme compile failed (status ${status}, detail ${detail}, value ${value})`,
      status,
      detail,
      value,
    );
  }

  compileTheme(input: VscodeThemeInput | readonly VscodeThemeInput[], options?: CompileThemeOptions): ScopeTheme {
    const maxPacketBytes = options?.maxPacketBytes ?? DEFAULT_THEME_PACKET_BYTES;
    const maxSteps = options?.maxSteps ?? DEFAULT_THEME_COMPILE_STEPS;
    const maxTrieNodes = options?.maxTrieNodes ?? DEFAULT_THEME_TRIE_NODES;
    const maxContextRules = options?.maxContextRules ?? DEFAULT_THEME_CONTEXT_RULES;
    const maxOwnedBytes = options?.maxOwnedBytes ?? DEFAULT_THEME_OWNED_BYTES;
    const built = buildThemePacket(input, maxPacketBytes);
    return this.withBytes(built.packet, (ptr, len) => {
      const handle = this.number('scope_compat_theme_new', [
        ptr, len, maxSteps, maxTrieNodes, maxContextRules, maxOwnedBytes,
      ]);
      if (!handle) throw new ScopeCompatError('Native theme allocation failed', 4, 120);
      let kept = false;
      try {
        this.assertThemeCompiled(handle);
        const theme = new ScopeTheme(this, handle, built.defaultForegroundRgba, built.defaultBackgroundRgba);
        kept = true;
        return theme;
      } finally {
        if (!kept) this.call('scope_compat_theme_delete', [handle]);
      }
    });
  }

  highlightTree(
    pack: ScopePack,
    tree: TreeSitterTree,
    buffer: TreeSitterTextBuffer,
    options?: HighlightOptions,
  ): ScopeResult {
    this.assertOpen();
    if (!pack.ownedBy(this)) throw new Error('ScopePack belongs to a different ScopeCompat instance');
    const packPtr = pack.pointer();
    const treePtr = internalAddress(tree, 'Tree');
    const bufferPtr = internalAddress(buffer, 'TextBuffer');
    if (tree.language !== pack.language) throw new Error('Tree language does not match ScopePack language');
    if (internalProperty(tree, 'textCallback') !== buffer.read) throw new Error('Tree was not parsed from this TextBuffer');
    const sourceLength = u32(buffer.length);
    checkSourceSpan(this.heap(), bufferPtr, sourceLength);
    const window = highlightWindow(sourceLength, options?.window);
    const limits = options?.limits;
    const resultPtr = this.number('scope_compat_run', [
      packPtr,
      treePtr,
      bufferPtr,
      sourceLength,
      1,
      window.start,
      window.end,
      limits?.matchLimit ?? 0,
      limits?.maxIntervals ?? 0,
      limits?.maxSegments ?? 0,
    ]);
    if (!resultPtr) throw new ScopeCompatError('Native scope result allocation failed', 4, 0);
    try {
      const decoded = decodeScopeResult(this.heap(), resultPtr, window, pack.scopes.length);
      return Object.freeze({
        sourceLength,
        window,
        segments: decoded.segments,
        paths: decoded.paths,
        scopes: pack.scopes,
      });
    } finally {
      this.call('scope_compat_result_delete', [resultPtr]);
    }
  }

  /** Highlights a window using the UTF-16 source of an existing tree. Keep the tree and handles alive throughout readSlice. */
  highlightTreeWindow(
    pack: ScopePack,
    tree: TreeSitterTree,
    sourceLength: number,
    readSlice: ScopeSourceReader['readSlice'],
    options?: HighlightOptions,
  ): ScopeResult {
    this.assertOpen();
    if (!pack.ownedBy(this)) throw new Error('ScopePack belongs to a different ScopeCompat instance');
    const packPtr = pack.pointer();
    const treePtr = internalAddress(tree, 'Tree');
    if (tree.language !== pack.language) throw new Error('Tree language does not match ScopePack language');
    if (u32(sourceLength) > 0x7fffffff) throw new RangeError('Invalid UTF-16 source length');
    const window = highlightWindow(sourceLength, options?.window);
    if (window.start === window.end) {
      return Object.freeze({
        sourceLength, window, scopes: pack.scopes, segments: new Uint32Array(0),
        paths: Object.freeze([Object.freeze([])]),
      });
    }
    if (typeof this.#exports.scope_compat_run_spans !== 'function') {
      throw new Error('Loaded scope-compat does not support highlightTreeWindow');
    }
    const root = tree.rootNode;
    const rootStart = root.startIndex;
    const rootEnd = root.endIndex;
    const run: WindowRun = {
      pack, packPtr, treePtr, sourceLength, window,
      limits: {
        matchLimit: u32(options?.limits?.matchLimit ?? 2_048),
        maxIntervals: u32(options?.limits?.maxIntervals ?? 16_384),
        maxSegments: u32(options?.limits?.maxSegments ?? 32_768),
      },
    };
    const assertSourceUnchanged = () => {
      this.assertOpen();
      if (pack.pointer() !== packPtr || internalAddress(tree, 'Tree') !== treePtr || tree.language !== pack.language) {
        throw new Error('ScopePack or tree changed inside readSlice');
      }
      const current = tree.rootNode;
      if (current.startIndex !== rootStart || current.endIndex !== rootEnd) throw new Error('Tree was edited inside readSlice');
    };
    const end = Math.min(sourceLength, window.end + 1);
    const first = { start: window.start, end, text: readSourceSpan(readSlice, window.start, end) };
    assertSourceUnchanged();
    const pass = this.runWindow(run, [first]);
    if (pass.kind === 'complete') return pass.result;
    const spans = mergeSourceRanges(first, pass.ranges).map(range => readMergedSpan(readSlice, range, first));
    assertSourceUnchanged();
    const retry = this.runWindow(run, spans);
    if (retry.kind === 'complete') return retry.result;
    throw new ScopeCompatError('Native scope pass requested more source after retry', 3, 0);
  }

  private runWindow(run: WindowRun, spans: readonly SourceSpan[]): WindowPass {
    const { pack, packPtr, treePtr, sourceLength, window, limits } = run;
    const bytes = spans.reduce((total, span) => total + span.text.length * 2, spans.length * SCOPE_SPAN_BYTES);
    return this.withWindowScratch(bytes, pointer => {
      writeSpans(this.heap(), pointer, spans);
      const resultPtr = this.number('scope_compat_run_spans', [
        packPtr, treePtr, sourceLength, pointer, spans.length, 1, window.start, window.end,
        limits.matchLimit, limits.maxIntervals, limits.maxSegments,
      ]);
      try {
        const header = scopeResultHeader(this.heap(), resultPtr, window);
        if (header[1] === NEED_SPANS) {
          const count = this.number('scope_compat_result_missing_span_count', [resultPtr]);
          const missing = this.number('scope_compat_result_missing_spans', [resultPtr]);
          return { kind: 'missing', ranges: decodeMissingSpans(this.heap(), missing, count, sourceLength) };
        }
        const decoded = decodeScopeResult(this.heap(), resultPtr, window, pack.scopes.length);
        return { kind: 'complete', result: Object.freeze({ sourceLength, window, scopes: pack.scopes, ...decoded }) };
      } finally {
        if (resultPtr) this.call('scope_compat_result_delete', [resultPtr]);
      }
    });
  }

  createSession(pack: ScopePack, languageId = pack.languageId): ScopeHighlightSession {
    this.assertOpen();
    if (!pack.ownedBy(this)) throw new Error('ScopePack belongs to a different ScopeCompat instance');
    return new ScopeHighlightSession(this, pack, languageId);
  }
}
