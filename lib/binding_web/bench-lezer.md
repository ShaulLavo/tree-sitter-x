# TypeScript parsing and highlighting against Lezer

The benchmark uses the normal package root, the release runtime, a TypeScript
grammar and the repository's TypeScript and JavaScript highlight queries. The
other engine uses the TypeScript dialect of `@lezer/javascript`, `TreeFragment`,
`highlightTree` and `classHighlighter`. The benchmark dependencies are development
dependencies and stay out of the published package.

## Measured results on December 27, 2026

On an Apple M1 with Chromium 159.0.8154.6, build `696ece6b` reached the last
highlight sooner than Lezer on all seven warm inputs and five of seven cold
inputs. The cold result for mixed lines is a tie in practice. Lezer was faster
at highlighting a tree that was already parsed on all seven inputs. It also won
six of seven viewport comparisons.

The comparison uses `455221fa` as the Tree-sitter-X baseline. Each version
generated its own grammar from `tree-sitter-typescript@0.23.2`. Lezer uses
`@lezer/javascript@1.5.7`. The table shows median milliseconds over six
interleaved rounds with chunked input and ten independent edits per round.
Every synthetic case has 1,048,576 UTF-16 units. The source case has 149,857.

| Input | Previous warm | New warm | Lezer warm | New cold | Lezer cold | New edit | Lezer edit |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Repeated declarations | 159.95 | 116.00 | 167.70 | 173.90 | 186.50 | 0.025 | 0.300 |
| Typed functions | 393.75 | 294.40 | 453.65 | 369.40 | 459.50 | 0.065 | 0.760 |
| Mixed lines | 111.85 | 83.15 | 125.30 | 137.45 | 137.55 | 0.040 | 0.230 |
| Long array | 546.70 | 360.10 | 416.15 | 463.40 | 430.30 | 0.090 | 0.705 |
| Unicode | 201.20 | 145.75 | 220.40 | 211.30 | 224.40 | 0.045 | 0.400 |
| Bridge sources | 30.80 | 22.80 | 36.90 | 61.20 | 57.30 | 0.120 | 0.390 |
| Repeated syntax errors | 668.55 | 536.90 | 1,639.05 | 633.30 | 1,607.70 | 412.905 | 3.050 |

The long array edit previously took 122.390 ms. Reusing balanced list nodes
brought it below a tenth of a millisecond on this machine. The malformed
fixture is a remaining problem. It forces recovery on every line, so most
of the old tree cannot be reused safely.

### Browser assets in bytes

| Asset | Previous raw | New raw | Previous gzip | New gzip |
| --- | ---: | ---: | ---: | ---: |
| Browser JS | 50,214 | 50,482 | 14,946 | 15,169 |
| C runtime Wasm | 166,075 | 156,329 | 72,861 | 69,664 |
| TypeScript grammar | 1,019,598 | 169,405 | 117,795 | 61,199 |
| Highlight queries | 4,253 | 4,253 | 1,419 | 1,419 |
| **Tree-sitter-X total** | **1,240,140** | **380,469** | **207,021** | **147,451** |
| Lezer total | 132,499 | 132,499 | 48,710 | 48,710 |

The new transfer is 28.8% smaller with gzip and still 3.03 times the size of
Lezer. With Brotli the totals were 159,963 bytes before and 125,971 after,
compared with 41,273 for Lezer. Node 26.12.1 compressed the assets. Rebuilding
the grammar accounts for most of the savings. Existing prebuilt grammars
keep their original size.

## Reproduction

From the repository root, build the CLI and the release web package.

```sh
cargo build --release -p tree-sitter-cli
cd lib/binding_web
bun install --frozen-lockfile
npm run build
node script/bench-lezer.mjs --sizes
node script/bench-lezer.mjs --browser chromium --chunked --edits 10 --rounds 6 > warm.json
node script/bench-lezer.mjs --browser chromium --chunked --edits 10 --cold --rounds 6 > cold.json
```

The script generates the pinned TypeScript grammar in a temporary directory.
Use `--grammar <path>` for a specific compiled grammar. To include a previous
release, pass `--baseline <directory>` containing its package manifest, JS and
Wasm files. The baseline uses the same grammar unless you also specify
`--baseline-grammar <path>`. Comparing the same grammar isolates runtime changes.
Comparing each release's generated grammar measures the complete change.

Use `--browser chromium`, `--browser firefox` or `--browser webkit` with installed
Playwright browsers. `--executable <path>` selects a local browser executable.
Run one or more inputs with `--corpus repeated`, `--corpus realistic`,
`--corpus mixed`, `--corpus long-line`, `--corpus unicode`, `--corpus malformed`,
`--corpus source` or `--file <path>`. Each synthetic input defaults to 1,048,576
UTF-16 code units. `--units` changes this length. The source case concatenates
the actual bridge sources. Input hashes and individual samples are in the JSON.

## Reading the results

- **Transfer** sums the independently compressed JS, runtime, grammar and query
  assets. Both JS bundles use the same browser target and minifier. The report
  includes raw bytes, gzip level 9, Brotli and each file's SHA-256. Compression
  results can vary with Node and its compression libraries.
- **Open** measures parsing through consumption of the last highlight. Warm
  trials run an untimed pass first. Cold trials include module initialization,
  grammar loading and query compilation in a fresh worker or browser page.
  Input and asset bytes are already available. Network, worker creation,
  conversion to editor tokens, layout and painting are outside the timers.
- **Full query** consumes `Query.captureRanges` or `highlightTree` on the parsed
  tree. **Viewport** uses `Query.captures` with node end offsets or the bounded
  Lezer traversal over the middle 4,096 units. The viewport sample averages
  eight calls. The Tree-sitter calls use a progress callback that never cancels.
- **Edit** averages independent single-character insertions distributed across
  the original input. Each sample includes preparing the old tree or fragments,
  incremental parsing, checking the new length and releasing temporary trees.
  Text and edit coordinates are prepared beforehand. `--chunked` uses 4,096-unit
  reads for both engines. The default supplies strings.
- Each pair reverses engine order. The script requires an even number of rounds
  with two builds and a multiple of six with three to balance positions.
  The report gives median elapsed time and, when
  available, mean calling-thread CPU time. Use the measured open samples
  directly. Adding separately calculated medians can give a different result.

Tree-sitter returns query captures, which can overlap. Lezer emits styled
spans. Their node systems, coverage and tag names differ. The script checks
bounds, counts and ordered span checksums within each engine, and requires the
two Tree-sitter builds to agree when a baseline is supplied. The differential
suite separately compares syntax trees, changed ranges and capture order with
upstream Tree-sitter.
