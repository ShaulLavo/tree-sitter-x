#include "./query_builder.h"

/*
 * QueryContinuation - What comes after a part of a pattern.
 * - `list` - The list of what can match next.
 * - `last_child_list` - If the last node of the part always has to be a last child, then
 *    this is what can match next without checking that again. Otherwise, it is
 *    `QUERY_LIST_NONE`.
 * - `depends_on_position` - Indicates that it matters which node the part ends with, even if
 *    the part has no captures. Otherwise, the first possible node is always as good as a later
 *    one, because everything that can follow the later one can also follow the first one.
 * - `is_repeated` - Indicates that `list` already goes back to every step that can match the
 *    part's first node. If the part is a repetition itself, it does not have to do so again.
 */
typedef struct {
  uint32_t list;
  uint32_t last_child_list;
  bool depends_on_position;
  bool is_repeated;
} QueryContinuation;

static void ts_query_builder__link_expr(QueryBuilder *self, uint32_t index, QueryContinuation next);

QueryBuilder ts_query_builder_new(QueryStepArray *steps, QueryTransitionArray *transitions) {
  return (QueryBuilder) {
    .steps = steps,
    .transitions = transitions,
    .exprs = array_new(),
    .copies = array_new(),
    .starts = array_new(),
  };
}

void ts_query_builder_delete(QueryBuilder *self) {
  array_delete(&self->exprs);
  array_delete(&self->copies);
  array_delete(&self->starts);
}

/********
 * Parts
 ********/

static uint32_t ts_query_builder__add_expr(QueryBuilder *self, QueryExprKind kind, const QueryExprList *children) {
  QueryExpr expr = {
    .kind = kind,
    .first_child = children->first,
    .last_child = children->last,
    .next = QUERY_EXPR_NONE,
    .previous = QUERY_EXPR_NONE,
    .labeled_starts = QUERY_EXPR_NONE,
  };
  for (uint32_t i = expr.first_child; i != QUERY_EXPR_NONE; i = array_get(&self->exprs, i)->next) {
    if (array_get(&self->exprs, i)->has_captures) expr.has_captures = true;
  }
  array_push(&self->exprs, expr);
  return self->exprs.size - 1;
}

QueryExprList ts_query_expr_list_new(void) {
  return (QueryExprList) {.first = QUERY_EXPR_NONE, .last = QUERY_EXPR_NONE};
}

// Add a part to the end of a list. If the part matches no nodes, then an anchor before it
// applies to the next part instead.
void ts_query_builder_append(QueryBuilder *self, QueryExprList *list, uint32_t index) {
  if (index == QUERY_EXPR_NONE) {
    list->has_empty_part = true;
    return;
  }
  QueryExpr *expr = array_get(&self->exprs, index);
  expr->is_anchored = list->is_anchored;
  expr->previous = list->last;
  if (list->last == QUERY_EXPR_NONE) {
    list->first = index;
  } else {
    array_get(&self->exprs, list->last)->next = index;
  }
  list->last = index;
  list->is_anchored = false;
}

// Determine if a list of parts, which match one after another, captures something in every match,
// or at least in every match that has any nodes.
static bool ts_query_builder__always_captures(const QueryBuilder *self, uint32_t first, bool allow_no_nodes) {
  bool does_every_part_capture = true;
  for (uint32_t i = first; i != QUERY_EXPR_NONE; i = array_get(&self->exprs, i)->next) {
    const QueryExpr *part = array_get(&self->exprs, i);
    if (part->always_captures && !part->can_be_empty) return true;
    if (!part->always_captures) does_every_part_capture = false;
  }
  return allow_no_nodes && does_every_part_capture;
}

uint32_t ts_query_builder_add_node(QueryBuilder *self, uint32_t step_index, const QueryExprList *children) {
  uint32_t index = ts_query_builder__add_expr(self, QueryExprNode, children);
  QueryExpr *expr = array_get(&self->exprs, index);
  bool always_captures = ts_query_builder__always_captures(self, children->first, false);
  array_get(self->steps, step_index)->always_captures_children = always_captures;
  expr->always_captures = always_captures;
  expr->step_index = step_index;
  expr->has_end_anchor = children->is_anchored;
  return index;
}

uint32_t ts_query_builder_add_sequence(QueryBuilder *self, const QueryExprList *parts) {
  if (parts->first == QUERY_EXPR_NONE) return QUERY_EXPR_NONE;
  bool is_anchored = array_get(&self->exprs, parts->first)->is_anchored;
  if (parts->first == parts->last && !is_anchored) return parts->first;

  uint32_t index = ts_query_builder__add_expr(self, QueryExprSequence, parts);
  bool always_captures = ts_query_builder__always_captures(self, parts->first, true);
  bool can_be_empty = true;
  for (uint32_t i = parts->first; i != QUERY_EXPR_NONE; i = array_get(&self->exprs, i)->next) {
    if (!array_get(&self->exprs, i)->can_be_empty) can_be_empty = false;
  }
  array_get(&self->exprs, index)->can_be_empty = can_be_empty;
  array_get(&self->exprs, index)->always_captures = always_captures;
  return index;
}

uint32_t ts_query_builder_add_alternation(QueryBuilder *self, const QueryExprList *branches) {
  if (branches->first == QUERY_EXPR_NONE) return QUERY_EXPR_NONE;
  uint32_t index = branches->first;
  if (branches->first != branches->last) {
    index = ts_query_builder__add_expr(self, QueryExprAlternation, branches);
  }

  bool always_captures = true;
  bool can_be_empty = branches->has_empty_part;
  for (uint32_t i = branches->first; i != QUERY_EXPR_NONE; i = array_get(&self->exprs, i)->next) {
    if (array_get(&self->exprs, i)->can_be_empty) can_be_empty = true;
    if (!array_get(&self->exprs, i)->always_captures) always_captures = false;
  }
  array_get(&self->exprs, index)->can_be_empty = can_be_empty;
  array_get(&self->exprs, index)->always_captures = always_captures;
  return index;
}

uint32_t ts_query_builder_add_quantifier(QueryBuilder *self, uint32_t index, TSQuantifier quantifier) {
  if (index == QUERY_EXPR_NONE || quantifier == TSQuantifierOne) return index;
  bool can_be_empty = array_get(&self->exprs, index)->can_be_empty || quantifier != TSQuantifierOneOrMore;
  if (quantifier != TSQuantifierZeroOrOne) {
    QueryExprList content = {.first = index, .last = index};
    bool always_captures = array_get(&self->exprs, index)->always_captures;
    index = ts_query_builder__add_expr(self, QueryExprRepetition, &content);
    array_get(&self->exprs, index)->always_captures = always_captures;
  }
  array_get(&self->exprs, index)->can_be_empty = can_be_empty;
  return index;
}

/*********
 * Starts
 *********/

// Determine if every match of a part has a single node, or repetitions of one.
static bool ts_query_builder__is_single_node(const QueryBuilder *self, uint32_t index) {
  const QueryExpr *expr = array_get(&self->exprs, index);
  if (expr->kind == QueryExprNode) return true;
  if (expr->kind == QueryExprSequence) return false;
  for (uint32_t i = expr->first_child; i != QUERY_EXPR_NONE; i = array_get(&self->exprs, i)->next) {
    if (!ts_query_builder__is_single_node(self, i)) return false;
  }
  return true;
}

static inline void ts_query_builder__push_start(QueryTransitionArray *starts, uint32_t step_index, QueryGap gap) {
  array_push(starts, ((QueryTransition) {
    .kind = QueryTransitionStep,
    .index = step_index,
    .gap = gap,
  }));
}

static bool ts_query_builder__push_sequence_starts(
  const QueryBuilder *self,
  QueryTransitionArray *starts,
  const QueryExpr *parent,
  QueryGap gap
);

// Add every step that can match the first node of the given part.
static void ts_query_builder__push_starts(
  const QueryBuilder *self,
  QueryTransitionArray *starts,
  uint32_t index,
  QueryGap gap
) {
  const QueryExpr *expr = array_get(&self->exprs, index);
  if (expr->kind == QueryExprNode) {
    ts_query_builder__push_start(starts, expr->step_index, gap);
    return;
  }
  if (expr->kind == QueryExprSequence) {
    ts_query_builder__push_sequence_starts(self, starts, expr, gap);
    return;
  }
  for (uint32_t i = expr->first_child; i != QUERY_EXPR_NONE; i = array_get(&self->exprs, i)->next) {
    ts_query_builder__push_starts(self, starts, i, gap);
  }
}

// Add every step after the first part of a sequence that can match the sequence's first node.
// Return whether the sequence can match zero nodes.
static bool ts_query_builder__push_later_starts(
  const QueryBuilder *self,
  QueryTransitionArray *starts,
  const QueryExpr *parent,
  QueryGap gap
) {
  const QueryExpr *part = array_get(&self->exprs, parent->first_child);
  while (part->can_be_empty) {
    if (part->next == QUERY_EXPR_NONE) return true;
    ts_query_builder__push_starts(self, starts, part->next, gap);
    part = array_get(&self->exprs, part->next);
  }
  return false;
}

// Add every step that can match the first node of a sequence, or of a node's children.
// Return whether they can match zero nodes.
static bool ts_query_builder__push_sequence_starts(
  const QueryBuilder *self,
  QueryTransitionArray *starts,
  const QueryExpr *parent,
  QueryGap gap
) {
  const QueryExpr *first = array_get(&self->exprs, parent->first_child);
  if (first->is_anchored && gap == QueryGapAnyNodes) gap = QueryGapAnonymousNodes;
  ts_query_builder__push_starts(self, starts, parent->first_child, gap);
  if (parent->labeled_starts == QUERY_EXPR_NONE) {
    return ts_query_builder__push_later_starts(self, starts, parent, gap);
  }

  for (uint32_t i = parent->labeled_starts; i != QUERY_EXPR_NONE; i = array_get(&self->exprs, i)->next) {
    const QueryExpr *copy = array_get(&self->exprs, i);
    bool needs_anchor = copy->is_anchored && gap == QueryGapAnyNodes;
    ts_query_builder__push_start(starts, copy->step_index, needs_anchor ? QueryGapAnonymousNodes : gap);
  }
  return parent->can_be_empty;
}

/*********
 * Labels
 *********/

typedef struct {
  TSFieldId field;
  uint16_t capture_id;
} QueryLabel;

static void ts_query_builder__label_step(QueryBuilder *self, uint32_t step_index, QueryLabel label) {
  QueryStep *step = array_get(self->steps, step_index);
  if (label.field) step->field = label.field;
  if (label.capture_id == NONE) return;
  for (uint32_t i = 0; i < MAX_STEP_CAPTURE_COUNT; i++) {
    if (step->capture_ids[i] != NONE) continue;
    step->capture_ids[i] = label.capture_id;
    return;
  }
}

static void ts_query_builder__add_labeled_starts(QueryBuilder *self, uint32_t index) {
  array_clear(&self->starts);
  ts_query_builder__push_later_starts(self, &self->starts, array_get(&self->exprs, index), QueryGapAnyNodes);

  QueryExprList copies = ts_query_expr_list_new();
  QueryExprList no_children = ts_query_expr_list_new();
  for (uint32_t i = 0; i < self->starts.size; i++) {
    QueryTransition start = *array_get(&self->starts, i);
    QueryStep step = *array_get(self->steps, start.index);
    step.is_labeled_copy = true;
    uint32_t step_index = self->steps->size;
    array_push(self->steps, step);
    array_push(&self->copies, ((QueryStepCopy) {
      .step_index = step_index,
      .original_step_index = start.index,
    }));
    copies.is_anchored = start.gap != QueryGapAnyNodes;
    ts_query_builder_append(self, &copies, ts_query_builder_add_node(self, step_index, &no_children));
  }
  array_get(&self->exprs, index)->labeled_starts = copies.first;
}

// Add a capture or a field to every step that can match the first node of the given part.
static void ts_query_builder__add_label(QueryBuilder *self, uint32_t index, QueryLabel label) {
  QueryExpr *expr = array_get(&self->exprs, index);
  if (label.capture_id != NONE) {
    expr->has_captures = true;
    expr->always_captures = true;
  }
  if (expr->kind == QueryExprNode) {
    ts_query_builder__label_step(self, expr->step_index, label);
    return;
  }

  uint32_t first_child = expr->first_child;
  if (expr->kind != QueryExprSequence) {
    for (uint32_t i = first_child; i != QUERY_EXPR_NONE; i = array_get(&self->exprs, i)->next) {
      ts_query_builder__add_label(self, i, label);
    }
    return;
  }

  // Adding copies can move the array of expressions.
  ts_query_builder__add_label(self, first_child, label);
  if (array_get(&self->exprs, index)->labeled_starts == QUERY_EXPR_NONE) {
    ts_query_builder__add_labeled_starts(self, index);
  }
  uint32_t copy_index = array_get(&self->exprs, index)->labeled_starts;
  while (copy_index != QUERY_EXPR_NONE) {
    const QueryExpr *copy = array_get(&self->exprs, copy_index);
    ts_query_builder__label_step(self, copy->step_index, label);
    copy_index = copy->next;
  }
}

void ts_query_builder_add_capture(QueryBuilder *self, uint32_t index, uint16_t capture_id) {
  if (index == QUERY_EXPR_NONE) return;
  ts_query_builder__add_label(self, index, (QueryLabel) {.capture_id = capture_id});
}

void ts_query_builder_set_field(QueryBuilder *self, uint32_t index, TSFieldId field) {
  if (index == QUERY_EXPR_NONE) return;
  ts_query_builder__add_label(self, index, (QueryLabel) {.capture_id = NONE, .field = field});
}

/**********
 * Linking
 **********/

static inline void ts_query_builder__push_list(QueryBuilder *self, uint32_t list) {
  array_push(self->transitions, ((QueryTransition) {
    .kind = QueryTransitionList,
    .index = list,
  }));
}

static inline uint32_t ts_query_builder__finish_list(QueryBuilder *self, uint32_t list) {
  array_back(self->transitions)->is_last = true;
  return list;
}

// Create the list of what can match after the node before the given part. If the part can match
// zero nodes, then that includes everything in the list `skip_list`.
static uint32_t ts_query_builder__add_part_list(
  QueryBuilder *self,
  uint32_t index,
  QueryGap gap,
  uint32_t skip_list
) {
  uint32_t list = self->transitions->size;
  ts_query_builder__push_starts(self, self->transitions, index, gap);
  if (array_get(&self->exprs, index)->can_be_empty) ts_query_builder__push_list(self, skip_list);
  return ts_query_builder__finish_list(self, list);
}

// Determine if a list from `ts_query_builder__add_part_list` has a limited gap before one of the
// part's steps. Besides an anchor before the part, that can be one at the start of a group.
static bool ts_query_builder__is_part_anchored(const QueryBuilder *self, uint32_t list) {
  for (uint32_t i = list;; i++) {
    const QueryTransition *transition = array_get(self->transitions, i);
    if (transition->kind == QueryTransitionStep && transition->gap != QueryGapAnyNodes) return true;
    if (transition->is_last) return false;
  }
}

// Link the parts of a sequence, or the child patterns of a node.
//
// The gap between two matched nodes comes from the separators between their parts. An anchor
// only counts if all of those separators are anchors. So when a part is skipped, what comes next
// depends on the separators before it, and there are two lists for the parts from there on.
static void ts_query_builder__link_parts(QueryBuilder *self, const QueryExpr *parent, QueryContinuation end) {
  // Find the last part that can match the first node.
  uint32_t last_start = parent->first_child;
  if (parent->labeled_starts == QUERY_EXPR_NONE) {
    const QueryExpr *part = array_get(&self->exprs, last_start);
    while (part->can_be_empty && part->next != QUERY_EXPR_NONE) {
      last_start = part->next;
      part = array_get(&self->exprs, last_start);
    }
  }

  // What comes after the current part, and what does if a separator before it has no anchor.
  QueryContinuation next = end;
  uint32_t unanchored_list = end.list;
  bool unanchored_depends_on_position = end.depends_on_position;

  bool can_be_last = true;
  bool can_be_first = false;
  uint32_t index = parent->last_child;
  for (;;) {
    const QueryExpr *part = array_get(&self->exprs, index);
    if (index == last_start) can_be_first = true;
    next.is_repeated = end.is_repeated && can_be_first && can_be_last;
    ts_query_builder__link_expr(self, index, next);
    if (part->previous == QUERY_EXPR_NONE) return;
    if (!part->can_be_empty) can_be_last = false;

    uint32_t anchored_list = QUERY_LIST_NONE;
    if (part->is_anchored) {
      anchored_list = ts_query_builder__add_part_list(self, index, QueryGapAnonymousNodes, next.list);
    }
    if (!part->is_anchored || array_get(&self->exprs, part->previous)->can_be_empty) {
      unanchored_list = ts_query_builder__add_part_list(self, index, QueryGapAnyNodes, unanchored_list);
      unanchored_depends_on_position =
        ts_query_builder__is_part_anchored(self, unanchored_list) ||
        (part->can_be_empty && unanchored_depends_on_position);
    }

    next = (QueryContinuation) {
      .list = part->is_anchored ? anchored_list : unanchored_list,
      .last_child_list = QUERY_LIST_NONE,
      .depends_on_position = part->is_anchored || unanchored_depends_on_position,
    };
    index = part->previous;
  }
}

static inline void ts_query_builder__push_condition(QueryBuilder *self, QueryTransitionKind kind, uint32_t index) {
  array_push(self->transitions, ((QueryTransition) {.kind = kind, .index = index}));
}

// Determine if there are anchors before, between and after all of a node's child patterns.
static bool ts_query_builder__is_fully_anchored(const QueryBuilder *self, const QueryExpr *parent) {
  for (uint32_t i = parent->first_child; i != QUERY_EXPR_NONE; i = array_get(&self->exprs, i)->next) {
    if (!array_get(&self->exprs, i)->is_anchored) return false;
  }
  return parent->has_end_anchor;
}

static void ts_query_builder__link_node(QueryBuilder *self, const QueryExpr *expr, QueryContinuation next) {
  bool is_last_child = next.last_child_list != QUERY_LIST_NONE;
  uint32_t next_siblings = is_last_child ? next.last_child_list : next.list;
  QueryStep *step = array_get(self->steps, expr->step_index);
  step->is_last_child = is_last_child;
  step->tries_later_siblings = expr->has_captures || (!is_last_child && next.depends_on_position);
  step->next_siblings = next_siblings;
  step->next_steps = next_siblings;
  if (expr->first_child == QUERY_EXPR_NONE) return;

  QueryContinuation end = {.list = next_siblings, .last_child_list = QUERY_LIST_NONE};
  if (expr->has_end_anchor) {
    end.list = self->transitions->size;
    end.last_child_list = next_siblings;
    end.depends_on_position = true;
    ts_query_builder__push_condition(self, QueryTransitionLastChild, step->depth + 1);
    ts_query_builder__push_list(self, next_siblings);
    ts_query_builder__finish_list(self, end.list);
  }
  ts_query_builder__link_parts(self, expr, end);

  // If no child is matched, then there is none that an anchor could apply to. But if nothing is
  // allowed between the start, the end and the skipped patterns, then there can be no children.
  step->next_steps = self->transitions->size;
  if (ts_query_builder__push_sequence_starts(self, self->transitions, expr, QueryGapAnyNodes)) {
    if (ts_query_builder__is_fully_anchored(self, expr)) {
      ts_query_builder__push_condition(self, QueryTransitionNoChildren, 0);
    }
    ts_query_builder__push_list(self, next_siblings);
  }
  ts_query_builder__finish_list(self, step->next_steps);
}

static void ts_query_builder__link_repetition(QueryBuilder *self, const QueryExpr *expr, QueryContinuation next) {
  if (!next.is_repeated) {
    uint32_t list = self->transitions->size;
    ts_query_builder__push_list(self, next.list);
    uint32_t repeat_index = self->transitions->size;
    ts_query_builder__push_starts(self, self->transitions, expr->first_child, QueryGapNoNodes);
    if (!ts_query_builder__is_single_node(self, expr->first_child)) {
      for (uint32_t i = repeat_index; i < self->transitions->size; i++) {
        array_get(self->transitions, i)->kind = QueryTransitionRepeatedGroup;
      }
    }
    next.list = ts_query_builder__finish_list(self, list);
  }
  next.last_child_list = QUERY_LIST_NONE;
  next.is_repeated = true;
  if (expr->has_captures) next.depends_on_position = true;
  ts_query_builder__link_expr(self, expr->first_child, next);
}

static void ts_query_builder__link_expr(QueryBuilder *self, uint32_t index, QueryContinuation next) {
  const QueryExpr *expr = array_get(&self->exprs, index);
  switch ((QueryExprKind)expr->kind) {
    case QueryExprNode:
      ts_query_builder__link_node(self, expr, next);
      return;
    case QueryExprSequence:
      ts_query_builder__link_parts(self, expr, next);
      return;
    case QueryExprRepetition:
      ts_query_builder__link_repetition(self, expr, next);
      return;
    case QueryExprAlternation:
      for (uint32_t i = expr->first_child; i != QUERY_EXPR_NONE; i = array_get(&self->exprs, i)->next) {
        ts_query_builder__link_expr(self, i, next);
      }
      return;
  }
}

uint32_t ts_query_builder_finish_pattern(QueryBuilder *self, uint32_t index, uint32_t done_step_index) {
  uint32_t done_list = self->transitions->size;
  ts_query_builder__push_start(self->transitions, done_step_index, QueryGapAnyNodes);
  ts_query_builder__finish_list(self, done_list);

  uint32_t start_list = done_list;
  if (index != QUERY_EXPR_NONE) {
    ts_query_builder__link_expr(self, index, (QueryContinuation) {
      .list = done_list,
      .last_child_list = QUERY_LIST_NONE,
    });
    start_list = ts_query_builder__add_part_list(self, index, QueryGapAnyNodes, done_list);
  }

  // A copy can have another copy as its original, which always comes before it.
  for (uint32_t i = 0; i < self->copies.size; i++) {
    const QueryStepCopy *copy = array_get(&self->copies, i);
    const QueryStep *original = array_get(self->steps, copy->original_step_index);
    QueryStep *step = array_get(self->steps, copy->step_index);
    step->next_steps = original->next_steps;
    step->next_siblings = original->next_siblings;
    step->is_last_child = original->is_last_child;
    step->tries_later_siblings = original->tries_later_siblings || step->capture_ids[0] != NONE;
  }

  array_clear(&self->copies);
  array_clear(&self->exprs);
  return start_list;
}
