// Both engines execute the minified ESM modules included in the size report.
// Timers exclude preparing the input and loading the benchmark harness.
const progressCallback = () => false;

function input(text, chunked) {
  if (!chunked) return text;
  return {
    length: text.length,
    lineChunks: false,
    chunk: from => text.slice(from, from + 4096),
    read: (from, to) => text.slice(from, to),
  };
}

function lezer({ parser, TreeFragment, highlightTree, classHighlighter }, chunked) {
  const ts = parser.configure({ dialect: 'ts' });
  return {
    parse: text => ts.parse(input(text, chunked)),
    length: tree => tree.length,
    highlight: (tree, emit, from, to) => highlightTree(tree, classHighlighter, emit, from, to),
    edit(tree, { at, text }) {
      const fragments = TreeFragment.addTree(tree);
      const change = { fromA: at, toA: at, fromB: at, toB: at + 1 };
      return ts.parse(input(text, chunked), TreeFragment.applyChanges(fragments, [change]));
    },
    release() {},
    close() {},
  };
}

function treeSitter({ Parser, Query, Edit }, language, source, chunked) {
  const parser = new Parser().setLanguage(language);
  const query = new Query(language, source);
  function parse(text, oldTree) {
    const read = (from, _point, to = from + 4096) => text.slice(from, Math.min(from + 4096, to));
    return parser.parse(chunked ? read : text, oldTree, { progressCallback });
  }
  return {
    parse,
    length: tree => tree.rootNode.endIndex,
    highlight(tree, emit, from, to) {
      const root = tree.rootNode;
      if (from === undefined) {
        const ranges = query.captureRanges(root, { progressCallback });
        for (const range of ranges) emit(range.startIndex, range.endIndex, range.name);
      } else {
        const captures = query.captures(root, { startIndex: from, endIndex: to, progressCallback });
        for (const { node, name } of captures) emit(node.startIndex, node.endIndex, name);
      }
      if (query.didExceedMatchLimit()) throw new Error('Exceeded the query match limit');
    },
    edit(tree, { at, position, text }) {
      const old = tree.copy();
      try {
        old.edit(new Edit({
          startIndex: at, oldEndIndex: at, newEndIndex: at + 1,
          startPosition: position, oldEndPosition: position,
          newEndPosition: { row: position.row, column: position.column + 1 },
        }));
        return parse(text, old);
      } finally {
        old.delete();
      }
    },
    release: tree => tree.delete(),
    close() {
      query.delete();
      parser.delete();
    },
  };
}

async function load({ name, url, runtime, grammar, query }, chunked) {
  const api = await import(url);
  if (name === 'lezer') return lezer(api, chunked);
  await api.Parser.init({ wasmBinary: runtime });
  const language = await api.Language.load(grammar);
  return treeSitter(api, language, query, chunked);
}

function highlight(api, tree, length, from, to) {
  let count = 0;
  let checksum = 0;
  api.highlight(tree, (start, end, tag) => {
    if (start < 0 || end < start || end > length || !tag) throw new Error('Invalid highlight range');
    checksum = Math.imul(checksum ^ start, 31) + end | 0;
    for (let i = 0; i < tag.length; i++) checksum = Math.imul(checksum ^ tag.charCodeAt(i), 31);
    count++;
  }, from, to);
  return { count, checksum };
}

function changes(text, count) {
  return Array.from({ length: count }, (_, i) => {
    const offset = Math.floor((i + 0.5) * text.length / count);
    const at = offset + Math.max(0, text.slice(offset, offset + 80).search(/[a-zA-Z0-9_]/));
    const prefix = text.slice(0, at);
    const position = { row: prefix.split('\n').length - 1, column: at - prefix.lastIndexOf('\n') - 1 };
    const insert = /[0-9]/.test(text[at]) ? '7' : 'x';
    return { at, position, text: prefix + insert + text.slice(at) };
  });
}

function start() {
  return { cpu: globalThis.process?.threadCpuUsage?.(), wall: performance.now() };
}

function elapsed({ cpu, wall }, n = 1) {
  const wallMs = (performance.now() - wall) / n;
  if (!cpu) return { wallMs };
  const { user, system } = process.threadCpuUsage(cpu);
  return { wallMs, cpuMs: (user + system) / (n * 1000) };
}

function check(api, tree, length) {
  if (!tree || api.length(tree) !== length) throw new Error('Incomplete parse');
}

function open(api, name, text, since) {
  const startParse = start();
  const tree = api.parse(text);
  const parse = elapsed(startParse);
  check(api, tree, text.length);
  const startQuery = start();
  const result = highlight(api, tree, text.length);
  const fullQuery = elapsed(startQuery);
  const open = elapsed(since);
  if (result.count === 0) throw new Error('No highlights');
  return { tree, row: { engine: name, samples: { parse, fullQuery, open }, result } };
}

export async function firstUse({ engine, text, chunked }) {
  const since = start();
  const api = await load(engine, chunked);
  const init = elapsed(since);
  const { tree, row } = open(api, engine.name, text, since);
  row.samples.init = init;
  api.release(tree);
  api.close();
  return row;
}

function sample({ name, api }, text, edits) {
  const { tree, row } = open(api, name, text, start());
  const from = Math.max(0, (text.length >>> 1) - 2048);
  const to = Math.min(text.length, from + 4096);
  const viewport = start();
  for (let i = 0; i < 8; i++) row.result.viewport = highlight(api, tree, text.length, from, to);
  row.samples.viewport = elapsed(viewport, 8);
  const editing = start();
  for (const edit of edits) {
    const next = api.edit(tree, edit);
    check(api, next, edit.text.length);
    api.release(next);
  }
  row.samples.edit = elapsed(editing, edits.length);
  api.release(tree);
  return row;
}

// Reverse every pair. With a third build, rotate the starting position
// after each pair so no build always runs in the middle.
export function roundOrder(engines, round) {
  const offset = engines.length === 2 ? 0 : Math.floor(round / 2) % engines.length;
  const order = engines.slice(offset).concat(engines.slice(0, offset));
  return round % 2 ? order.reverse() : order;
}

export async function trial({ engines, text, rounds, edits, chunked }) {
  const prepared = changes(text, edits);
  const loaded = [];
  const results = [];
  for (const engine of engines) {
    const api = await load(engine, chunked);
    const entry = { name: engine.name, api };
    loaded.push(entry);
    sample(entry, text, prepared);
  }
  for (let i = 0; i < rounds; i++) {
    for (const entry of roundOrder(loaded, i)) results.push(sample(entry, text, prepared));
  }
  for (const { api } of loaded) api.close();
  return results;
}
