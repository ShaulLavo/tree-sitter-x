//! Generated queries give the same matches as a model that tries every way to match them.
use std::collections::HashSet;

use tree_sitter::{Language, Parser, Query, QueryCursor, StreamingIterator, Tree, TreeCursor};

use super::helpers::{
    fixtures::get_language,
    hang_limit::{run_with_hang_limit, test_name},
    query_model::{Capture, Item, NodePattern, Pattern, Quantifier, TreeNode},
};
use crate::fuzz::random::Rand;

/// Every document with one to three of these values is an input for the small shapes.
const VALUES: [&str; 4] = ["1", "null", "\"s\"", "true"];

const SOURCES: [&str; 14] = [
    "1 1 null 1",
    "1 null true null 1 null",
    "null \"s\" 1 \"s\" null",
    "1 null null 1 true",
    "[]",
    "[] [1] null",
    "[1, null] 1",
    "[null, 1, 2]",
    "1 [1] 2 [] null",
    "[[1], [2, null]]",
    "[1, \"s\", null]",
    "{\"a\": 1, \"b\": null}",
    "{\"a\": {\"b\": 1}, \"c\": 2} null",
    "[{\"a\": 1}, {\"b\": [1]}, 3]",
];

struct Input<'a> {
    source: &'a str,
    tree: Tree,
    model: TreeNode,
    /// The id of each visible node, in depth-first order.
    node_ids: Vec<usize>,
}

impl<'a> Input<'a> {
    fn new(language: &Language, source: &'a str) -> Self {
        let mut parser = Parser::new();
        parser.set_language(language).unwrap();
        let tree = parser.parse(source, None).unwrap();
        let mut node_ids = Vec::new();
        let model = tree_node(&mut tree.walk(), &mut node_ids);
        Self {
            source,
            tree,
            model,
            node_ids,
        }
    }

    fn matches(&self, query: &Query) -> Vec<Vec<Capture>> {
        let mut result = Vec::new();
        let mut cursor = QueryCursor::new();
        let mut matches = cursor.matches(query, self.tree.root_node(), self.source.as_bytes());
        while let Some(m) = matches.next() {
            let captures = m.captures().iter();
            let captures =
                captures.map(|capture| self.capture(query, capture.index, capture.node.id()));
            result.push(captures.collect());
        }
        result
    }

    fn captures(&self, query: &Query) -> Vec<Capture> {
        let mut result = Vec::new();
        let mut cursor = QueryCursor::new();
        let mut captures = cursor.captures(query, self.tree.root_node(), self.source.as_bytes());
        while let Some((m, index)) = captures.next() {
            let capture = m.captures()[*index];
            result.push(self.capture(query, capture.index, capture.node.id()));
        }
        result
    }

    fn capture(&self, query: &Query, index: u32, node_id: usize) -> Capture {
        let position = self.node_ids.iter().position(|id| *id == node_id);
        let name = query.capture_names()[index as usize].to_string();
        (name, position.unwrap())
    }
}

fn tree_node(cursor: &mut TreeCursor, node_ids: &mut Vec<usize>) -> TreeNode {
    let node = cursor.node();
    let mut result = TreeNode {
        id: node_ids.len(),
        kind: node.kind().to_string(),
        is_named: node.is_named(),
        field: cursor.field_name().map(ToString::to_string),
        children: Vec::new(),
    };
    node_ids.push(node.id());
    if !cursor.goto_first_child() {
        return result;
    }
    loop {
        result.children.push(tree_node(cursor, node_ids));
        if !cursor.goto_next_sibling() {
            break;
        }
    }
    cursor.goto_parent();
    result
}

fn sorted<T: Ord>(mut values: Vec<T>) -> Vec<T> {
    values.sort();
    values
}

fn assert_same_as_model(language: &Language, pattern: &Pattern, inputs: &[Input]) {
    let text = pattern.to_string();
    println!("pattern: {text}");
    let query = Query::new(language, &text).unwrap();
    for input in inputs {
        let mut actual = input.matches(&query);
        let mut expected = pattern.matches(&input.model);
        // A pattern without a single root can match nothing in many places. How often that is
        // reported has no meaning.
        if !pattern.is_rooted() {
            actual.retain(|captures| !captures.is_empty());
            expected.retain(|captures| !captures.is_empty());
        }

        let source = input.source;
        let captures = input.captures(&query);
        let expected_captures = actual.concat();
        assert_eq!(sorted(actual), sorted(expected), "{text} on {source}");
        assert_eq!(
            sorted(captures),
            sorted(expected_captures),
            "captures of {text} on {source}"
        );
    }
}

fn leaf(kind: Option<&str>, is_named: bool) -> NodePattern {
    NodePattern {
        kind: kind.map(ToString::to_string),
        is_named,
        negated_fields: Vec::new(),
        children: Vec::new(),
        has_end_anchor: false,
    }
}

fn node(kind: &str) -> Pattern {
    Pattern::Node(leaf(Some(kind), true))
}

fn item(pattern: Pattern) -> Item {
    Item {
        is_anchored: false,
        pattern,
    }
}

fn anchored(pattern: Pattern) -> Item {
    Item {
        is_anchored: true,
        pattern,
    }
}

fn group(patterns: impl IntoIterator<Item = Pattern>) -> Pattern {
    Pattern::Group(patterns.into_iter().map(item).collect())
}

fn quantified(pattern: Pattern, quantifier: Quantifier) -> Pattern {
    Pattern::Quantified(Box::new(pattern), quantifier)
}

fn captured(pattern: Pattern, name: &str) -> Pattern {
    Pattern::Captured(Box::new(pattern), name.to_string())
}

fn document(children: Vec<Item>) -> Pattern {
    Pattern::Node(NodePattern {
        children,
        ..leaf(Some("document"), true)
    })
}

/// Combine two small parts in every way that a group or an alternation can.
fn combinations(a: &Pattern, b: &Pattern) -> Vec<Pattern> {
    let sequence = group([a.clone(), b.clone()]);
    let alternation = Pattern::Alternation(vec![a.clone(), b.clone()]);
    let sequence_in_alternation = Pattern::Alternation(vec![node("true"), sequence.clone()]);
    let repeated_in_alternation = Pattern::Alternation(vec![
        node("true"),
        quantified(sequence.clone(), Quantifier::OneOrMore),
    ]);
    let nested_alternation = Pattern::Alternation(vec![alternation.clone(), node("true")]);
    vec![
        Pattern::Group(vec![item(a.clone()), anchored(b.clone())]),
        quantified(sequence.clone(), Quantifier::ZeroOrOne),
        quantified(sequence.clone(), Quantifier::OneOrMore),
        quantified(alternation.clone(), Quantifier::ZeroOrMore),
        sequence,
        alternation,
        sequence_in_alternation,
        repeated_in_alternation,
        nested_alternation,
    ]
}

/// The contexts put a combination next to anchors, next to other nodes, or at the root.
fn contexts(pattern: &Pattern) -> [Pattern; 5] {
    let labeled = captured(pattern.clone(), "x");
    let mut before_end = leaf(Some("document"), true);
    before_end.children = vec![item(labeled.clone())];
    before_end.has_end_anchor = true;
    [
        labeled.clone(),
        document(vec![item(labeled.clone())]),
        document(vec![anchored(labeled.clone())]),
        document(vec![item(labeled), anchored(captured(node("null"), "y"))]),
        Pattern::Node(before_end),
    ]
}

#[test]
fn test_small_combinations_are_the_same_as_in_the_model() {
    run_with_hang_limit(
        &test_name!(test_small_combinations_are_the_same_as_in_the_model),
        || {
            let language = get_language("json");
            let one = VALUES.map(ToString::to_string).to_vec();
            let add_value = |sources: &[String]| {
                let sources = sources.iter();
                let longer =
                    sources.flat_map(|source| VALUES.map(|value| format!("{source} {value}")));
                longer.collect::<Vec<_>>()
            };
            let two = add_value(&one);
            let three = add_value(&two);
            let sources = [one, two, three].concat();
            let inputs = sources.iter().map(|source| Input::new(&language, source));
            let inputs = inputs.collect::<Vec<_>>();

            let number = captured(node("number"), "n");
            let null = captured(node("null"), "z");
            let predicate = group([Pattern::Predicate]);
            let parts = [
                node("number"),
                quantified(group([number.clone()]), Quantifier::ZeroOrOne),
                quantified(group([number]), Quantifier::OneOrMore),
                quantified(null, Quantifier::ZeroOrMore),
                quantified(predicate, Quantifier::OneOrMore),
            ];
            // Each pair is checked in one context, and all pairs together cover all of them.
            let mut index = 0;
            for a in &parts {
                for b in &parts {
                    for combination in combinations(a, b) {
                        index += 1;
                        if !combination.has_nodes() {
                            continue;
                        }
                        let pattern = &contexts(&combination)[index % 5];
                        assert_same_as_model(&language, pattern, &inputs);
                    }
                }
            }
        },
    );
}

/// Put a combination in a field, after a field, or in a node without a field.
fn field_contexts(pattern: &Pattern) -> [Pattern; 5] {
    let labeled = captured(pattern.clone(), "x");
    let field = |name: &str| Pattern::Field(name.to_string(), Box::new(labeled.clone()));
    let parent = |children| {
        Pattern::Node(NodePattern {
            children,
            ..leaf(None, true)
        })
    };
    let key = Pattern::Field("key".to_string(), Box::new(captured(node("string"), "k")));
    let mut without_key = leaf(None, true);
    without_key.negated_fields = vec!["key".to_string()];
    without_key.children = vec![item(labeled.clone())];
    [
        parent(vec![item(field("key"))]),
        parent(vec![item(field("value"))]),
        parent(vec![item(key), anchored(field("value"))]),
        field("value"),
        Pattern::Node(without_key),
    ]
}

#[test]
fn test_fields_are_the_same_as_in_the_model() {
    run_with_hang_limit(
        &test_name!(test_fields_are_the_same_as_in_the_model),
        || {
            let sources = [
                "{\"a\": 1}",
                "{\"a\": \"s\", \"b\": null} \"s\"",
                "{\"a\": {\"b\": 1}, \"c\": \"s\"} [\"s\", 1]",
            ];
            let language = get_language("json");
            let inputs = sources.map(|source| Input::new(&language, source));

            let string = captured(node("string"), "s");
            let number = captured(node("number"), "n");
            let parts = [
                node("string"),
                quantified(group([string]), Quantifier::ZeroOrOne),
                quantified(group([number]), Quantifier::OneOrMore),
                quantified(group([Pattern::Predicate]), Quantifier::OneOrMore),
            ];
            for a in &parts {
                for b in &parts {
                    for combination in combinations(a, b) {
                        if !combination.has_nodes() {
                            continue;
                        }
                        for pattern in field_contexts(&combination) {
                            assert_same_as_model(&language, &pattern, &inputs);
                        }
                    }
                }
            }
        },
    );
}

/// Makes random patterns for JSON documents.
struct Generator {
    rng: Rand,
    /// How many more parts the pattern can have.
    budget: usize,
    capture_count: usize,
}

impl Generator {
    fn pick<T: Copy>(&mut self, values: &[T]) -> T {
        values[self.rng.unsigned(values.len() - 1)]
    }

    fn document(&mut self) -> Pattern {
        let mut result = leaf(Some("document"), true);
        result.children = self.items(0, false);
        result.has_end_anchor = self.rng.chance(0.15);
        Pattern::Node(result)
    }

    /// Get parts with `label_count` captures around them. A node can have three captures.
    fn items(&mut self, label_count: usize, in_group: bool) -> Vec<Item> {
        let count = 1 + self.rng.unsigned(2);
        let mut result = Vec::new();
        for index in 0..count {
            // A group cannot start with an anchor or a bare `_`.
            let is_first_in_group = in_group && index == 0;
            result.push(Item {
                is_anchored: !is_first_in_group && self.rng.chance(0.15),
                pattern: self.pattern(label_count, is_first_in_group),
            });
        }
        result
    }

    fn pattern(&mut self, label_count: usize, is_first_in_group: bool) -> Pattern {
        self.budget = self.budget.saturating_sub(1);
        let is_captured = label_count < 3 && self.rng.chance(0.4);
        let label_count = label_count + usize::from(is_captured);
        let mut result = self.content(label_count, is_first_in_group);
        if self.rng.chance(0.4) {
            let quantifier = self.pick(&[
                Quantifier::ZeroOrOne,
                Quantifier::ZeroOrMore,
                Quantifier::OneOrMore,
            ]);
            result = quantified(result, quantifier);
        }
        if is_captured {
            self.capture_count += 1;
            result = captured(result, &format!("c{}", self.capture_count));
        }
        result
    }

    fn content(&mut self, label_count: usize, is_first_in_group: bool) -> Pattern {
        if self.budget == 0 || self.rng.chance(0.55) {
            return self.node(is_first_in_group);
        }
        if self.rng.chance(0.15) {
            return group([Pattern::Predicate]);
        }
        if self.rng.chance(0.5) {
            return Pattern::Group(self.items(label_count, true));
        }
        let branch_count = 1 + self.rng.unsigned(2);
        let branches = (0..branch_count).map(|_| self.pattern(label_count, false));
        Pattern::Alternation(branches.collect())
    }

    fn node(&mut self, is_first_in_group: bool) -> Pattern {
        let kinds = [
            "number", "number", "number", "null", "null", "string", "true", "array", "_", "",
        ];
        match self.pick(&kinds) {
            "" if !is_first_in_group => Pattern::Node(leaf(None, false)),
            "" | "_" => Pattern::Node(leaf(None, true)),
            "array" if self.budget > 0 => {
                let mut array = leaf(Some("array"), true);
                array.children = self.items(0, false);
                array.has_end_anchor = self.rng.chance(0.15);
                Pattern::Node(array)
            }
            kind => node(kind),
        }
    }
}

#[test]
fn test_random_queries_are_the_same_as_in_the_model() {
    const QUERY_COUNT: usize = 600;
    run_with_hang_limit(
        &test_name!(test_random_queries_are_the_same_as_in_the_model),
        || {
            let language = get_language("json");
            let inputs = SOURCES.map(|source| Input::new(&language, source));
            let mut patterns = HashSet::new();
            for seed in 0.. {
                if patterns.len() == QUERY_COUNT {
                    break;
                }
                let mut generator = Generator {
                    rng: Rand::new(seed),
                    budget: 5,
                    capture_count: 0,
                };
                let is_rooted = generator.rng.chance(0.7);
                let pattern = if is_rooted {
                    generator.document()
                } else {
                    generator.pattern(0, false)
                };
                if !pattern.has_nodes() || !patterns.insert(pattern.clone()) {
                    continue;
                }
                assert_same_as_model(&language, &pattern, &inputs);
            }
        },
    );
}
