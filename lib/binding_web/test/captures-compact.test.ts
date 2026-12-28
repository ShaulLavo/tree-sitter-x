import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import path from 'path';
import { Edit, Language, Parser, Query, type QueryCapture, type Tree } from '../src';
import { C } from '../src/constants';
import { marshalNode } from '../src/marshal';
import { TRANSFER_BUFFER } from '../src/parser';
// @ts-expect-error: vendored upstream reference is a JS module without TS defs
import * as upstreamModule from 'web-tree-sitter-upstream';
import helper from './helper';

const upstream = upstreamModule as unknown as {
  Parser: typeof Parser;
  Language: typeof Language;
  Query: typeof Query;
};

let JavaScript: Language;
let UpstreamJavaScript: Language;
const dispose: (() => void)[] = [];

beforeAll(async () => {
  ({ JavaScript } = await helper);
  await upstream.Parser.init();
  const jsWasm = readFileSync(path.join(process.cwd(), '../../target/release/tree-sitter-javascript.wasm'));
  UpstreamJavaScript = await upstream.Language.load(jsWasm);
});

afterEach(() => {
  for (const release of dispose.splice(0).reverse()) release();
});

function parseJs(source: string): Tree {
  const parser = new Parser();
  parser.setLanguage(JavaScript);
  dispose.push(() => { parser.delete(); });
  const tree = parser.parse(source)!;
  dispose.push(() => { tree.delete(); });
  return tree;
}

function makeQuery(source: string): Query {
  const q = new Query(JavaScript, source);
  dispose.push(() => { q.delete(); });
  return q;
}

const handle = (object: object) => (object as unknown as Record<number, number>)[0] >>> 0;

interface CompactPacketStats {
  readonly totalWords: number;
  readonly singleCount: number;
  readonly chunkCount: number;
  readonly chainedChunkCount: number;
  readonly chunkCaptureCount: number;
  readonly emitCount: number;
  readonly maxChunkId: number;
}

function recordChunkHeader(definedChunks: Set<number>, chunkId: number, parentId: number): number {
  expect(definedChunks.has(chunkId)).toBe(false);
  definedChunks.add(chunkId);
  if (parentId === 0) return 0;
  // Strict define-before-reference invariant.
  expect(definedChunks.has(parentId)).toBe(true);
  return 1;
}

function scanCompactPacket(heapU32: Uint32Array, startAddress: number, totalWords: number): CompactPacketStats {
  let word = startAddress >>> 2;
  const endWord = word + totalWords;
  let singleCount = 0;
  let chunkCount = 0;
  let chainedChunkCount = 0;
  let chunkCaptureCount = 0;
  let emitCount = 0;
  let maxChunkId = 0;
  const definedChunks = new Set<number>();

  while (word < endWord) {
    const tag = heapU32[word];
    if (tag === 0) {
      singleCount++;
      word += 8;
      continue;
    }
    if (tag === 1) {
      const chunkId = heapU32[word + 1];
      const parentId = heapU32[word + 2];
      const deltaCount = heapU32[word + 3];
      chainedChunkCount += recordChunkHeader(definedChunks, chunkId, parentId);
      if (chunkId > maxChunkId) maxChunkId = chunkId;
      chunkCount++;
      chunkCaptureCount += deltaCount;
      word += 4 + deltaCount * 6;
      continue;
    }
    if (tag === 2) {
      const chunkId = heapU32[word + 1];
      expect(definedChunks.has(chunkId)).toBe(true);
      emitCount++;
      word += 4;
      continue;
    }
    throw new Error(`Unexpected tag ${tag}`);
  }
  expect(word).toBe(endWord);
  return { totalWords, singleCount, chunkCount, chainedChunkCount, chunkCaptureCount, emitCount, maxChunkId };
}

function allocatePredicateMask(patternCount: number): [number, number] {
  if (patternCount <= 0) return [0, 0];
  const words = (patternCount + 31) >>> 5;
  const address = C._malloc(words * 4) >>> 0;
  expect(address).toBeGreaterThan(0);
  const heapU32 = C.HEAPU32;
  const base = address >>> 2;
  for (let w = 0; w < words; w++) heapU32[base + w] = 0;
  for (let p = 0; p < patternCount; p++) {
    heapU32[base + (p >>> 5)] |= 1 << (p & 31);
  }
  return [address, words];
}

function inspectCompactPacket(query: Query, tree: Tree, hasPredicatesPatternCount: number): CompactPacketStats {
  const [maskAddress, words] = allocatePredicateMask(hasPredicatesPatternCount);
  let startAddress = 0;
  try {
    marshalNode(tree.rootNode);
    const transferWord = TRANSFER_BUFFER >>> 2;
    C.HEAP32[transferWord + 5] = 0;
    C.HEAPU32[transferWord + 6] = maskAddress;
    C.HEAPU32[transferWord + 7] = words;

    C._ts_query_captures_wasm(
      handle(query),
      handle(tree),
      0, 0, 0, 0,
      0, 0,
      0, 0, 0, 0,
      0, 0,
      0xffffffff,
      0xffffffff,
    );

    const heapU32 = C.HEAPU32;
    const totalWords = heapU32[transferWord];
    startAddress = heapU32[transferWord + 1];
    return scanCompactPacket(heapU32, startAddress, totalWords);
  } finally {
    if (startAddress !== 0) C._free(startAddress);
    if (maskAddress !== 0) C._free(maskAddress);
  }
}

function upstreamCaptures(querySource: string, code: string): string[] {
  const parser = new upstream.Parser();
  parser.setLanguage(UpstreamJavaScript);
  const tree = parser.parse(code)!;
  const query = new upstream.Query(UpstreamJavaScript, querySource);
  try {
    return summarizeCaptures(query.captures(tree.rootNode));
  } finally {
    query.delete();
    tree.delete();
    parser.delete();
  }
}

function summarizeCaptures(captures: readonly QueryCapture[]): string[] {
  return captures.map((c) => `${c.patternIndex}:${c.name}@${c.node.startIndex}-${c.node.endIndex}`);
}

describe('compact linear query capture serialization (S15)', () => {
  it('serializes finished quantified matches in linear Wasm words for N=500 and N=2000', () => {
    const queryNoPred = makeQuery('((comment)+ @c)');
    const queryWithPred = makeQuery('(((comment)+ @c) (#match? @c "^//"))');

    const tree500 = parseJs(Array.from({ length: 500 }, (_, i) => `// c${i}`).join('\n') + '\n');
    const tree2000 = parseJs(Array.from({ length: 2000 }, (_, i) => `// c${i}`).join('\n') + '\n');

    // Predicate-free path: O(1) words per emitted capture (8 words each)
    const noPred500 = inspectCompactPacket(queryNoPred, tree500, 0);
    const noPred2000 = inspectCompactPacket(queryNoPred, tree2000, 0);
    expect(noPred500.singleCount).toBe(500);
    expect(noPred500.totalWords).toBe(500 * 8);
    expect(noPred2000.singleCount).toBe(2000);
    expect(noPred2000.totalWords).toBe(2000 * 8);
    expect(queryNoPred.captures(tree2000.rootNode)).toHaveLength(2000);

    // Predicate-bearing path: strictly linear words vs quadratic legacy format (N*(3 + 6*N) words)
    const pred500 = inspectCompactPacket(queryWithPred, tree500, 1);
    const pred2000 = inspectCompactPacket(queryWithPred, tree2000, 1);
    const legacyFinished500Words = 500 * (3 + 6 * 500);

    expect(pred500.emitCount).toBe(500);
    expect(pred500.chunkCaptureCount).toBe(500);
    expect(pred2000.emitCount).toBe(2000);
    expect(pred2000.chunkCaptureCount).toBe(2000);
    // Scaling from 500 -> 2000 (4x) must stay linear (<= 4.5x), not quadratic (~16x)
    expect(pred2000.totalWords / pred500.totalWords).toBeLessThan(4.5);
    expect(legacyFinished500Words).toBeGreaterThan(pred500.totalWords * 100);

    // Exact parity and single-pass predicate evaluation on finished chunks
    let reads = 0;
    const parser = new Parser();
    parser.setLanguage(JavaScript);
    dispose.push(() => { parser.delete(); });
    const src = Array.from({ length: 500 }, (_, i) => `// c${i}`).join('\n') + '\n';
    const trackedTree = parser.parse((start, _point, end?: number) => {
      reads++;
      return src.slice(start, end ?? src.length);
    })!;
    dispose.push(() => { trackedTree.delete(); });
    reads = 0;
    const caps = queryWithPred.captures(trackedTree.rootNode);
    expect(caps).toHaveLength(500);
    expect(reads).toBe(500);
    expect(caps[0].node.text).toBe('// c0');
    expect(caps[499].node.text).toBe('// c499');
  });

  it('handles unfinished matches emitting while growing through counts 1..N in linear Wasm words', () => {
    const pattern = '((statement_block . (expression_statement (identifier) @item)+) (#match? @item "^x"))';
    const q = makeQuery(pattern);
    const makeBlock = (n: number) => `{ ${Array.from({ length: n }, (_, i) => `x${i};`).join(' ')} }`;

    const code100 = makeBlock(100);
    const code400 = makeBlock(400);
    const tree100 = parseJs(code100);
    const tree400 = parseJs(code400);

    const stats100 = inspectCompactPacket(q, tree100, 1);
    const stats400 = inspectCompactPacket(q, tree400, 1);
    expect(stats100.chunkCaptureCount).toBe(100);
    expect(stats400.chunkCaptureCount).toBe(400);
    expect(stats400.chainedChunkCount).toBeGreaterThan(100);
    expect(stats400.totalWords / stats100.totalWords).toBeLessThan(4.5);

    const captures = summarizeCaptures(q.captures(tree400.rootNode));
    const upstreamItems = upstreamCaptures(pattern, code400);
    const matches = q.matches(tree400.rootNode);
    expect(matches).toHaveLength(1);
    expect(captures).toEqual(summarizeCaptures(matches[0].captures));
    expect(captures).toHaveLength(400);
    // Upstream also returns the first item for each of the shorter matches that this one replaces.
    const repeated = Array.from({ length: 399 }, () => captures[0]);
    expect(upstreamItems).toEqual(repeated.concat(captures));
  });

  it('handles forked parents discarded before child emits and reclaims repeated dead forks', () => {
    const pattern = `
      (
        (statement_block
          .
          (expression_statement (identifier) @a)+
          .
          (expression_statement [(number) @num (string) @str])
          .)
        (#match? @a "^x")
        (#eq? @str "\\"ok\\"")
      )
    `;
    const q = makeQuery(pattern);
    const source = `{ ${Array.from({ length: 200 }, (_, i) => `x${i};`).join(' ')} "ok"; }`;
    const tree = parseJs(source);

    const stats = inspectCompactPacket(q, tree, 1);
    expect(stats.emitCount).toBe(201);
    expect(stats.chunkCaptureCount).toBe(201);

    const caps = q.captures(tree.rootNode);
    expect(summarizeCaptures(caps)).toEqual(upstreamCaptures(pattern, source));
    expect(caps).toHaveLength(201);
    expect(caps[200].name).toBe('str');

    // Repeated dead-branch blocks emit 0 bytes and reclaim fork chunk IDs for later live blocks.
    const deadBlock = `{ ${Array.from({ length: 40 }, (_, i) => `x${i};`).join(' ')} true; }`;
    const liveBlock = `{ ${Array.from({ length: 20 }, (_, i) => `x${i};`).join(' ')} "ok"; }`;
    const deadTree = parseJs(Array.from({ length: 50 }, () => deadBlock).join('\n'));
    const deadStats = inspectCompactPacket(q, deadTree, 1);
    expect(deadStats.totalWords).toBe(0);
    expect(q.captures(deadTree.rootNode)).toEqual([]);

    const shortRunTree = parseJs(`${Array.from({ length: 2 }, () => deadBlock).join('\n')}\n${liveBlock}`);
    const longRunTree = parseJs(`${Array.from({ length: 80 }, () => deadBlock).join('\n')}\n${liveBlock}`);
    const shortStats = inspectCompactPacket(q, shortRunTree, 1);
    const longStats = inspectCompactPacket(q, longRunTree, 1);
    expect(shortStats.emitCount).toBe(21);
    expect(longStats.emitCount).toBe(21);
    expect(longStats.maxChunkId).toBeGreaterThan(0);
    expect(longStats.maxChunkId).toBe(shortStats.maxChunkId);
    // 80 dead blocks × 40 statements = 3,200 dead forks, yet chunk IDs stay bounded to one block.
    expect(longStats.maxChunkId).toBeLessThanOrEqual(41);
  });

  it('shares prefixes in Wasm while returning independent mutable Node wrappers across branches', () => {
    const pattern = `
      (
        (statement_block
          .
          (expression_statement (identifier) @prefix)+
          .
          (expression_statement [(identifier) @tail (identifier) @alt_tail])?
          .)
        (#match? @prefix "^p")
      )
    `;
    const q = makeQuery(pattern);
    const prefixCount = 150;
    const source = `{ ${Array.from({ length: prefixCount }, (_, i) => `p${i};`).join(' ')} end; }`;
    const tree = parseJs(source);

    const stats = inspectCompactPacket(q, tree, 1);
    expect(stats.emitCount).toBe((prefixCount + 1) * 3);
    expect(stats.chainedChunkCount).toBeGreaterThanOrEqual(2);
    expect(stats.chunkCaptureCount).toBeLessThanOrEqual(prefixCount + 4);

    const caps = q.captures(tree.rootNode);
    expect(summarizeCaptures(caps)).toEqual(upstreamCaptures(pattern, source));

    // Mutating one returned Node via Node.edit() must not mutate sibling results from other branches.
    const firstP0 = caps.find((c) => c.name === 'prefix' && c.node.startIndex === 2)!;
    const secondP0 = caps.find((c) => c !== firstP0 && c.name === 'prefix' && c.node.startIndex === 2)!;
    expect(firstP0.node).not.toBe(secondP0.node);
    const originalStart = secondP0.node.startIndex;
    firstP0.node.edit(new Edit({
      startIndex: 0,
      oldEndIndex: 0,
      newEndIndex: 5,
      startPosition: { row: 0, column: 0 },
      oldEndPosition: { row: 0, column: 0 },
      newEndPosition: { row: 0, column: 5 },
    }));
    expect(firstP0.node.startIndex).toBe(originalStart + 5);
    expect(secondP0.node.startIndex).toBe(originalStart);
  });

  it('preserves predicate mask when delete() is rejected during an active query', () => {
    const q = makeQuery('(((identifier) @id) (#eq? @id "keep"))');
    // Enough statements to cross tree-sitter's 1,000-work progressCallback threshold.
    const source = Array.from({ length: 1200 }, (_, i) => (i % 2 === 0 ? 'drop;' : 'keep;')).join(' ');
    const tree = parseJs(source);
    let rejected = false;
    const first = q.captures(tree.rootNode, {
      progressCallback: () => {
        if (rejected) return false;
        rejected = true;
        expect(() => {
          q.delete();
        }).toThrow();
        return false;
      },
    });
    expect(rejected).toBe(true);
    expect(first).toHaveLength(600);
    expect(first.every((c) => c.node.text === 'keep')).toBe(true);
    // Predicate mask must still be valid and intact on subsequent calls.
    const second = q.captures(tree.rootNode);
    expect(summarizeCaptures(second)).toEqual(summarizeCaptures(first));
  });

  it('preserves capture-to-capture #eq?, #any-of?, #not-eq?, and properties in compact mode', () => {
    const q = makeQuery(`
      (
        (call_expression
          function: (identifier) @fn
          arguments: (arguments (identifier) @arg))
        (#eq? @fn @arg)
        (#any-of? @fn "foo" "bar")
        (#set! kind "self-call")
      )
    `);
    const tree = parseJs('foo(foo); bar(baz); bar(bar); qux(qux);');
    const caps = q.captures(tree.rootNode);
    expect(summarizeCaptures(caps)).toEqual([
      '0:fn@0-3',
      '0:arg@4-7',
      '0:fn@20-23',
      '0:arg@24-27',
    ]);
    for (const c of caps) {
      expect(c.setProperties).toEqual({ kind: 'self-call' });
    }
  });
});
