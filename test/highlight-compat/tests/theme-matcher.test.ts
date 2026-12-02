import { describe, expect, it } from 'vitest';
import {
  FONT_STYLE_UNDERLINE,
  ScopeCompatError,
  ScopeTheme,
} from '../../../lib/scope-compat/dist/index.js';
import {
  compileThemeRules,
  matchThemeStep,
  resolveThemePathTree,
} from '../../../lib/scope-compat/dist/theme.js';

function sharedPrefixFixture(prefixLength: number, pathCount: number) {
  const prefix = Array<number>(prefixLength).fill(0);
  return {
    sourceLength: 1,
    window: { start: 0, end: 1 },
    segments: Uint32Array.of(0, 1, 0),
    paths: Array.from({ length: pathCount }, (_, i) => prefix.concat(i + 1)),
    scopes: ['source.test'].concat(Array.from({ length: pathCount }, (_, i) => `variable.v${i}`)),
  };
}

describe('cached JS TextMate theme matcher (ported theme_test controls)', () => {
  it('limits theme compilation without an explicit step budget', () => {
    const input = {
      tokenColors: Array.from({ length: 3_000 }, (_, i) => ({
        scope: `meta.parent${i} variable`,
        settings: { foreground: '#123456' },
      })),
    };
    expect(() => ScopeTheme.compile(input)).toThrow(expect.objectContaining({
      status: 2, detail: 112, value: 4_000_000,
    }));
    ScopeTheme.compile(input, { maxSteps: 5_000_000 }).dispose();
  });

  it('limits theme resolution without an explicit step budget', () => {
    const theme = ScopeTheme.compile({
      tokenColors: [{ scope: 'meta.missing variable', settings: { foreground: '#123456' } }],
    });
    try {
      const result = {
        sourceLength: 1,
        window: { start: 0, end: 1 },
        segments: Uint32Array.of(0, 1, 0),
        paths: [Array<number>(3_000).fill(0)],
        scopes: ['variable'],
      };
      expect(() => theme.resolve(result)).toThrow(expect.objectContaining({
        status: 2, detail: 116, value: 4_000_000,
      }));
      expect(theme.resolve(result, { maxSteps: 5_000_000 }).segments).toEqual(result.segments);
    } finally {
      theme.dispose();
    }
  });

  it('charges shared tokens when comparing context selectors', () => {
    const prefix = 'meta.common '.repeat(32);
    const input = {
      tokenColors: Array.from({ length: 1_000 }, (_, i) => ({
        scope: `meta.parent${i} ${prefix}variable`,
        settings: { foreground: '#123456' },
      })),
    };
    expect(() => ScopeTheme.compile(input)).toThrow(expect.objectContaining({
      status: 2, detail: 112, value: 4_000_000,
    }));
    ScopeTheme.compile(input, { maxSteps: 25_000_000 }).dispose();
  });

  it('charges repeated path prefixes with implicit and explicit budgets', () => {
    const theme = ScopeTheme.compile({});
    const result = sharedPrefixFixture(1_999, 2_100);
    try {
      for (const options of [undefined, {}, { maxSteps: 4_000_000 }]) {
        expect(() => theme.resolve(result, options)).toThrow(expect.objectContaining({
          status: 2, detail: 116, value: 4_000_000,
        }));
      }
    } finally {
      theme.dispose();
    }
  });

  it('resolves affordable repeated prefixes with each form of the default budget', () => {
    const theme = ScopeTheme.compile({});
    const input = sharedPrefixFixture(1_499, 1_400);
    try {
      for (const options of [undefined, {}, { maxSteps: 4_000_000 }]) {
        expect(theme.resolve({ ...input }, options).segments).toEqual(input.segments);
      }
    } finally {
      theme.dispose();
    }
  });

  it('shares the explicit step budget between output sizing and resolution', () => {
    const theme = ScopeTheme.compile({});
    const result = sharedPrefixFixture(8, 8);
    try {
      expect(() => theme.resolve(result, { maxSteps: 130, maxOutputBytes: 1_024 })).toThrow(expect.objectContaining({
        status: 2, detail: 116, value: 130,
      }));
      expect(theme.resolve(result, { maxSteps: 200, maxOutputBytes: 1_024 }).segments).toEqual(result.segments);
    } finally {
      theme.dispose();
    }
  });

  it('caps the retained path trie when only the step limit is supplied', () => {
    const theme = ScopeTheme.compile({});
    const suffix = Array<number>(69).fill(0);
    const result = {
      sourceLength: 1,
      window: { start: 0, end: 1 },
      segments: Uint32Array.of(0, 1, 0),
      paths: Array.from({ length: 10_000 }, (_, i) => [i + 1].concat(suffix)),
      scopes: ['source.test'].concat(Array.from({ length: 10_000 }, (_, i) => `variable.v${i}`)),
    };
    try {
      expect(() => theme.resolve(result, { maxSteps: 4_000_000 })).toThrow(expect.objectContaining({
        status: 2, detail: 117, value: 8_388_608,
      }));
    } finally {
      theme.dispose();
    }
  });

  it('bounds the path table even when every path is empty', () => {
    const theme = ScopeTheme.compile({});
    const fixture = {
      sourceLength: 1,
      window: { start: 0, end: 1 },
      segments: Uint32Array.of(0, 1, 0),
      paths: Array<readonly number[]>(32).fill([]),
      scopes: [],
    };
    try {
      expect(() => theme.resolve(fixture, { maxSteps: 1 })).toThrow(expect.objectContaining({
        status: 2, detail: 116, value: 1,
      }));
      expect(theme.resolve(fixture, { maxSteps: 40 }).segments).toEqual(fixture.segments);
      expect(() => theme.resolve(fixture, { maxSteps: 40, maxOutputBytes: 12 })).toThrow(expect.objectContaining({
        status: 2, detail: 116, value: 40,
      }));

      const oversized = { ...fixture, paths: Array<readonly number[]>(699_051).fill([]) };
      expect(() => theme.resolve(oversized, { maxSteps: 4_000_000 })).toThrow(expect.objectContaining({
        status: 2, detail: 117, value: 8_388_608,
      }));
    } finally {
      theme.dispose();
    }
  });

  it('charges specificity comparisons for candidates skipped after finding a match', () => {
    const trie = compileThemeRules(['meta.ax', 'meta.by'].map((atom, rule) => ({
      tail: 'variable',
      contexts: Array.from({ length: 6 }, () => ({ atom, immediate: true })),
      rule, alternative: 0, present: 1, foreground: 0x123456ff, background: 0, fontMask: 0,
    })));
    const parents = Array<string>(6).fill('meta.ax');
    expect(() => matchThemeStep(trie, 'variable', parents, parents.length, 10)).toThrow(expect.objectContaining({
      status: 2, detail: 116, value: 10,
    }));
    expect(matchThemeStep(trie, 'variable', parents, parents.length, 32).rule).toBe(0);
  });

  it('charges ancestry traversal in the path-tree resolver', () => {
    const parents = Array.from({ length: 3_000 }, (_, i) => i - 1);
    const names = Array<string>(parents.length).fill('source.test');
    expect(() => resolveThemePathTree(compileThemeRules([]), parents, names)).toThrow(expect.objectContaining({
      status: 2, detail: 116, value: 4_000_000,
    }));
  });

  it('handles empty themes, empty paths, and compile budget caps', () => {
    const trie = compileThemeRules([]);
    expect(resolveThemePathTree(trie, [], [], { maxSteps: 0, maxOutputBytes: 0 })).toEqual([]);

    expect(() => compileThemeRules([], { maxSteps: 0 })).toThrow(ScopeCompatError);
    try {
      compileThemeRules([], { maxSteps: 0 });
    } catch (error) {
      expect(error).toBeInstanceOf(ScopeCompatError);
      expect((error as ScopeCompatError).status).toBe(2);
      expect((error as ScopeCompatError).detail).toBe(112);
    }

    expect(() => compileThemeRules([], { maxTrieNodes: 0 })).toThrow(ScopeCompatError);
    try {
      compileThemeRules([], { maxTrieNodes: 0 });
    } catch (error) {
      expect((error as ScopeCompatError).status).toBe(2);
      expect((error as ScopeCompatError).detail).toBe(113);
    }

    expect(() => compileThemeRules([], { maxOwnedBytes: 47 })).toThrow(ScopeCompatError);
    try {
      compileThemeRules([], { maxOwnedBytes: 47 });
    } catch (error) {
      expect((error as ScopeCompatError).status).toBe(2);
      expect((error as ScopeCompatError).detail).toBe(115);
    }
  });

  it('matches exact specificity, context inheritance, fontStyle reset, and resolve limits', () => {
    const trie = compileThemeRules([
      { tail: null, contexts: [], rule: 0, alternative: 0, present: 7, foreground: 0x102030ff, background: 0x405060ff, fontMask: FONT_STYLE_UNDERLINE },
      { tail: 'variable', contexts: [], rule: 1, alternative: 0, present: 1, foreground: 0x12345678, background: 0, fontMask: 0 },
      { tail: 'variable.other', contexts: [], rule: 2, alternative: 0, present: 4, foreground: 0, background: 0, fontMask: 0 },
      { tail: 'variable.other', contexts: [{ atom: 'meta.function', immediate: true }], rule: 3, alternative: 0, present: 1, foreground: 0x223344ff, background: 0, fontMask: 0 },
    ]);
    const parents = [0xffffffff, 0, 1, 0];
    const names = ['', 'meta.function.ts', 'variable.other.ts', 'variable.other.ts'];

    const styles = resolveThemePathTree(trie, parents, names, { maxSteps: 1_048_576, maxOutputBytes: 48 });
    expect(styles).toHaveLength(4);
    expect(styles[0]).toEqual({ foreground: 0x102030ff, background: 0x405060ff, fontMask: 4 });
    expect(styles[2]).toEqual({ foreground: 0x223344ff, background: 0x405060ff, fontMask: 0 });
    expect(styles[3]).toEqual({ foreground: 0x12345678, background: 0x405060ff, fontMask: 0 });

    const matched = matchThemeStep(trie, 'variable.other.ts', ['meta.function.ts'], 1, 1_048_576);
    expect(matched.present).toBe(5);
    expect(matched.fontMask).toBe(0);
    expect(matched.rule).toBe(3);
    expect(matched.alternative).toBe(0);

    try {
      resolveThemePathTree(trie, parents, names, { maxSteps: 1_048_576, maxOutputBytes: 47 });
      throw new Error('Expected output-bytes budget error');
    } catch (error) {
      expect(error).toBeInstanceOf(ScopeCompatError);
      expect((error as ScopeCompatError).status).toBe(2);
      expect((error as ScopeCompatError).detail).toBe(117);
      expect((error as ScopeCompatError).value).toBe(47);
    }

    try {
      resolveThemePathTree(trie, parents, names, { maxSteps: 0, maxOutputBytes: 48 });
      throw new Error('Expected resolve-steps budget error');
    } catch (error) {
      expect(error).toBeInstanceOf(ScopeCompatError);
      expect((error as ScopeCompatError).status).toBe(2);
      expect((error as ScopeCompatError).detail).toBe(116);
    }
  });

  it('enforces trie node, cloned context rule, and exact step construction bounds', () => {
    const rules = [
      { tail: 'a', contexts: [{ atom: 'meta', immediate: false }], rule: 0, alternative: 0, present: 1, foreground: 0x123456ff, background: 0, fontMask: 0 },
      { tail: 'a.b.c', contexts: [], rule: 1, alternative: 0, present: 1, foreground: 0x654321ff, background: 0, fontMask: 0 },
    ];
    expect(() => compileThemeRules(rules, { maxTrieNodes: 4, maxContextRules: 3 })).not.toThrow();

    try {
      compileThemeRules(rules, { maxTrieNodes: 4, maxContextRules: 2 });
      throw new Error('Expected context-rules budget error');
    } catch (error) {
      expect(error).toBeInstanceOf(ScopeCompatError);
      expect((error as ScopeCompatError).status).toBe(2);
      expect((error as ScopeCompatError).detail).toBe(114);
      expect((error as ScopeCompatError).value).toBe(2);
    }

    try {
      compileThemeRules(rules, { maxTrieNodes: 3, maxContextRules: 3 });
      throw new Error('Expected trie-nodes budget error');
    } catch (error) {
      expect(error).toBeInstanceOf(ScopeCompatError);
      expect((error as ScopeCompatError).status).toBe(2);
      expect((error as ScopeCompatError).detail).toBe(113);
    }

    let low = 0;
    let high = 1000;
    while (low + 1 < high) {
      const mid = low + Math.floor((high - low) / 2);
      try {
        compileThemeRules(rules, { maxSteps: mid, maxTrieNodes: 4, maxContextRules: 3 });
        high = mid;
      } catch (error) {
        expect((error as ScopeCompatError).detail).toBe(112);
        low = mid;
      }
    }
    expect(() => compileThemeRules(rules, { maxSteps: high, maxTrieNodes: 4, maxContextRules: 3 })).not.toThrow();
    expect(() => compileThemeRules(rules, { maxSteps: high - 1, maxTrieNodes: 4, maxContextRules: 3 })).toThrow(ScopeCompatError);
  });

  it('caches path prefixes across distinct ScopeResult instances and rejects invalid scope names', () => {
    const theme = ScopeTheme.compile({
      type: 'dark',
      colors: { 'editor.foreground': '#d4d4d4', 'editor.background': '#1e1e1e' },
      tokenColors: [
        { scope: 'keyword', settings: { foreground: '#569cd6', fontStyle: 'bold' } },
        { scope: 'meta.function > variable', settings: { foreground: '#9cdcfe' } },
      ],
    });
    try {
      const scopes = ['source.ts', 'meta.function.ts', 'variable.other.ts', 'keyword.control.ts'];
      const first = theme.resolve({
        sourceLength: 10,
        window: { start: 0, end: 10 },
        segments: Uint32Array.from([0, 5, 1, 5, 10, 2]),
        paths: [[], [0, 1, 2], [0, 3]],
        scopes,
      });
      const second = theme.resolve({
        sourceLength: 10,
        window: { start: 0, end: 10 },
        segments: Uint32Array.from([0, 5, 1, 5, 10, 2]),
        paths: [[], [0, 1, 2], [0, 3]],
        scopes,
      });
      expect(second.segments).toEqual(first.segments);
      expect(second.foregroundRgba).toEqual(first.foregroundRgba);
      expect(second.fontMask).toEqual(first.fontMask);

      expect(() => theme.resolve({
        sourceLength: 1,
        window: { start: 0, end: 1 },
        segments: Uint32Array.from([0, 1, 1]),
        paths: [[], [0]],
        scopes: ['bad\nscope'],
      })).toThrow(ScopeCompatError);

      // Output-bytes budget counts deduplicated prefix-tree nodes (matching NativeTheme/old Wasm).
      // Deep unshared path [[0, 1, 2]] has 4 prefix nodes ([], [0], [0,1], [0,1,2]) -> 48 bytes.
      const deepUnshared = {
        sourceLength: 5,
        window: { start: 0, end: 5 },
        segments: Uint32Array.from([0, 5, 0]),
        paths: [[0, 1, 2]],
        scopes,
      };
      expect(() => theme.resolve(deepUnshared, { maxOutputBytes: 47 })).toThrow(ScopeCompatError);
      expect(theme.resolve(deepUnshared, { maxOutputBytes: 48 }).segments).toEqual(Uint32Array.from([0, 5, 0]));

      // Duplicate paths [[0], [0], [0], [0]] collapse to 2 prefix nodes ([], [0]) -> 24 bytes.
      const duplicated = {
        sourceLength: 5,
        window: { start: 0, end: 5 },
        segments: Uint32Array.from([0, 5, 3]),
        paths: [[0], [0], [0], [0]],
        scopes,
      };
      expect(() => theme.resolve(duplicated, { maxOutputBytes: 23 })).toThrow(ScopeCompatError);
      expect(theme.resolve(duplicated, { maxOutputBytes: 24 }).segments).toEqual(Uint32Array.from([0, 5, 0]));

      // Empty paths pass with zero output/step budgets.
      const empty = {
        sourceLength: 0,
        window: { start: 0, end: 0 },
        segments: new Uint32Array(0),
        paths: [],
        scopes: [],
      };
      expect(theme.resolve(empty, { maxSteps: 0, maxOutputBytes: 0 }).segments).toEqual(new Uint32Array(0));
    } finally {
      theme.dispose();
    }
  });
});
