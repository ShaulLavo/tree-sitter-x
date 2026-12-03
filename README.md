# tree-sitter-x

A fork of [tree-sitter](https://github.com/tree-sitter/tree-sitter). It is built mainly for
[Fregat](https://github.com/ShaulLavo/fregat), but anyone can use it. Everything else works the
same as upstream.

## What we changed

- **No Emscripten.** The web version (`web-tree-sitter`) is built with plain clang from the WASI
  SDK. Same API, so it drops in for the original. Grammars built by the tree-sitter CLI load
  unchanged.
- **Opt-in `TextBuffer` for small/medium contiguous files.** Keep a document's text inside the
  parser and edit it in place so the parser reads it directly instead of asking JavaScript for text
  (on a 1 MB Markdown file, reparsing after a keystroke goes from 0.8 ms to 0.35 ms). For large
  multi-megabyte editor buffers (such as piece-table or rope editors), use `Parser.parse(callback)`
  with chunked reads — and `highlightTreeWindow` sparse spans in `scope-compat` — instead of
  `TextBuffer` to avoid contiguous `2 * length` Wasm linear-memory allocations and `O(N)` suffix
  copies on edits.
- **C extensions.** `loadExtension(wasm)` loads your own C code, built like a grammar, into
  the same memory as the parser. It can call tree-sitter's C API on trees directly, with no
  copying and no JavaScript in between. Fregat's markdown support uses this.
- **Bigger stack.** Grammars and extensions get a 1 MB stack (the default was 64 KB, too small
  for deeply nested markdown). Running out stops with an error.

## What we fixed

- Fixed `ts_node_first_child_for_byte`, `ts_node_first_named_child_for_byte`, and `ts_tree_cursor_goto_first_child_for_byte`, these could incorrectly report no child when the byte offset landed in hidden trailing content, such as blank lines between Markdown paragraphs. They now continue past exhausted hidden nodes and find the next visible child, including through nested hidden nodes.
## Install

Install the WASI JavaScript runtime from npm:

```sh
npm install @shaulavo/web-tree-sitter-x
```

```js
import { Parser, Language, TextBuffer } from '@shaulavo/web-tree-sitter-x'
```

Projects that import `web-tree-sitter` can install the runtime under that dependency name:

```json
"web-tree-sitter": "npm:@shaulavo/web-tree-sitter-x@0.28.6"
```

CI also publishes built artifacts on the `web-tree-sitter` Git branch after source checks pass.
Run `sh lib/binding_web/script/package-branch.sh --push` to refresh that branch manually.

## Runtime requirements

The JavaScript runtime requires Node 24+, Bun 1.2.22+, Chromium 144+, Firefox 145+,
or Safari 26.2+ (including iOS). `WebAssembly.Memory.toResizableBuffer()` is optional.
See [memory and heap views](docs/runtime-memory.md) for growth, buffer identity, and allocation lifetimes.

## Build and test

```sh
cd lib/binding_web
bun install --frozen-lockfile
npm run build   # needs Rust: `cargo xtask build-wasm` downloads the WASI SDK and binaryen
npm test        # upstream's tests, plus a comparison against the original web-tree-sitter
```

`node script/bench.mjs <grammar.wasm> <file>` compares speed with the original.
