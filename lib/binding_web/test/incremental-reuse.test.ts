import { afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { Edit, Language, Parser, type Tree } from '../src';
import helper from './helper';

let typescript: Language;
let parser: Parser;
const trees: Tree[] = [];

beforeAll(async () => {
  typescript = await Language.load((await helper).languageURL('typescript'));
});

beforeEach(() => {
  parser = new Parser().setLanguage(typescript);
});

afterEach(() => {
  for (const tree of trees.splice(0)) tree.delete();
  parser.delete();
});

function parse(input: Parameters<Parser['parse']>[0], old?: Tree) {
  const tree = parser.parse(input, old)!;
  trees.push(tree);
  return tree;
}

function change(tree: Tree, text: string, at: number, removed: number, replacement: string) {
  const inserted = replacement.length;
  const next = text.slice(0, at) + replacement + text.slice(at + removed);
  const position = (source: string, index: number) => {
    const prefix = source.slice(0, index);
    return { row: prefix.split('\n').length - 1, column: index - prefix.lastIndexOf('\n') - 1 };
  };
  tree.edit(new Edit({
    startIndex: at, oldEndIndex: at + removed, newEndIndex: at + inserted,
    startPosition: position(text, at),
    oldEndPosition: position(text, at + removed),
    newEndPosition: position(next, at + inserted),
  }));
  return next;
}

it('keeps balanced repetitions on both sides of an edit in a large list', () => {
  const source = 'export const a = [' + '123, '.repeat(65536) + '];';
  const tree = parse(source);
  const at = source.indexOf('123', source.length / 2) + 1;
  const next = change(tree, source, at, 0, '7');
  let units = 0;
  const result = parse(index => {
    const piece = next.slice(index, index + 4096);
    units += piece.length;
    return piece;
  }, tree);
  // Count actual input requests rather than asserting a machine-specific time.
  expect(units).toBeLessThan(source.length / 2);
  expect(tree.getChangedRanges(result)).toEqual([]);
  expect(result.rootNode.hasError).toBe(false);
  expect(result.rootNode.descendantForIndex(at)?.text).toBe('1723');
  expect(result.rootNode.endIndex).toBe(next.length);
});

it.each([
  [0, 1, '+'], [1, 0, '\n'], [2, 3, '"😀"'], [1, 1, '/*中*/ '],
  [1, 0, '] as const; let b = ['], [0, 3, ''], [2, 3, 'aaa()'],
] as const)('matches a fresh parse after changing a list at %i by %i with %j', (offset, removed, insert) => {
  const source = '\uFEFFconst values = [' + '123, '.repeat(768) + '];\r\n';
  const tree = parse(source);
  const at = source.indexOf(', 123', source.length / 2) + offset;
  const next = change(tree, source, at, removed, insert);
  const reused = parse(next, tree);
  const fresh = parse(next);
  expect(reused.rootNode.toString()).toBe(fresh.rootNode.toString());
  expect(reused.getChangedRanges(fresh)).toEqual([]);
  expect(reused.rootNode.endPosition).toEqual(fresh.rootNode.endPosition);
});

it('invalidates grammar-specific lookups when switching languages', async () => {
  const source = 'const value: number = 1;';
  const expected = parse(source).rootNode.toString();
  parser.setLanguage((await helper).JavaScript);
  expect(parse(source).rootNode.hasError).toBe(true);
  parser.setLanguage(typescript);
  expect(parse(source).rootNode.toString()).toBe(expected);
});

it('reuses clean parts of a list that has a syntax error elsewhere', () => {
  const half = '123, '.repeat(32768);
  const source = 'export const a = [' + half + '[, ' + half + '];';
  const tree = parse(source);
  expect(tree.rootNode.hasError).toBe(true);
  const at = source.indexOf('123', source.length / 4) + 1;
  const next = change(tree, source, at, 0, '7');
  let units = 0;
  const result = parse(index => {
    const piece = next.slice(index, index + 4096);
    units += piece.length;
    return piece;
  }, tree);
  expect(units).toBeLessThan(source.length / 4);
  expect(result.rootNode.toString()).toBe(parse(next).rootNode.toString());
});

// Each old tree has a repetition whose first token still matches after the
// edit, but whose error recovery comes out differently in a fresh parse.
it.each([
  ['t s])t t t', 9, '}'], ['n [{)n n {', 9, '$'], ['n>+>)n>+>', 9, '${'],
] as const)('recovers from the errors in %j again after an insertion', async (source, at, insert) => {
  parser.setLanguage(await Language.load((await helper).languageURL('bash')));
  const tree = parse(source);
  const next = change(tree, source, at, 0, insert);
  expect(parse(next, tree).rootNode.toString()).toBe(parse(next).rootNode.toString());
});
