//! Repetitions whose content can match zero nodes, such as `((a)?)+`, or has no node patterns
//! at all, such as `((#set! a b))+`.
//!
//! These queries used to loop forever, either when they were created or when they were run.
use tree_sitter::{Language, Parser, Query, QueryCursor};

use super::helpers::{
    allocations, fixtures::get_language, hang_limit::run_with_hang_limit,
    query_helpers::collect_matches,
};

macro_rules! test_name {
    ($name:ident) => {
        module_path!()
            .split_once("::")
            .map(|(_, module)| format!("{module}::{}", stringify!($name)))
            .unwrap()
    };
}

/// The captures of each match, without the empty matches of patterns that can match nothing.
fn captures_by_match(language: &Language, pattern: &str, source: &str) -> Vec<Vec<String>> {
    println!("pattern: {pattern}, source: {source}");
    let query = Query::new(language, pattern).unwrap();
    let mut parser = Parser::new();
    parser.set_language(language).unwrap();
    let tree = parser.parse(source, None).unwrap();
    let mut cursor = QueryCursor::new();
    let matches = cursor.matches(&query, tree.root_node(), source.as_bytes());
    collect_matches(matches, &query, source)
        .into_iter()
        .map(|(_, captures)| captures)
        .filter(|captures| !captures.is_empty())
        .map(|captures| captures.iter().map(|(n, t)| format!("{n} {t}")).collect())
        .collect()
}

fn assert_captures(rows: &[(&str, &str, &[&[&str]])]) {
    allocations::record(|| {
        let language = get_language("json");
        for (pattern, source, expected) in rows {
            let actual = captures_by_match(&language, pattern, source);
            assert_eq!(&actual, expected, "pattern: {pattern}, source: {source}");
        }
    });
}

#[test]
fn test_repeated_optional_pattern_is_the_same_as_zero_or_more() {
    run_with_hang_limit(
        &test_name!(test_repeated_optional_pattern_is_the_same_as_zero_or_more),
        || {
            // In each context, `X` stands for a pattern that matches any number of numbers.
            let contexts = [
                "X",
                "(X (null) @z)",
                "((null) @z X)",
                "((null) @z . X . (true) @t)",
                "(document X)",
                "(document . X)",
                "(document X .)",
                "(document X (null) @z)",
                "(document X . (null) @z)",
                "(document . X . (null) @z)",
                "(document (null) @z X (true) @t)",
                "(document (null) @z . X . (true) @t)",
                "(document (array X) . (null) @z)",
                "(pair key: (string) @k value: X)",
            ];
            let repetitions = [
                "((number)? @n)+",
                "((number)* @n)+",
                "[(number)? @n]+",
                "[(number)* @n]+",
                "(((number)? @n)+)+",
                "(((number)? @n)+)*",
                "(((number)? @n)+)?",
                "(((number)? @n)?)+",
            ];
            let sources = [
                "1 2 null 3 true null true null 4 5 true",
                "null 1 2",
                "[1] true null [2] null [] null",
                r#"{"a": 1, "b": null} null"#,
            ];

            allocations::record(|| {
                let language = get_language("json");
                for context in contexts {
                    let reference = context.replace('X', "(number)* @n");
                    for repetition in repetitions {
                        let pattern = context.replace('X', repetition);
                        for source in sources {
                            assert_same_results(&language, &pattern, &reference, source);
                        }
                    }
                }
            });
        },
    );
}

fn assert_same_results(language: &Language, pattern: &str, reference: &str, source: &str) {
    println!("pattern: {pattern}, source: {source}");
    let mut parser = Parser::new();
    parser.set_language(language).unwrap();
    let tree = parser.parse(source, None).unwrap();

    let [actual, expected] = [pattern, reference].map(|text| {
        let query = Query::new(language, text).unwrap();
        let mut cursor = QueryCursor::new();
        let matches = cursor.matches(&query, tree.root_node(), source.as_bytes());
        let matches = collect_matches(matches, &query, source)
            .into_iter()
            .map(|(_, captures)| format!("{captures:?}"))
            .collect::<Vec<_>>();
        (
            matches,
            cursor.did_exceed_match_limit(),
            query.capture_quantifiers(0).to_vec(),
            query.is_pattern_rooted(0),
            query.is_pattern_non_local(0),
        )
    });
    assert_eq!(actual, expected, "{pattern} and {reference} on {source}");
}

#[test]
fn test_repeated_sequence_of_optional_patterns() {
    run_with_hang_limit(
        &test_name!(test_repeated_sequence_of_optional_patterns),
        || {
            assert_captures(&[
                // Each iteration can leave out either part. Other nodes are allowed between
                // the two parts, so `3` and the `null` after `true` are one iteration.
                (
                    "((number)? @n (null)? @z)+",
                    "1 2 null 3 true null null 4",
                    &[&["n 1", "n 2", "z null", "n 3", "z null", "z null", "n 4"]],
                ),
                (
                    "(document ((number)? @n (null)? @z)+)",
                    "1 2 null 3 true null null 4",
                    &[&["n 1", "n 2", "z null", "n 3", "z null", "z null", "n 4"]],
                ),
                (
                    "(document ((number)? @n (null)? @z (true)? @t)+)",
                    "true null 1 true null",
                    &[&["t true", "z null", "n 1", "t true", "z null"]],
                ),
                // Both parts and the group can repeat.
                (
                    "(document (((number)? @n)+ ((null)* @z)+)+)",
                    "null 1 2 null null 3",
                    &[&["z null", "n 1", "n 2", "z null", "z null", "n 3"]],
                ),
                // With an anchor between the parts, nothing can match across `true`.
                (
                    "(document ((number)? @n . (null)? @z)+)",
                    "1 null true 2 null",
                    &[&["n 1", "z null"], &["n 2", "z null"]],
                ),
                // A group's capture applies to its first node, whichever part that is.
                (
                    "(document (((number)?)+ (null)?) @v)",
                    "null",
                    &[&["v null"]],
                ),
            ]);
        },
    );
}

#[test]
fn test_repeated_alternation_with_optional_branch() {
    run_with_hang_limit(
        &test_name!(test_repeated_alternation_with_optional_branch),
        || {
            assert_captures(&[
                (
                    "[(null) (number)*]+ @v",
                    "1 null 2 3 true null",
                    &[&["v 1", "v null", "v 2", "v 3"], &["v null"]],
                ),
                (
                    "(document [(null) @z (number)? @n]+)",
                    "1 null 2 3 true null",
                    &[&["n 1", "z null", "n 2", "n 3"], &["z null"]],
                ),
                (
                    "(document (string) @s . [(null) @z (number)? @n]+ . (true) @t)",
                    r#""a" 1 null true "b" true "c" false true"#,
                    &[
                        &[r#"s "a""#, "n 1", "z null", "t true"],
                        &[r#"s "b""#, "t true"],
                    ],
                ),
                (
                    "[(true) @t ((number)? @n)+]",
                    "1 2 true 3",
                    &[&["n 1", "n 2"], &["t true"], &["n 3"]],
                ),
            ]);
        },
    );
}

#[test]
fn test_anchors_and_fields_around_repeated_optional_patterns() {
    run_with_hang_limit(
        &test_name!(test_anchors_and_fields_around_repeated_optional_patterns),
        || {
            assert_captures(&[
                // An anchor after the parent of a skipped repetition still applies.
                (
                    "(document (array ((number)? @n)+) @a . (null) @z)",
                    "[] true null",
                    &[],
                ),
                (
                    "(document (array ((number)? @n)+) @a . (null) @z)",
                    "[] null [1] null",
                    &[&["a []", "z null"], &["a [1]", "n 1", "z null"]],
                ),
                (
                    "(document . ((number)? @n)+ . (null) @z)",
                    "1 2 null null",
                    &[&["n 1", "n 2", "z null"]],
                ),
                (
                    "(document . ((number)? @n)+ . (null) @z)",
                    "null 1",
                    &[&["z null"]],
                ),
                ("(document . ((number)? @n)+ . (null) @z)", "true null", &[]),
                (
                    "(pair key: ((string)?)+ @k)",
                    r#"{"a": "b", "c": 1}"#,
                    &[&[r#"k "a""#], &[r#"k "c""#]],
                ),
            ]);
        },
    );
}

/// Within an alternation, these queries never looped forever. Their results have not changed.
#[test]
fn test_capture_on_alternation_with_repeated_optional_pattern() {
    run_with_hang_limit(
        &test_name!(test_capture_on_alternation_with_repeated_optional_pattern),
        || {
            assert_captures(&[
                (
                    "(document [(string) (((number)? @n)+ (null) @z)] @v)",
                    "1 2 null true",
                    &[&["n 1", "v 1", "n 2", "v 2", "z null"]],
                ),
                (
                    "(document [(string) (((number)? @n)+ (null) @z)] @v)",
                    "null true",
                    &[&["z null"]],
                ),
            ]);
        },
    );
}

/// Groups that have no node patterns, repeated or made optional.
const REPEATED_PREDICATES: [&str; 9] = [
    "((#set! a b))+",
    "((#set! a b))?",
    "(((#set! a b))+)+",
    "(((#set! a b))?)+",
    "(((#set! a b))+)?",
    "(((#set! a b))? ((#set! a b))+)+",
    "((#set! a b) (#set! a b))+",
    "[(#set! a b)]+",
    "[((#set! a b))]?",
];

#[test]
fn test_repeated_predicate_is_the_same_as_the_predicate() {
    run_with_hang_limit(
        &test_name!(test_repeated_predicate_is_the_same_as_the_predicate),
        || {
            // In each context, `X` stands for the group with the predicate.
            let contexts = [
                "X",
                "(X (number) @n)",
                "(X (number) @n) @g",
                "((number) @n X)",
                "((number) @n X (null) @z)",
                "((number) @n X . (null) @z)",
                "((number)* @n X (null) @z)",
                "(document X)",
                "(document X (number) @n)",
                "(document (number) @n X)",
                "(document (number) @n X .)",
                "(document (number) @n X . (null) @z)",
                "(document . X (number) @n)",
                "(document (number)? @n X (null)? @z)",
                "(document (number X) @n)",
                "(document (array X !key) @a X . (null) @z)",
                "(document (array (number)? @n X) @a . (null) @z)",
                "(pair X key: (string) @k)",
                "(pair key: (string) @k X value: (_) @v)",
                "(pair key: (X (string) @k))",
                "(pair key: X value: (_) @v)",
            ];
            let sources = [
                "1 2 null 3 true null",
                "[1] null [] true null 4",
                r#"{"a": 1, "b": null} null"#,
            ];

            allocations::record(|| {
                let language = get_language("json");
                for context in contexts {
                    let reference = context.replace('X', "((#set! a b))");
                    for predicate in REPEATED_PREDICATES {
                        let pattern = context.replace('X', predicate);
                        for source in sources {
                            assert_same_results(&language, &pattern, &reference, source);
                        }
                    }
                }
            });
        },
    );
}

#[test]
fn test_repeated_group_with_optional_pattern_and_predicate() {
    run_with_hang_limit(
        &test_name!(test_repeated_group_with_optional_pattern_and_predicate),
        || {
            for predicate in REPEATED_PREDICATES {
                for pattern in [
                    "(document ((number)? @n X)+)",
                    "(document ((number)? @n X @x)+)",
                    "(document (X (number)? @n)+)",
                    "(document (X (number)? @n X)*)",
                    "(document [(string) (X (number)? @n)+])",
                    "(document [(string) ((number)? @n X)+])",
                ] {
                    let pattern = pattern.replace('X', predicate);
                    assert_captures(&[
                        (&pattern, "1 2 null 3", &[&["n 1", "n 2"], &["n 3"]]),
                        (&pattern, "null", &[]),
                    ]);
                }
            }
            assert_captures(&[
                (
                    "(document ((number) @n (#eq? @n \"2\") ((#eq? @n \"2\"))+))",
                    "1 2 3",
                    &[&["n 2"]],
                ),
                // A group's capture applies to its first node, which is after the predicate.
                (
                    "(document [(string) (((#set! a b))+ (number))] @x)",
                    "1 2",
                    &[&["x 1"], &["x 2"]],
                ),
            ]);
        },
    );
}

/// A branch without node patterns matches nothing, and does not hide the branches after it.
#[test]
fn test_alternation_with_repeated_predicate() {
    run_with_hang_limit(
        &test_name!(test_alternation_with_repeated_predicate),
        || {
            for predicate in ["((#set! a b))*", "((#set! a b))+", "((#set! a b))?"] {
                for (pattern, source, expected) in [
                    (
                        "[(number) @n X (string) @c]",
                        r#""s" 1 "t""#,
                        &[&[r#"c "s""#][..], &["n 1"], &[r#"c "t""#]][..],
                    ),
                    ("[X (number) @n]", r#""s" 1 2"#, &[&["n 1"], &["n 2"]]),
                    ("[(number) @n X]", r#""s" 1 2"#, &[&["n 1"], &["n 2"]]),
                    ("(document [X (number) @n])", "1 null", &[&["n 1"]]),
                    (
                        "(document [(number) @n X] (string) @c)",
                        r#"1 "t""#,
                        &[&["n 1", r#"c "t""#]],
                    ),
                    (
                        "(document (number) @n [X X]+ (string) @c)",
                        r#"1 "t""#,
                        &[&["n 1", r#"c "t""#]],
                    ),
                ] {
                    assert_captures(&[(&pattern.replace('X', predicate), source, expected)]);
                }
            }
        },
    );
}

/// These inputs have only one repetition of the branch. If there are more, the loop back to the
/// branch still leads to a step that matches any node.
#[test]
fn test_repeated_branch_that_starts_with_repeated_predicate() {
    run_with_hang_limit(
        &test_name!(test_repeated_branch_that_starts_with_repeated_predicate),
        || {
            // In each context, `X` stands for the group with the predicate.
            let contexts = [
                "(document [(X (number) @n)+ (string)] (true) @t)",
                "(document [(X (number) @n)* (string)] (true))",
                "(document [(string) (X (number) @n)+ (null)] (true) @t)",
            ];
            let sources = ["1 true", "1 null true", r#""s" 1 true"#, r#"1 "s" true"#];
            allocations::record(|| {
                let language = get_language("json");
                for context in contexts {
                    let reference = context.replace('X', "((#set! a b))");
                    for predicate in REPEATED_PREDICATES.iter().chain(&["((#set! a b))*"]) {
                        let pattern = context.replace('X', predicate);
                        for source in sources {
                            assert_same_results(&language, &pattern, &reference, source);
                        }
                    }
                }
            });
        },
    );
}

/// A branch's label is only on its first step. If that step is a repeated predicate, then the
/// loop back to it is what captures the branch's node, so the loop must stay.
#[test]
fn test_captures_on_repeated_branch_that_starts_with_repeated_predicate() {
    run_with_hang_limit(
        &test_name!(test_captures_on_repeated_branch_that_starts_with_repeated_predicate),
        || {
            for pattern in [
                "(document [(((#set! a b))+ (_)?)+ (string)] @g (null) @z)",
                "(document [(((#set! a b))* (_)?)+ (string)] @g (null) @z)",
                "(document [((((#set! a b))*)+ (_)?)+ @g (string)] (null) @z)",
                "(document [(((#set! a b))+ (number)?)+ (string)] @g (null) @z)",
            ] {
                assert_captures(&[(pattern, "1 null", &[&["g 1", "z null"]])]);
            }

            // The second number should be captured too, so only check the first one.
            let language = get_language("json");
            let pattern = "(document [((((#set! a b))*)+ (number)) @g (string)] (true))";
            let matches = captures_by_match(&language, pattern, "1 2 true");
            let mut captures = matches.iter().flatten();
            assert!(captures.any(|capture| capture == "g 1"), "{matches:?}");
        },
    );
}

/// When a state can go on past a group in two ways, it must not become two states that go on
/// from the same step. Otherwise, the number of states would double with each group.
#[test]
fn test_many_repeated_predicates_do_not_add_states() {
    run_with_hang_limit(
        &test_name!(test_many_repeated_predicates_do_not_add_states),
        || {
            let groups = [
                "X+",
                "X*",
                "X?",
                "(X*)*",
                "(X+)*",
                "[X+ X+]",
                "[X* X* X*]",
                "[(X* X+) X?]*",
            ];
            let groups_with_node = ["[(true) X*]", "(X* (true)?)+"];
            // Each of these leaves another state behind at the group, so the number of states
            // grows faster, as it does for `(_)?`. If it doubled, it would be over the limit.
            let groups_that_loop = [
                "[(X*)*]",
                "[X+ (X* X*)+]*",
                "[(X* X*)+ X]*",
                "[[X+]* [X+ X+]]",
                "[(X* (true)?)+ (string)]*",
                "[((X*)+ (true)?)+ (string)]*",
            ];

            for group in groups.iter().chain(&groups_with_node) {
                let row = [*group; 25].join(" ");
                assert_few_states(&format!("(document (null) @z {row} (number) @n)"));
            }
            for group in groups_that_loop {
                let row = [group; 10].join(" ");
                assert_few_states(&format!("(document (null) @z {row} (number) @n)"));
            }
            for group in groups {
                for quantifier in ["+", "*"] {
                    let nested = (0..20).fold("(number)? @n".to_string(), |content, _| {
                        format!("({group} {content}){quantifier}")
                    });
                    assert_few_states(&format!("(document (null) @z {nested})"));
                }
            }
        },
    );
}

/// Each state in progress needs a list for its captures, so a limit on the number of lists
/// also limits the number of states.
fn assert_few_states(pattern: &str) {
    const MAX_STATES: u32 = 1024;
    let source = "null 1";
    let pattern = pattern.replace('X', "((#set! a b))");
    println!("pattern: {pattern}");
    let language = get_language("json");
    let query = Query::new(&language, &pattern).unwrap();
    let mut parser = Parser::new();
    parser.set_language(&language).unwrap();
    let tree = parser.parse(source, None).unwrap();
    let mut cursor = QueryCursor::new();
    cursor.set_match_limit(MAX_STATES);
    let matches = cursor.matches(&query, tree.root_node(), source.as_bytes());
    let matches = collect_matches(matches, &query, source);
    assert_eq!(matches, [(0, vec![("z", "null"), ("n", "1")])], "{pattern}");
    assert!(!cursor.did_exceed_match_limit(), "{pattern}");
}

/// The anchor in the group is on the very first step of the query.
#[test]
fn test_optional_group_that_starts_with_predicate_and_anchor() {
    run_with_hang_limit(
        &test_name!(test_optional_group_that_starts_with_predicate_and_anchor),
        || {
            assert_captures(&[
                (
                    "((#set! a b) . (number) @n)*",
                    "1 2 null",
                    &[&["n 1", "n 2"]],
                ),
                (
                    "((#set! a b) . (number) @n)?",
                    "1 2 null",
                    &[&["n 1"], &["n 2"]],
                ),
            ]);
        },
    );
}
