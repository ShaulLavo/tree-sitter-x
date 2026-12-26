import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { Language, Parser, Query, type Point, type QueryOptions } from '../src';
import helper from './helper';

let JavaScript: Language;
const dispose: (() => void)[] = [];
beforeAll(async () => { ({ JavaScript } = await helper); });
afterEach(() => { for (const release of dispose.splice(0).reverse()) release(); });

function fixture() {
  const parser = new Parser();
  parser.setLanguage(JavaScript);
  dispose.push(() => { parser.delete(); });
  const tree = parser.parse('const alpha = "🎉";\nlet beta = alpha;\n')!;
  dispose.push(() => { tree.delete(); });
  const query = new Query(JavaScript, `
    ((identifier) @equal (#eq? @equal "alpha") (#set! role "local"))
    (lexical_declaration (variable_declarator name: (identifier) @name value: (_) @value))
    ((identifier) @member (#any-of? @member "alpha" "beta"))
    ((identifier) @regex (#match? @regex "^alpha$"))
    ((identifier) @reject (#not-eq? @reject "alpha"))
    ((identifier) @property (#is? local) (#is-not? global))
  `);
  dispose.push(() => { query.delete(); });
  return { parser, tree, query };
}

function expected(query: Query, tree: ReturnType<typeof fixture>['tree'], options: QueryOptions) {
  return query.matches(tree.rootNode, options).flatMap(match => match.captures.map(capture => ({
    patternIndex: match.patternIndex,
    name: capture.name,
    startIndex: capture.node.startIndex,
    endIndex: capture.node.endIndex,
    setProperties: match.setProperties,
    assertedProperties: match.assertedProperties,
    refutedProperties: match.refutedProperties,
  })));
}

it.each(['any-of?', 'not-any-of?'])('checks %s membership for every repeated capture', operator => {
  const parser = new Parser();
  parser.setLanguage(JavaScript);
  dispose.push(() => { parser.delete(); });
  const source = '[alpha, alpha]; [beta, gamma]; [alpha, beta];';
  const tree = parser.parse(source)!;
  dispose.push(() => { tree.delete(); });
  const query = new Query(JavaScript, `
    ((array (identifier) @value (identifier) @value)
      (#${operator} @value "alpha" "alpha"))
  `);
  dispose.push(() => { query.delete(); });
  const wanted = operator === 'any-of?' ? ['alpha', 'alpha'] : ['beta', 'gamma'];
  expect(query.matches(tree.rootNode).flatMap(match => match.captures.map(capture => capture.node.text)))
    .toEqual(wanted);
  expect(query.captures(tree.rootNode).map(capture => capture.node.text)).toEqual(wanted);
  expect(query.captureRanges(tree.rootNode).map(capture => source.slice(capture.startIndex, capture.endIndex)))
    .toEqual(wanted);
});

it.each(['any-of?', 'not-any-of?'])('preserves absent capture semantics for %s', operator => {
  const parser = new Parser();
  parser.setLanguage(JavaScript);
  dispose.push(() => { parser.delete(); });
  const tree = parser.parse('return;')!;
  dispose.push(() => { tree.delete(); });
  const query = new Query(JavaScript, `
    (return_statement (identifier)? @value (#${operator} @value "alpha"))
  `);
  dispose.push(() => { query.delete(); });
  expect(query.matches(tree.rootNode)).toHaveLength(operator === 'any-of?' ? 0 : 1);
  expect(query.captures(tree.rootNode)).toEqual([]);
  expect(query.captureRanges(tree.rootNode)).toEqual([]);
});

describe('capture ranges', () => {
  it.each([
    {},
    { startIndex: 20, endIndex: 36 },
    { startPosition: { row: 1, column: 0 }, endPosition: { row: 1, column: 17 } },
    { matchLimit: 1 },
    { startContainingIndex: 0, endContainingIndex: 19 },
    { startContainingPosition: { row: 0, column: 0 }, endContainingPosition: { row: 1, column: 0 } },
    { maxStartDepth: 0 },
    { maxStartDepth: 1 },
  ] as QueryOptions[])('matches flattened node captures and properties for %j', options => {
    const { tree, query } = fixture();
    const wanted = expected(query, tree, options);
    const exceeded = query.didExceedMatchLimit();
    expect(query.captureRanges(tree.rootNode, options)).toEqual(wanted);
    expect(query.didExceedMatchLimit()).toBe(exceeded);
    expect(query.captureRanges(tree.rootNode, options)).toEqual(wanted);
  });

  it('keeps complete match predicates and subsequent node queries intact', () => {
    const { tree, query } = fixture();
    const first = query.captureRanges(tree.rootNode);
    expect(first.length).toBeGreaterThan(0);
    expect(query.matches(tree.rootNode).flatMap(match => match.captures).map(capture => capture.node.text))
      .toContain('"🎉"');
    expect(query.captureRanges(tree.rootNode)).toEqual(first);
  });
});


describe('predicate-free native ranges', () => {
  it.each([
    ['JSON', '{"a":["🎉",1],"b":true}'],
    ['HTML', '<p>🎉<span>hello</span></p>'],
    ['C', 'int main(void) { return 42; }'],
    ['Python', 'alpha = "🎉"\nprint(alpha)\n'],
  ] as const)('preserves all named-node ranges for %s', async (language, source) => {
    const parser = new Parser();
    parser.setLanguage((await helper)[language]);
    dispose.push(() => { parser.delete(); });
    const tree = parser.parse(source)!;
    dispose.push(() => { tree.delete(); });
    const query = new Query((await helper)[language], '(_) @node');
    dispose.push(() => { query.delete(); });
    expect(query.captureRanges(tree.rootNode)).toEqual(expected(query, tree, {}));
    query.disableCapture('node');
    expect(query.captureRanges(tree.rootNode)).toEqual([]);
  });
});


it('recovers after a text callback throws during a predicate', () => {
  const parser = new Parser();
  parser.setLanguage(JavaScript);
  dispose.push(() => { parser.delete(); });
  const source = 'const alpha = "🎉";';
  let failRead = false;
  const tree = parser.parse((index, _position, endIndex) => {
    if (failRead) throw new TypeError('intentional source read failure');
    return source.slice(index, endIndex);
  })!;
  dispose.push(() => { tree.delete(); });
  const query = new Query(JavaScript, '((identifier) @name (#eq? @name "alpha"))');
  dispose.push(() => { query.delete(); });
  const wanted = expected(query, tree, {});
  failRead = true;
  expect(() => query.captureRanges(tree.rootNode, { progressCallback: () => false }))
    .toThrow('intentional source read failure');
  failRead = false;
  expect(query.captureRanges(tree.rootNode)).toEqual(wanted);
  expect(query.matches(tree.rootNode).length).toBe(1);
});


it('evaluates grouped and repeated capture predicates before flattening', () => {
  const parser = new Parser();
  parser.setLanguage(JavaScript);
  dispose.push(() => { parser.delete(); });
  const tree = parser.parse('alpha + alpha; alpha + beta; [alpha, beta]; [beta, beta];')!;
  dispose.push(() => { tree.delete(); });
  const query = new Query(JavaScript, `
    ((binary_expression left: (identifier) @left right: (identifier) @right)
      (#eq? @left @right))
    ((array (identifier) @member (identifier) @member) (#any-eq? @member "alpha"))
  `);
  dispose.push(() => { query.delete(); });
  const ranges = query.captureRanges(tree.rootNode);
  expect(ranges).toEqual(expected(query, tree, {}));
  expect(ranges.map(capture => capture.name)).toEqual(['left', 'right', 'member', 'member']);
});

it.each([
  { startIndex: 10, endIndex: 1 },
  { startPosition: { row: 1, column: 0 }, endPosition: { row: 0, column: 1 } },
  { startContainingIndex: 10, endContainingIndex: 1 },
  { startContainingPosition: { row: 1, column: 0 }, endContainingPosition: { row: 0, column: 1 } },
])('validates query bounds and recovers for %j', options => {
  const { tree, query } = fixture();
  expect(() => query.captureRanges(tree.rootNode, options)).toThrow();
  expect(query.captureRanges(tree.rootNode)).toEqual(expected(query, tree, {}));
});

it('reads progressCallback once without clobbering the marshaled subtree node', () => {
  const parser = new Parser();
  parser.setLanguage(JavaScript);
  dispose.push(() => { parser.delete(); });
  const tree = parser.parse('let a = 1; let b = 2;')!;
  dispose.push(() => { tree.delete(); });
  const query = new Query(JavaScript, '(identifier) @id');
  dispose.push(() => { query.delete(); });
  let reads = 0;
  const options: QueryOptions = {
    get progressCallback() {
      reads++;
      expect(tree.rootNode.id).not.toBe(0);
      return undefined;
    },
  };
  const firstDecl = tree.rootNode.child(0)!;
  expect(query.captureRanges(firstDecl, options).map(r => r.startIndex)).toEqual([4]);
  expect(reads).toBe(1);
});

it('passes a fresh Point to parser text callbacks during captureRanges predicates', () => {
  const source = 'let alpha = beta;\nlet gamma = delta;';
  const points: Point[] = [];
  const parser = new Parser();
  parser.setLanguage(JavaScript);
  dispose.push(() => { parser.delete(); });
  const tree = parser.parse((index, position, endIndex) => {
    if (endIndex !== undefined) points.push(position);
    return source.slice(index, endIndex);
  })!;
  dispose.push(() => { tree.delete(); });
  const query = new Query(JavaScript, '((identifier) @id (#match? @id "^[a-z]+$"))');
  dispose.push(() => { query.delete(); });
  expect(query.captureRanges(tree.rootNode)).toHaveLength(4);
  expect(points).toEqual([
    { row: 0, column: 4 },
    { row: 0, column: 12 },
    { row: 1, column: 4 },
    { row: 1, column: 12 },
  ]);
});

it('skips left-hand text reads when capture-to-capture equality has no right-hand capture', () => {
  const source = '[alpha]';
  let predicateReads = 0;
  const parser = new Parser();
  parser.setLanguage(JavaScript);
  dispose.push(() => { parser.delete(); });
  const tree = parser.parse((index, _position, endIndex) => {
    if (endIndex !== undefined) predicateReads++;
    return source.slice(index, endIndex);
  })!;
  dispose.push(() => { tree.delete(); });
  const query = new Query(JavaScript, '((array (identifier) @lhs (identifier)? @rhs) (#eq? @lhs @rhs))');
  dispose.push(() => { query.delete(); });
  expect(query.matches(tree.rootNode)).toEqual([]);
  expect(query.captureRanges(tree.rootNode)).toEqual([]);
  expect(predicateReads).toBe(0);
});

function captureKeys(query: Query, tree: ReturnType<typeof fixture>['tree'], options: QueryOptions) {
  return query.captures(tree.rootNode, options).map(({ patternIndex, name, node }) =>
    [patternIndex, name, node.startIndex, node.endIndex, node.type, node.text]);
}

it('keeps capture precedence and predicate results when several patterns share one symbol', () => {
  const parser = new Parser().setLanguage(JavaScript);
  dispose.push(() => { parser.delete(); });
  const text = 'let alpha = 5; let A = alpha + 9;\nA(alpha); return;\n'.repeat(8);
  const tree = parser.parse(text)!;
  dispose.push(() => { tree.delete(); });
  const query = new Query(JavaScript, `
    (identifier) @id
    [(identifier) (number)] @literal
    ((identifier) @upper (#match? @upper "^[A-Z]"))
    ((identifier) @id (#eq? @id "alpha") (#set! role "local"))
    ((identifier) @same (#eq? @same @same))
    ((identifier) @other (#not-any-of? @other "A" "B"))
    (binary_expression left: (identifier) @left right: (number) @right)
    (return_statement (identifier)? @absent)
    ["+" ";"] @punct
  `);
  dispose.push(() => { query.delete(); });
  for (const options of [{}, { startIndex: 30, endIndex: 225 }, { maxStartDepth: 3 }]) {
    // A finite limit runs through the ordinary state pool. This small tree
    // cannot exhaust it, so all orders and accepted matches must coincide.
    const limited = { ...options, matchLimit: 65536 };
    expect(captureKeys(query, tree, options)).toEqual(captureKeys(query, tree, limited));
    expect(query.captureRanges(tree.rootNode, options)).toEqual(expected(query, tree, limited));
    expect(query.didExceedMatchLimit()).toBe(false);
  }
  query.disablePattern(1);
  query.disableCapture('id');
  expect(captureKeys(query, tree, {})).toEqual(captureKeys(query, tree, { matchLimit: 65536 }));
  expect(query.captureRanges(tree.rootNode)).toEqual(expected(query, tree, { matchLimit: 65536 }));
});
