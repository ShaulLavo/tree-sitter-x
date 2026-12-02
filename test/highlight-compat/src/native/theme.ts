import {
  compileThemeRules,
  matchThemeStep,
  resolveThemePathTree,
} from '../../../../lib/scope-compat/dist/theme.js';
import type { CompiledThemeTrie } from '../../../../lib/scope-compat/dist/theme.js';
import { ScopeCompatError } from '../../../../lib/scope-compat/dist/index.js';
import { u32 } from './decode.ts';
import { COMPILE_DEFAULTS, RESOLVE_DEFAULTS, NONE, attempt, limits } from './theme-contract.ts';
import type {
  BudgetCode,
  CompileLimits,
  EffectiveStyle,
  Failure,
  Field,
  OperationalFailure,
  Outcome,
  PartialMatch,
  ResolveLimits,
} from './theme-contract.ts';
import type { PathPacket } from './theme-packet.ts';
import { normalizedRules } from './theme-input.ts';
import type { NormalizedTheme } from './theme-input.ts';

const BUDGETS: ReadonlyMap<number, BudgetCode> = new Map([
  [106, 'input-bytes'],
  [107, 'rules'],
  [108, 'atoms'],
  [109, 'context-edges'],
  [110, 'atom-bytes'],
  [111, 'context-atoms'],
  [112, 'compile-steps'],
  [113, 'trie-nodes'],
  [114, 'context-rules'],
  [115, 'owned-bytes'],
  [116, 'resolve-steps'],
  [117, 'output-bytes'],
  [118, 'paths'],
  [119, 'packet-bytes'],
]);

function mapThemeError(error: unknown): Failure {
  if (!(error instanceof ScopeCompatError)) throw error;
  const location = { kind: 'request' as const };
  if (error.status === 4 && error.detail === 120) return { kind: 'no-memory', code: 'allocation', location };
  if (error.status === 1 && error.detail === 102) return { kind: 'unsupported', code: 'trie-tail-atom', location };
  if (error.status === 3 && error.detail >= 100 && error.detail <= 105) return { kind: 'invalid', code: 'packet', location };
  const code = BUDGETS.get(error.detail);
  if (error.status === 2 && code) return { kind: 'budget', code, limit: error.value, location };
  throw error;
}

function field(present: number, bit: number, value: number): Field<number> {
  return present & bit ? Object.freeze({ kind: 'set', value }) : Object.freeze({ kind: 'inherit' });
}

export interface ThemeLease { readonly theme: NativeTheme; release(): void }

export class NativeTheme {
  #trie: CompiledThemeTrie | undefined;
  #references = 1;
  #disposed = false;

  private constructor(trie: CompiledThemeTrie) {
    this.#trie = trie;
  }

  static async compile(
    input: NormalizedTheme,
    options: Partial<CompileLimits> = {},
  ): Promise<Outcome<NativeTheme> | OperationalFailure> {
    const checked = attempt(() => limits(COMPILE_DEFAULTS, options));
    if (checked.kind !== 'ok') return checked;
    const bounds = checked.value;
    try {
      const trie = compileThemeRules(normalizedRules(input), {
        maxSteps: bounds.steps,
        maxTrieNodes: bounds.trieNodes,
        maxContextRules: bounds.contextRules,
        maxOwnedBytes: bounds.ownedBytes,
      });
      return { kind: 'ok', value: new NativeTheme(trie), warnings: [] };
    } catch (error) {
      return mapThemeError(error);
    }
  }

  retain(): ThemeLease {
    this.assertLive();
    ++this.#references;
    let released = false;
    return {
      theme: this,
      release: () => {
        if (released) return;
        released = true;
        this.release();
      },
    };
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.release();
  }

  private release(): void {
    if (--this.#references) return;
    this.#trie = undefined;
  }

  private assertLive(): CompiledThemeTrie {
    if (!this.#trie) throw new Error('Deleted native theme');
    return this.#trie;
  }

  resolve(paths: PathPacket, options: Partial<ResolveLimits> = {}): Outcome<readonly EffectiveStyle[]> {
    const trie = this.assertLive();
    const checked = attempt(() => limits(RESOLVE_DEFAULTS, options));
    if (checked.kind !== 'ok') return checked;
    const bounds = checked.value;
    if (paths.count !== paths.parents.length || paths.count !== paths.names.length) {
      throw new Error('Invalid theme path table');
    }
    try {
      const styles = resolveThemePathTree(trie, paths.parents, paths.names, {
        maxSteps: bounds.steps,
        maxOutputBytes: bounds.outputBytes,
      });
      return { kind: 'ok', value: styles, warnings: [] };
    } catch (error) {
      return mapThemeError(error);
    }
  }

  match(paths: PathPacket, pathId: number, steps = RESOLVE_DEFAULTS.steps): Outcome<PartialMatch> {
    const trie = this.assertLive();
    u32(pathId);
    const checked = attempt(() => limits(RESOLVE_DEFAULTS, { steps }));
    if (checked.kind !== 'ok') return checked;
    if (pathId >= paths.count) {
      return { kind: 'invalid', code: 'packet', location: { kind: 'request' } };
    }
    if (pathId === 0) {
      return {
        kind: 'ok',
        value: Object.freeze({
          rule: NONE,
          alternative: NONE,
          style: Object.freeze({
            foreground: field(1, 1, trie.defaults.foreground),
            background: field(2, 2, trie.defaults.background),
            fontMask: field(4, 4, trie.defaults.fontMask),
          }),
        }),
        warnings: [],
      };
    }
    const parentNames: string[] = [];
    let cursor = paths.parents[pathId];
    while (cursor > 0) {
      parentNames.push(paths.names[cursor]);
      cursor = paths.parents[cursor];
    }
    parentNames.reverse();
    try {
      const matched = matchThemeStep(trie, paths.names[pathId], parentNames, parentNames.length, checked.value.steps);
      return {
        kind: 'ok',
        value: Object.freeze({
          rule: matched.rule,
          alternative: matched.alternative,
          style: Object.freeze({
            foreground: field(matched.present, 1, matched.foreground),
            background: field(matched.present, 2, matched.background),
            fontMask: field(matched.present, 4, matched.fontMask),
          }),
        }),
        warnings: [],
      };
    } catch (error) {
      return mapThemeError(error);
    }
  }
}
