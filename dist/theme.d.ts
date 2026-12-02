import type { CompileThemeOptions, ResolveThemeOptions, ScopeResult, StyledResult, VscodeThemeInput } from './types.ts';
export interface ThemeContextEdge {
    readonly atom: string;
    readonly immediate: boolean;
}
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
export interface ThemeMatchRecord {
    readonly present: number;
    readonly foreground: number;
    readonly background: number;
    readonly fontMask: number;
    readonly rule: number;
    readonly alternative: number;
}
export interface ThemeEffectiveStyle {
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
export interface CompiledThemeTrie {
    readonly root: TrieNode;
    readonly defaults: ThemeEffectiveStyle;
}
export declare function parseColorRgba(value: string): number;
export declare function compileThemeRules(inputRules: readonly ThemeRuleInput[], options?: CompileThemeOptions): CompiledThemeTrie;
export declare function matchThemeStep(trie: CompiledThemeTrie, scopeName: string, parentNames: readonly string[], parentLength: number, maxSteps?: number): ThemeMatchRecord;
export declare function resolveThemePathTree(trie: CompiledThemeTrie, parents: readonly number[], scopeNames: readonly string[], options?: ResolveThemeOptions): readonly ThemeEffectiveStyle[];
export declare class ScopeTheme {
    #private;
    readonly defaultForegroundRgba: number;
    readonly defaultBackgroundRgba: number;
    private constructor();
    static compile(input: VscodeThemeInput | readonly VscodeThemeInput[], options?: CompileThemeOptions): ScopeTheme;
    get disposed(): boolean;
    resolve(result: ScopeResult, options?: ResolveThemeOptions): StyledResult;
    private resolvePathStep;
    private resolvePath;
    private resolveWithBudget;
    private resolveBudgetedPath;
    private resolveUncached;
    private freezeStyledResult;
    dispose(): void;
}
export {};
