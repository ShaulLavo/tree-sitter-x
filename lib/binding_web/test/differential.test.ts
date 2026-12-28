import { describe, it, expect, beforeAll } from 'vitest';
import { readdirSync, readFileSync, existsSync } from 'fs';
import path from 'path';
import * as ours from '../src';
// @ts-expect-error: the declaration file is a global script, not a module.
import * as upstreamModule from 'web-tree-sitter-upstream';

// The reference exposes the same API; its types do not resolve under this tsconfig.
const upstream = upstreamModule as unknown as typeof ours;

// Parses every fixture grammar's corpus with this build and with the upstream
// Emscripten build of web-tree-sitter, and requires identical trees, identical
// trees and changed ranges after seeded edits, and identical highlight captures.
//
// The reference is a vendored, version-matched build of tree-sitter/tree-sitter
// (Emscripten) at the commit this fork is synced to, under
// test/vendor/upstream-ref. Because it is the same tree-sitter version
// as our WASI build, the comparison isolates WASI-vs-Emscripten build differences
// rather than release-vs-master runtime drift. Rebuild it with
// script/build-upstream-ref.sh after each upstream sync.

const root = path.join(process.cwd(), '../..');
const grammarDir = (dir: string) => path.join(root, 'test/fixtures/grammars', dir);

// Grammar name, and the fixture repository holding its corpus and queries.
const GRAMMARS: [name: string, repository: string][] = [
  ['bash', 'bash'],
  ['c', 'c'],
  ['cpp', 'cpp'],
  ['embedded-template', 'embedded-template'],
  ['go', 'go'],
  ['html', 'html'],
  ['java', 'java'],
  ['javascript', 'javascript'],
  ['jsdoc', 'jsdoc'],
  ['json', 'json'],
  ['php', 'php'],
  ['python', 'python'],
  ['ruby', 'ruby'],
  ['rust', 'rust'],
  ['typescript', 'typescript'],
  ['tsx', 'typescript'],
];

// The input of each example in a corpus file: after the `===` header, before `---`.
function corpusInputs(dir: string): string[] {
  const corpus = path.join(dir, 'test/corpus');
  if (!existsSync(corpus)) return [];
  const inputs: string[] = [];
  for (const file of readdirSync(corpus).filter((f) => f.endsWith('.txt')).sort()) {
    const lines = readFileSync(path.join(corpus, file), 'utf8').split('\n');
    for (let i = 0; i < lines.length; i++) {
      if (!/^={3,}/.test(lines[i]) || !/^={3,}/.test(lines[i + 2] ?? '')) continue;
      const start = i + 3;
      let end = start;
      while (end < lines.length && !/^-{3,}\s*$/.test(lines[end])) end++;
      inputs.push(lines.slice(start, end).join('\n'));
      i = end;
    }
  }
  return inputs;
}

function captureList(captures: { name: string; node: { startIndex: number; endIndex: number } }[]) {
  return captures.map((c) => `${c.name}@${c.node.startIndex}-${c.node.endIndex}`);
}

function rangeList(ranges: { startIndex: number; endIndex: number }[]) {
  return ranges.map((r) => `${r.startIndex}-${r.endIndex}`);
}

// Upstream reports that these steps are guaranteed to match once they are reached. They are the later
// branches of alternations, or come after one, and the node can match an earlier branch instead.
// Each entry is a line number in the highlights query, and the rest of that line.
const WRONG_UPSTREAM_GUARANTEES: Partial<Record<string, string[]>> = {
  php: [
    '85: (qualified_name',
    '87: (name) @type',
    '87: @type',
    '121: (qualified_name (name) @constructor)',
    '122: (relative_name (name) @constructor)',
    '137: (qualified_name (name) @type)',
    '138: (relative_name (name) @type)',
    '146: (qualified_name (name) @type)',
    '147: (relative_name (name) @type)',
    '162: (relative_name (name))',
    '163: (name)',
    '164: @function)',
  ],
  ruby: [
    '46: (constant)] @function.method)',
    '46: @function.method)',
    '46: .method)',
  ],
};

function lineAt(source: string, index: number) {
  const line = source.slice(0, index).split('\n').length;
  return `${line}: ${source.slice(index).split('\n', 1)[0]}`;
}

function checkAnalysis(source: string, a: ours.Query, b: ours.Query, wrongGuarantees: string[] = []) {
  expect(a.patternCount()).toBe(b.patternCount());
  for (let i = 0; i < a.patternCount(); i++) {
    expect(a.isPatternRooted(i)).toBe(b.isPatternRooted(i));
    expect(a.isPatternNonLocal(i)).toBe(b.isPatternNonLocal(i));
  }
  // Check pattern boundaries, alternatives, capture names and quantifiers.
  const missingGuarantees = [];
  for (let index = 0; index < source.length; index++) {
    if (!'([."@!?*+'.includes(source[index])) continue;
    const isGuaranteed = a.isPatternGuaranteedAtStep(index);
    if (isGuaranteed === b.isPatternGuaranteedAtStep(index)) continue;
    expect(isGuaranteed).toBe(false);
    missingGuarantees.push(lineAt(source, index));
  }
  expect(missingGuarantees).toEqual(wrongGuarantees);
}

function compareHighlightCaptures(a: ours.Query, b: ours.Query, tree: ours.Tree, reference: ours.Tree) {
  expect(captureList(a.captures(tree.rootNode))).toEqual(captureList(b.captures(reference.rootNode)));
  const spans = a.captureRanges(tree.rootNode).map(c =>
    [c.patternIndex, c.name, c.startIndex, c.endIndex]);
  const expected = b.matches(reference.rootNode).flatMap(m => m.captures.map(c =>
    [m.patternIndex, c.name, c.node.startIndex, c.node.endIndex]));
  expect(spans).toEqual(expected);
}

interface EndAnchorCase {
  input: string;
  source: string;
  starts: number[];
  // The starts in upstream, if it is wrong.
  upstreamStarts?: number[];
  pattern: number;
}

function isOuterCapture({ name }: { name: string }) {
  return name === 'c' || name === 's';
}

function outerCaptureStarts(query: ours.Query, tree: ours.Tree, pattern: number) {
  return query.matches(tree.rootNode)
    .filter(match => match.patternIndex === pattern)
    .flatMap(match => match.captures)
    .filter(isOuterCapture)
    .map(capture => capture.node.startIndex);
}

function innerCaptureList(query: ours.Query, tree: ours.Tree) {
  return captureList(query.captures(tree.rootNode).filter(capture => !isOuterCapture(capture)));
}

function checkEndAnchor(
  language: ours.Language, referenceLanguage: ours.Language,
  { input, source, starts, upstreamStarts, pattern }: EndAnchorCase,
) {
  const parser = new ours.Parser().setLanguage(language);
  const referenceParser = new upstream.Parser().setLanguage(referenceLanguage);
  const tree = parser.parse(input)!;
  const referenceTree = referenceParser.parse(input)!;
  const query = new ours.Query(language, source);
  const reference = new upstream.Query(referenceLanguage, source);
  try {
    expect(outerCaptureStarts(query, tree, pattern)).toEqual(starts);
    expect(outerCaptureStarts(reference, referenceTree, pattern)).toEqual(upstreamStarts ?? starts);
    if (!upstreamStarts) {
      compareHighlightCaptures(query, reference, tree, referenceTree);
      return;
    }
    // Everything but the outer captures is the same, and all ways to get the captures agree.
    expect(innerCaptureList(query, tree)).toEqual(innerCaptureList(reference, referenceTree));
    expect(captureList(query.captures(tree.rootNode)).toSorted())
      .toEqual(captureList(query.matches(tree.rootNode).flatMap(match => match.captures)).toSorted());
    compareHighlightCaptures(query, query, tree, tree);
  } finally {
    query.delete();
    reference.delete();
    tree.delete();
    referenceTree.delete();
    parser.delete();
    referenceParser.delete();
  }
}

beforeAll(async () => {
  await ours.Parser.init();
  await upstream.Parser.init();
});

describe('differential against upstream web-tree-sitter', () => {
  // If all of a node's child patterns are skipped, then an end anchor has nothing to apply to. It
  // only matters if there is also an anchor before every child pattern. Then the node must not have
  // any named children. Upstream applies the end anchor to the node itself, so it requires that the
  // node is the last child of its own parent.
  describe('end anchors on skipped children', () => {
    const cases = [
      { input: '[{"b":2,"c":3}, 1]', source: '(object . (pair)? @d .) @c', starts: [] },
      { input: '[{"b":2,"c":3}, 1]', source: '(object . (pair)* @d .) @c', starts: [] },
      { input: '[{"b":2}, 1]', source: '(object . (pair)? @d .) @c', starts: [1] },
      { input: '["ab", 1]', source: '(string (escape_sequence)? @e .) @s', starts: [1], upstreamStarts: [] },
      { input: '[{}, {}]', source: '(object (pair)? @d .) @c', starts: [1, 5], upstreamStarts: [5] },
      { input: '[{}, {}]', source: '(object (pair)* @d .) @c', starts: [1, 5], upstreamStarts: [5] },
      { input: '[{}, {}]', source: '(object (pair)? (comment)? .) @c', starts: [1, 5], upstreamStarts: [5] },
      { input: '[{}, {}]', source: '(object [(pair) (comment)]? @d .) @c', starts: [1, 5], upstreamStarts: [5] },
      { input: '[{}, {}]', source: '[(object (pair)? .) (array (object)? .)] @c', starts: [1, 0, 5], upstreamStarts: [0, 5] },
      { input: '[[{}, {}], 1]', source: '(array (object (pair)? @d .) @c)', starts: [2, 6], upstreamStarts: [6] },
    ];
    // The first keeps a match in progress while objects are visited. The second does not.
    const pending = '(array (object)+ @z)';
    const finished = '(number) @z';
    const variants = cases.flatMap(({ source, ...result }) => [
      { ...result, source, pattern: 0 },
      { ...result, source: `${source} ${pending}`, pattern: 0 },
      { ...result, source: `${finished} ${source}`, pattern: 1 },
    ]);

    let language: ours.Language;
    let referenceLanguage: ours.Language;
    beforeAll(async () => {
      const bytes = readFileSync(path.join(root, 'target/release/tree-sitter-json.wasm'));
      language = await ours.Language.load(bytes);
      referenceLanguage = await upstream.Language.load(bytes);
    });

    it.each(variants)('matches $source in $input', variant => {
      checkEndAnchor(language, referenceLanguage, variant);
    });
  });

  it('preserves alternative guarantees across different Ruby analysis stack depths', async () => {
    const bytes = readFileSync(path.join(root, 'target/release/tree-sitter-ruby.wasm'));
    const source = '(method name: [(identifier) (constant)] @function.method)';
    const query = new ours.Query(await ours.Language.load(bytes), source);
    const reference = new upstream.Query(await upstream.Language.load(bytes), source);
    try {
      checkAnalysis(source, query, reference);
    } finally {
      query.delete();
      reference.delete();
    }
  });

  for (const [name, repository] of GRAMMARS) {
    it(name, async () => {
      const bytes = readFileSync(path.join(root, `target/release/tree-sitter-${name}.wasm`));
      const oursLanguage = await ours.Language.load(bytes);
      const upstreamLanguage = await upstream.Language.load(bytes);
      const oursParser = new ours.Parser();
      const upstreamParser = new upstream.Parser();
      oursParser.setLanguage(oursLanguage);
      upstreamParser.setLanguage(upstreamLanguage);

      const highlightsPath = path.join(grammarDir(repository), 'queries/highlights.scm');
      const source = existsSync(highlightsPath) ? readFileSync(highlightsPath, 'utf8') : null;
      const compile = <Q>(make: () => Q): Q | string => {
        try { return make(); } catch (error) { return (error as Error).message; }
      };
      const oursQuery = source && compile(() => new ours.Query(oursLanguage, source));
      const upstreamQuery = source && compile(() => new upstream.Query(upstreamLanguage, source));
      expect(typeof oursQuery).toBe(typeof upstreamQuery);

      const queries = typeof oursQuery !== 'string' && oursQuery && typeof upstreamQuery !== 'string' && upstreamQuery
        ? [oursQuery, upstreamQuery] as const : null;
      if (queries && source) checkAnalysis(source, queries[0], queries[1], WRONG_UPSTREAM_GUARANTEES[name]);

      const inputs = corpusInputs(grammarDir(repository));
      expect(inputs.length).toBeGreaterThan(0);
      let seed = 1;
      const random = (n: number) => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) % n;

      for (const input of inputs) {
        const a = oursParser.parse(input)!;
        const b = upstreamParser.parse(input)!;
        expect(a.rootNode.toString()).toBe(b.rootNode.toString());
        if (queries) compareHighlightCaptures(queries[0], queries[1], a, b);

        // Seeded edits: incremental trees and changed ranges must agree too.
        let text = input;
        let oldA = a;
        let oldB = b;
        for (let step = 0; step < 4; step++) {
          const start = random(text.length + 1);
          const oldEnd = Math.min(text.length, start + random(4));
          const inserted = ['x', '\n', '(', ' ', '"', ''][random(6)];
          const next = text.slice(0, start) + inserted + text.slice(oldEnd);
          const point = (s: string, at: number) => {
            const before = s.slice(0, at);
            const row = before.split('\n').length - 1;
            return { row, column: at - (before.lastIndexOf('\n') + 1) };
          };
          const edit = new ours.Edit({
            startIndex: start,
            oldEndIndex: oldEnd,
            newEndIndex: start + inserted.length,
            startPosition: point(text, start),
            oldEndPosition: point(text, oldEnd),
            newEndPosition: point(next, start + inserted.length),
          });
          oldA.edit(edit);
          oldB.edit(edit);
          const nextA = oursParser.parse(next, oldA)!;
          const nextB = upstreamParser.parse(next, oldB)!;
          expect(nextA.rootNode.toString()).toBe(nextB.rootNode.toString());
          expect(rangeList(oldA.getChangedRanges(nextA))).toEqual(rangeList(oldB.getChangedRanges(nextB)));
          oldA.delete();
          oldB.delete();
          oldA = nextA;
          oldB = nextB;
          text = next;
        }
        oldA.delete();
        oldB.delete();
      }
      queries?.[0].delete();
      queries?.[1].delete();
      oursParser.delete();
      upstreamParser.delete();
    });
  }
});
