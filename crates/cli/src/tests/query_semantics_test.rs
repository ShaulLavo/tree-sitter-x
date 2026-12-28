//! What the parts of a query mean in combination with each other.
//!
//! Many of these queries give a different result in upstream tree-sitter, where the parts of a
//! compiled query could undo each other's links.
use tree_sitter::Query;

use super::helpers::{
    allocations,
    fixtures::get_language,
    query_helpers::{assert_capture_order, assert_captures, assert_query_matches},
};

/// `P` in a pattern stands for a group that only has a predicate.
fn assert_rows(rows: &[(&str, &str, &[&[&str]])]) {
    for (pattern, source, expected) in rows {
        let pattern = pattern.replace('P', "((#set! a b))");
        assert_captures(&[(&pattern, source, expected)]);
    }
}

/// Each inner branch can be reached, whatever comes after the inner alternation.
#[test]
fn test_alternations_in_alternations() {
    assert_rows(&[
        (
            "(document [[(string) (number)] @x (null) @y])",
            r#""s" 1 null"#,
            &[&[r#"x "s""#], &["x 1"], &["y null"]],
        ),
        (
            "(document [[(string) (number)] (null)] @x)",
            r#""s" 1 null"#,
            &[&[r#"x "s""#], &["x 1"], &["x null"]],
        ),
        (
            "(document [[[(string) (number)] (null)] (true)] @x)",
            r#""s" 1 null true"#,
            &[&[r#"x "s""#], &["x 1"], &["x null"], &["x true"]],
        ),
        (
            "(document [[(string) (number)]+ (null)] @x)",
            r#""s" 1 null"#,
            &[&[r#"x "s""#, "x 1"], &["x null"]],
        ),
    ]);
}

/// A branch without nodes matches nothing, and the branches after it still count. It gets no
/// capture.
#[test]
fn test_branches_after_a_branch_without_nodes() {
    assert_rows(&[
        ("(document [P (number) @n])", "1", &[&["n 1"]]),
        ("(document [P (number) @n])", "null", &[]),
        (
            "(document [P* (number) @n (string) @s])",
            r#"1 "s""#,
            &[&["n 1"], &[r#"s "s""#]],
        ),
        (
            "(document [P? (number) @n (string) @s])",
            r#"1 "s""#,
            &[&["n 1"], &[r#"s "s""#]],
        ),
        (
            "(document [(P+ (string)) (number) @n])",
            "null 1",
            &[&["n 1"]],
        ),
        (
            "(document [(P+ (string)) (number) @n])",
            r#""s" 1"#,
            &[&["n 1"]],
        ),
        (
            "(document [((P*)+) @g (string)] (null) @z)",
            r#""s" null"#,
            &[&["z null"]],
        ),
        ("(document [(P+)+ (string)] @x)", "1", &[]),
        ("(document [(P+)+ (string)] @x)", r#""s""#, &[&[r#"x "s""#]]),
        (
            "(document [(string) P (number)] @x)",
            r#"1 "s""#,
            &[&["x 1"], &[r#"x "s""#]],
        ),
        ("[(P+ (number) @n) (string)]", "1 2", &[&["n 1"], &["n 2"]]),
    ]);
}

/// The branch repeats at its first node. Another node in between ends the match.
#[test]
fn test_repeated_branch_that_starts_with_a_predicate() {
    assert_rows(&[
        (
            "(document [(P+ (number) @n)+ (string)] (true) @t)",
            "1 2 true",
            &[&["n 1", "n 2", "t true"]],
        ),
        (
            "(document [(P+ (number) @n)+ (string)] (true) @t)",
            "1 null 2 true",
            &[&["n 1", "t true"], &["n 2", "t true"]],
        ),
        (
            "(document [(P* (number))+ @g (string)] (true))",
            "1 null 2 true",
            &[&["g 1"], &["g 2"]],
        ),
        (
            "(document [(P+ (number))+ @g (string)] (true))",
            "1 2 true",
            &[&["g 1", "g 2"]],
        ),
        (
            "(document [(P+ (number))+ @g (string)] (true))",
            "1 null 2 true",
            &[&["g 1"], &["g 2"]],
        ),
        (
            "(document [(P+ (number)?)+ (string)] @g (null) @z)",
            "1 true 2 null",
            &[&["g 1", "z null"], &["g 2", "z null"]],
        ),
    ]);
}

/// The capture goes on the branch's first node.
#[test]
fn test_capture_on_branch_that_starts_with_a_predicate() {
    assert_rows(&[
        (
            "(document [((P*)+ (number)) @g (string)] (true))",
            "1 2 true",
            &[&["g 1"], &["g 2"]],
        ),
        (
            "(document [((P*)+ (number)) @g (string)] (true))",
            "1 null 2 true",
            &[&["g 1"], &["g 2"]],
        ),
        (
            "(document [((P+)+ (number)) (null) @y] @x)",
            "1",
            &[&["x 1"]],
        ),
        ("(document [(P+ (_)?) (null)] @x)", "1", &[&["x 1"]]),
        ("(document [((P*)+ (_)?) (null)] @x)", "1", &[&["x 1"]]),
        (
            "(document [(string) (P+ (number)) @x (null)])",
            "1",
            &[&["x 1"]],
        ),
        ("(document [(P+ (number)) @g (string)])", "1", &[&["g 1"]]),
        ("(document [(string) (P+ (number)) @x])", "1", &[&["x 1"]]),
    ]);
}

/// A field applies to the same nodes as a capture.
#[test]
fn test_field_on_branch_that_starts_with_a_predicate() {
    assert_rows(&[
        (
            "(pair key: [(P+ (_) @k) (number)])",
            r#"{"a": 1}"#,
            &[&[r#"k "a""#]],
        ),
        (
            "(pair value: [(string) (P+ (_) @v)])",
            r#"{"a": 1}"#,
            &[&["v 1"]],
        ),
        (
            "(pair value: ((array)? (number) @n))",
            r#"{"a": 1}"#,
            &[&["n 1"]],
        ),
        (
            "(pair key: ((array)? (_) @k))",
            r#"{"a": 1}"#,
            &[&[r#"k "a""#]],
        ),
    ]);
}

/// The group matches as a whole, or not at all.
#[test]
fn test_optional_group_that_ends_with_a_required_part() {
    assert_rows(&[
        ("(document ((number)+ @n (null) @z)?)", "1", &[]),
        (
            "(document ((number)+ @n (null) @z)?)",
            "1 2 null",
            &[&["n 1", "n 2", "z null"]],
        ),
        ("(document ((number)+ @n (null) @z)*)", "1", &[]),
        (
            "(document ((number)+ @n (null) @z)*)",
            "1 2 null 3 null 4",
            &[&["n 1", "n 2", "z null", "n 3", "z null"]],
        ),
        (
            "(document (string) @s ((number)+ @n (null) @z)? (true) @t)",
            r#""s" 1 true"#,
            &[&[r#"s "s""#, "t true"]],
        ),
        (
            "(document (string) @s ((number)+ @n (null) @z)? (true) @t)",
            r#""s" 1 null true"#,
            &[&[r#"s "s""#, "n 1", "z null", "t true"]],
        ),
    ]);
}

/// Each repetition can begin with any part that can come first.
#[test]
fn test_repetition_in_an_alternation() {
    assert_rows(&[
        (
            "(document [((number)? @n (null) @z)+ (string)])",
            "null null",
            &[&["z null", "z null"]],
        ),
        (
            "(document [((number)? @n (null) @z)+ (string)])",
            "1 null null",
            &[&["n 1", "z null", "z null"]],
        ),
        (
            "(document [((string)? @s (number) @n)+ (true)] (null) @z)",
            "1 2 null",
            &[&["n 1", "n 2", "z null"]],
        ),
        (
            "(document [((string)? @s (number) @n)+ (true)] (null) @z)",
            r#""s" 1 2 null"#,
            &[&[r#"s "s""#, "n 1", "n 2", "z null"]],
        ),
        (
            "(document [(string) (((number)?)+ (null))] @x)",
            "null",
            &[&["x null"]],
        ),
        (
            "(document [(string) (((number)?)+ (null))] @x)",
            "1 null",
            &[&["x 1"], &["x null"]],
        ),
    ]);
}

/// The capture goes on the first node that is matched. If the group starts with a repetition, then
/// that is the first node of each repetition.
#[test]
fn test_capture_on_group_that_starts_with_an_optional_part() {
    assert_rows(&[
        (
            "[(number) @a (((null) @b)? (string) @c)] @x",
            r#"1 null "s""#,
            &[
                &["a 1", "x 1"],
                &["b null", "x null", r#"c "s""#],
                &[r#"c "s""#, r#"x "s""#],
            ],
        ),
        (
            "[(number) @a (((null) @b)? (string) @c)] @x",
            r#""s""#,
            &[&[r#"c "s""#, r#"x "s""#]],
        ),
        (
            "[(number) (((null)?)+ (string))] @x",
            r#"1 null "s""#,
            &[&["x 1"], &["x null"], &[r#"x "s""#]],
        ),
        (
            "[(number) (((null)?)+ (string))] @x",
            r#""s""#,
            &[&[r#"x "s""#]],
        ),
        (
            "(document [(number) (((null) @b)? (string))] @x)",
            r#"null "s""#,
            &[&["b null", "x null"], &[r#"x "s""#]],
        ),
        (
            "(document [(number) (((null)?)+ (string))] @x)",
            r#""s""#,
            &[&[r#"x "s""#]],
        ),
        (
            "(document ((number)? (null)) @g)",
            "1 null",
            &[&["g 1"], &["g null"]],
        ),
        (
            "(document ((number)? (null)? (string)) @g)",
            r#"1 null "s""#,
            &[&["g 1"], &["g null"], &[r#"g "s""#]],
        ),
        ("(document ((number)+) @g)", "1 2", &[&["g 1", "g 2"]]),
        (
            "(document ((number)+ (null)) @g)",
            "1 2 null",
            &[&["g 1", "g 2"]],
        ),
        (
            "(document ((number)* (null)) @g)",
            "1 2 null",
            &[&["g 1", "g 2"], &["g null"]],
        ),
        // Every level of groups can start with a later part.
        (
            "(document ((((number)? (null)?) (string)?) (true)) @g)",
            "null true",
            &[&["g null"], &["g true"]],
        ),
    ]);
}

/// `+` and `*` differ only in whether they can match nothing.
#[test]
fn test_repeated_group_of_optional_parts() {
    assert_rows(&[
        (
            "((number)? @n (null)? @z)+",
            "1 2 null 3 true null null 4",
            &[&["n 1", "n 2", "z null", "n 3", "z null", "z null", "n 4"]],
        ),
        (
            "((number)? @n (null)? @z)*",
            "1 2 null 3 true null null 4",
            &[&["n 1", "n 2", "z null", "n 3", "z null", "z null", "n 4"]],
        ),
        (
            "(document ((number)? @n (null)? @z)*)",
            "1 2 null 3 true null null 4",
            &[&["n 1", "n 2", "z null", "n 3", "z null", "z null", "n 4"]],
        ),
    ]);
}

/// Other nodes can be between the parts of a group, also when it repeats after them.
#[test]
fn test_repeated_group_can_match_later_nodes() {
    assert_rows(&[
        (
            "(document ((number) @n (null))+)",
            "1 null true null 2 null",
            &[&["n 1", "n 2"]],
        ),
        (
            "(document ((number) @n (null)?)+)",
            "1 null true null 2 null",
            &[&["n 1", "n 2"]],
        ),
    ]);
}

/// An anchor applies to the nodes that are matched, unless there is a way around it.
#[test]
fn test_anchors_next_to_skipped_parts() {
    assert_rows(&[
        (
            "(document (array ((number) @a (null)?)+) . (string) @z)",
            r#"[1] true "s""#,
            &[],
        ),
        (
            "(document (array ((number) @a (null)?)+) . (string) @z)",
            r#"[1] "s""#,
            &[&["a 1", r#"z "s""#]],
        ),
        (
            "(document (array ((number) @a (null)?)+ .) . (string) @z)",
            r#"[1] true "s""#,
            &[],
        ),
        (
            "(document (array (number) @a (null)?)+ . (string) @z)",
            r#"[1] true "s""#,
            &[],
        ),
        (
            "(document (array (number) @a (null)?)+ . (string) @z)",
            r#"[1] "s""#,
            &[&["a 1", r#"z "s""#]],
        ),
        (
            "(document ((number) @a (null)? @b) . (string) @z)",
            r#"1 true "s""#,
            &[],
        ),
        (
            "(document ((number) @a (null)? @b) . (string) @z)",
            r#"1 null "s""#,
            &[&["a 1", "b null", r#"z "s""#]],
        ),
        (
            "(document ((number) @a (null)? @b)+ . (string) @z)",
            r#"1 true "s""#,
            &[],
        ),
        (
            "(document ((number) @a (null)? @b)+ . (string) @z)",
            r#"1 "s""#,
            &[&["a 1", r#"z "s""#]],
        ),
        ("(document (number)+ @n .)", "1 2", &[&["n 1", "n 2"]]),
        ("(document (number) @n P* .)", "1 2", &[&["n 2"]]),
        ("(document (number) @n (P*)+ .)", "1 2", &[&["n 2"]]),
        ("(document P+ . (null)* (number)+ @n)", "true 1", &[]),
        (
            "(document P+ . (null)* (number)+ @n)",
            "1 2",
            &[&["n 1", "n 2"]],
        ),
        (
            "(document (number)? @n . (null) @z)",
            "1 null null",
            &[&["n 1", "z null"], &["z null"]],
        ),
        (
            "(document ((number) (null)?)+ @g .)",
            "1 2",
            &[&["g 1", "g 2"]],
        ),
    ]);
}

/// If a node's child patterns match nothing, then an anchor on one side of them has no effect. With
/// anchors on both sides, nothing is allowed between the start and the end of the node.
#[test]
fn test_anchors_around_skipped_children() {
    assert_rows(&[
        ("(array (number)? @n .) @a", "[]", &[&["a []"]]),
        (
            "(array (number)? @n .) @a",
            "[1, null]",
            &[&["a [1, null]"]],
        ),
        (
            "(array . (number)? @n) @a",
            "[null, 1]",
            &[&["a [null, 1]"]],
        ),
        ("(array . (number)? @n .) @a", "[]", &[&["a []"]]),
        ("(array . (number)? @n .) @a", "[1]", &[&["a [1]", "n 1"]]),
        ("(array . (number)? @n .) @a", "[null]", &[]),
        ("(array . (number)? @n .) @a", "[1, 2]", &[]),
        ("(array . (number)* . (null)? .) @a", "[true]", &[]),
        (
            "(array . (number)* (null)? .) @a",
            "[true]",
            &[&["a [true]"]],
        ),
        // The skipped child's anchor does not apply to the array itself.
        (
            "(document (array (number)? @n .) @a)",
            "[] [1] true",
            &[&["a []"], &["a [1]", "n 1"]],
        ),
        (
            "(document (array . (number)? .) @a . (null) @z)",
            "[2, 3] [] null",
            &[&["a []", "z null"]],
        ),
    ]);
}

/// A predicate matches no nodes, so an anchor next to it applies to the nodes around it.
#[test]
fn test_anchors_next_to_predicates() {
    assert_rows(&[
        ("(array (number) @a . (#set! a b))", "[1, 2]", &[&["a 2"]]),
        ("(array (number) @a \",\" . (#set! a b))", "[1, 2]", &[]),
        ("(array . (#set! a b) (number) @a)", "[1, 2]", &[&["a 1"]]),
        ("(array . (#set! a b) (number) @a)", r#"["s", 2]"#, &[]),
        (
            "(array (number) @a . (#set! a b) (number) @b)",
            r#"[1, "s", 2, 3]"#,
            &[&["a 2", "b 3"]],
        ),
        // The first node has to be followed by what the group matches.
        (
            "(document (_) ((#set! a b) . (number) @n))",
            "true null 1",
            &[&["n 1"]],
        ),
    ]);
}

/// A bare `_` matches anonymous nodes, so an anchor after it allows no nodes in between.
#[test]
fn test_wildcards_next_to_anchors() {
    assert_rows(&[
        (
            "(array _ @a . (number) @b)",
            "[1, 2]",
            &[&["a [", "b 1"], &["a ,", "b 2"]],
        ),
        (
            "(array [_ (string)] @a . (number) @b)",
            "[1, 2]",
            &[&["a [", "b 1"], &["a ,", "b 2"]],
        ),
        ("(array (_) @a . (number) @b)", "[1, 2]", &[&["a 1", "b 2"]]),
    ]);
}

/// Each root gives a match only once, and conditions on the root apply.
#[test]
fn test_wildcard_at_the_root() {
    assert_rows(&[
        ("(_ (number)) @p", "[1, 2]", &[&["p [1, 2]"]]),
        (
            "(_ (number) @n) @p",
            "[1, 2]",
            &[&["p [1, 2]", "n 1"], &["p [1, 2]", "n 2"]],
        ),
        ("(_ !key (number) @n)", r#"{"a": 1} [2]"#, &[&["n 2"]]),
        (
            "[(_ (null) @a) (array) @b]",
            "[null]",
            &[&["b [null]"], &["a null"]],
        ),
        (
            "((null)? (_ (number) @n)) @g",
            "null [1] true",
            &[&["g null", "n 1"], &["g [1]", "n 1"]],
        ),
    ]);
}

/// A match without captures is not left out because of a longer match for another root node.
#[test]
fn test_matches_without_captures_after_a_wildcard_root() {
    allocations::record(|| {
        let language = get_language("json");
        let pattern = "[(_ [(number) @a _+] @b) (number)]";
        let query = Query::new(&language, pattern).unwrap();
        assert_query_matches(
            &language,
            &query,
            "[] 1",
            &[
                (0, vec![("a", "1"), ("b", "1")]),
                (0, vec![]),
                (0, vec![("b", "["), ("b", "]")]),
                (0, vec![("b", "[]"), ("b", "1")]),
            ],
        );
    });
}

/// Every match returns each of its captures once, and all captures come back in the order of the
/// nodes. A match that grows does not return its first captures again.
#[test]
fn test_order_of_captures() {
    assert_capture_order(&[
        (
            r#"(array ["[" "]"] @p) @a"#,
            "[1]",
            &["a [1]", "a [1]", "p [", "p ]"],
        ),
        ("(array (number)? @n) @a", "[1]", &["a [1]", "n 1"]),
        (
            "(array (number)* @n) @a",
            "[1, 2]",
            &["a [1, 2]", "a [1, 2]", "n 1", "n 2"],
        ),
        (
            r#"(pair (string)? @k ":" @c) @p"#,
            r#"{"a": 1}"#,
            &[r#"p "a": 1"#, r#"k "a""#, "c :"],
        ),
        ("(number)+ @n", "1 2 3", &["n 1", "n 2", "n 3"]),
        (
            r#"(array ((number) @n ",")+) @a"#,
            "[1, 2, 3]",
            &["a [1, 2, 3]", "n 1", "n 2"],
        ),
        (
            "(array (number) @n . (string)) (array) @a",
            "[1]",
            &["a [1]"],
        ),
    ]);
}
