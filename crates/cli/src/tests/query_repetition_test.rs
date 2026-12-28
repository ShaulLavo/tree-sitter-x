//! Repetitions whose content can match zero nodes, such as `((a)?)+`.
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
