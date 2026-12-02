import type { ScopeWindow } from './types.ts';
export declare const NONE = 4294967295;
export declare const NEED_SPANS = 5;
export declare const MAX_MISSING_SPANS = 256;
export declare const MAX_MISSING_UNITS = 32768;
export declare const SCOPE_SPAN_BYTES = 12;
export interface DecodedScopePass {
    readonly segments: Uint32Array;
    readonly paths: readonly (readonly number[])[];
}
export declare function u32(value: number): number;
export declare function address(value: unknown): number;
export declare function checkSpan(heap: Uint8Array, pointer: number, count: number, width: number, alignment?: number): number;
export declare function checkSourceSpan(heap: Uint8Array, pointer: number, length: number): void;
export declare function readU32Words(heap: Uint8Array, pointer: number, count: number): Uint32Array;
export declare function readCString(heap: Uint8Array, pointer: number, maximum?: number, diagnostic?: boolean): string;
export declare function validateScopeLayout(heap: Uint8Array, pointer: number): void;
export declare function scopeResultHeader(heap: Uint8Array, pointer: number, window: ScopeWindow): Uint32Array;
export declare function decodeMissingSpans(heap: Uint8Array, pointer: number, count: number, sourceLength: number): ScopeWindow[];
export declare function decodeScopeResult(heap: Uint8Array, pointer: number, window: ScopeWindow, scopeCount: number): DecodedScopePass;
