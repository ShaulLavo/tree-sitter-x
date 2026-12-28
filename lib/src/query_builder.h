#ifndef TREE_SITTER_QUERY_BUILDER_H_
#define TREE_SITTER_QUERY_BUILDER_H_

#ifdef __cplusplus
extern "C" {
#endif

#include "./array.h"
#include "tree_sitter/api.h"
#include <stdbool.h>
#include <stdint.h>

#define MAX_STEP_CAPTURE_COUNT 3
#define MAX_QUERY_PATTERN_DEPTH 100

static const uint16_t PATTERN_DONE_MARKER = UINT16_MAX;
static const uint16_t NONE = UINT16_MAX;
static const uint32_t QUERY_LIST_NONE = UINT32_MAX;
static const uint32_t QUERY_EXPR_NONE = UINT32_MAX;
static const TSSymbol WILDCARD_SYMBOL = 0;

/*
 * QueryStep - A step in the process of matching a query. Each node within
 * a query S-expression corresponds to one of these steps, and every step
 * matches exactly one node. The basic properties of a node are represented
 * by these fields:
 * - `symbol` - The grammar symbol to match. A zero value represents the
 *    wildcard symbol, '_'.
 * - `field` - The field name to match. A zero value means that a field name
 *    was not specified.
 * - `capture_ids` - An array of integers representing the names of captures
 *    associated with this node in the pattern, terminated by a `NONE` value.
 * - `depth` - The depth where this node occurs in the pattern. The root node
 *    of the pattern has depth zero. The step after a pattern's last node has the
 *    depth `PATTERN_DONE_MARKER`. A state that reaches it has matched the pattern.
 * - `negated_field_list_id` - An id representing a set of fields that must
 *    not be present on a node matching this step.
 * - `is_last_child` - Indicates that the node matching this step cannot have any
 *    subsequent named siblings.
 * - `always_captures_children` - Indicates that every match of this step captures some node
 *    inside of the step's node. It is not set for labeled copies, which have no child patterns
 *    of their own.
 *
 * The steps of a pattern are in the order of its text, but that order has no meaning
 * when matching. What can match after a step is in these lists of `QueryTransition`s:
 * - `next_steps` - What can match after the step's node. If the node has child patterns,
 *    these are the first of them.
 * - `next_siblings` - What can match after the step's node and all of its children. This
 *    is the same list as `next_steps` if the node has no child patterns.
 *
 * Steps also store some derived state that summarizes how they relate to other
 * steps within the same pattern. This is used to optimize the matching process:
 * - `tries_later_siblings` - Indicates that a state must not only match this step with the
 *    first possible node, but also with later siblings of that node, because that can lead
 *    to different results.
 * - `parent_pattern_guaranteed` - Indicates that if this step is reached, then
 *    it and all of its subsequent sibling steps within the same parent pattern
 *    are guaranteed to match.
 * - `root_pattern_guaranteed` - Similar to `parent_pattern_guaranteed`, but
 *    for the entire top-level pattern. When iterating through a query's
 *    captures using `ts_query_cursor_next_capture`, this field is used to
 *    detect that a capture can safely be returned from a match that has not
 *    even completed yet.
 * - `is_replaceable` - Indicates that when a state waits for this step, another state of the
 *    same match that waits for a different step can still replace it. Then it is not known
 *    yet which of them returns the captures that they have in common.
 * - `is_labeled_copy` - Indicates that this step is a copy of another one, with the
 *    captures and field of a group. See `QueryExpr`.
 */
typedef struct {
  uint32_t next_steps;
  uint32_t next_siblings;
  TSSymbol symbol;
  TSSymbol supertype_symbol;
  TSFieldId field;
  uint16_t capture_ids[MAX_STEP_CAPTURE_COUNT];
  uint16_t depth;
  uint16_t negated_field_list_id;
  bool is_named: 1;
  bool is_last_child: 1;
  bool always_captures_children: 1;
  bool is_missing: 1;
  bool is_labeled_copy: 1;
  bool tries_later_siblings: 1;
  bool is_replaceable: 1;
  bool root_pattern_guaranteed: 1;
  bool parent_pattern_guaranteed: 1;
} QueryStep;

typedef Array(QueryStep) QueryStepArray;

/*
 * QueryGap - The siblings that are allowed between two matched nodes, or between the
 * start of a node's children and its first matched child. A larger value allows less.
 */
typedef enum {
  QueryGapAnyNodes,
  // Two patterns with an anchor between them.
  QueryGapAnonymousNodes,
  // Two repetitions of a pattern, or a bare `_` and a pattern with an anchor between them.
  QueryGapNoNodes,
} QueryGap;

typedef enum {
  // The step `index` can match next, after the given gap.
  QueryTransitionStep,
  // Everything in the list `index` can come next.
  QueryTransitionList,
  // The rest of the list requires that the last matched node with the depth `index` in the
  // pattern has no later named siblings.
  QueryTransitionLastChild,
  // The rest of the list requires that the step's node has no named children.
  QueryTransitionNoChildren,
  // Like `QueryTransitionStep`, but the step is the start of another repetition of a group with
  // several nodes. It is not known whether the grammar allows the whole group once more, so the
  // `root_pattern_guaranteed` flags of steps do not apply from here on.
  QueryTransitionRepeatedGroup,
} QueryTransitionKind;

/*
 * QueryTransition - An entry in a list of what can match next. The lists of all patterns
 * are in one array, and `is_last` marks where each of them ends. A list is identified by the
 * index of its first entry. Its order is the order in which states are created.
 */
typedef struct {
  uint32_t index: 26;
  uint32_t kind: 3;
  uint32_t gap: 2;
  uint32_t is_last: 1;
} QueryTransition;

typedef Array(QueryTransition) QueryTransitionArray;

// Determine if an entry is a condition for the rest of its list, and not something to go to.
static inline bool ts_query_transition__is_condition(QueryTransition self) {
  return self.kind == QueryTransitionLastChild || self.kind == QueryTransitionNoChildren;
}

/*
 * QueryTransitionIterator - Walks through a list, and through the lists that it leads to.
 *
 * Only repetitions have a list that goes on after leading to another one, so there are at
 * most as many places to return to as there are levels of nesting in a query.
 */
typedef struct {
  const QueryTransition *transitions;
  uint32_t index;
  uint32_t return_count;
  uint32_t return_indices[MAX_QUERY_PATTERN_DEPTH];
} QueryTransitionIterator;

static inline void ts_query_transition_iterator_init(
  QueryTransitionIterator *self,
  const QueryTransitionArray *transitions,
  uint32_t list
) {
  self->transitions = transitions->contents;
  self->index = list;
  self->return_count = 0;
}

// Get the next entry that is not itself a list.
static inline bool ts_query_transition_iterator_next(
  QueryTransitionIterator *self,
  QueryTransition *result
) {
  for (;;) {
    if (self->index == QUERY_LIST_NONE) {
      if (self->return_count == 0) return false;
      self->index = self->return_indices[--self->return_count];
    }
    QueryTransition transition = self->transitions[self->index];
    uint32_t next_index = transition.is_last ? QUERY_LIST_NONE : self->index + 1;
    if (transition.kind != QueryTransitionList) {
      self->index = next_index;
      *result = transition;
      return true;
    }
    if (next_index != QUERY_LIST_NONE) {
      ts_assert(self->return_count < MAX_QUERY_PATTERN_DEPTH);
      self->return_indices[self->return_count++] = next_index;
    }
    self->index = transition.index;
  }
}

// Leave out the entries after the last one, up to the end of its list.
static inline void ts_query_transition_iterator_skip_list(QueryTransitionIterator *self) {
  self->index = QUERY_LIST_NONE;
}

typedef enum {
  QueryExprNode,
  QueryExprSequence,
  QueryExprAlternation,
  QueryExprRepetition,
} QueryExprKind;

/*
 * QueryExpr - A part of a pattern. While a pattern is parsed, its parts form a tree, which
 * is only needed until its steps are linked. Parts that match no nodes, such as predicates,
 * are not in the tree, and the parser represents them as `QUERY_EXPR_NONE`. Fields:
 * - `step_index` - The step of a node.
 * - `first_child`, `last_child`, `next`, `previous` - Links between the parts of a sequence,
 *    the branches of an alternation and the child patterns of a node. A repetition has one
 *    child.
 * - `can_be_empty` - Indicates that the part can match zero nodes.
 * - `is_anchored` - Indicates that there is an anchor before this part. If the part is the
 *    first one, then the anchor applies to the first node that the sequence matches.
 * - `has_end_anchor` - Indicates that there is an anchor after a node's last child pattern.
 * - `has_captures` - Indicates that there are captures on or inside of this part.
 * - `always_captures` - Indicates that the part captures something whenever it matches any
 *    nodes.
 * - `labeled_starts` - A capture or field on a sequence applies to its first node. If the
 *    sequence's first part can be empty, then a step of a later part is the first node in some
 *    matches, but not in others. This is a list of copies of those steps with the captures and
 *    field of the sequence. They are used instead of the original steps when all of the parts
 *    before them are skipped.
 */
typedef struct {
  uint32_t step_index;
  uint32_t first_child;
  uint32_t last_child;
  uint32_t next;
  uint32_t previous;
  uint32_t labeled_starts;
  uint8_t kind;
  bool can_be_empty: 1;
  bool is_anchored: 1;
  bool has_end_anchor: 1;
  bool has_captures: 1;
  bool always_captures: 1;
} QueryExpr;

/*
 * QueryExprList - The parts of a sequence, an alternation or a node while they are parsed.
 * - `is_anchored` - Indicates that there is an anchor after the last part.
 * - `has_empty_part` - Indicates that one of the parts matches no nodes.
 */
typedef struct {
  uint32_t first;
  uint32_t last;
  bool is_anchored;
  bool has_empty_part;
} QueryExprList;

typedef struct {
  uint32_t step_index;
  uint32_t original_step_index;
} QueryStepCopy;

/*
 * QueryBuilder - Turns the parts of each pattern into steps that are linked by lists of
 * transitions.
 *
 * It keeps this invariant: a step's lists contain exactly the steps that can match next, each
 * with the gap that is allowed before it. Nothing else about the path to a step has to be known
 * when matching. A list reaches each step at most twice: once by going forward, and once by
 * repeating.
 */
typedef struct {
  QueryStepArray *steps;
  QueryTransitionArray *transitions;
  Array(QueryExpr) exprs;
  Array(QueryStepCopy) copies;
  QueryTransitionArray starts;
} QueryBuilder;

QueryBuilder ts_query_builder_new(QueryStepArray *steps, QueryTransitionArray *transitions);
void ts_query_builder_delete(QueryBuilder *self);

QueryExprList ts_query_expr_list_new(void);
void ts_query_builder_append(QueryBuilder *self, QueryExprList *list, uint32_t expr);

uint32_t ts_query_builder_add_node(QueryBuilder *self, uint32_t step_index, const QueryExprList *children);
uint32_t ts_query_builder_add_sequence(QueryBuilder *self, const QueryExprList *parts);
uint32_t ts_query_builder_add_alternation(QueryBuilder *self, const QueryExprList *branches);
uint32_t ts_query_builder_add_quantifier(QueryBuilder *self, uint32_t expr, TSQuantifier quantifier);

void ts_query_builder_add_capture(QueryBuilder *self, uint32_t expr, uint16_t capture_id);
void ts_query_builder_set_field(QueryBuilder *self, uint32_t expr, TSFieldId field);

// Link all of the steps of a pattern, whose last step is `done_step_index`. Return the list of
// the steps where the pattern can start. Afterwards, the builder is ready for the next pattern.
uint32_t ts_query_builder_finish_pattern(QueryBuilder *self, uint32_t expr, uint32_t done_step_index);

#ifdef __cplusplus
}
#endif

#endif  // TREE_SITTER_QUERY_BUILDER_H_
