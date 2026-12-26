//! Transport the ordinary C tables without their zero-filled cells and duplicate
//! symbol groups. The grammar expands these once, before exposing the `TSLanguage`.
//! Both table layouts, including the order seen by the lookahead iterator, stay
//! identical to those produced by the native generator.

use std::{collections::VecDeque, fmt::Write as _};

use rustc_hash::FxHashMap;

use super::{ActionListId, Generator, GotoAction, ParseAction, Symbol, SymbolType};
use crate::tables::ParseState;

#[derive(Default)]
struct Stream(Vec<u8>);

impl Stream {
    fn push(&mut self, mut word: usize) {
        while word >= 128 {
            self.0.push((word as u8) | 128);
            word >>= 7;
        }
        self.0.push(word as u8);
    }

    fn delta(&mut self, value: u16, old: u16) {
        let delta = value.wrapping_sub(old) as i16;
        self.push(usize::from(((delta << 1) ^ (delta >> 15)) as u16));
    }

    fn append(&self, name: &str, out: &mut String) {
        write!(out, "static const uint8_t ts_{name}[] = {{").unwrap();
        if self.0.is_empty() {
            out.push('0');
        }
        for (i, byte) in self.0.iter().enumerate() {
            if i % 32 == 0 {
                out.push_str("\n  ");
            }
            write!(out, "{byte},").unwrap();
        }
        out.push_str("\n};\n");
    }
}

// Most cells in rows with the same layout have not changed. A zero bit
// copies the previous cell without consuming any bytes from the delta stream.
#[derive(Default)]
struct RowChanges {
    flags: Stream,
    deltas: Stream,
    index: usize,
}

impl RowChanges {
    fn push(&mut self, value: u16, old: u16) {
        if self.index.is_multiple_of(8) {
            self.flags.0.push(0);
        }
        if value != old {
            self.flags.0[self.index / 8] |= 1 << (self.index % 8);
            self.deltas.delta(value, old);
        }
        self.index += 1;
    }
}

#[derive(Default)]
pub(super) struct Packed {
    primary: Stream,
    modes: Vec<(u32, u32, usize)>,
    bases: Stream,
    changes: Stream,
    positions: Stream,
    values: Stream,
    lengths: Stream,
    small_rows: Stream,
    small_values: Stream,
    small_changes: RowChanges,
    layouts: FxHashMap<Vec<usize>, (usize, Vec<u16>)>,
    small_keys: Stream,
    small_literals: Stream,
    small_words: usize,
    groups: FxHashMap<Vec<u16>, usize>,
    lists: Stream,
    actions: Stream,
    targets: Stream,
    last_target: u16,
    reductions: Stream,
    action_count: usize,
}

fn symbol_id(g: &Generator, symbol: Symbol) -> usize {
    if symbol == Symbol::EndOfNonTerminalExtra {
        return 0;
    }
    g.symbol_order[&symbol]
}

fn differences(a: &[u16], b: &[u16], cutoff: usize) -> usize {
    let mut count = 0;
    for (a, b) in a.iter().zip(b) {
        count += usize::from(a != b);
        if count >= cutoff {
            break;
        }
    }
    count
}

const ROW_WINDOW: usize = 96;

fn base_row(rows: &VecDeque<Vec<u16>>, row: &[u16], empty: &[u16]) -> usize {
    let mut distance = 0;
    let mut cost = differences(row, empty, usize::MAX);
    // Rows are sorted by population, so a short window finds similar states
    // without searching all pairs in large generated grammars.
    for (i, candidate) in rows.iter().rev().enumerate() {
        let next = differences(row, candidate, cost);
        if next < cost {
            cost = next;
            distance = i + 1;
        }
    }
    distance
}

fn dense_row(g: &Generator, i: usize, ids: &FxHashMap<ActionListId, u32>) -> Vec<u16> {
    let state = &g.parse_table.states[i];
    let mut row = vec![0; g.parse_table.symbols.len()];
    for (&symbol, action) in state.terminal_entries.iter(&g.parse_table.symbol_lists) {
        row[symbol_id(g, symbol)] = ids[action] as u16;
    }
    for (&symbol, goto) in state.nonterminal_entries.iter() {
        row[symbol_id(g, symbol)] = match *goto {
            GotoAction::Goto(id) => id as u16,
            GotoAction::ShiftExtra => i as u16,
        };
    }
    row
}

impl Packed {
    pub(super) fn primary(&mut self, state: usize, first: usize) {
        self.primary.push(state - first);
    }

    pub(super) fn mode(&mut self, state: &ParseState, reserved: usize, ends_extra: bool) {
        let mode = if ends_extra {
            (u32::from(u16::MAX), 0, 0)
        } else {
            (state.lex_state_id, state.external_lex_state_id, reserved)
        };
        self.modes.push(mode);
    }

    fn emit_modes(&self, out: &mut String, abi_version: usize) {
        let mut ids = FxHashMap::default();
        let mut runs = Stream::default();
        let mut modes = Stream::default();
        let reserved = abi_version >= super::ABI_VERSION_WITH_RESERVED_WORDS;
        let ty = if reserved { "TSLexerMode" } else { "TSLexMode" };
        writeln!(out, "static const {ty} ts_modes[] = {{").unwrap();
        for group in self.modes.chunk_by(|a, b| a == b) {
            let (lex, ext, set) = group[0];
            let next_id = ids.len();
            let id = *ids.entry(group[0]).or_insert(next_id);
            runs.push(group.len());
            modes.push(id);
            if id != next_id {
                continue;
            }
            write!(out, "  {{{lex},{ext}").unwrap();
            if reserved {
                write!(out, ",{set}").unwrap();
            }
            out.push_str("},\n");
        }
        out.push_str("};\n");
        runs.append("mode_runs", out);
        modes.append("mode_ids", out);
    }

    pub(super) fn dense(&mut self, g: &Generator, ids: &FxHashMap<ActionListId, u32>) {
        let mut rows = VecDeque::with_capacity(ROW_WINDOW);
        let empty = vec![0; g.parse_table.symbols.len()];
        for i in 0..g.large_state_count {
            let row = dense_row(g, i, ids);
            let distance = base_row(&rows, &row, &empty);
            let base = rows.get(rows.len() - distance).unwrap_or(&empty);
            self.bases.push(distance);
            self.patch(&row, base);
            if rows.len() == ROW_WINDOW {
                rows.pop_front();
            }
            rows.push_back(row);
        }
    }

    fn patch(&mut self, row: &[u16], base: &[u16]) {
        let mut groups = Vec::<(u16, Vec<usize>)>::new();
        let mut slots = FxHashMap::default();
        for (i, &value) in row.iter().enumerate() {
            if value == base[i] {
                continue;
            }
            let slot = *slots.entry(value).or_insert(groups.len());
            if slot == groups.len() {
                groups.push((value, Vec::new()));
            }
            groups[slot].1.push(i);
        }
        self.changes.push(groups.len());
        for (value, positions) in groups {
            self.values.push(usize::from(value));
            self.lengths.push(positions.len());
            let mut last = 0;
            for position in positions {
                self.positions.push(position - last);
                last = position;
            }
        }
    }

    // Tag zero aliases an existing row. Tag one reuses its symbol groups
    // with new action values. Larger tags introduce a complete row.
    pub(super) fn small(
        &mut self,
        g: &Generator,
        state: usize,
        previous: Option<usize>,
        groups: &[((u32, SymbolType), Vec<Symbol>)],
    ) {
        if let Some(first) = previous {
            self.small_rows.push(0);
            self.small_rows.push(state - first);
            return;
        }
        let mut layout = Vec::with_capacity(groups.len());
        let mut values = Vec::with_capacity(groups.len());
        self.small_words += 1;
        for ((value, _), symbols) in groups {
            let keys = symbols.iter().map(|&s| symbol_id(g, s) as u16).collect();
            layout.push(self.symbols(keys));
            values.push(*value as u16);
            self.small_words += 2 + symbols.len();
        }
        if let Some((previous, base)) = self.layouts.get(&layout) {
            self.small_rows.push(1);
            self.small_rows.push(state - previous);
            for (&value, &old) in values.iter().zip(base) {
                self.small_changes.push(value, old);
            }
        } else {
            self.small_rows.push(groups.len() + 2);
            for (&id, &value) in layout.iter().zip(&values) {
                self.small_keys.push(id);
                self.small_values.push(usize::from(value));
            }
        }
        self.layouts.insert(layout, (state, values));
    }

    fn symbols(&mut self, keys: Vec<u16>) -> usize {
        if let Some(&id) = self.groups.get(&keys) {
            return id;
        }
        self.small_literals.push(keys.len());
        for &key in &keys {
            self.small_literals.push(usize::from(key));
        }
        let id = self.groups.len();
        self.groups.insert(keys, id);
        id
    }

    pub(super) fn action_list(&mut self, g: &Generator, id: ActionListId) {
        let actions = g.parse_table.action_lists.get(id);
        self.lists
            .push(actions.len() * 2 + usize::from(id.reusable()));
        self.action_count += actions.len() + 1;
        for &action in actions {
            self.action(g, action);
        }
    }

    fn action(&mut self, g: &Generator, action: ParseAction) {
        match action {
            ParseAction::Accept => self.actions.push(2),
            ParseAction::Recover => self.actions.push(3),
            ParseAction::ShiftExtra => self.actions.push(4),
            ParseAction::Shift {
                state,
                is_repetition,
            } => {
                self.actions.push(usize::from(is_repetition) * 8);
                self.targets.delta(state as u16, self.last_target);
                self.last_target = state as u16;
            }
            ParseAction::Reduce {
                symbol,
                child_count,
                dynamic_precedence,
                production_id,
            } => {
                self.actions.push(1);
                self.reductions.push(symbol_id(g, symbol));
                self.reductions.push(usize::from(child_count));
                self.reductions.push(usize::from(dynamic_precedence as u16));
                self.reductions.push(usize::from(production_id));
            }
        }
    }

    pub(super) fn emit(self, out: &mut String, abi_version: usize) {
        self.primary.append("primary", out);
        self.emit_modes(out, abi_version);
        self.bases.append("bases", out);
        self.changes.append("changes", out);
        self.lengths.append("lengths", out);
        self.positions.append("positions", out);
        self.values.append("values", out);
        self.small_rows.append("rows", out);
        self.small_values.append("small_values", out);
        self.small_changes.deltas.append("deltas", out);
        self.small_changes.flags.append("changed", out);
        self.small_keys.append("keys", out);
        self.small_literals.append("literals", out);
        self.lists.append("lists", out);
        self.actions.append("actions", out);
        self.targets.append("targets", out);
        self.reductions.append("reductions", out);
        writeln!(out, "#define TS_ACTION_WORDS {}", self.action_count).unwrap();
        writeln!(out, "#define TS_SMALL_WORDS {}", self.small_words).unwrap();
        writeln!(out, "#define TS_GROUPS {}", self.groups.len()).unwrap();
        out.push_str(include_str!("unpack.c.inc"));
    }
}
