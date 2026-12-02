import { ScopeCompatError } from './types.ts';
import type { ScopeWindow } from './types.ts';

export const NONE = 0xffffffff;
export const NEED_SPANS = 5;
export const MAX_MISSING_SPANS = 256;
export const MAX_MISSING_UNITS = 32_768;
export const SCOPE_SPAN_BYTES = 12;

const decoder = new TextDecoder('utf-8', { fatal: true });
const diagnosticDecoder = new TextDecoder('utf-8', { fatal: false });

const SCOPE_LAYOUT: readonly number[] = [
  26, 60, 4,
  0, 4, 8, 12, 16, 20, 24, 28, 32, 36, 40, 44, 48, 52, 56,
  24, 4,
  0, 4, 8, 12, 16, 20,
];

export interface DecodedScopePass {
  readonly segments: Uint32Array;
  readonly paths: readonly (readonly number[])[];
}

export function u32(value: number): number {
  if (!Number.isInteger(value) || value < 0 || value > NONE) {
    throw new RangeError(`Invalid wasm32 integer ${value}`);
  }
  return value;
}

export function address(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < -0x80000000 || value > NONE) {
    throw new RangeError('Invalid returned wasm32 address');
  }
  return value >>> 0;
}

export function checkSpan(heap: Uint8Array, pointer: number, count: number, width: number, alignment = 4): number {
  u32(pointer);
  u32(count);
  if (pointer % alignment !== 0 || count > Math.floor(NONE / width)) {
    throw new RangeError('Unaligned or overflowing wasm32 span');
  }
  const bytes = count * width;
  if (pointer > heap.length || bytes > heap.length - pointer || (count > 0 && pointer === 0)) {
    throw new RangeError('Unreadable wasm32 span');
  }
  return bytes;
}

export function checkSourceSpan(heap: Uint8Array, pointer: number, length: number): void {
  checkSpan(heap, pointer, length, 2, 2);
  if (!pointer || length > Math.floor(NONE / 2)) {
    throw new RangeError('Invalid UTF-16 source span');
  }
}

export function readU32Words(heap: Uint8Array, pointer: number, count: number): Uint32Array {
  checkSpan(heap, pointer, count, 4, 4);
  return new Uint32Array(heap.buffer, heap.byteOffset + pointer, count);
}

export function readCString(heap: Uint8Array, pointer: number, maximum = 256, diagnostic = false): string {
  checkSpan(heap, pointer, 1, 1, 1);
  const available = Math.min(maximum + 1, heap.length - pointer);
  const bytes = heap.subarray(pointer, pointer + available);
  const end = bytes.indexOf(0);
  if (end < 0) throw new RangeError('Unterminated native string');
  // Copy out of Wasm memory because WebAssembly.Memory.toResizableBuffer() returns a resizable
  // ArrayBuffer, which TextDecoder.decode() rejects in browsers.
  return (diagnostic ? diagnosticDecoder : decoder).decode(bytes.slice(0, end));
}

export function validateScopeLayout(heap: Uint8Array, pointer: number): void {
  const layout = readU32Words(heap, pointer, SCOPE_LAYOUT.length);
  for (let i = 0; i < SCOPE_LAYOUT.length; i++) {
    if (layout[i] !== SCOPE_LAYOUT[i]) throw new Error('scope-compat ABI layout mismatch');
  }
}

function decodePaths(data: Uint32Array, count: number, scopeCount: number): readonly (readonly number[])[] {
  if (count === 0 || data[0] !== NONE || data[1] !== NONE) {
    throw new Error('Invalid empty scope path sentinel');
  }
  const paths: (readonly number[])[] = [Object.freeze([])];
  for (let i = 1; i < count; i++) {
    const parent = data[i * 2];
    const scope = data[i * 2 + 1];
    if (parent >= i || scope >= scopeCount || (parent === 0 && scope !== 0)) {
      throw new Error('Invalid scope path parent or scope ID');
    }
    paths.push(Object.freeze(paths[parent].concat([scope])));
  }
  return Object.freeze(paths);
}

function assertValidSegments(segments: Uint32Array, pathCount: number, window: ScopeWindow): void {
  let cursor = window.start;
  let previous = NONE;
  for (let i = 0; i < segments.length; i += 3) {
    const from = segments[i];
    const to = segments[i + 1];
    const path = segments[i + 2];
    if (from !== cursor || to <= from || to > window.end || path >= pathCount || path === previous) {
      throw new Error('Invalid native scope segment tiling');
    }
    cursor = to;
    previous = path;
  }
  if (cursor !== window.end) throw new Error('Truncated native scope segment tiling');
}

export function scopeResultHeader(heap: Uint8Array, pointer: number, window: ScopeWindow): Uint32Array {
  if (!pointer) throw new ScopeCompatError('Native scope result allocation failed', 4, 0);
  const header = readU32Words(heap, pointer, 15);
  if (header[0] !== 1) throw new Error('Invalid scope-compat result ABI version');
  if (header[4] !== window.start || header[5] !== window.end) {
    throw new Error('Returned scope window differs from request');
  }
  return header;
}

export function decodeMissingSpans(
  heap: Uint8Array, pointer: number, count: number, sourceLength: number,
): ScopeWindow[] {
  if (!count || count > MAX_MISSING_SPANS) throw new Error('Invalid native missing span count');
  const words = readU32Words(heap, pointer, count * 2);
  const ranges: ScopeWindow[] = [];
  let previousEnd = -1;
  let units = 0;
  for (let i = 0; i < words.length; i += 2) {
    const start = words[i];
    const end = words[i + 1];
    if (start <= previousEnd || start >= end || end > sourceLength) throw new Error('Invalid native missing span');
    ranges.push({ start, end });
    previousEnd = end;
    units += end - start;
  }
  if (units > MAX_MISSING_UNITS) throw new Error('Invalid native missing span size');
  return ranges;
}

export function decodeScopeResult(heap: Uint8Array, pointer: number, window: ScopeWindow, scopeCount: number): DecodedScopePass {
  const header = scopeResultHeader(heap, pointer, window);
  if (header[1] !== 0) {
    throw new ScopeCompatError(
      `Native scope pass failed (status ${header[1]}, detail ${header[2]}, value ${header[3]})`,
      header[1],
      header[2],
      header[3],
    );
  }
  const segCount = header[6];
  const segPtr = header[7];
  const pathCount = header[8];
  const pathPtr = header[9];
  const segments = segCount ? readU32Words(heap, segPtr, segCount * 3).slice() : new Uint32Array(0);
  const paths = decodePaths(readU32Words(heap, pathPtr, pathCount * 2), pathCount, scopeCount);
  assertValidSegments(segments, paths.length, window);
  return { segments, paths };
}
