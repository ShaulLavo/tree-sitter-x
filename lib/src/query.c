/*
 * On NetBSD, defining standard requirements like this removes symbols
 * from the namespace; however, we need non-standard symbols for
 * endian.h.
 */
#if defined(__NetBSD__) && defined(_POSIX_C_SOURCE)
#undef _POSIX_C_SOURCE
#endif

#include "tree_sitter/api.h"
#include "./alloc.h"
#include "./array.h"
#include "./language.h"
#include "./point.h"
#include "./query_builder.h"
#include "./query_capture_chunks.h"
#include "./tree.h"
#include "./tree_cursor.h"
#include "./unicode.h"
#include <wctype.h>

// #define DEBUG_ANALYZE_QUERY
// #define DEBUG_EXECUTE_QUERY
// #define DEBUG_QUERY_STEPS

#if defined(DEBUG_QUERY_STEPS) || defined(DEBUG_ANALYZE_QUERY) || defined(DEBUG_EXECUTE_QUERY)
#define DEBUG_DUMP_STEPS
#endif

#define MAX_NEGATED_FIELD_COUNT 8
#define MAX_STATE_PREDECESSOR_COUNT 256
#define MAX_ANALYSIS_STATE_DEPTH 8
#define MAX_ANALYSIS_ITERATION_COUNT 256
#define ANALYSIS_SUCCESSOR_LIST_COUNT 1024

/*
 * Stream - A sequence of unicode characters derived from a UTF8 string.
 * This struct is used in parsing queries from S-expressions.
 */
typedef struct {
  const char *input;
  const char *start;
  const char *end;
  int32_t next;
  uint8_t next_size;
} Stream;

/*
 * Slice - A slice of an external array. Within a query, capture names,
 * literal string values, and predicate step information are stored in three
 * contiguous arrays. Individual captures, string values, and predicates are
 * represented as slices of these three arrays.
 */
typedef struct {
  uint32_t offset;
  uint32_t length;
} Slice;

/*
 * SymbolTable - a two-way mapping of strings to ids.
 */
typedef struct {
  Array(char) characters;
  Array(Slice) slices;
} SymbolTable;

/**
 * CaptureQuantifiers - a data structure holding the quantifiers of pattern captures.
 */
typedef Array(uint8_t) CaptureQuantifiers;

/*
 * PatternEntry - Information about the starting point for matching a particular
 * pattern. These entries are stored in a 'pattern map' - a sorted array that
 * makes it possible to efficiently lookup patterns based on the symbol for their
 * first step. The entry consists of the following fields:
 * - `pattern_index` - the index of the pattern within the query
 * - `step_index` - the index of the pattern's first step in the shared `steps` array
 * - `is_rooted` - whether or not the pattern has a single root node. This property
 *   affects decisions about whether or not to start the pattern for nodes outside
 *   of a QueryCursor's range restriction.
 */
typedef struct {
  uint16_t step_index;
  uint16_t pattern_index;
  bool is_rooted;
  uint16_t atom_count;
} PatternEntry;

/*
 * QueryPattern - The parts of a query that belong to one pattern. Two fields are similar:
 * - `is_rooted` - Whether all of the pattern's entries in the pattern map are rooted. This
 *    is not the case if matching starts at the children of a wildcard root.
 * - `has_single_root` - Whether every match has a single root node, no matter where matching
 *    starts.
 */
typedef struct {
  Slice steps;
  Slice predicate_steps;
  uint32_t start_byte;
  uint32_t end_byte;
  bool is_rooted;
  bool has_single_root;
  bool is_non_local;
} QueryPattern;

typedef struct {
  uint32_t byte_offset;
  uint16_t step_index;
} StepOffset;

/*
 * QueryState - The state of an in-progress match of a particular pattern
 * in a query. While executing, a `TSQueryCursor` must keep track of a number
 * of possible in-progress matches. Each of those possible matches is
 * represented as one of these states. Fields:
 * - `id` - A numeric id that is exposed to the public API. This allows the
 *    caller to remove a given match, preventing any more of its captures
 *    from being returned.
 * - `start_depth` - The depth in the tree where the first step of the state's
 *    pattern was matched.
 * - `pattern_index` - The pattern that the state is matching.
 * - `consumed_capture_count` - The number of captures from this match that
 *    have already been returned.
 * - `capture_list_id` - A numeric id that can be used to retrieve the state's
 *    list of captures from the `CaptureListPool`.
 * - `heap_insert_order` - A sequence number used to preserve discovery order
 *    among finished states with the same capture position and pattern.
 * - `gap` - The `QueryGap` that is allowed before the state's next node. It only
 *    counts from the last matched node with the same parent, so a state that no
 *    sibling can match anymore is removed right away.
 * - `has_in_progress_alternatives` - A flag that indicates that there are
 *    other states that have the same captures as this state, but are at
 *    different steps in their pattern. This means that in order to obey the
 *    'longest-match' rule, this state should not be returned as a match until
 *    it is clear that there can be no other alternative match with more captures.
 * - `did_just_finish` - A flag that indicates that the state matched its whole
 *    pattern at the current node.
 * - `is_superseded` - A flag that indicates that another state finished with all of
 *    the captures that this state has. This state must capture another node before it
 *    finishes. Otherwise, it would be a shorter version of a match that was returned.
 * - `did_repeat_group` - A flag that indicates that the state went through a
 *    `QueryTransitionRepeatedGroup`, so it can fail at a step that is guaranteed to match.
 * - `is_retry` - A flag that indicates that the state's step has matched a node already, and
 *    that this state tries later siblings of it. It fails if there are none that match.
 * - `did_leave_root` - A flag that indicates that a finished state's root node has been
 *    left. The states that follow belong to other root nodes, so this one is not compared
 *    with them.
 */
typedef struct {
  uint32_t id;
  uint32_t capture_list_id;
  uint32_t heap_insert_order;
  uint16_t start_depth;
  uint16_t step_index;
  uint16_t pattern_index;
  uint16_t consumed_capture_count: 12;
  uint16_t gap: 2;
  bool dead: 1;
  bool needs_parent: 1;
  bool has_in_progress_alternatives: 1;
  bool did_just_finish: 1;
  bool is_superseded: 1;
  bool did_repeat_group: 1;
  bool is_retry: 1;
  bool did_leave_root: 1;
} QueryState;

typedef Array(QueryState) QueryStateList;
typedef Array(TSQueryCapture) CaptureList;

typedef struct {
  uint32_t chunk_id;
  uint32_t chunk_len;
} CaptureChunkCursor;

typedef struct {
  uint32_t parent_id;
  uint32_t base_len;
  uint32_t total_len;
  uint32_t ref_count;
  bool emitted;
} CaptureChunkNode;

/*
 * CaptureListPool - A collection of *lists* of captures. Each query state needs
 * to maintain its own list of captures. To avoid repeated allocations, this struct
 * maintains a fixed set of capture lists, and keeps track of which ones are
 * currently in use by a query state.
 */
typedef struct {
  Array(CaptureList) list;
  CaptureList empty_list;
  // The maximum number of capture lists that we are allowed to allocate. We
  // never allow `list` to allocate more entries than this, dropping pending
  // matches if needed to stay under the limit.
  uint32_t max_capture_list_count;
  // The ids of the capture lists allocated in `list` that are not currently in
  // use. We reuse those existing-but-unused capture lists before trying to
  // allocate any new ones. We use an invalid value (`UINT32_MAX`) for a capture
  // list's length to indicate that it's not in use.
  Array(uint32_t) free_id_stack;
  // Optional prefix-chunk DAG metadata used by compact capture serialization.
  // Empty and untouched unless chunk tracking is explicitly enabled.
  Array(CaptureChunkCursor) chunk_cursors;
  Array(CaptureChunkNode) chunks;
  Array(uint32_t) free_chunk_ids;
} CaptureListPool;

/*
 * AnalysisState - The state needed for walking the parse table when analyzing
 * a query pattern, to determine at which steps the pattern might fail to match.
 */
typedef struct {
  TSStateId parse_state;
  TSSymbol parent_symbol;
  uint16_t child_index;
  TSFieldId field_id: 15;
  bool done: 1;
} AnalysisStateEntry;

typedef struct {
  AnalysisStateEntry stack[MAX_ANALYSIS_STATE_DEPTH];
  uint16_t depth;
  uint16_t step_index;
  TSSymbol root_symbol;
} AnalysisState;

typedef Array(AnalysisState *) AnalysisStateSet;

// A transition of a parse state, and the first node of a subgraph that it leads to.
typedef struct {
  uint32_t transition_index;
  uint32_t node_index;
} AnalysisSuccessor;

/*
 * AnalysisSuccessorList - The successors for one position in a subgraph. Finding them takes most
 * of the time of a query analysis. Many analysis states have the same position, for example the
 * ones that wait for the branches of an alternation, so the lists are kept in a table. A list
 * replaces the previous one in its place of the table.
 */
typedef struct {
  TSSymbol symbol;
  TSStateId parse_state;
  uint32_t child_index;
  bool is_valid;
  Array(AnalysisSuccessor) successors;
} AnalysisSuccessorList;

typedef struct {
  Array(AnalysisSuccessorList) successor_lists;
  AnalysisStateSet states;
  AnalysisStateSet next_states;
  AnalysisStateSet deeper_states;
  AnalysisStateSet state_pool;
  Array(uint16_t) final_step_indices;
  Array(TSSymbol) finished_parent_symbols;
  bool did_abort;
  bool did_match_step;
} QueryAnalysis;

/*
 * AnalysisSubgraph - A subset of the states in the parse table that are used
 * in constructing nodes with a certain symbol. Each state is accompanied by
 * some information about the possible node that could be produced in
 * downstream states.
 */
typedef struct {
  TSStateId state;
  uint16_t production_id;
  uint8_t child_index: 7;
  bool done: 1;
} AnalysisSubgraphNode;

typedef struct {
  uint32_t key;
  uint32_t node_index;
} SubgraphNodeSlot;

typedef struct {
  TSSymbol symbol;
  Array(TSStateId) start_states;
  Array(AnalysisSubgraphNode) nodes;
  uint64_t *state_bits;
  SubgraphNodeSlot *node_lookup;
  uint32_t node_lookup_mask;
} AnalysisSubgraph;

typedef Array(AnalysisSubgraph) AnalysisSubgraphArray;

typedef struct {
  TSSymbol symbol;
  TSStateId next_state;
  bool is_extra;
} AnalysisTransition;

typedef struct {
  Array(AnalysisTransition) transitions;
  uint32_t *offsets;
  uint32_t state_count;
} AnalysisTransitionTable;

/*
 * StatePredecessorMap - A map that stores the predecessors of each parse state.
 * This is used during query analysis to determine which parse states can lead
 * to which reduce actions.
 */
typedef struct {
  uint32_t offset;
  uint16_t count;
  uint16_t capacity;
} PredecessorList;

typedef struct {
  PredecessorList *lists;
  Array(TSStateId) entries;
} StatePredecessorMap;

/*
 * TSQuery - A tree query, compiled from a string of S-expressions. The query
 * itself is immutable. The mutable state used in the process of executing the
 * query is stored in a `TSQueryCursor`.
 */
struct TSQuery {
  SymbolTable captures;
  SymbolTable predicate_values;
  Array(CaptureQuantifiers) capture_quantifiers;
  QueryStepArray steps;
  QueryTransitionArray transitions;
  Array(PatternEntry) pattern_map;
  Array(uint32_t) symbol_pattern_map;
  Array(TSQueryPredicateStep) predicate_steps;
  Array(QueryPattern) patterns;
  Array(StepOffset) step_offsets;
  Array(TSFieldId) negated_fields;
  Array(char) string_buffer;
  Array(TSSymbol) repeat_symbols_with_rootless_patterns;
  const TSLanguage *language;
  uint32_t error_pattern_map_index;
  uint16_t wildcard_root_pattern_count;
  bool needs_root_status;
};

/*
 * TSQueryCursor - A stateful struct used to execute a query on a tree.
 */
struct TSQueryCursor {
  const TSQuery *query;
  TSTreeCursor cursor;
  QueryStateList states;
  QueryStateList finished_states;
  // Tracks how much of finished_states is in heap order. Elements at indices
  // < this value satisfy the min-heap property; elements >= this value are
  // newly pushed and need to be sifted into place. Only used by `next_capture`.
  uint32_t finished_states_heap_size;
  CaptureListPool capture_list_pool;
  uint32_t depth;
  uint32_t max_start_depth;
  TSRange included_range;
  TSRange containing_range;
  uint32_t next_state_id;
  uint32_t next_finished_state_id;
  const TSQueryCursorOptions *query_options;
  TSQueryCursorState query_state;
  uint64_t visible_intersects_mask;
  uint32_t work_count;
  const uint32_t *chunk_predicate_mask;
  uint32_t chunk_predicate_mask_words;
  TSQueryMatchWriter write_match;
  void *write_payload;
  bool track_capture_chunks;
  bool has_included_range;
  bool has_containing_range;
  bool visible_intersects_valid;
  bool whole_tree;
  bool on_visible_node;
  bool ascending;
  bool halted;
  bool did_exceed_match_limit;
  // Whether states were added, removed or advanced since they were last compared.
  bool did_change_states;
};

static const TSQueryError PARENT_DONE = -1;
static const uint32_t CAPTURE_LIST_NONE = UINT32_MAX;
// The cursor calls the progress callback once it has done this much work.
// Entering or leaving a node costs one, plus one for each in-progress state,
// because every step visits all of them.
static const uint32_t WORK_PER_QUERY_CALLBACK_CHECK = 1000;

/**********
 * Stream
 **********/

// Advance to the next unicode code point in the stream.
static bool stream_advance(Stream *self) {
  self->input += self->next_size;
  if (self->input < self->end) {
    uint32_t size = ts_decode_utf8(
      (const uint8_t *)self->input,
      (uint32_t)(self->end - self->input),
      &self->next
    );
    if (size > 0) {
      self->next_size = size;
      return true;
    }
  } else {
    self->next_size = 0;
    self->next = '\0';
  }
  return false;
}

// Reset the stream to the given input position, represented as a pointer
// into the input string.
static void stream_reset(Stream *self, const char *input) {
  self->input = input;
  self->next_size = 0;
  stream_advance(self);
}

static Stream stream_new(const char *string, uint32_t length) {
  Stream self = {
    .next = 0,
    .input = string,
    .start = string,
    .end = string + length,
  };
  stream_advance(&self);
  return self;
}

static void stream_skip_whitespace(Stream *self) {
  for (;;) {
    if (iswspace(self->next)) {
      stream_advance(self);
    } else if (self->next == ';') {
      // skip over comments
      stream_advance(self);
      while (self->next && self->next != '\n') {
        if (!stream_advance(self)) break;
      }
    } else {
      break;
    }
  }
}

static bool stream_is_ident_start(Stream *self) {
  return iswalnum(self->next) || self->next == '_' || self->next == '-';
}

static void stream_scan_identifier(Stream *stream) {
  do {
    stream_advance(stream);
  } while (
    iswalnum(stream->next) ||
    stream->next == '_' ||
    stream->next == '-' ||
    stream->next == '.'
  );
}

static uint32_t stream_offset(Stream *self) {
  return (uint32_t)(self->input - self->start);
}

/******************
 * CaptureListPool
 ******************/

static CaptureListPool capture_list_pool_new(void) {
  return (CaptureListPool) {
    .list = array_new(),
    .empty_list = array_new(),
    .max_capture_list_count = UINT32_MAX,
    .free_id_stack = array_new(),
    .chunk_cursors = array_new(),
    .chunks = array_new(),
    .free_chunk_ids = array_new(),
  };
}

static void capture_list_pool_delete_chunks(CaptureListPool *self) {
  array_delete(&self->chunk_cursors);
  array_delete(&self->chunks);
  array_delete(&self->free_chunk_ids);
}

static void capture_list_pool_reset(CaptureListPool *self) {
  array_clear(&self->free_id_stack);
  if (self->chunk_cursors.size > 0 || self->chunks.size > 0 || self->free_chunk_ids.size > 0) {
    capture_list_pool_delete_chunks(self);
  }
  for (uint32_t i = 0; i < self->list.size; i++) {
    // This invalid size means that the list is not in use.
    array_get(&self->list, i)->size = UINT32_MAX;
    array_push(&self->free_id_stack, i);
  }
}

static void capture_list_pool_delete(CaptureListPool *self) {
  for (uint32_t i = 0; i < self->list.size; i++) {
    array_delete(array_get(&self->list, i));
  }
  array_delete(&self->list);
  array_delete(&self->free_id_stack);
  capture_list_pool_delete_chunks(self);
}

static const CaptureList *capture_list_pool_get(const CaptureListPool *self, uint32_t id) {
  if (id >= self->list.size) return &self->empty_list;
  return array_get(&self->list, id);
}

static CaptureList *capture_list_pool_get_mut(CaptureListPool *self, uint32_t id) {
  ts_assert(id < self->list.size);
  return array_get(&self->list, id);
}

static bool capture_list_pool_is_empty(const CaptureListPool *self) {
  // The capture list pool is empty if all allocated lists are in use, and we
  // have reached the maximum allowed number of allocated lists.
  return self->free_id_stack.size == 0 && self->list.size >= self->max_capture_list_count;
}

static void capture_chunk_release(CaptureListPool *self, uint32_t chunk_id) {
  uint32_t id = chunk_id;
  while (id != 0 && id <= self->chunks.size) {
    CaptureChunkNode *node = array_get(&self->chunks, id - 1);
    ts_assert(node->ref_count > 0);
    node->ref_count--;
    if (node->ref_count > 0 || node->emitted) break;
    uint32_t parent_id = node->parent_id;
    node->parent_id = 0;
    array_push(&self->free_chunk_ids, id);
    id = parent_id;
  }
}

static void capture_list_pool_clear_chunk_cursor(CaptureListPool *self, uint32_t id) {
  if (id >= self->chunk_cursors.size) return;
  CaptureChunkCursor *cursor = array_get(&self->chunk_cursors, id);
  uint32_t chunk_id = cursor->chunk_id;
  *cursor = (CaptureChunkCursor) {0, 0};
  if (chunk_id != 0) capture_chunk_release(self, chunk_id);
}

static CaptureChunkCursor *capture_list_pool_ensure_chunk_cursor(
  CaptureListPool *self,
  uint32_t id
) {
  while (self->chunk_cursors.size <= id) {
    array_push(&self->chunk_cursors, ((CaptureChunkCursor) {0, 0}));
  }
  return array_get(&self->chunk_cursors, id);
}

static uint32_t capture_list_pool_acquire(CaptureListPool *self) {
  // First see if any already allocated capture list is currently unused.
  if (self->free_id_stack.size > 0) {
    uint32_t id = array_pop(&self->free_id_stack);
    array_clear(array_get(&self->list, id));
    capture_list_pool_clear_chunk_cursor(self, id);
    return id;
  }

  // Otherwise allocate and initialize a new capture list, as long as that
  // doesn't put us over the requested maximum.
  uint32_t i = self->list.size;
  if (i >= self->max_capture_list_count) {
    return CAPTURE_LIST_NONE;
  }
  CaptureList list;
  array_init(&list);
  array_push(&self->list, list);
  return i;
}

static void capture_list_pool_release(CaptureListPool *self, uint32_t id) {
  if (id >= self->list.size) return;
  CaptureList *list = array_get(&self->list, id);
  if (list->size == UINT32_MAX) return; // Guard against releasing a list twice
  list->size = UINT32_MAX;
  capture_list_pool_clear_chunk_cursor(self, id);
  array_push(&self->free_id_stack, id);
}

static uint32_t capture_list_pool_freeze_chunk(CaptureListPool *self, uint32_t list_id) {
  if (list_id >= self->list.size) return 0;
  const CaptureList *list = array_get(&self->list, list_id);
  if (list->size == UINT32_MAX || list->size == 0) return 0;
  CaptureChunkCursor *cursor = capture_list_pool_ensure_chunk_cursor(self, list_id);
  if (cursor->chunk_len == list->size && cursor->chunk_id != 0) {
    return cursor->chunk_id;
  }
  ts_assert(list->size > cursor->chunk_len);
  CaptureChunkNode node = {
    .parent_id = cursor->chunk_id,
    .base_len = cursor->chunk_len,
    .total_len = list->size,
    .ref_count = 1,
    .emitted = false,
  };
  uint32_t chunk_id;
  if (self->free_chunk_ids.size > 0) {
    chunk_id = array_pop(&self->free_chunk_ids);
    *array_get(&self->chunks, chunk_id - 1) = node;
  } else {
    array_push(&self->chunks, node);
    chunk_id = self->chunks.size;
  }
  cursor->chunk_id = chunk_id;
  cursor->chunk_len = list->size;
  return chunk_id;
}

static void capture_list_pool_share_chunk(
  CaptureListPool *self,
  uint32_t src_list_id,
  uint32_t dst_list_id,
  uint32_t len
) {
  uint32_t shared_chunk_id = capture_list_pool_freeze_chunk(self, src_list_id);
  CaptureChunkCursor *copy_cursor = capture_list_pool_ensure_chunk_cursor(self, dst_list_id);
  if (shared_chunk_id != 0) {
    array_get(&self->chunks, shared_chunk_id - 1)->ref_count++;
  }
  *copy_cursor = (CaptureChunkCursor) {
    .chunk_id = shared_chunk_id,
    .chunk_len = len,
  };
}

/********************
 * FinishedStateHeap
 *
 * A min-heap of finished query states, ordered by (byte offset of next
 * unconsumed capture, pattern_index, insertion order). This allows
 * ts_query_cursor_next_capture to find the earliest capture in O(1) instead
 * of scanning all finished states. The heap is maintained lazily -
 * ts_query_cursor__advance uses plain array_push, and next_capture sifts
 * new elements into place via a tracked heap_size boundary.
 ********************/

static void finished_state_swap(QueryStateList *states, uint32_t a, uint32_t b) {
  QueryState tmp = *array_get(states, a);
  *array_get(states, a) = *array_get(states, b);
  *array_get(states, b) = tmp;
}

// Compare two finished states by (byte offset of next unconsumed capture,
// pattern_index, insertion order).
static inline bool finished_state_precedes(
  const QueryState *a,
  const QueryState *b,
  const CaptureListPool *pool
) {
  const CaptureList *a_caps = capture_list_pool_get(pool, a->capture_list_id);
  const CaptureList *b_caps = capture_list_pool_get(pool, b->capture_list_id);
  if (a->consumed_capture_count >= a_caps->size) return false;
  if (b->consumed_capture_count >= b_caps->size) return true;
  uint32_t a_byte = ts_node_start_byte(a_caps->contents[a->consumed_capture_count].node);
  uint32_t b_byte = ts_node_start_byte(b_caps->contents[b->consumed_capture_count].node);
  if (a_byte != b_byte) return a_byte < b_byte;
  if (a->pattern_index != b->pattern_index) return a->pattern_index < b->pattern_index;
  return a->heap_insert_order < b->heap_insert_order;
}

static void finished_state_sift_down(
  QueryStateList *states,
  uint32_t index,
  const CaptureListPool *pool
) {
  uint32_t size = states->size;
  while (true) {
    uint32_t smallest = index;
    uint32_t left = 2 * index + 1;
    uint32_t right = 2 * index + 2;
    if (left < size && finished_state_precedes(
      array_get(states, left),
      array_get(states, smallest),
      pool
    )) {
      smallest = left;
    }
    if (right < size && finished_state_precedes(
      array_get(states, right),
      array_get(states, smallest),
      pool
    )) {
      smallest = right;
    }
    if (smallest == index) break;
    finished_state_swap(states, index, smallest);
    index = smallest;
  }
}

static void finished_state_sift_up(
  QueryStateList *states,
  uint32_t index,
  const CaptureListPool *pool
) {
  while (index > 0) {
    uint32_t parent = (index - 1) / 2;
    if (finished_state_precedes(
      array_get(states, index),
      array_get(states, parent),
      pool
    )) {
      finished_state_swap(states, index, parent);
      index = parent;
    } else {
      break;
    }
  }
}

static inline void finished_state_pop(QueryStateList *states, const CaptureListPool *pool) {
  if (states->size > 1) *array_front(states) = *array_back(states);
  states->size--;
  if (states->size > 0) finished_state_sift_down(states, 0, pool);
}

// Remove an element at an arbitrary index and restore heap order.
static void finished_state_erase(
  QueryStateList *states,
  uint32_t index,
  const CaptureListPool *pool
) {
  if (index == states->size - 1) {
    states->size--;
    return;
  }
  *array_get(states, index) = *array_back(states);
  states->size--;
  // The replacement element may need to go up or down.
  if (index > 0 && finished_state_precedes(
    array_get(states, index),
    array_get(states, (index - 1) / 2),
    pool
  )) {
    finished_state_sift_up(states, index, pool);
  } else {
    finished_state_sift_down(states, index, pool);
  }
}

static void ts_query_cursor__push_finished_state(
  TSQueryCursor *self,
  QueryState *state
) {
  state->heap_insert_order = self->next_finished_state_id++;
  array_push(&self->finished_states, *state);
}

static void ts_query_cursor__heapify_finished_states(TSQueryCursor *self) {
  while (self->finished_states_heap_size < self->finished_states.size) {
    finished_state_sift_up(
      &self->finished_states,
      self->finished_states_heap_size,
      &self->capture_list_pool
    );
    self->finished_states_heap_size++;
  }
}

/**************
 * Quantifiers
 **************/

static TSQuantifier quantifier_mul(
  TSQuantifier left,
  TSQuantifier right
) {
  switch (left)
  {
    case TSQuantifierZero:
      return TSQuantifierZero;
    case TSQuantifierZeroOrOne:
      switch (right) {
        case TSQuantifierZero:
          return TSQuantifierZero;
        case TSQuantifierZeroOrOne:
        case TSQuantifierOne:
          return TSQuantifierZeroOrOne;
        case TSQuantifierZeroOrMore:
        case TSQuantifierOneOrMore:
          return TSQuantifierZeroOrMore;
      };
      break;
    case TSQuantifierZeroOrMore:
      switch (right) {
        case TSQuantifierZero:
          return TSQuantifierZero;
        case TSQuantifierZeroOrOne:
        case TSQuantifierZeroOrMore:
        case TSQuantifierOne:
        case TSQuantifierOneOrMore:
          return TSQuantifierZeroOrMore;
      };
      break;
    case TSQuantifierOne:
      return right;
    case TSQuantifierOneOrMore:
      switch (right) {
        case TSQuantifierZero:
          return TSQuantifierZero;
        case TSQuantifierZeroOrOne:
        case TSQuantifierZeroOrMore:
          return TSQuantifierZeroOrMore;
        case TSQuantifierOne:
        case TSQuantifierOneOrMore:
          return TSQuantifierOneOrMore;
      };
      break;
  }
  return TSQuantifierZero; // to make compiler happy, but all cases should be covered above!
}

static TSQuantifier quantifier_join(
  TSQuantifier left,
  TSQuantifier right
) {
  switch (left)
  {
    case TSQuantifierZero:
      switch (right) {
        case TSQuantifierZero:
          return TSQuantifierZero;
        case TSQuantifierZeroOrOne:
        case TSQuantifierOne:
          return TSQuantifierZeroOrOne;
        case TSQuantifierZeroOrMore:
        case TSQuantifierOneOrMore:
          return TSQuantifierZeroOrMore;
      };
      break;
    case TSQuantifierZeroOrOne:
      switch (right) {
        case TSQuantifierZero:
        case TSQuantifierZeroOrOne:
        case TSQuantifierOne:
          return TSQuantifierZeroOrOne;
          break;
        case TSQuantifierZeroOrMore:
        case TSQuantifierOneOrMore:
          return TSQuantifierZeroOrMore;
          break;
      };
      break;
    case TSQuantifierZeroOrMore:
      return TSQuantifierZeroOrMore;
    case TSQuantifierOne:
      switch (right) {
        case TSQuantifierZero:
        case TSQuantifierZeroOrOne:
          return TSQuantifierZeroOrOne;
        case TSQuantifierZeroOrMore:
          return TSQuantifierZeroOrMore;
        case TSQuantifierOne:
          return TSQuantifierOne;
        case TSQuantifierOneOrMore:
          return TSQuantifierOneOrMore;
      };
      break;
    case TSQuantifierOneOrMore:
      switch (right) {
        case TSQuantifierZero:
        case TSQuantifierZeroOrOne:
        case TSQuantifierZeroOrMore:
          return TSQuantifierZeroOrMore;
        case TSQuantifierOne:
        case TSQuantifierOneOrMore:
          return TSQuantifierOneOrMore;
      };
      break;
  }
  return TSQuantifierZero; // to make compiler happy, but all cases should be covered above!
}

static TSQuantifier quantifier_add(
  TSQuantifier left,
  TSQuantifier right
) {
  switch (left)
  {
    case TSQuantifierZero:
      return right;
    case TSQuantifierZeroOrOne:
      switch (right) {
        case TSQuantifierZero:
          return TSQuantifierZeroOrOne;
        case TSQuantifierZeroOrOne:
        case TSQuantifierZeroOrMore:
          return TSQuantifierZeroOrMore;
        case TSQuantifierOne:
        case TSQuantifierOneOrMore:
          return TSQuantifierOneOrMore;
      };
      break;
    case TSQuantifierZeroOrMore:
      switch (right) {
        case TSQuantifierZero:
          return TSQuantifierZeroOrMore;
        case TSQuantifierZeroOrOne:
        case TSQuantifierZeroOrMore:
          return TSQuantifierZeroOrMore;
        case TSQuantifierOne:
        case TSQuantifierOneOrMore:
          return TSQuantifierOneOrMore;
      };
      break;
    case TSQuantifierOne:
      switch (right) {
        case TSQuantifierZero:
          return TSQuantifierOne;
        case TSQuantifierZeroOrOne:
        case TSQuantifierZeroOrMore:
        case TSQuantifierOne:
        case TSQuantifierOneOrMore:
          return TSQuantifierOneOrMore;
      };
      break;
    case TSQuantifierOneOrMore:
      return TSQuantifierOneOrMore;
  }
  return TSQuantifierZero; // to make compiler happy, but all cases should be covered above!
}

// Create new capture quantifiers structure
static CaptureQuantifiers capture_quantifiers_new(void) {
  return (CaptureQuantifiers) array_new();
}

// Delete capture quantifiers structure
static void capture_quantifiers_delete(
  CaptureQuantifiers *self
) {
  array_delete(self);
}

// Clear capture quantifiers structure
static void capture_quantifiers_clear(
  CaptureQuantifiers *self
) {
  array_clear(self);
}

// Replace capture quantifiers with the given quantifiers
static void capture_quantifiers_replace(
  CaptureQuantifiers *self,
  CaptureQuantifiers *quantifiers
) {
  array_clear(self);
  array_push_all(self, quantifiers);
}

// Return capture quantifier for the given capture id
static TSQuantifier capture_quantifier_for_id(
  const CaptureQuantifiers *self,
  uint16_t id
) {
  return (self->size <= id) ? TSQuantifierZero : (TSQuantifier) *array_get(self, id);
}

// Add the given quantifier to the current value for id
static void capture_quantifiers_add_for_id(
  CaptureQuantifiers *self,
  uint16_t id,
  TSQuantifier quantifier
) {
  if (self->size <= id) {
    array_grow_by(self, id + 1 - self->size);
  }
  uint8_t *own_quantifier = array_get(self, id);
  *own_quantifier = (uint8_t) quantifier_add((TSQuantifier) *own_quantifier, quantifier);
}

// Point-wise add the given quantifiers to the current values
static void capture_quantifiers_add_all(
  CaptureQuantifiers *self,
  CaptureQuantifiers *quantifiers
) {
  if (self->size < quantifiers->size) {
    array_grow_by(self, quantifiers->size - self->size);
  }
  for (uint16_t id = 0; id < (uint16_t)quantifiers->size; id++) {
    uint8_t *quantifier = array_get(quantifiers, id);
    uint8_t *own_quantifier = array_get(self, id);
    *own_quantifier = (uint8_t) quantifier_add((TSQuantifier) *own_quantifier, (TSQuantifier) *quantifier);
  }
}

// Join the given quantifier with the current values
static void capture_quantifiers_mul(
  CaptureQuantifiers *self,
  TSQuantifier quantifier
) {
  for (uint16_t id = 0; id < (uint16_t)self->size; id++) {
    uint8_t *own_quantifier = array_get(self, id);
    *own_quantifier = (uint8_t) quantifier_mul((TSQuantifier) *own_quantifier, quantifier);
  }
}

// Point-wise join the quantifiers from a list of alternatives with the current values
static void capture_quantifiers_join_all(
  CaptureQuantifiers *self,
  CaptureQuantifiers *quantifiers
) {
  if (self->size < quantifiers->size) {
    array_grow_by(self, quantifiers->size - self->size);
  }
  for (uint32_t id = 0; id < quantifiers->size; id++) {
    uint8_t *quantifier = array_get(quantifiers, id);
    uint8_t *own_quantifier = array_get(self, id);
    *own_quantifier = (uint8_t) quantifier_join((TSQuantifier) *own_quantifier, (TSQuantifier) *quantifier);
  }
  for (uint32_t id = quantifiers->size; id < self->size; id++) {
    uint8_t *own_quantifier = array_get(self, id);
    *own_quantifier = (uint8_t) quantifier_join((TSQuantifier) *own_quantifier, TSQuantifierZero);
  }
}

/**************
 * SymbolTable
 **************/

static SymbolTable symbol_table_new(void) {
  return (SymbolTable) {
    .characters = array_new(),
    .slices = array_new(),
  };
}

static void symbol_table_delete(SymbolTable *self) {
  array_delete(&self->characters);
  array_delete(&self->slices);
}

static int32_t symbol_table_id_for_name(
  const SymbolTable *self,
  const char *name,
  uint32_t length
) {
  // An empty name may come from an unallocated buffer (NULL contents),
  // so it must not reach `strncmp` or `memcpy`, even with zero length.
  for (uint32_t i = 0; i < self->slices.size; i++) {
    Slice slice = *array_get(&self->slices, i);
    if (slice.length != length) continue;
    if (length == 0) return i;
    if (!memcmp(array_get(&self->characters, slice.offset), name, length)) return i;
  }
  return -1;
}

static const char *symbol_table_name_for_id(
  const SymbolTable *self,
  uint16_t id,
  uint32_t *length
) {
  Slice slice = *(array_get(&self->slices,id));
  *length = slice.length;
  return array_get(&self->characters, slice.offset);
}

static uint16_t symbol_table_insert_name(
  SymbolTable *self,
  const char *name,
  uint32_t length
) {
  int32_t id = symbol_table_id_for_name(self, name, length);
  if (id >= 0) return (uint16_t)id;
  Slice slice = {
    .offset = self->characters.size,
    .length = length,
  };
  array_grow_by(&self->characters, length + 1);
  if (length > 0) memcpy(array_get(&self->characters, slice.offset), name, length);
  *array_get(&self->characters, self->characters.size - 1) = 0;
  array_push(&self->slices, slice);
  return self->slices.size - 1;
}

/************
 * QueryStep
 ************/

static QueryStep query_step__new(
  TSSymbol symbol,
  uint16_t depth
) {
  QueryStep step = {
    .symbol = symbol,
    .depth = depth,
    .next_steps = QUERY_LIST_NONE,
    .next_siblings = QUERY_LIST_NONE,
  };
  for (uint32_t i = 0; i < MAX_STEP_CAPTURE_COUNT; i++) {
    step.capture_ids[i] = NONE;
  }
  return step;
}

static void query_step__remove_capture(QueryStep *self, uint16_t capture_id) {
  for (uint32_t i = 0; i < MAX_STEP_CAPTURE_COUNT; i++) {
    if (self->capture_ids[i] == capture_id) {
      self->capture_ids[i] = NONE;
      while (i + 1 < MAX_STEP_CAPTURE_COUNT) {
        if (self->capture_ids[i + 1] == NONE) break;
        self->capture_ids[i] = self->capture_ids[i + 1];
        self->capture_ids[i + 1] = NONE;
        i++;
      }
      break;
    }
  }
}

/**********************
 * StatePredecessorMap
 **********************/

static inline StatePredecessorMap state_predecessor_map_new(
  const TSLanguage *language
) {
  return (StatePredecessorMap) {
    .lists = ts_calloc(language->state_count, sizeof(PredecessorList)),
  };
}

static inline void state_predecessor_map_delete(StatePredecessorMap *self) {
  ts_free(self->lists);
  array_delete(&self->entries);
}

// Most states have only a handful of predecessors. Allocate their lists
// from a shared buffer and grow geometrically up to the existing limit.
static inline void state_predecessor_map_add(
  StatePredecessorMap *self, TSStateId state, TSStateId predecessor
) {
  PredecessorList *list = &self->lists[state];
  if (list->count == MAX_STATE_PREDECESSOR_COUNT) return;
  if (list->count && self->entries.contents[list->offset + list->count - 1] == predecessor) return;
  if (list->count == list->capacity) {
    list->capacity = list->count ? 2 * list->count : 2;
    uint32_t start = self->entries.size;
    array_grow_by(&self->entries, list->capacity);
    TSStateId *data = self->entries.contents;
    memcpy(data + start, data + list->offset, list->count * sizeof(TSStateId));
    list->offset = start;
  }
  self->entries.contents[list->offset + list->count++] = predecessor;
}

static inline const TSStateId *state_predecessor_map_get(
  const StatePredecessorMap *self, TSStateId state, uint32_t *count
) {
  const PredecessorList *list = &self->lists[state];
  *count = list->count;
  return list->count ? self->entries.contents + list->offset : NULL;
}

/****************
 * AnalysisState
 ****************/

static uint32_t analysis_state__recursion_depth(const AnalysisState *self) {
  uint32_t result = 0;
  for (uint32_t i = 0; i < self->depth; i++) {
    TSSymbol symbol = self->stack[i].parent_symbol;
    for (uint32_t j = 0; j < i; j++) {
      if (self->stack[j].parent_symbol == symbol) {
        result++;
        break;
      }
    }
  }
  return result;
}

static inline int32_t analysis_state__compare(
  AnalysisState *const *self,
  AnalysisState *const *other
) {
  if ((*self)->depth < (*other)->depth) return 1;
  for (uint32_t i = 0; i < (*self)->depth; i++) {
    if (i >= (*other)->depth) return -1;
    AnalysisStateEntry s1 = (*self)->stack[i];
    AnalysisStateEntry s2 = (*other)->stack[i];
    if (s1.child_index < s2.child_index) return -1;
    if (s1.child_index > s2.child_index) return 1;
    if (s1.parent_symbol < s2.parent_symbol) return -1;
    if (s1.parent_symbol > s2.parent_symbol) return 1;
    if (s1.parse_state < s2.parse_state) return -1;
    if (s1.parse_state > s2.parse_state) return 1;
    if (s1.field_id < s2.field_id) return -1;
    if (s1.field_id > s2.field_id) return 1;
  }
  if ((*self)->step_index < (*other)->step_index) return -1;
  if ((*self)->step_index > (*other)->step_index) return 1;
  return 0;
}

static inline AnalysisStateEntry *analysis_state__top(AnalysisState *self) {
  if (self->depth == 0) {
    return &self->stack[0];
  }
  return &self->stack[self->depth - 1];
}

static inline bool analysis_state__has_supertype(AnalysisState *self, TSSymbol symbol) {
  for (uint32_t i = 0; i < self->depth; i++) {
    if (self->stack[i].parent_symbol == symbol) return true;
  }
  return false;
}

/******************
 * AnalysisStateSet
 ******************/

// Obtains an `AnalysisState` instance, either by consuming one from this set's object pool, or by
// cloning one from scratch.
static inline AnalysisState *analysis_state_pool__clone_or_reuse(
  AnalysisStateSet *self,
  AnalysisState *borrowed_item
) {
  AnalysisState *new_item;
  if (self->size) {
    new_item = array_pop(self);
  } else {
    new_item = ts_malloc(sizeof(AnalysisState));
  }
  *new_item = *borrowed_item;
  return new_item;
}

// Inserts a clone of the passed-in item at the end position of this list.
//
// IMPORTANT: The caller MUST ENSURE that this item is larger (by the comparison function
// `analysis_state__compare`) than largest item already in this set. If items are inserted in the
// wrong order, the set will not function properly for future use.
//
// The caller retains ownership of the passed-in memory. However, the clone that is created by this
// function will be managed by the state set.
static inline void analysis_state_set__push(
  AnalysisStateSet *self,
  AnalysisStateSet *pool,
  AnalysisState *borrowed_item
) {
  AnalysisState *new_item = analysis_state_pool__clone_or_reuse(pool, borrowed_item);
  array_push(self, new_item);
}

// Removes all items from this set, returning it to an empty state.
static inline void analysis_state_set__clear(AnalysisStateSet *self, AnalysisStateSet *pool) {
  array_push_all(pool, self);
  array_clear(self);
}

// Releases all memory that is managed with this state set, including any items currently present.
// After calling this function, the set is no longer suitable for use.
static inline void analysis_state_set__delete(AnalysisStateSet *self) {
  for (uint32_t i = 0; i < self->size; i++) {
    ts_free(self->contents[i]);
  }
  array_delete(self);
}

/****************
 * QueryAnalyzer
 ****************/

// Match upstream's ordered lookup. Across different stack depths the
// comparator is asymmetric, so a global hash lookup can discard paths that
// the ordered search retains and incorrectly mark an alternative definite.
static inline void analysis_state_set__insert_sorted(
  AnalysisStateSet *self,
  AnalysisStateSet *pool,
  AnalysisState *item
) {
  uint32_t index, exists;
  array_search_sorted_with(self, analysis_state__compare, &item, &index, &exists);
  if (exists) return;
  AnalysisState *copy = analysis_state_pool__clone_or_reuse(pool, item);
  array_insert(self, index, copy);
}

static inline QueryAnalysis query_analysis__new(void) {
  QueryAnalysis self = {
    .successor_lists = array_new(),
    .states = array_new(),
    .next_states = array_new(),
    .deeper_states = array_new(),
    .state_pool = array_new(),
    .final_step_indices = array_new(),
    .finished_parent_symbols = array_new(),
    .did_abort = false,
  };
  array_grow_by(&self.successor_lists, ANALYSIS_SUCCESSOR_LIST_COUNT);
  return self;
}

static inline void query_analysis__delete(QueryAnalysis *self) {
  analysis_state_set__delete(&self->states);
  analysis_state_set__delete(&self->next_states);
  analysis_state_set__delete(&self->deeper_states);
  analysis_state_set__delete(&self->state_pool);
  for (uint32_t i = 0; i < self->successor_lists.size; i++) {
    array_delete(&array_get(&self->successor_lists, i)->successors);
  }
  array_delete(&self->successor_lists);
  array_delete(&self->final_step_indices);
  array_delete(&self->finished_parent_symbols);
}

/***********************
 * AnalysisSubgraphNode
 ***********************/

static inline int32_t analysis_subgraph_node__compare(const AnalysisSubgraphNode *self, const AnalysisSubgraphNode *other) {
  if (self->state < other->state) return -1;
  if (self->state > other->state) return 1;
  if (self->child_index < other->child_index) return -1;
  if (self->child_index > other->child_index) return 1;
  if (self->done < other->done) return -1;
  if (self->done > other->done) return 1;
  if (self->production_id < other->production_id) return -1;
  if (self->production_id > other->production_id) return 1;
  return 0;
}

/*********
 * Query
 *********/

// The `pattern_map` contains a mapping from TSSymbol values to indices in the
// `steps` array. For a given syntax node, the `pattern_map` makes it possible
// to quickly find the starting steps of all of the patterns whose root matches
// that node. Each entry has two fields: a `pattern_index`, which identifies one
// of the patterns in the query, and a `step_index`, which indicates the start
// offset of that pattern's steps within the `steps` array.
//
// The entries are sorted by the patterns' root symbols, and lookups use a
// binary search. This ensures that the cost of this initial lookup step
// scales logarithmically with the number of patterns in the query.
//
// This returns `true` if the symbol is present and `false` otherwise.
// If the symbol is not present `*result` is set to the index where the
// symbol should be inserted.
static inline bool ts_query__pattern_map_search(
  const TSQuery *self,
  TSSymbol needle,
  uint32_t *result
) {
  uint32_t base_index = self->wildcard_root_pattern_count;
  uint32_t size = self->pattern_map.size - base_index;
  if (size == 0) {
    *result = base_index;
    return false;
  }
  while (size > 1) {
    uint32_t half_size = size / 2;
    uint32_t mid_index = base_index + half_size;
    TSSymbol mid_symbol = array_get(&self->steps,
      array_get(&self->pattern_map, mid_index)->step_index
    )->symbol;
    if (needle > mid_symbol) base_index = mid_index;
    size -= half_size;
  }

  TSSymbol symbol = array_get(&self->steps,
    array_get(&self->pattern_map, base_index)->step_index
  )->symbol;

  if (needle > symbol) {
    base_index++;
    if (base_index < self->pattern_map.size) {
      symbol = array_get(&self->steps,
        array_get(&self->pattern_map, base_index)->step_index
      )->symbol;
    }
  }

  *result = base_index;
  return needle == symbol;
}

// Insert a new pattern's start index into the pattern map, maintaining
// the pattern map's ordering invariant.
static inline void ts_query__pattern_map_insert(
  TSQuery *self,
  TSSymbol symbol,
  PatternEntry new_entry
) {
  uint32_t index;
  ts_query__pattern_map_search(self, symbol, &index);

  // Ensure that the entries are sorted not only by symbol, but also
  // by pattern_index. This way, states for earlier patterns will be
  // initiated first, which allows the ordering of the states array
  // to be maintained more efficiently.
  while (index < self->pattern_map.size) {
    PatternEntry *entry = array_get(&self->pattern_map, index);
    if (
      array_get(&self->steps, entry->step_index)->symbol == symbol &&
      entry->pattern_index < new_entry.pattern_index
    ) {
      index++;
    } else {
      break;
    }
  }

  array_insert(&self->pattern_map, index, new_entry);
}

// A symbol whose patterns all finish at the current node does not need
// in-progress states, alternative tracking or the longest-match pass.
static uint16_t ts_query__atom_count(const TSQuery *self, uint32_t index, TSSymbol symbol) {
  uint32_t first = index;
  uint32_t previous = UINT32_MAX;
  for (; index < self->pattern_map.size; index++) {
    const PatternEntry *pattern = array_get(&self->pattern_map, index);
    const QueryStep *step = array_get(&self->steps, pattern->step_index);
    if (step->symbol != symbol) break;
    if (previous == pattern->pattern_index || step->is_missing || step->negated_field_list_id) return 0;
    if (step->depth || step->field || step->supertype_symbol || step->is_last_child) return 0;
    if (step->capture_ids[1] != NONE) return 0;
    const QueryTransition *next = array_get(&self->transitions, step->next_steps);
    if (!next->is_last || next->kind != QueryTransitionStep) return 0;
    if (array_get(&self->steps, next->index)->depth != PATTERN_DONE_MARKER) return 0;
    previous = pattern->pattern_index;
  }
  return index - first <= UINT16_MAX ? (uint16_t)(index - first) : 0;
}

static void ts_query__build_symbol_pattern_map(TSQuery *self) {
  uint32_t symbol_count = ts_language_symbol_count(self->language);
  array_clear(&self->symbol_pattern_map);
  if (symbol_count > 0) {
    array_grow_by(&self->symbol_pattern_map, symbol_count);
    memset(self->symbol_pattern_map.contents, 0xff, symbol_count * sizeof(uint32_t));
  }
  self->error_pattern_map_index = UINT32_MAX;
  self->needs_root_status = self->wildcard_root_pattern_count != 0;

  for (uint32_t i = self->wildcard_root_pattern_count; i < self->pattern_map.size; i++) {
    PatternEntry *entry = array_get(&self->pattern_map, i);
    const QueryStep *step = array_get(&self->steps, entry->step_index);
    if (!entry->is_rooted || step->depth || step->field || step->supertype_symbol || step->is_last_child) {
      self->needs_root_status = true;
    }
    TSSymbol symbol = step->symbol;
    if (symbol == ts_builtin_sym_error && self->error_pattern_map_index == UINT32_MAX) {
      self->error_pattern_map_index = i;
    } else if (symbol < symbol_count && self->symbol_pattern_map.contents[symbol] == UINT32_MAX) {
      self->symbol_pattern_map.contents[symbol] = i;
      entry->atom_count = ts_query__atom_count(self, i, symbol);
    }
  }
}

static inline bool ts_query__pattern_map_lookup(
  const TSQuery *self,
  TSSymbol needle,
  uint32_t *result
) {
  uint32_t index = UINT32_MAX;
  if (needle == ts_builtin_sym_error) index = self->error_pattern_map_index;
  else if (needle < self->symbol_pattern_map.size) index = self->symbol_pattern_map.contents[needle];
  if (index == UINT32_MAX) return false;
  *result = index;
  return true;
}

static inline uint32_t analysis_subgraph_node__key(TSStateId state, uint32_t child_index) {
  return (((uint32_t)state << 7) | child_index) + 1;
}

// Adjacent states have keys 128 apart when their child indices match.
// Mix the state into the low bits before indexing a power-of-two table.
static inline uint32_t analysis_subgraph_node__slot(uint32_t key, uint32_t mask) {
  return ((key ^ (key >> 7)) * 2654435761u) & mask;
}

static void analysis_subgraph__index_by_symbol(
  const AnalysisSubgraphArray *subgraphs,
  uint32_t *subgraph_indices,
  uint32_t total_symbol_count
) {
  if (total_symbol_count > 0) {
    memset(subgraph_indices, 0xff, total_symbol_count * sizeof(uint32_t));
  }
  for (uint32_t i = 0; i < subgraphs->size; i++) {
    TSSymbol sym = array_get(subgraphs, i)->symbol;
    if (sym < total_symbol_count) {
      subgraph_indices[sym] = i;
    }
  }
}

static void analysis_subgraph__build_lookup(
  AnalysisSubgraph *subgraph,
  uint32_t state_count
) {
  uint32_t state_words = (state_count + 63) / 64;
  uint64_t *state_bits = ts_calloc(state_words ? state_words : 1, sizeof(uint64_t));
  uint32_t unique_pairs = 0;
  uint32_t prev_key = 0;
  for (uint32_t j = 0; j < subgraph->nodes.size; j++) {
    AnalysisSubgraphNode *n = array_get(&subgraph->nodes, j);
    if (n->state < state_count) {
      state_bits[n->state >> 6] |= 1ULL << (n->state & 63);
    }
    uint32_t key = analysis_subgraph_node__key(n->state, n->child_index);
    if (key != prev_key) {
      unique_pairs++;
      prev_key = key;
    }
  }

  uint32_t cap = 8;
  while (cap < unique_pairs * 2) cap <<= 1;
  uint32_t mask = cap - 1;
  SubgraphNodeSlot *lookup = ts_calloc(cap, sizeof(SubgraphNodeSlot));
  prev_key = 0;
  for (uint32_t j = 0; j < subgraph->nodes.size; j++) {
    AnalysisSubgraphNode *n = array_get(&subgraph->nodes, j);
    uint32_t key = analysis_subgraph_node__key(n->state, n->child_index);
    if (key == prev_key) continue;
    prev_key = key;
    uint32_t slot = analysis_subgraph_node__slot(key, mask);
    while (lookup[slot].key != 0) slot = (slot + 1) & mask;
    lookup[slot].key = key;
    lookup[slot].node_index = j;
  }

  subgraph->state_bits = state_bits;
  subgraph->node_lookup = lookup;
  subgraph->node_lookup_mask = mask;
}

static inline bool analysis_subgraph__find_nodes(
  const AnalysisSubgraph *subgraph,
  TSStateId state,
  uint32_t child_index,
  uint32_t state_count,
  uint32_t *node_index
) {
  if (
    state >= state_count ||
    !(subgraph->state_bits[state >> 6] & (1ULL << (state & 63)))
  ) {
    return false;
  }
  uint32_t key = analysis_subgraph_node__key(state, child_index);
  uint32_t mask = subgraph->node_lookup_mask;
  uint32_t slot = analysis_subgraph_node__slot(key, mask);
  const SubgraphNodeSlot *lookup = subgraph->node_lookup;
  while (lookup[slot].key != 0 && lookup[slot].key != key) {
    slot = (slot + 1) & mask;
  }
  if (lookup[slot].key == 0) return false;
  *node_index = lookup[slot].node_index;
  return true;
}

static inline void analysis_transition_table__record_lookahead(
  AnalysisTransitionTable *table,
  TSStateId state,
  const LookaheadIterator *lookahead
) {
  if (lookahead->action_count) {
    const TSParseAction *last_action = &lookahead->actions[lookahead->action_count - 1];
    if (last_action->type == TSParseActionTypeShift) {
      array_push(&table->transitions, ((AnalysisTransition) {
        .symbol = lookahead->symbol,
        .next_state = last_action->shift.extra ? state : last_action->shift.state,
        .is_extra = last_action->shift.extra,
      }));
    }
  } else if (lookahead->next_state != 0) {
    array_push(&table->transitions, ((AnalysisTransition) {
      .symbol = lookahead->symbol,
      .next_state = lookahead->next_state,
      .is_extra = false,
    }));
  }
}

static inline TSFieldId ts_query__field_id_for_child(
  const TSLanguage *language,
  uint16_t production_id,
  uint32_t child_index,
  TSFieldId parent_field_id
) {
  if (parent_field_id) return parent_field_id;
  const TSFieldMapEntry *field_map, *field_map_end;
  ts_language_field_map(language, production_id, &field_map, &field_map_end);
  for (; field_map != field_map_end; field_map++) {
    if (!field_map->inherited && field_map->child_index == child_index) {
      return field_map->field_id;
    }
  }
  return 0;
}

static inline bool ts_query__match_analysis_child(
  const TSLanguage *language,
  AnalysisState *state,
  const QueryStep *step,
  TSSymbol sym,
  TSSymbol visible_symbol,
  uint16_t production_id,
  uint32_t child_index,
  TSFieldId *field_id
) {
  if (step->symbol == ts_builtin_sym_error) return true;
  if (!visible_symbol) {
    if (sym >= language->token_count) {
      *field_id = ts_query__field_id_for_child(language, production_id, child_index, *field_id);
    }
    return false;
  }
  if (step->symbol == WILDCARD_SYMBOL) {
    if (step->is_named && !language->symbol_metadata[visible_symbol].named) return false;
  } else if (step->symbol != visible_symbol) {
    return false;
  }
  if (step->supertype_symbol && !analysis_state__has_supertype(state, step->supertype_symbol)) {
    return false;
  }
  if (!step->field) return true;
  *field_id = ts_query__field_id_for_child(language, production_id, child_index, *field_id);
  return step->field == *field_id;
}

static inline bool ts_query__descend_hidden_analysis_child(
  QueryAnalysis *analysis,
  AnalysisState *next_state,
  TSStateId parse_state,
  TSSymbol sym,
  TSFieldId field_id,
  uint32_t state_index,
  uint32_t recursion_depth_limit
) {
  AnalysisStateEntry *next_state_top = analysis_state__top(next_state);
  if (!next_state_top->done) {
    if (next_state->depth + 1 >= MAX_ANALYSIS_STATE_DEPTH) {
      #ifdef DEBUG_ANALYZE_QUERY
        printf("Exceeded depth limit for state %u\n", state_index);
      #else
        (void)state_index;
      #endif
      analysis->did_abort = true;
      return false;
    }
    next_state->depth++;
    next_state_top = analysis_state__top(next_state);
  }

  *next_state_top = (AnalysisStateEntry) {
    .parse_state = parse_state,
    .parent_symbol = sym,
    .child_index = 0,
    .field_id = field_id,
    .done = false,
  };

  if (analysis_state__recursion_depth(next_state) > recursion_depth_limit) {
    analysis_state_set__insert_sorted(
      &analysis->deeper_states,
      &analysis->state_pool,
      next_state
    );
    return false;
  }
  return true;
}

// Record that a state now waits at the step `next_state->step_index`. If that step is not one of
// the parent's children, then the pattern is finished. If the hypothetical parent node is
// complete, then matching can terminate at this step of the pattern. Otherwise, add this state
// to the list of states to process on the next iteration.
static inline void ts_query__record_analysis_step(
  const TSQuery *self,
  QueryAnalysis *analysis,
  const AnalysisState *state,
  AnalysisState *next_state,
  const QueryStep *step
) {
  bool did_finish_pattern = array_get(&self->steps, next_state->step_index)->depth != step->depth;
  if (did_finish_pattern) {
    array_insert_sorted_by(&analysis->finished_parent_symbols, , state->root_symbol);
  } else if (next_state->depth == 0) {
    array_insert_sorted_by(&analysis->final_step_indices, , next_state->step_index);
  } else {
    analysis_state_set__insert_sorted(
      &analysis->next_states,
      &analysis->state_pool,
      next_state
    );
  }
}

// Move a state that matched a step on to every step that can match next. This process is simpler
// than the process of actually matching a pattern during query execution, because for the
// purposes of query analysis, there is no need to process repetitions.
static inline void ts_query__record_analysis_next_steps(
  const TSQuery *self,
  QueryAnalysis *analysis,
  const AnalysisState *state,
  AnalysisState *next_state,
  const QueryStep *step
) {
  analysis->did_match_step = true;
  QueryTransition transition;
  QueryTransitionIterator iterator;
  ts_query_transition_iterator_init(&iterator, &self->transitions, step->next_siblings);
  while (ts_query_transition_iterator_next(&iterator, &transition)) {
    if (transition.kind != QueryTransitionStep || transition.gap == QueryGapNoNodes) continue;
    next_state->step_index = transition.index;
    ts_query__record_analysis_step(self, analysis, state, next_state, step);
  }
}

static inline void ts_query__analyze_subgraph_node(
  const TSQuery *self,
  QueryAnalysis *analysis,
  AnalysisState *state,
  const QueryStep *step,
  const AnalysisSubgraphNode *node,
  TSSymbol sym,
  TSStateId parse_state,
  uint32_t child_index,
  TSFieldId parent_field_id,
  uint32_t state_index,
  uint32_t recursion_depth_limit
) {
  // Use the subgraph to determine what alias will eventually be applied
  // to this child node.
  TSSymbol alias = ts_language_alias_at(self->language, node->production_id, child_index);
  TSSymbol visible_symbol = alias
    ? alias
    : self->language->symbol_metadata[sym].visible
      ? self->language->public_symbol_map[sym]
      : 0;

  TSFieldId field_id = parent_field_id;
  bool does_match = ts_query__match_analysis_child(
    self->language,
    state,
    step,
    sym,
    visible_symbol,
    node->production_id,
    child_index,
    &field_id
  );

  // Extra shifts that don't match and aren't hidden non-terminals can't change state.
  if (!does_match && node->state == parse_state && (visible_symbol || sym < self->language->token_count)) {
    return;
  }

  // Create a new state that has advanced past this hypothetical subtree.
  AnalysisState next_state = *state;
  AnalysisStateEntry *next_state_top = analysis_state__top(&next_state);
  next_state_top->child_index = node->child_index;
  next_state_top->parse_state = node->state;
  if (node->done) next_state_top->done = true;

  // If this child is hidden, then descend into it and walk through its children.
  if (!visible_symbol && step->symbol != ts_builtin_sym_error && sym >= self->language->token_count) {
    if (!ts_query__descend_hidden_analysis_child(
      analysis,
      &next_state,
      parse_state,
      sym,
      field_id,
      state_index,
      recursion_depth_limit
    )) {
      return;
    }
    next_state_top = analysis_state__top(&next_state);
  }

  // Pop from the stack when this state reached the end of its current syntax node.
  while (next_state.depth > 0 && next_state_top->done) {
    next_state.depth--;
    next_state_top = analysis_state__top(&next_state);
  }

  // If this hypothetical child did match the current step of the query pattern,
  // then advance to the next step at the current depth.
  if (does_match) {
    ts_query__record_analysis_next_steps(self, analysis, state, &next_state, step);
  } else if (node->state != parse_state) {
    ts_query__record_analysis_step(self, analysis, state, &next_state, step);
  }
}

static inline void ts_query__analyze_subgraph_nodes(
  const TSQuery *self,
  const AnalysisSubgraph *subgraph,
  QueryAnalysis *analysis,
  AnalysisState *state,
  const QueryStep *step,
  TSSymbol sym,
  TSStateId parse_state,
  uint32_t child_index,
  TSFieldId parent_field_id,
  TSStateId succ_state,
  uint32_t succ_child_index,
  uint32_t node_index,
  uint32_t state_index,
  uint32_t recursion_depth_limit
) {
  while (node_index < subgraph->nodes.size) {
    const AnalysisSubgraphNode *node = array_get(&subgraph->nodes, node_index);
    node_index++;
    if (node->state != succ_state || node->child_index != succ_child_index) break;
    ts_query__analyze_subgraph_node(
      self,
      analysis,
      state,
      step,
      node,
      sym,
      parse_state,
      child_index,
      parent_field_id,
      state_index,
      recursion_depth_limit
    );
  }
}

// Get the transitions of a parse state that lead to nodes of a subgraph.
static const AnalysisSuccessorList *query_analysis__find_successors(
  QueryAnalysis *self,
  const AnalysisSubgraph *subgraph,
  const AnalysisTransitionTable *transition_table,
  TSStateId parse_state,
  uint32_t child_index
) {
  uint32_t hash = parse_state + child_index * 31 + subgraph->symbol * 7;
  AnalysisSuccessorList *list = array_get(&self->successor_lists, hash % ANALYSIS_SUCCESSOR_LIST_COUNT);
  if (
    list->is_valid &&
    list->symbol == subgraph->symbol &&
    list->parse_state == parse_state &&
    list->child_index == child_index
  ) return list;

  list->is_valid = true;
  list->symbol = subgraph->symbol;
  list->parse_state = parse_state;
  list->child_index = child_index;
  array_clear(&list->successors);
  if (parse_state >= transition_table->state_count) return list;

  uint32_t transition_end = transition_table->offsets[parse_state + 1];
  for (uint32_t i = transition_table->offsets[parse_state]; i < transition_end; i++) {
    const AnalysisTransition *transition = array_get(&transition_table->transitions, i);
    uint32_t succ_child_index = transition->is_extra ? child_index : child_index + 1;
    if (succ_child_index >= 128) continue;
    uint32_t node_index;
    if (!analysis_subgraph__find_nodes(
      subgraph,
      transition->next_state,
      succ_child_index,
      transition_table->state_count,
      &node_index
    )) {
      continue;
    }
    array_push(&list->successors, ((AnalysisSuccessor) {
      .transition_index = i,
      .node_index = node_index,
    }));
  }
  return list;
}

static void ts_query__advance_analysis_state(
  const TSQuery *self,
  const AnalysisSubgraph *subgraph,
  const AnalysisTransitionTable *transition_table,
  QueryAnalysis *analysis,
  AnalysisState *state,
  uint32_t state_index,
  uint32_t recursion_depth_limit
) {
  const TSStateId parse_state = analysis_state__top(state)->parse_state;
  const TSFieldId parent_field_id = analysis_state__top(state)->field_id;
  const uint32_t child_index = analysis_state__top(state)->child_index;
  const QueryStep * const step = array_get(&self->steps, state->step_index);
  const AnalysisSuccessorList *list = query_analysis__find_successors(
    analysis,
    subgraph,
    transition_table,
    parse_state,
    child_index
  );
  for (uint32_t i = 0; i < list->successors.size; i++) {
    const AnalysisSuccessor *successor = array_get(&list->successors, i);
    const AnalysisTransition *transition =
      array_get(&transition_table->transitions, successor->transition_index);
    ts_query__analyze_subgraph_nodes(
      self,
      subgraph,
      analysis,
      state,
      step,
      transition->symbol,
      parse_state,
      child_index,
      parent_field_id,
      transition->next_state,
      transition->is_extra ? child_index : child_index + 1,
      successor->node_index,
      state_index,
      recursion_depth_limit
    );
  }
}

// For one parent we need a successful path and every child step where a
// match can fail. Once the unique failure indices cover all child steps,
// further paths cannot change either answer. A count of zero denotes a
// rootless pattern, which needs the full set of possible parents.
static bool ts_query__analysis_complete(const QueryAnalysis *analysis, uint32_t child_step_count) {
  if (!child_step_count) return false;
  if (analysis->did_abort) return true;
  return analysis->finished_parent_symbols.size && analysis->final_step_indices.size == child_step_count;
}

// Walk the subgraph for this non-terminal, tracking all of the possible
// sequences of progress within the pattern.
static void ts_query__perform_analysis(
  TSQuery *self,
  const AnalysisSubgraphArray *subgraphs,
  const uint32_t *subgraph_indices,
  uint32_t total_symbol_count,
  const AnalysisTransitionTable *transition_table,
  QueryAnalysis *analysis,
  uint32_t child_step_count
) {
  uint32_t recursion_depth_limit = 0;
  uint32_t prev_final_step_count = 0;
  array_clear(&analysis->final_step_indices);
  array_clear(&analysis->finished_parent_symbols);
  analysis->did_match_step = false;

  for (uint32_t iteration = 0;; iteration++) {
    if (iteration == MAX_ANALYSIS_ITERATION_COUNT) {
      analysis->did_abort = true;
      break;
    }

    #ifdef DEBUG_ANALYZE_QUERY
      printf("Iteration: %u. Final step indices:", iteration);
      for (uint32_t j = 0; j < analysis->final_step_indices.size; j++) {
        printf(" %4u", *array_get(&analysis->final_step_indices, j));
      }
      printf("\n");
      for (uint32_t j = 0; j < analysis->states.size; j++) {
        AnalysisState *state = *array_get(&analysis->states, j);
        printf("  %3u: step: %u, stack: [", j, state->step_index);
        for (uint32_t k = 0; k < state->depth; k++) {
          printf(
            " {%s, child: %u, state: %4u",
            self->language->symbol_names[state->stack[k].parent_symbol],
            state->stack[k].child_index,
            state->stack[k].parse_state
          );
          if (state->stack[k].field_id) printf(", field: %s", self->language->field_names[state->stack[k].field_id]);
          if (state->stack[k].done) printf(", DONE");
          printf("}");
        }
        printf(" ]\n");
      }
    #endif

    // If no further progress can be made within the current recursion depth limit, then
    // bump the depth limit by one, and continue to process the states the exceeded the
    // limit. But only allow this if progress has been made since the last time the depth
    // limit was increased.
    if (analysis->states.size == 0) {
      if (
        analysis->deeper_states.size > 0 &&
        analysis->final_step_indices.size > prev_final_step_count
      ) {
        #ifdef DEBUG_ANALYZE_QUERY
          printf("Increase recursion depth limit to %u\n", recursion_depth_limit + 1);
        #endif

        prev_final_step_count = analysis->final_step_indices.size;
        recursion_depth_limit++;
        AnalysisStateSet _states = analysis->states;
        analysis->states = analysis->deeper_states;
        analysis->deeper_states = _states;
        continue;
      }

      break;
    }

    analysis_state_set__clear(&analysis->next_states, &analysis->state_pool);
    for (uint32_t j = 0; j < analysis->states.size; j++) {
      AnalysisState * const state = *array_get(&analysis->states, j);

      // For efficiency, it's important to avoid processing the same analysis state more
      // than once. To achieve this, keep the states in order of ascending position within
      // their hypothetical syntax trees. In each iteration of this loop, start by advancing
      // the states that have made the least progress. Avoid advancing states that have already
      // made more progress.
      if (analysis->next_states.size > 0) {
        int32_t comparison = analysis_state__compare(
          &state,
          array_back(&analysis->next_states)
        );
        if (comparison == 0) {
          analysis_state_set__insert_sorted(
            &analysis->next_states,
            &analysis->state_pool,
            state
          );
          continue;
        } else if (comparison > 0) {
          #ifdef DEBUG_ANALYZE_QUERY
            printf("Terminate iteration at state %u\n", j);
          #endif
          while (j < analysis->states.size) {
            analysis_state_set__push(
              &analysis->next_states,
              &analysis->state_pool,
              *array_get(&analysis->states, j)
            );
            j++;
          }
          break;
        }
      }

      const TSSymbol parent_symbol = analysis_state__top(state)->parent_symbol;
      if (parent_symbol >= total_symbol_count) continue;
      uint32_t subgraph_index = subgraph_indices[parent_symbol];
      if (subgraph_index == UINT32_MAX) continue;
      const AnalysisSubgraph *subgraph = array_get(subgraphs, subgraph_index);

      // Follow every possible shift/goto transition from this parse state,
      // skipping states that are not part of the subgraph for the current symbol.
      ts_query__advance_analysis_state(
        self,
        subgraph,
        transition_table,
        analysis,
        state,
        j,
        recursion_depth_limit
      );
    }

    if (ts_query__analysis_complete(analysis, child_step_count)) return;
    AnalysisStateSet _states = analysis->states;
    analysis->states = analysis->next_states;
    analysis->next_states = _states;
  }
}

#ifdef DEBUG_DUMP_STEPS
static void ts_query__dump_transitions(const TSQuery *self, const char *label, uint32_t list) {
  static const char *const GAP_NAMES[] = {
    [QueryGapAnyNodes] = "",
    [QueryGapAnonymousNodes] = ".",
    [QueryGapNoNodes] = "..",
  };
  QueryTransition transition;
  QueryTransitionIterator iterator;
  ts_query_transition_iterator_init(&iterator, &self->transitions, list);
  printf(" %s=[", label);
  while (ts_query_transition_iterator_next(&iterator, &transition)) {
    if (transition.kind == QueryTransitionLastChild) {
      printf(" last_child(%u)", transition.index);
    } else if (transition.kind == QueryTransitionNoChildren) {
      printf(" no_children");
    } else {
      printf(" %s%u", GAP_NAMES[transition.gap], transition.index);
    }
  }
  printf(" ]");
}

static void ts_query__dump_steps(const TSQuery *self, const char *label) {
  printf("=== STEPS (%s) ===\n", label);
  for (uint32_t i = 0; i < self->steps.size; i++) {
    const QueryStep *s = array_get(&self->steps, i);
    if (s->depth == PATTERN_DONE_MARKER) {
      printf("%3u: DONE\n", i);
      continue;
    }
    printf("%3u: depth=%u sym=%s", i, s->depth,
      s->symbol == WILDCARD_SYMBOL ? "_" : ts_language_symbol_name(self->language, s->symbol));
    if (s->supertype_symbol) {
      printf(" super=%s", ts_language_symbol_name(self->language, s->supertype_symbol));
    }
    if (s->field) {
      printf(" field=%s", ts_language_field_name_for_id(self->language, s->field));
    }
    if (s->is_last_child) printf(" LAST");
    if (s->is_named) printf(" NAMED");
    if (s->is_missing) printf(" MISSING");
    if (s->is_labeled_copy) printf(" COPY");
    if (s->tries_later_siblings) printf(" LATER");
    if (s->parent_pattern_guaranteed) printf(" PPG");
    if (s->root_pattern_guaranteed) printf(" RPG");
    for (uint32_t c = 0; c < MAX_STEP_CAPTURE_COUNT && s->capture_ids[c] != NONE; c++) {
      uint32_t cap_len;
      const char *cap_name = symbol_table_name_for_id(&self->captures, s->capture_ids[c], &cap_len);
      printf(" @%.*s", (int)cap_len, cap_name);
    }
    ts_query__dump_transitions(self, "next", s->next_steps);
    if (s->next_siblings != s->next_steps) ts_query__dump_transitions(self, "siblings", s->next_siblings);
    printf("\n");
  }
}
#endif

// Reductions have no transition for a specific lookahead. A group of
// terminals with the same reduction contributes a single end state.
static inline bool analysis_next_lookahead(
  LookaheadIterator *lookahead, const TSParseAction **previous
) {
  while (ts_lookahead_iterator__next(lookahead)) {
    if (lookahead->action_count != 1 || lookahead->actions->type != TSParseActionTypeReduce) return true;
    if (lookahead->is_small_state) lookahead->data = lookahead->group_end - 1;
    if (*previous == lookahead->actions) continue;
    *previous = lookahead->actions;
    return true;
  }
  return false;
}

// Find the end of the steps for a step's children. They come right after the step itself. If the
// step is a labeled copy, then only the original step is followed by them.
static uint32_t ts_query__child_steps_end(const TSQuery *self, uint32_t parent_step_index) {
  uint16_t parent_depth = array_get(&self->steps, parent_step_index)->depth;
  uint32_t end = parent_step_index + 1;
  for (; end < self->steps.size; end++) {
    uint16_t depth = array_get(&self->steps, end)->depth;
    if (depth == PATTERN_DONE_MARKER || depth <= parent_depth) break;
  }
  return end;
}

// Look at the child steps of a supertype to see if any aren't valid subtypes for it.
static bool ts_query__has_valid_subtypes(const TSQuery *self, uint32_t parent_step_index, uint32_t *error_offset) {
  const QueryStep *parent_step = array_get(&self->steps, parent_step_index);
  if (!parent_step->supertype_symbol) return true;
  if (self->language->abi_version < LANGUAGE_VERSION_WITH_RESERVED_WORDS) return true;

  uint32_t subtype_length;
  const TSSymbol *subtypes = ts_language_subtypes(
    self->language,
    parent_step->supertype_symbol,
    &subtype_length
  );
  uint32_t end = ts_query__child_steps_end(self, parent_step_index);
  for (uint32_t i = parent_step_index + 1; i < end; i++) {
    const QueryStep *step = array_get(&self->steps, i);
    if (step->depth != parent_step->depth + 1 || step->symbol == WILDCARD_SYMBOL) continue;

    uint32_t subtype_index = 0;
    while (subtype_index < subtype_length && subtypes[subtype_index] != step->symbol) subtype_index++;
    if (subtype_index < subtype_length) continue;

    for (uint32_t j = 0; j < self->step_offsets.size; j++) {
      const StepOffset *step_offset = array_get(&self->step_offsets, j);
      if (step_offset->step_index < i) continue;
      *error_offset = step_offset->byte_offset;
      return false;
    }
  }
  return true;
}

// Assume that the children of a step are guaranteed to match, except those with a condition
// that the analysis of the grammar does not cover. Return the number of steps for the children.
// Get the number of steps for the children of a node. Return zero if there are steps for their
// children too. If the analysis gives up on such a pattern, then all of its steps are fallible.
static uint32_t ts_query__child_step_count(const TSQuery *self, uint32_t parent_step_index) {
  uint16_t child_depth = array_get(&self->steps, parent_step_index)->depth + 1;
  uint32_t end = ts_query__child_steps_end(self, parent_step_index);
  for (uint32_t i = parent_step_index + 1; i < end; i++) {
    if (array_get(&self->steps, i)->depth != child_depth) return 0;
  }
  return end - parent_step_index - 1;
}

static void ts_query__mark_children_as_guaranteed(TSQuery *self, uint32_t parent_step_index) {
  uint16_t child_depth = array_get(&self->steps, parent_step_index)->depth + 1;
  uint32_t end = ts_query__child_steps_end(self, parent_step_index);
  for (uint32_t i = parent_step_index + 1; i < end; i++) {
    QueryStep *step = array_get(&self->steps, i);
    if (step->depth != child_depth) continue;
    if (step->is_missing || step->is_last_child || step->negated_field_list_id) continue;
    if (step->symbol == ts_builtin_sym_error) continue;
    step->parent_pattern_guaranteed = true;
    step->root_pattern_guaranteed = true;
  }
}

static void ts_query__mark_descendants_as_fallible(TSQuery *self, uint32_t parent_step_index) {
  uint32_t end = ts_query__child_steps_end(self, parent_step_index);
  for (uint32_t i = parent_step_index + 1; i < end; i++) {
    QueryStep *step = array_get(&self->steps, i);
    step->parent_pattern_guaranteed = false;
    step->root_pattern_guaranteed = false;
  }
}

// Add an analysis state for each of the parent's child steps that can match first, at every
// parse state in the table where the parent symbol can occur.
static void ts_query__add_analysis_states(
  const TSQuery *self,
  QueryAnalysis *analysis,
  const AnalysisSubgraph *subgraph,
  const QueryStep *parent_step
) {
  for (uint32_t i = 0; i < subgraph->start_states.size; i++) {
    AnalysisState state = {
      .stack = {
        [0] = {
          .parse_state = *array_get(&subgraph->start_states, i),
          .parent_symbol = subgraph->symbol,
          .child_index = 0,
          .field_id = 0,
          .done = false,
        },
      },
      .depth = 1,
      .root_symbol = subgraph->symbol,
    };
    QueryTransition transition;
    QueryTransitionIterator iterator;
    ts_query_transition_iterator_init(&iterator, &self->transitions, parent_step->next_steps);
    while (ts_query_transition_iterator_next(&iterator, &transition)) {
      if (transition.kind != QueryTransitionStep) continue;
      if (array_get(&self->steps, transition.index)->depth != parent_step->depth + 1) continue;
      state.step_index = transition.index;
      analysis_state_set__insert_sorted(&analysis->states, &analysis->state_pool, &state);
    }
  }
}

// Determine if a step's node can match without any of its child patterns.
static bool ts_query__can_skip_children(const TSQuery *self, const QueryStep *parent_step) {
  QueryTransition transition;
  QueryTransitionIterator iterator;
  ts_query_transition_iterator_init(&iterator, &self->transitions, parent_step->next_steps);
  while (ts_query_transition_iterator_next(&iterator, &transition)) {
    if (transition.kind != QueryTransitionStep) return true;
    if (array_get(&self->steps, transition.index)->depth != parent_step->depth + 1) return true;
  }
  return false;
}

// Find where to report a pattern that cannot match. That is the last step that was reached,
// or the parent step if none of its child steps were.
static uint32_t ts_query__impossible_step_offset(
  const TSQuery *self,
  const QueryAnalysis *analysis,
  uint32_t parent_step_index
) {
  uint32_t impossible_step_index = parent_step_index;
  for (uint32_t i = 0; i < analysis->final_step_indices.size; i++) {
    uint32_t step_index = *array_get(&analysis->final_step_indices, i);
    if (!array_get(&self->steps, step_index)->is_labeled_copy) impossible_step_index = step_index;
  }
  uint32_t index, exists;
  array_search_sorted_by(&self->step_offsets, .step_index, impossible_step_index, &index, &exists);
  if (index >= self->step_offsets.size) index = self->step_offsets.size - 1;
  return array_get(&self->step_offsets, index)->byte_offset;
}

// Determine if a list has a step that is guaranteed to match along with the rest of the pattern.
static bool ts_query__list_is_guaranteed(const TSQuery *self, uint32_t list) {
  QueryTransition transition;
  QueryTransitionIterator iterator;
  ts_query_transition_iterator_init(&iterator, &self->transitions, list);
  while (ts_query_transition_iterator_next(&iterator, &transition)) {
    if (ts_query_transition__is_condition(transition)) {
      ts_query_transition_iterator_skip_list(&iterator);
      continue;
    }
    if (transition.gap != QueryGapAnyNodes) continue;
    if (array_get(&self->steps, transition.index)->root_pattern_guaranteed) return true;
  }
  return false;
}

// Determine if the children of a node, whose steps have the given depth, are guaranteed to match
// from here on. If the list leads out of the node, then its children have matched already.
static bool ts_query__children_are_guaranteed(const TSQuery *self, uint32_t list, uint16_t depth) {
  QueryTransition transition;
  QueryTransitionIterator iterator;
  ts_query_transition_iterator_init(&iterator, &self->transitions, list);
  while (ts_query_transition_iterator_next(&iterator, &transition)) {
    if (ts_query_transition__is_condition(transition)) {
      ts_query_transition_iterator_skip_list(&iterator);
      continue;
    }
    const QueryStep *step = array_get(&self->steps, transition.index);
    if (step->depth != depth) return true;
    if (transition.gap == QueryGapAnyNodes && step->parent_pattern_guaranteed) return true;
  }
  return false;
}

static inline bool ts_query__step_children_are_guaranteed(const TSQuery *self, const QueryStep *step) {
  if (step->next_steps == step->next_siblings) return true;
  return ts_query__children_are_guaranteed(self, step->next_steps, step->depth + 1);
}

// Mark a step as fallible if what comes after it is. Return whether this changed the step.
static bool ts_query__update_guarantees(const TSQuery *self, QueryStep *step) {
  if (step->depth == PATTERN_DONE_MARKER) return false;
  bool did_change = false;
  if (step->root_pattern_guaranteed && !ts_query__list_is_guaranteed(self, step->next_steps)) {
    step->root_pattern_guaranteed = false;
    did_change = true;
  }
  if (step->parent_pattern_guaranteed && !(
    ts_query__step_children_are_guaranteed(self, step) &&
    ts_query__children_are_guaranteed(self, step->next_siblings, step->depth)
  )) {
    step->parent_pattern_guaranteed = false;
    did_change = true;
  }
  return did_change;
}

// Propagate fallibility. If a pattern is fallible at a given step, then it is fallible at all
// of its preceding steps, unless there is another way to go on. If the children of a step are
// fallible, then a state has to try later siblings, in case their children match.
static void ts_query__propagate_fallibility(TSQuery *self) {
  bool did_change = true;
  while (did_change) {
    did_change = false;
    for (uint32_t i = self->steps.size; i > 0; i--) {
      if (ts_query__update_guarantees(self, array_get(&self->steps, i - 1))) did_change = true;
    }
  }
  for (uint32_t i = 0; i < self->steps.size; i++) {
    QueryStep *step = array_get(&self->steps, i);
    if (step->depth == PATTERN_DONE_MARKER) continue;
    if (!ts_query__step_children_are_guaranteed(self, step)) step->tries_later_siblings = true;
  }
}

static bool ts_query_step__has_capture(const QueryStep *self, uint16_t capture_id) {
  for (uint32_t i = 0; i < MAX_STEP_CAPTURE_COUNT; i++) {
    if (self->capture_ids[i] == capture_id) return true;
  }
  return false;
}

// Determine if another step can match the same node as the given one, with all of its captures.
static bool ts_query_step__includes(const QueryStep *self, const QueryStep *step) {
  bool has_wildcard = self->symbol == WILDCARD_SYMBOL || step->symbol == WILDCARD_SYMBOL;
  if (self->depth != step->depth || (self->symbol != step->symbol && !has_wildcard)) return false;
  for (uint32_t i = 0; i < MAX_STEP_CAPTURE_COUNT && step->capture_ids[i] != NONE; i++) {
    if (!ts_query_step__has_capture(self, step->capture_ids[i])) return false;
  }
  return true;
}

typedef Array(uint32_t) StepIndexArray;

// The steps of a list, and all steps that they lead to.
typedef struct {
  StepIndexArray starts;
  StepIndexArray later_steps;
  // The number of lists so far, and for each step, the last one that led to it.
  uint32_t list_count;
  Array(uint32_t) last_lists;
} ReachableSteps;

static void ts_query__add_later_steps(const TSQuery *self, ReachableSteps *reachable, uint32_t step_index) {
  const QueryStep *step = array_get(&self->steps, step_index);
  if (step->depth == PATTERN_DONE_MARKER) return;
  QueryTransition transition;
  QueryTransitionIterator iterator;
  ts_query_transition_iterator_init(&iterator, &self->transitions, step->next_steps);
  while (ts_query_transition_iterator_next(&iterator, &transition)) {
    if (ts_query_transition__is_condition(transition)) continue;
    uint32_t *last_list = array_get(&reachable->last_lists, transition.index);
    if (*last_list == reachable->list_count) continue;
    *last_list = reachable->list_count;
    array_push(&reachable->later_steps, transition.index);
  }
}

static bool ts_query__steps_include(const TSQuery *self, const StepIndexArray *steps, uint32_t step_index) {
  const QueryStep *step = array_get(&self->steps, step_index);
  for (uint32_t i = 0; i < steps->size; i++) {
    uint32_t other_index = *array_get(steps, i);
    if (other_index == step_index) continue;
    if (ts_query_step__includes(array_get(&self->steps, other_index), step)) return true;
  }
  return false;
}

static void ts_query__find_replaceable_steps_in_list(TSQuery *self, ReachableSteps *reachable, uint32_t list) {
  array_clear(&reachable->starts);
  array_clear(&reachable->later_steps);
  reachable->list_count++;

  QueryTransition transition;
  QueryTransitionIterator iterator;
  ts_query_transition_iterator_init(&iterator, &self->transitions, list);
  while (ts_query_transition_iterator_next(&iterator, &transition)) {
    if (!ts_query_transition__is_condition(transition)) array_push(&reachable->starts, transition.index);
  }
  if (reachable->starts.size < 2) return;

  for (uint32_t i = 0; i < reachable->starts.size; i++) {
    ts_query__add_later_steps(self, reachable, *array_get(&reachable->starts, i));
  }
  for (uint32_t i = 0; i < reachable->later_steps.size; i++) {
    ts_query__add_later_steps(self, reachable, *array_get(&reachable->later_steps, i));
  }

  for (uint32_t i = 0; i < reachable->starts.size; i++) {
    uint32_t step_index = *array_get(&reachable->starts, i);
    QueryStep *step = array_get(&self->steps, step_index);
    if (!step->root_pattern_guaranteed || step->is_replaceable) continue;
    step->is_replaceable =
      *array_get(&reachable->last_lists, step_index) == reachable->list_count ||
      ts_query__steps_include(self, &reachable->starts, step_index) ||
      ts_query__steps_include(self, &reachable->later_steps, step_index);
  }
}

// Find the steps where a state can be replaced by another one with at least the same captures.
// The two states went on from the same node, so they wait for steps of the same list. One
// replaces the other if it gets to the same step, or if it matches the same node.
static void ts_query__find_replaceable_steps(TSQuery *self) {
  ReachableSteps reachable = {.starts = array_new(), .later_steps = array_new(), .last_lists = array_new()};
  array_grow_by(&reachable.last_lists, self->steps.size);
  Array(bool) visited_lists = array_new();
  array_grow_by(&visited_lists, self->transitions.size);

  for (uint32_t i = 0; i < self->steps.size; i++) {
    const QueryStep *step = array_get(&self->steps, i);
    if (step->depth == PATTERN_DONE_MARKER) continue;
    bool *is_visited = array_get(&visited_lists, step->next_steps);
    if (*is_visited) continue;
    *is_visited = true;
    ts_query__find_replaceable_steps_in_list(self, &reachable, step->next_steps);
  }

  array_delete(&visited_lists);
  array_delete(&reachable.last_lists);
  array_delete(&reachable.later_steps);
  array_delete(&reachable.starts);
}

static bool ts_query__analyze_patterns(TSQuery *self, uint32_t *error_offset) {
  Array(uint16_t) non_rooted_pattern_start_steps = array_new();
  for (uint32_t i = 0; i < self->pattern_map.size; i++) {
    PatternEntry *pattern = array_get(&self->pattern_map, i);
    if (!pattern->is_rooted) {
      QueryStep *step = array_get(&self->steps, pattern->step_index);
      if (step->symbol != WILDCARD_SYMBOL) {
        array_push(&non_rooted_pattern_start_steps, i);
      }
    }
  }

  // Walk forward through all of the steps in the query, and record the
  // indices of all of the steps that have child steps.
  Array(uint32_t) parent_step_indices = array_new();
  bool all_patterns_are_valid = true;
  for (uint32_t i = 0; i < self->steps.size; i++) {
    QueryStep *step = array_get(&self->steps, i);
    if (step->depth == PATTERN_DONE_MARKER) {
      step->parent_pattern_guaranteed = true;
      step->root_pattern_guaranteed = true;
      continue;
    }
    if (ts_query__child_steps_end(self, i) == i + 1) continue;
    if (step->symbol != WILDCARD_SYMBOL) {
      array_push(&parent_step_indices, i);
      if (step->symbol != ts_builtin_sym_error) ts_query__mark_children_as_guaranteed(self, i);
    } else if (!ts_query__has_valid_subtypes(self, i, error_offset)) {
      all_patterns_are_valid = false;
      goto supertype_cleanup;
    }
  }

  // A query with no parent or rootless steps has no grammar paths to
  // analyze. Its root steps already start indefinite.
  if (!parent_step_indices.size && !non_rooted_pattern_start_steps.size) goto supertype_cleanup;

  // For every parent symbol in the query, initialize an 'analysis subgraph'.
  // This subgraph lists all of the states in the parse table that are directly
  // involved in building subtrees for this symbol.
  //
  // In addition to the parent symbols in the query, construct subgraphs for all
  // of the hidden symbols in the grammar, because these might occur within
  // one of the parent nodes, such that their children appear to belong to the
  // parent.
  AnalysisSubgraphArray subgraphs = array_new();
  for (uint32_t i = 0; i < parent_step_indices.size; i++) {
    uint32_t parent_step_index = *array_get(&parent_step_indices, i);
    TSSymbol parent_symbol = array_get(&self->steps, parent_step_index)->symbol;
    AnalysisSubgraph subgraph = { .symbol = parent_symbol };
    array_insert_sorted_by(&subgraphs, .symbol, subgraph);
  }
  for (TSSymbol sym = (uint16_t)self->language->token_count; sym < (uint16_t)self->language->symbol_count; sym++) {
    if (!ts_language_symbol_metadata(self->language, sym).visible) {
      AnalysisSubgraph subgraph = { .symbol = sym };
      array_insert_sorted_by(&subgraphs, .symbol, subgraph);
    }
  }

  uint32_t total_symbol_count = ts_language_symbol_count(self->language);
  uint32_t *subgraph_indices = ts_malloc(
    (total_symbol_count ? total_symbol_count : 1) * sizeof(uint32_t)
  );
  analysis_subgraph__index_by_symbol(&subgraphs, subgraph_indices, total_symbol_count);

  // Scan the parse table to find the data needed to populate these subgraphs.
  // Collect four things during this scan:
  //   1) All of the parse states where one of these symbols can start.
  //   2) All of the parse states where one of these symbols can end, along
  //      with information about the node that would be created.
  //   3) A list of predecessor states for each state.
  //   4) A compact CSR list of shift/goto transitions per state for analysis.
  StatePredecessorMap predecessor_map = state_predecessor_map_new(self->language);
  uint32_t state_count = (uint16_t)self->language->state_count;
  AnalysisTransitionTable transition_table = {
    .transitions = array_new(),
    .offsets = ts_calloc(state_count + 1, sizeof(uint32_t)),
    .state_count = state_count,
  };
  for (TSStateId state = 1; state < state_count; state++) {
    transition_table.offsets[state] = transition_table.transitions.size;
    LookaheadIterator lookahead_iterator = ts_language_lookaheads(self->language, state);
    const TSParseAction *previous_reduce = NULL;
    while (analysis_next_lookahead(&lookahead_iterator, &previous_reduce)) {
      analysis_transition_table__record_lookahead(&transition_table, state, &lookahead_iterator);
      if (lookahead_iterator.action_count) {
        for (uint32_t i = 0; i < lookahead_iterator.action_count; i++) {
          const TSParseAction *action = &lookahead_iterator.actions[i];
          if (action->type == TSParseActionTypeReduce) {
            const TSSymbol *aliases, *aliases_end;
            ts_language_aliases_for_symbol(
              self->language,
              action->reduce.symbol,
              &aliases,
              &aliases_end
            );
            for (const TSSymbol *symbol = aliases; symbol < aliases_end; symbol++) {
              uint32_t subgraph_index = *symbol < total_symbol_count
                ? subgraph_indices[*symbol]
                : UINT32_MAX;
              if (subgraph_index != UINT32_MAX) {
                AnalysisSubgraph *subgraph = array_get(&subgraphs, subgraph_index);
                if (subgraph->nodes.size == 0 || array_back(&subgraph->nodes)->state != state) {
                  array_push(&subgraph->nodes, ((AnalysisSubgraphNode) {
                    .state = state,
                    .production_id = action->reduce.production_id,
                    .child_index = action->reduce.child_count,
                    .done = true,
                  }));
                }
              }
            }
          } else if (action->type == TSParseActionTypeShift && !action->shift.extra) {
            TSStateId next_state = action->shift.state;
            state_predecessor_map_add(&predecessor_map, next_state, state);
          }
        }
      } else if (lookahead_iterator.next_state != 0) {
        if (lookahead_iterator.next_state != state) {
          state_predecessor_map_add(&predecessor_map, lookahead_iterator.next_state, state);
        }
        if (ts_language_state_is_primary(self->language, state)) {
          const TSSymbol *aliases, *aliases_end;
          ts_language_aliases_for_symbol(
            self->language,
            lookahead_iterator.symbol,
            &aliases,
            &aliases_end
          );
          for (const TSSymbol *symbol = aliases; symbol < aliases_end; symbol++) {
            uint32_t subgraph_index = *symbol < total_symbol_count
              ? subgraph_indices[*symbol]
              : UINT32_MAX;
            if (subgraph_index != UINT32_MAX) {
              AnalysisSubgraph *subgraph = array_get(&subgraphs, subgraph_index);
              if (
                subgraph->start_states.size == 0 ||
                *array_back(&subgraph->start_states) != state
              )
              array_push(&subgraph->start_states, state);
            }
          }
        }
      }
    }
  }
  transition_table.offsets[state_count] = transition_table.transitions.size;

  // For each subgraph, compute the preceding states by walking backward
  // from the end states using the predecessor map.
  Array(AnalysisSubgraphNode) next_nodes = array_new();
  for (uint32_t i = 0; i < subgraphs.size; i++) {
    AnalysisSubgraph *subgraph = array_get(&subgraphs, i);
    if (subgraph->nodes.size == 0) {
      array_delete(&subgraph->start_states);
      array_erase(&subgraphs, i);
      i--;
      continue;
    }
    array_assign(&next_nodes, &subgraph->nodes);
    while (next_nodes.size > 0) {
      AnalysisSubgraphNode node = array_pop(&next_nodes);
      if (node.child_index > 1) {
        uint32_t predecessor_count;
        const TSStateId *predecessors = state_predecessor_map_get(
          &predecessor_map,
          node.state,
          &predecessor_count
        );
        for (uint32_t j = 0; j < predecessor_count; j++) {
          AnalysisSubgraphNode predecessor_node = {
            .state = predecessors[j],
            .child_index = node.child_index - 1,
            .production_id = node.production_id,
            .done = false,
          };
          uint32_t index, exists;
          array_search_sorted_with(
            &subgraph->nodes, analysis_subgraph_node__compare, &predecessor_node,
            &index, &exists
          );
          if (!exists) {
            array_insert(&subgraph->nodes, index, predecessor_node);
            array_push(&next_nodes, predecessor_node);
          }
        }
      }
    }
    analysis_subgraph__build_lookup(subgraph, state_count);
  }

  analysis_subgraph__index_by_symbol(&subgraphs, subgraph_indices, total_symbol_count);

  #ifdef DEBUG_ANALYZE_QUERY
    printf("\nSubgraphs:\n");
    for (uint32_t i = 0; i < subgraphs.size; i++) {
      AnalysisSubgraph *subgraph = array_get(&subgraphs, i);
      printf("  %u, %s:\n", subgraph->symbol, ts_language_symbol_name(self->language, subgraph->symbol));
      for (uint32_t j = 0; j < subgraph->start_states.size; j++) {
        printf(
          "    {state: %u}\n",
          *array_get(&subgraph->start_states, j)
        );
      }
      for (uint32_t j = 0; j < subgraph->nodes.size; j++) {
        AnalysisSubgraphNode *node = array_get(&subgraph->nodes, j);
        printf(
          "    {state: %u, child_index: %u, production_id: %u, done: %d}\n",
          node->state, node->child_index, node->production_id, node->done
        );
      }
      printf("\n");
    }
  #endif

  // For each non-terminal pattern, determine if the pattern can successfully match,
  // and identify all of the possible children within the pattern where matching could fail.
  QueryAnalysis analysis = query_analysis__new();
  for (uint32_t i = 0; i < parent_step_indices.size; i++) {
    uint16_t parent_step_index = *array_get(&parent_step_indices, i);
    TSSymbol parent_symbol = array_get(&self->steps, parent_step_index)->symbol;
    if (parent_symbol == ts_builtin_sym_error) continue;

    // Find the subgraph that corresponds to this pattern's root symbol. If the pattern's
    // root symbol is a terminal, then return an error.
    uint32_t subgraph_index = parent_symbol < total_symbol_count
      ? subgraph_indices[parent_symbol]
      : UINT32_MAX;
    if (subgraph_index == UINT32_MAX) {
      uint32_t first_child_step_index = parent_step_index + 1;
      uint32_t j, child_exists;
      array_search_sorted_by(&self->step_offsets, .step_index, first_child_step_index, &j, &child_exists);
      ts_assert(child_exists);
      *error_offset = array_get(&self->step_offsets, j)->byte_offset;
      all_patterns_are_valid = false;
      break;
    }

    // Initialize an analysis state at every parse state in the table where
    // this parent symbol can occur.
    AnalysisSubgraph *subgraph = array_get(&subgraphs, subgraph_index);
    uint32_t child_step_count = ts_query__child_step_count(self, parent_step_index);
    analysis_state_set__clear(&analysis.states, &analysis.state_pool);
    analysis_state_set__clear(&analysis.deeper_states, &analysis.state_pool);
    ts_query__add_analysis_states(self, &analysis, subgraph, array_get(&self->steps, parent_step_index));

    #ifdef DEBUG_ANALYZE_QUERY
      printf(
        "\nWalk states for %s:\n",
        ts_language_symbol_name(self->language, (*array_get(&analysis.states, 0))->stack[0].parent_symbol)
      );
    #endif

    analysis.did_abort = false;
    ts_query__perform_analysis(
      self,
      &subgraphs,
      subgraph_indices,
      total_symbol_count,
      &transition_table,
      &analysis,
      child_step_count
    );

    // If this pattern could not be fully analyzed, then every step should
    // be considered fallible.
    if (analysis.did_abort) {
      ts_query__mark_descendants_as_fallible(self, parent_step_index);
      continue;
    }

    // If this pattern cannot match, store the pattern index so that it can be
    // returned to the caller. If all of the children can be skipped, then the pattern
    // can always match, and it is only a mistake if none of them ever occur.
    bool can_match = analysis.finished_parent_symbols.size > 0 || (
      analysis.did_match_step &&
      ts_query__can_skip_children(self, array_get(&self->steps, parent_step_index))
    );
    if (!can_match) {
      *error_offset = ts_query__impossible_step_offset(self, &analysis, parent_step_index);
      all_patterns_are_valid = false;
      break;
    }

    // Mark as fallible any step where a match terminated.
    // Later, this property will be propagated to all of the step's predecessors.
    for (uint32_t j = 0; j < analysis.final_step_indices.size; j++) {
      QueryStep *step = array_get(&self->steps, *array_get(&analysis.final_step_indices, j));
      step->parent_pattern_guaranteed = false;
      step->root_pattern_guaranteed = false;
    }
  }

  // Mark as indefinite any step with captures that are used in predicates.
  Array(uint16_t) predicate_capture_ids = array_new();
  for (uint32_t i = 0; i < self->patterns.size; i++) {
    QueryPattern *pattern = array_get(&self->patterns, i);

    // Gather all of the captures that are used in predicates for this pattern.
    array_clear(&predicate_capture_ids);
    for (
      uint32_t start = pattern->predicate_steps.offset,
      end = start + pattern->predicate_steps.length,
      j = start; j < end; j++
    ) {
      TSQueryPredicateStep *step = array_get(&self->predicate_steps, j);
      if (step->type == TSQueryPredicateStepTypeCapture) {
        uint16_t value_id = step->value_id;
        array_insert_sorted_by(&predicate_capture_ids, , value_id);
      }
    }

    // Find all of the steps that have these captures.
    for (
      uint32_t start = pattern->steps.offset,
      end = start + pattern->steps.length,
      j = start; j < end; j++
    ) {
      QueryStep *step = array_get(&self->steps, j);
      for (uint32_t k = 0; k < MAX_STEP_CAPTURE_COUNT; k++) {
        uint16_t capture_id = step->capture_ids[k];
        if (capture_id == NONE) break;
        uint32_t index, exists;
        array_search_sorted_by(&predicate_capture_ids, , capture_id, &index, &exists);
        if (exists) {
          step->root_pattern_guaranteed = false;
          break;
        }
      }
    }
  }

  ts_query__find_replaceable_steps(self);

  // Determine which repetition symbols in this language have the possibility
  // of matching non-rooted patterns in this query. These repetition symbols
  // prevent certain optimizations with range restrictions.
  analysis.did_abort = false;
  for (uint32_t i = 0; i < non_rooted_pattern_start_steps.size; i++) {
    uint16_t pattern_entry_index = *array_get(&non_rooted_pattern_start_steps, i);
    PatternEntry *pattern_entry = array_get(&self->pattern_map, pattern_entry_index);

    analysis_state_set__clear(&analysis.states, &analysis.state_pool);
    analysis_state_set__clear(&analysis.deeper_states, &analysis.state_pool);
    for (uint32_t j = 0; j < subgraphs.size; j++) {
      AnalysisSubgraph *subgraph = array_get(&subgraphs, j);
      TSSymbolMetadata metadata = ts_language_symbol_metadata(self->language, subgraph->symbol);
      if (metadata.visible || metadata.named) continue;

      for (uint32_t k = 0; k < subgraph->start_states.size; k++) {
        TSStateId parse_state = *array_get(&subgraph->start_states, k);
        analysis_state_set__push(&analysis.states, &analysis.state_pool, &((AnalysisState) {
          .step_index = pattern_entry->step_index,
          .stack = {
            [0] = {
              .parse_state = parse_state,
              .parent_symbol = subgraph->symbol,
              .child_index = 0,
              .field_id = 0,
              .done = false,
            },
          },
          .root_symbol = subgraph->symbol,
          .depth = 1,
        }));
      }
    }

    #ifdef DEBUG_ANALYZE_QUERY
      printf("\nWalk states for rootless pattern step %u:\n", pattern_entry->step_index);
    #endif

    ts_query__perform_analysis(
      self,
      &subgraphs,
      subgraph_indices,
      total_symbol_count,
      &transition_table,
      &analysis,
      0
    );

    if (analysis.finished_parent_symbols.size > 0) {
      array_get(&self->patterns, pattern_entry->pattern_index)->is_non_local = true;
    }

    for (uint32_t k = 0; k < analysis.finished_parent_symbols.size; k++) {
      TSSymbol symbol = *array_get(&analysis.finished_parent_symbols, k);
      array_insert_sorted_by(&self->repeat_symbols_with_rootless_patterns, , symbol);
    }
  }

  #ifdef DEBUG_ANALYZE_QUERY
    if (self->repeat_symbols_with_rootless_patterns.size > 0) {
      printf("\nRepetition symbols with rootless patterns:\n");
      printf("aborted analysis: %d\n", analysis.did_abort);
      for (uint32_t i = 0; i < self->repeat_symbols_with_rootless_patterns.size; i++) {
        TSSymbol symbol = *array_get(&self->repeat_symbols_with_rootless_patterns, i);
        printf("  %u, %s\n", symbol, ts_language_symbol_name(self->language, symbol));
      }
      printf("\n");
    }
  #endif

  // Cleanup
  for (uint32_t i = 0; i < subgraphs.size; i++) {
    AnalysisSubgraph *subgraph = array_get(&subgraphs, i);
    array_delete(&subgraph->start_states);
    array_delete(&subgraph->nodes);
    ts_free(subgraph->state_bits);
    ts_free(subgraph->node_lookup);
  }
  array_delete(&subgraphs);
  ts_free(subgraph_indices);
  array_delete(&transition_table.transitions);
  ts_free(transition_table.offsets);
  query_analysis__delete(&analysis);
  array_delete(&next_nodes);
  array_delete(&predicate_capture_ids);
  state_predecessor_map_delete(&predecessor_map);

supertype_cleanup:
  array_delete(&non_rooted_pattern_start_steps);
  array_delete(&parent_step_indices);

  return all_patterns_are_valid;
}

static void ts_query__add_negated_fields(
  TSQuery *self,
  uint16_t step_index,
  TSFieldId *field_ids,
  uint16_t field_count
) {
  QueryStep *step = array_get(&self->steps, step_index);

  // The negated field array stores a list of field lists, separated by zeros.
  // Try to find the start index of an existing list that matches this new list.
  bool failed_match = false;
  uint32_t match_count = 0;
  uint32_t start_i = 0;
  for (uint32_t i = 0; i < self->negated_fields.size; i++) {
    TSFieldId existing_field_id = *array_get(&self->negated_fields, i);

    // At each zero value, terminate the match attempt. If we've exactly
    // matched the new field list, then reuse this index. Otherwise,
    // start over the matching process.
    if (existing_field_id == 0) {
      if (match_count == field_count) {
        step->negated_field_list_id = start_i;
        return;
      } else {
        start_i = i + 1;
        match_count = 0;
        failed_match = false;
      }
    }

    // If the existing list matches our new list so far, then advance
    // to the next element of the new list.
    else if (
      match_count < field_count &&
      existing_field_id == field_ids[match_count] &&
      !failed_match
    ) {
      match_count++;
    }

    // Otherwise, this existing list has failed to match.
    else {
      match_count = 0;
      failed_match = true;
    }
  }

  step->negated_field_list_id = self->negated_fields.size;
  array_extend(&self->negated_fields, field_count, field_ids);
  array_push(&self->negated_fields, 0);
}

static TSQueryError ts_query__parse_string_literal(
  TSQuery *self,
  Stream *stream
) {
  const char *string_start = stream->input;
  if (stream->next != '"') return TSQueryErrorSyntax;
  stream_advance(stream);
  const char *prev_position = stream->input;

  bool is_escaped = false;
  array_clear(&self->string_buffer);
  for (;;) {
    if (is_escaped) {
      is_escaped = false;
      switch (stream->next) {
        case 'n':
          array_push(&self->string_buffer, '\n');
          break;
        case 'r':
          array_push(&self->string_buffer, '\r');
          break;
        case 't':
          array_push(&self->string_buffer, '\t');
          break;
        case '0':
          array_push(&self->string_buffer, '\0');
          break;
        default:
          array_extend(&self->string_buffer, stream->next_size, stream->input);
          break;
      }
      prev_position = stream->input + stream->next_size;
    } else {
      if (stream->next == '\\') {
        array_extend(&self->string_buffer, (uint32_t)(stream->input - prev_position), prev_position);
        prev_position = stream->input + 1;
        is_escaped = true;
      } else if (stream->next == '"') {
        array_extend(&self->string_buffer, (uint32_t)(stream->input - prev_position), prev_position);
        stream_advance(stream);
        return TSQueryErrorNone;
      } else if (stream->next == '\n') {
        stream_reset(stream, string_start);
        return TSQueryErrorSyntax;
      }
    }
    if (!stream_advance(stream)) {
      stream_reset(stream, string_start);
      return TSQueryErrorSyntax;
    }
  }
}

// Parse a single predicate associated with a pattern, adding it to the
// query's internal `predicate_steps` array. Predicates are arbitrary
// S-expressions associated with a pattern which are meant to be handled at
// a higher level of abstraction, such as the Rust/JavaScript bindings. They
// can contain '@'-prefixed capture names, double-quoted strings, and bare
// symbols, which also represent strings.
static TSQueryError ts_query__parse_predicate(
  TSQuery *self,
  Stream *stream
) {
  if (!stream_is_ident_start(stream)) return TSQueryErrorSyntax;
  const char *predicate_name = stream->input;
  stream_scan_identifier(stream);
  if (stream->next != '?' && stream->next != '!') {
    return TSQueryErrorSyntax;
  }
  stream_advance(stream);
  uint32_t length = (uint32_t)(stream->input - predicate_name);
  uint16_t id = symbol_table_insert_name(
    &self->predicate_values,
    predicate_name,
    length
  );
  array_push(&self->predicate_steps, ((TSQueryPredicateStep) {
    .type = TSQueryPredicateStepTypeString,
    .value_id = id,
  }));
  stream_skip_whitespace(stream);

  for (;;) {
    if (stream->next == ')') {
      stream_advance(stream);
      stream_skip_whitespace(stream);
      array_push(&self->predicate_steps, ((TSQueryPredicateStep) {
        .type = TSQueryPredicateStepTypeDone,
        .value_id = 0,
      }));
      break;
    }

    // Parse an '@'-prefixed capture name
    else if (stream->next == '@') {
      stream_advance(stream);

      // Parse the capture name
      if (!stream_is_ident_start(stream)) return TSQueryErrorSyntax;
      const char *capture_name = stream->input;
      stream_scan_identifier(stream);
      uint32_t capture_length = (uint32_t)(stream->input - capture_name);

      // Add the capture id to the first step of the pattern
      int32_t capture_id = symbol_table_id_for_name(
        &self->captures,
        capture_name,
        capture_length
      );
      if (capture_id == -1) {
        stream_reset(stream, capture_name);
        return TSQueryErrorCapture;
      }

      array_push(&self->predicate_steps, ((TSQueryPredicateStep) {
        .type = TSQueryPredicateStepTypeCapture,
        .value_id = capture_id,
      }));
    }

    // Parse a string literal
    else if (stream->next == '"') {
      TSQueryError e = ts_query__parse_string_literal(self, stream);
      if (e) return e;
      uint16_t query_id = symbol_table_insert_name(
        &self->predicate_values,
        self->string_buffer.contents,
        self->string_buffer.size
      );
      array_push(&self->predicate_steps, ((TSQueryPredicateStep) {
        .type = TSQueryPredicateStepTypeString,
        .value_id = query_id,
      }));
    }

    // Parse a bare symbol
    else if (stream_is_ident_start(stream)) {
      const char *symbol_start = stream->input;
      stream_scan_identifier(stream);
      uint32_t symbol_length = (uint32_t)(stream->input - symbol_start);
      uint16_t query_id = symbol_table_insert_name(
        &self->predicate_values,
        symbol_start,
        symbol_length
      );
      array_push(&self->predicate_steps, ((TSQueryPredicateStep) {
        .type = TSQueryPredicateStepTypeString,
        .value_id = query_id,
      }));
    }

    else {
      return TSQueryErrorSyntax;
    }

    stream_skip_whitespace(stream);
  }

  return 0;
}

// Read one S-expression pattern from the stream, and add a step for each of its
// nodes. For nested patterns, this function calls itself recursively. The way that
// the steps are related is stored in `result`, which is an expression of the builder,
// or `QUERY_EXPR_NONE` if the pattern matches no nodes.
//
// The caller is responsible for passing in a dedicated CaptureQuantifiers.
// These should not be shared between different calls to ts_query__parse_pattern!
static TSQueryError ts_query__parse_pattern(
  TSQuery *self,
  QueryBuilder *builder,
  Stream *stream,
  uint32_t depth,
  uint32_t nesting_depth,
  CaptureQuantifiers *capture_quantifiers,
  uint32_t *result
) {
  *result = QUERY_EXPR_NONE;
  if (stream->next == 0) return TSQueryErrorSyntax;
  if (stream->next == ')' || stream->next == ']') return PARENT_DONE;
  if (nesting_depth >= MAX_QUERY_PATTERN_DEPTH) return TSQueryErrorStructure;

  const uint32_t starting_step_index = self->steps.size;

  // Store the byte offset of each step in the query.
  if (
    self->step_offsets.size == 0 ||
    array_back(&self->step_offsets)->step_index != starting_step_index
  ) {
    array_push(&self->step_offsets, ((StepOffset) {
      .step_index = starting_step_index,
      .byte_offset = stream_offset(stream),
    }));
  }

  // An open bracket is the start of an alternation.
  if (stream->next == '[') {
    stream_advance(stream);
    stream_skip_whitespace(stream);

    // Parse each branch.
    QueryExprList branches = ts_query_expr_list_new();
    CaptureQuantifiers branch_capture_quantifiers = capture_quantifiers_new();
    for (uint32_t branch_count = 0;; branch_count++) {
      uint32_t branch;
      TSQueryError e = ts_query__parse_pattern(
        self,
        builder,
        stream,
        depth,
        nesting_depth + 1,
        &branch_capture_quantifiers,
        &branch
      );

      if (e == PARENT_DONE) {
        if (stream->next == ']' && branch_count > 0) {
          stream_advance(stream);
          break;
        }
        e = TSQueryErrorSyntax;
      }
      if (e) {
        capture_quantifiers_delete(&branch_capture_quantifiers);
        return e;
      }

      if (branch_count == 0) {
        capture_quantifiers_replace(capture_quantifiers, &branch_capture_quantifiers);
      } else {
        capture_quantifiers_join_all(capture_quantifiers, &branch_capture_quantifiers);
      }

      ts_query_builder_append(builder, &branches, branch);
      capture_quantifiers_clear(&branch_capture_quantifiers);
    }

    *result = ts_query_builder_add_alternation(builder, &branches);
    capture_quantifiers_delete(&branch_capture_quantifiers);
  }

  // An open parenthesis can be the start of three possible constructs:
  // * A grouped sequence
  // * A predicate
  // * A named node
  else if (stream->next == '(') {
    stream_advance(stream);
    stream_skip_whitespace(stream);

    // If this parenthesis is followed by a node, then it represents a grouped sequence.
    if (stream->next == '(' || stream->next == '"' || stream->next == '[') {
      QueryExprList parts = ts_query_expr_list_new();
      CaptureQuantifiers child_capture_quantifiers = capture_quantifiers_new();
      for (;;) {
        if (stream->next == '.') {
          const char *anchor_start = stream->input;
          parts.is_anchored = true;
          stream_advance(stream);
          stream_skip_whitespace(stream);
          // A `.` at a group's end has no sibling to anchor, and a group is not a
          // node, so there is no last child to anchor against.
          if (stream->next == ')') {
            stream_reset(stream, anchor_start);
            capture_quantifiers_delete(&child_capture_quantifiers);
            return TSQueryErrorSyntax;
          }
        }
        uint32_t part;
        TSQueryError e = ts_query__parse_pattern(
          self,
          builder,
          stream,
          depth,
          nesting_depth + 1,
          &child_capture_quantifiers,
          &part
        );
        if (e == PARENT_DONE) {
          if (stream->next == ')') {
            stream_advance(stream);
            break;
          }
          e = TSQueryErrorSyntax;
        }
        if (e) {
          capture_quantifiers_delete(&child_capture_quantifiers);
          return e;
        }

        ts_query_builder_append(builder, &parts, part);
        capture_quantifiers_add_all(capture_quantifiers, &child_capture_quantifiers);
        capture_quantifiers_clear(&child_capture_quantifiers);
      }

      *result = ts_query_builder_add_sequence(builder, &parts);
      capture_quantifiers_delete(&child_capture_quantifiers);
    }

    // A dot/pound character indicates the start of a predicate.
    else if (stream->next == '.' || stream->next == '#') {
      stream_advance(stream);
      return ts_query__parse_predicate(self, stream);
    }

    // Otherwise, this parenthesis is the start of a named node.
    else {
      TSSymbol symbol;
      bool is_missing = false;
      const char *node_name = stream->input;

      // Parse a normal node name
      if (stream_is_ident_start(stream)) {
        stream_scan_identifier(stream);
        uint32_t length = (uint32_t)(stream->input - node_name);

        // Parse the wildcard symbol
        if (length == 1 && node_name[0] == '_') {
          symbol = WILDCARD_SYMBOL;
        } else if (length == 7 && !strncmp(node_name, "MISSING", length)) {
          is_missing = true;
          stream_skip_whitespace(stream);

          if (stream_is_ident_start(stream)) {
            const char *missing_node_name = stream->input;
            stream_scan_identifier(stream);
            uint32_t missing_node_length = (uint32_t)(stream->input - missing_node_name);
            symbol = ts_language_symbol_for_name(
              self->language,
              missing_node_name,
              missing_node_length,
              true
            );
            if (!symbol) {
              stream_reset(stream, missing_node_name);
              return TSQueryErrorNodeType;
            }
          }

          else if (stream->next == '"') {
            const char *string_start = stream->input;
            TSQueryError e = ts_query__parse_string_literal(self, stream);
            if (e) return e;

            symbol = ts_language_symbol_for_name(
              self->language,
              self->string_buffer.contents,
              self->string_buffer.size,
              false
            );
            if (!symbol) {
              stream_reset(stream, string_start + 1);
              return TSQueryErrorNodeType;
            }
          }

          else if (stream->next == ')') {
            symbol = WILDCARD_SYMBOL;
          }

          else {
            stream_reset(stream, stream->input);
            return TSQueryErrorSyntax;
          }
        }

        else {
          symbol = ts_language_symbol_for_name(
            self->language,
            node_name,
            length,
            true
          );
          if (!symbol) {
            stream_reset(stream, node_name);
            return TSQueryErrorNodeType;
          }
        }
      } else {
        return TSQueryErrorSyntax;
      }

      // Add a step for the node.
      array_push(&self->steps, query_step__new(symbol, depth));
      QueryStep *step = array_back(&self->steps);
      if (ts_language_symbol_metadata(self->language, symbol).supertype) {
        step->supertype_symbol = step->symbol;
        step->symbol = WILDCARD_SYMBOL;
      }
      if (is_missing) {
        step->is_missing = true;
      }
      if (symbol == WILDCARD_SYMBOL) {
        step->is_named = true;
      }

      // Parse a supertype symbol
      if (stream->next == '/') {
        if (!step->supertype_symbol) {
          stream_reset(stream, node_name - 1); // reset to the start of the node
          return TSQueryErrorStructure;
        }

        stream_advance(stream);

        const char *subtype_node_name = stream->input;

        if (stream_is_ident_start(stream)) { // Named node
          stream_scan_identifier(stream);
          uint32_t length = (uint32_t)(stream->input - subtype_node_name);
          step->symbol = ts_language_symbol_for_name(
            self->language,
            subtype_node_name,
            length,
            true
          );
        } else if (stream->next == '"') { // Anonymous leaf node
          TSQueryError e = ts_query__parse_string_literal(self, stream);
          if (e) return e;
          step->symbol = ts_language_symbol_for_name(
            self->language,
            self->string_buffer.contents,
            self->string_buffer.size,
            false
          );
        } else {
          return TSQueryErrorSyntax;
        }

        if (!step->symbol) {
          stream_reset(stream, subtype_node_name);
          return TSQueryErrorNodeType;
        }

        // Get all the possible subtypes for the given supertype,
        // and check if the given subtype is valid.
        if (self->language->abi_version >= LANGUAGE_VERSION_WITH_RESERVED_WORDS) {
          uint32_t subtype_length;
          const TSSymbol *subtypes = ts_language_subtypes(
            self->language,
            step->supertype_symbol,
            &subtype_length
          );

          bool subtype_is_valid = false;
          for (uint32_t i = 0; i < subtype_length; i++) {
            if (subtypes[i] == step->symbol) {
              subtype_is_valid = true;
              break;
            }
          }

          // This subtype is not valid for the given supertype.
          if (!subtype_is_valid) {
            stream_reset(stream, node_name - 1); // reset to the start of the node
            return TSQueryErrorStructure;
          }
        }
      }

      stream_skip_whitespace(stream);

      // Parse the child patterns
      QueryExprList children = ts_query_expr_list_new();
      uint16_t negated_field_count = 0;
      TSFieldId negated_field_ids[MAX_NEGATED_FIELD_COUNT];
      CaptureQuantifiers child_capture_quantifiers = capture_quantifiers_new();
      for (;;) {
        // Parse a negated field assertion
        if (stream->next == '!') {
          stream_advance(stream);
          stream_skip_whitespace(stream);
          if (!stream_is_ident_start(stream)) {
            capture_quantifiers_delete(&child_capture_quantifiers);
            return TSQueryErrorSyntax;
          }
          const char *field_name = stream->input;
          stream_scan_identifier(stream);
          uint32_t length = (uint32_t)(stream->input - field_name);
          stream_skip_whitespace(stream);

          TSFieldId field_id = ts_language_field_id_for_name(
            self->language,
            field_name,
            length
          );
          if (!field_id) {
            stream->input = field_name;
            capture_quantifiers_delete(&child_capture_quantifiers);
            return TSQueryErrorField;
          }

          // Keep the field ids sorted.
          if (negated_field_count < MAX_NEGATED_FIELD_COUNT) {
            negated_field_ids[negated_field_count] = field_id;
            negated_field_count++;
          }

          continue;
        }

        // Parse a sibling anchor
        if (stream->next == '.') {
          children.is_anchored = true;
          stream_advance(stream);
          stream_skip_whitespace(stream);
        }

        uint32_t child;
        TSQueryError e = ts_query__parse_pattern(
          self,
          builder,
          stream,
          depth + 1,
          nesting_depth + 1,
          &child_capture_quantifiers,
          &child
        );
        if (e == PARENT_DONE) {
          if (stream->next == ')') {
            bool has_children = children.first != QUERY_EXPR_NONE || children.has_empty_part;
            if (children.is_anchored && !has_children) {
              capture_quantifiers_delete(&child_capture_quantifiers);
              return TSQueryErrorSyntax;
            }

            if (negated_field_count) {
              ts_query__add_negated_fields(
                self,
                starting_step_index,
                negated_field_ids,
                negated_field_count
              );
            }

            stream_advance(stream);
            break;
          }
          e = TSQueryErrorSyntax;
        }
        if (e) {
          capture_quantifiers_delete(&child_capture_quantifiers);
          return e;
        }

        capture_quantifiers_add_all(capture_quantifiers, &child_capture_quantifiers);

        ts_query_builder_append(builder, &children, child);
        capture_quantifiers_clear(&child_capture_quantifiers);
      }
      *result = ts_query_builder_add_node(builder, starting_step_index, &children);
      capture_quantifiers_delete(&child_capture_quantifiers);
    }
  }

  // Parse a wildcard pattern
  else if (stream->next == '_') {
    stream_advance(stream);
    stream_skip_whitespace(stream);

    // Add a step that matches any kind of node
    QueryExprList children = ts_query_expr_list_new();
    array_push(&self->steps, query_step__new(WILDCARD_SYMBOL, depth));
    *result = ts_query_builder_add_node(builder, starting_step_index, &children);
  }

  // Parse a double-quoted anonymous leaf node expression
  else if (stream->next == '"') {
    const char *string_start = stream->input;
    TSQueryError e = ts_query__parse_string_literal(self, stream);
    if (e) return e;

    // Add a step for the node
    TSSymbol symbol = ts_language_symbol_for_name(
      self->language,
      self->string_buffer.contents,
      self->string_buffer.size,
      false
    );
    if (!symbol) {
      stream_reset(stream, string_start + 1);
      return TSQueryErrorNodeType;
    }
    QueryExprList children = ts_query_expr_list_new();
    array_push(&self->steps, query_step__new(symbol, depth));
    *result = ts_query_builder_add_node(builder, starting_step_index, &children);
  }

  // Parse a field-prefixed pattern
  else if (stream_is_ident_start(stream)) {
    // Parse the field name
    const char *field_name = stream->input;
    stream_scan_identifier(stream);
    uint32_t length = (uint32_t)(stream->input - field_name);
    stream_skip_whitespace(stream);

    if (stream->next != ':') {
      stream_reset(stream, field_name);
      return TSQueryErrorSyntax;
    }
    stream_advance(stream);
    stream_skip_whitespace(stream);

    // Parse the pattern
    CaptureQuantifiers field_capture_quantifiers = capture_quantifiers_new();
    TSQueryError e = ts_query__parse_pattern(
      self,
      builder,
      stream,
      depth,
      nesting_depth + 1,
      &field_capture_quantifiers,
      result
    );
    if (e) {
      capture_quantifiers_delete(&field_capture_quantifiers);
      if (e == PARENT_DONE) e = TSQueryErrorSyntax;
      return e;
    }

    // Add the field name to the pattern
    TSFieldId field_id = ts_language_field_id_for_name(
      self->language,
      field_name,
      length
    );
    if (!field_id) {
      stream->input = field_name;
      return TSQueryErrorField;
    }

    ts_query_builder_set_field(builder, *result, field_id);
    capture_quantifiers_add_all(capture_quantifiers, &field_capture_quantifiers);
    capture_quantifiers_delete(&field_capture_quantifiers);
  }

  else {
    return TSQueryErrorSyntax;
  }

  stream_skip_whitespace(stream);

  // Parse suffixes modifiers for this pattern
  TSQuantifier quantifier = TSQuantifierOne;
  for (;;) {
    // Parse the one-or-more operator.
    if (stream->next == '+') {
      quantifier = quantifier_join(TSQuantifierOneOrMore, quantifier);

      stream_advance(stream);
      stream_skip_whitespace(stream);
    }

    // Parse the zero-or-more repetition operator.
    else if (stream->next == '*') {
      quantifier = quantifier_join(TSQuantifierZeroOrMore, quantifier);

      stream_advance(stream);
      stream_skip_whitespace(stream);
    }

    // Parse the optional operator.
    else if (stream->next == '?') {
      quantifier = quantifier_join(TSQuantifierZeroOrOne, quantifier);

      stream_advance(stream);
      stream_skip_whitespace(stream);
    }

    // Parse an '@'-prefixed capture pattern
    else if (stream->next == '@') {
      stream_advance(stream);
      if (!stream_is_ident_start(stream)) return TSQueryErrorSyntax;
      const char *capture_name = stream->input;
      stream_scan_identifier(stream);
      uint32_t length = (uint32_t)(stream->input - capture_name);
      stream_skip_whitespace(stream);

      // Add the capture id to the pattern
      uint16_t capture_id = symbol_table_insert_name(
        &self->captures,
        capture_name,
        length
      );

      // Add the capture quantifier
      capture_quantifiers_add_for_id(capture_quantifiers, capture_id, TSQuantifierOne);

      ts_query_builder_add_capture(builder, *result, capture_id);
    }

    // No more suffix modifiers
    else {
      break;
    }
  }

  *result = ts_query_builder_add_quantifier(builder, *result, quantifier);
  capture_quantifiers_mul(capture_quantifiers, quantifier);

  return 0;
}

// If a pattern has a wildcard at its root, but it has non-wildcard children, then optimize the
// matching process by starting at the children, and skipping the wildcard. Later, during the
// matching process, the query cursor will check that there is a parent node, and capture it if
// necessary. This only works if the wildcard has no other conditions, and if one of the children
// has to match. Every match also has to capture one of the children. Otherwise, starting at a
// later child would return the same match again.
static bool ts_query__can_skip_wildcard_root(const TSQuery *self, const QueryStep *step) {
  if (step->symbol != WILDCARD_SYMBOL || step->depth != 0 || !step->always_captures_children) return false;
  if (step->supertype_symbol || step->field || step->negated_field_list_id || step->is_missing) return false;

  bool is_first = true;
  QueryTransition transition;
  QueryTransitionIterator iterator;
  ts_query_transition_iterator_init(&iterator, &self->transitions, step->next_steps);
  while (ts_query_transition_iterator_next(&iterator, &transition)) {
    if (transition.gap != QueryGapAnyNodes) return false;
    const QueryStep *child_step = array_get(&self->steps, transition.index);
    if (child_step->depth != 1) return false;
    if (is_first && child_step->symbol == WILDCARD_SYMBOL) return false;
    is_first = false;
  }
  return true;
}

// Determine whether to skip the wildcards at the start of a pattern. The states for the other
// ways to start have to be compared with those of the wildcard if they are for the same node. This
// is not possible if the wildcard is skipped, so the other ones must be for nodes without children.
static bool ts_query__can_skip_wildcard_roots(const TSQuery *self, uint32_t start_list) {
  QueryTransition transition;
  QueryTransitionIterator iterator;
  ts_query_transition_iterator_init(&iterator, &self->transitions, start_list);
  while (ts_query_transition_iterator_next(&iterator, &transition)) {
    const QueryStep *step = array_get(&self->steps, transition.index);
    bool is_token = step->symbol != WILDCARD_SYMBOL && step->symbol < self->language->token_count;
    if (!is_token && !ts_query__can_skip_wildcard_root(self, step)) return false;
  }
  return true;
}

// Determine whether a pattern that starts at the given step has a single root node. This affects
// decisions about whether or not to start matching the pattern when a query cursor has a range
// restriction or when immediately within an error node.
static bool ts_query__is_rooted_at_step(const TSQuery *self, uint32_t step_index) {
  const QueryStep *step = array_get(&self->steps, step_index);
  if (step->depth != 0) return false;

  QueryTransition transition;
  QueryTransitionIterator iterator;
  ts_query_transition_iterator_init(&iterator, &self->transitions, step->next_siblings);
  while (ts_query_transition_iterator_next(&iterator, &transition)) {
    if (array_get(&self->steps, transition.index)->depth == 0) return false;
  }
  return true;
}

// Determine whether a pattern has a single root node, whichever of the steps in the given list it
// starts with.
static bool ts_query__has_single_root(const TSQuery *self, uint32_t start_list) {
  QueryTransition transition;
  QueryTransitionIterator iterator;
  ts_query_transition_iterator_init(&iterator, &self->transitions, start_list);
  while (ts_query_transition_iterator_next(&iterator, &transition)) {
    if (!ts_query__is_rooted_at_step(self, transition.index)) return false;
  }
  return true;
}

// Add an entry to the pattern map for every step in the given list.
static void ts_query__add_pattern_entries(
  TSQuery *self,
  uint16_t pattern_index,
  uint32_t list,
  bool can_skip_wildcard_roots
) {
  QueryTransition transition;
  QueryTransitionIterator iterator;
  ts_query_transition_iterator_init(&iterator, &self->transitions, list);
  while (ts_query_transition_iterator_next(&iterator, &transition)) {
    const QueryStep *step = array_get(&self->steps, transition.index);
    if (can_skip_wildcard_roots && step->symbol == WILDCARD_SYMBOL) {
      ts_query__add_pattern_entries(self, pattern_index, step->next_steps, false);
      continue;
    }

    TSSymbol symbol = step->symbol;
    bool is_rooted = ts_query__is_rooted_at_step(self, transition.index);
    if (!is_rooted) array_get(&self->patterns, pattern_index)->is_rooted = false;
    ts_query__pattern_map_insert(self, symbol, (PatternEntry) {
      .step_index = transition.index,
      .pattern_index = pattern_index,
      .is_rooted = is_rooted,
    });
    if (symbol == WILDCARD_SYMBOL) self->wildcard_root_pattern_count++;
  }
}

TSQuery *ts_query_new(
  const TSLanguage *language,
  const char *source,
  uint32_t source_len,
  uint32_t *error_offset,
  TSQueryError *error_type
) {
  if (
    !language ||
    language->abi_version > TREE_SITTER_LANGUAGE_VERSION ||
    language->abi_version < TREE_SITTER_MIN_COMPATIBLE_LANGUAGE_VERSION
  ) {
    *error_type = TSQueryErrorLanguage;
    return NULL;
  }

  TSQuery *self = ts_malloc(sizeof(TSQuery));
  *self = (TSQuery) {
    .steps = array_new(),
    .transitions = array_new(),
    .pattern_map = array_new(),
    .captures = symbol_table_new(),
    .capture_quantifiers = array_new(),
    .predicate_values = symbol_table_new(),
    .predicate_steps = array_new(),
    .patterns = array_new(),
    .step_offsets = array_new(),
    .string_buffer = array_new(),
    .negated_fields = array_new(),
    .repeat_symbols_with_rootless_patterns = array_new(),
    .wildcard_root_pattern_count = 0,
    .language = ts_language_copy(language),
  };

  array_push(&self->negated_fields, 0);

  // Parse all of the S-expressions in the given string.
  Stream stream = stream_new(source, source_len);
  QueryBuilder builder = ts_query_builder_new(&self->steps, &self->transitions);
  stream_skip_whitespace(&stream);
  while (stream.input < stream.end) {
    uint32_t pattern_index = self->patterns.size;
    uint32_t start_step_index = self->steps.size;
    uint32_t start_predicate_step_index = self->predicate_steps.size;
    array_push(&self->patterns, ((QueryPattern) {
      .steps = (Slice) {.offset = start_step_index},
      .predicate_steps = (Slice) {.offset = start_predicate_step_index},
      .start_byte = stream_offset(&stream),
      .is_rooted = true,
      .is_non_local = false,
    }));
    CaptureQuantifiers capture_quantifiers = capture_quantifiers_new();
    uint32_t expr;
    *error_type = ts_query__parse_pattern(self, &builder, &stream, 0, 0, &capture_quantifiers, &expr);
    array_push(&self->steps, query_step__new(0, PATTERN_DONE_MARKER));

    QueryPattern *pattern = array_back(&self->patterns);
    pattern->steps.length = self->steps.size - start_step_index;
    pattern->predicate_steps.length = self->predicate_steps.size - start_predicate_step_index;
    pattern->end_byte = stream_offset(&stream);

    // If any pattern could not be parsed, then report the error information
    // and terminate.
    if (*error_type) {
      if (*error_type == PARENT_DONE) *error_type = TSQueryErrorSyntax;
      *error_offset = stream_offset(&stream);
      ts_query_builder_delete(&builder);
      capture_quantifiers_delete(&capture_quantifiers);
      ts_query_delete(self);
      return NULL;
    }

    // Maintain a list of capture quantifiers for each pattern
    array_push(&self->capture_quantifiers, capture_quantifiers);

    // Maintain a map that can look up patterns for a given root symbol. If there are
    // alternatives or options at the root of the pattern, then add multiple entries.
    uint32_t start_list = ts_query_builder_finish_pattern(&builder, expr, self->steps.size - 1);
    array_get(&self->patterns, pattern_index)->has_single_root = ts_query__has_single_root(self, start_list);
    bool can_skip_wildcard_roots = ts_query__can_skip_wildcard_roots(self, start_list);
    ts_query__add_pattern_entries(self, pattern_index, start_list, can_skip_wildcard_roots);
  }
  ts_query_builder_delete(&builder);

  #ifdef DEBUG_DUMP_STEPS
    ts_query__dump_steps(self, "post-parse");
  #endif

  if (!ts_query__analyze_patterns(self, error_offset)) {
    *error_type = TSQueryErrorStructure;
    ts_query_delete(self);
    return NULL;
  }

  ts_query__propagate_fallibility(self);
  ts_query__build_symbol_pattern_map(self);

  #ifdef DEBUG_DUMP_STEPS
    ts_query__dump_steps(self, "post-analysis");
  #endif

  array_delete(&self->string_buffer);
  return self;
}

void ts_query_delete(TSQuery *self) {
  if (self) {
    array_delete(&self->steps);
    array_delete(&self->transitions);
    array_delete(&self->pattern_map);
    array_delete(&self->symbol_pattern_map);
    array_delete(&self->predicate_steps);
    array_delete(&self->patterns);
    array_delete(&self->step_offsets);
    array_delete(&self->string_buffer);
    array_delete(&self->negated_fields);
    array_delete(&self->repeat_symbols_with_rootless_patterns);
    ts_language_delete(self->language);
    symbol_table_delete(&self->captures);
    symbol_table_delete(&self->predicate_values);
    for (uint32_t index = 0; index < self->capture_quantifiers.size; index++) {
      CaptureQuantifiers *capture_quantifiers = array_get(&self->capture_quantifiers, index);
      capture_quantifiers_delete(capture_quantifiers);
    }
    array_delete(&self->capture_quantifiers);
    ts_free(self);
  }
}

TSQuery *ts_query_copy(const TSQuery *self) {
  TSQuery *copy = ts_malloc(sizeof(TSQuery));
  *copy = (TSQuery) {
    .captures = symbol_table_new(),
    .predicate_values = symbol_table_new(),
    .language = ts_language_copy(self->language),
    .error_pattern_map_index = self->error_pattern_map_index,
    .wildcard_root_pattern_count = self->wildcard_root_pattern_count,
    .needs_root_status = self->needs_root_status,
  };

  array_assign(&copy->steps, &self->steps);
  array_assign(&copy->transitions, &self->transitions);
  array_assign(&copy->pattern_map, &self->pattern_map);
  array_assign(&copy->symbol_pattern_map, &self->symbol_pattern_map);
  array_assign(&copy->predicate_steps, &self->predicate_steps);
  array_assign(&copy->patterns, &self->patterns);
  array_assign(&copy->step_offsets, &self->step_offsets);
  array_assign(&copy->negated_fields, &self->negated_fields);
  array_assign(&copy->string_buffer, &self->string_buffer);
  array_assign(&copy->repeat_symbols_with_rootless_patterns, &self->repeat_symbols_with_rootless_patterns);
  array_assign(&copy->captures.characters, &self->captures.characters);
  array_assign(&copy->captures.slices, &self->captures.slices);
  array_assign(&copy->predicate_values.characters, &self->predicate_values.characters);
  array_assign(&copy->predicate_values.slices, &self->predicate_values.slices);

  array_assign(&copy->capture_quantifiers, &self->capture_quantifiers);
  for (uint32_t i = 0; i < copy->capture_quantifiers.size; i++) {
    CaptureQuantifiers *dst = array_get(&copy->capture_quantifiers, i);
    const CaptureQuantifiers *src = array_get(&self->capture_quantifiers, i);
    *dst = capture_quantifiers_new();
    array_assign(dst, src);
  }

  return copy;
}

uint32_t ts_query_pattern_count(const TSQuery *self) {
  return self->patterns.size;
}

uint32_t ts_query_capture_count(const TSQuery *self) {
  return self->captures.slices.size;
}

uint32_t ts_query_string_count(const TSQuery *self) {
  return self->predicate_values.slices.size;
}

const char *ts_query_capture_name_for_id(
  const TSQuery *self,
  uint32_t index,
  uint32_t *length
) {
  return symbol_table_name_for_id(&self->captures, index, length);
}

TSQuantifier ts_query_capture_quantifier_for_id(
  const TSQuery *self,
  uint32_t pattern_index,
  uint32_t capture_index
) {
  CaptureQuantifiers *capture_quantifiers = array_get(&self->capture_quantifiers, pattern_index);
  return capture_quantifier_for_id(capture_quantifiers, capture_index);
}

const char *ts_query_string_value_for_id(
  const TSQuery *self,
  uint32_t index,
  uint32_t *length
) {
  return symbol_table_name_for_id(&self->predicate_values, index, length);
}

const TSQueryPredicateStep *ts_query_predicates_for_pattern(
  const TSQuery *self,
  uint32_t pattern_index,
  uint32_t *step_count
) {
  Slice slice = array_get(&self->patterns, pattern_index)->predicate_steps;
  *step_count = slice.length;
  if (slice.length == 0) return NULL;
  return array_get(&self->predicate_steps, slice.offset);
}

uint32_t ts_query_start_byte_for_pattern(
  const TSQuery *self,
  uint32_t pattern_index
) {
  return array_get(&self->patterns, pattern_index)->start_byte;
}

uint32_t ts_query_end_byte_for_pattern(
  const TSQuery *self,
  uint32_t pattern_index
) {
  return array_get(&self->patterns, pattern_index)->end_byte;
}

bool ts_query_is_pattern_rooted(
  const TSQuery *self,
  uint32_t pattern_index
) {
  return array_get(&self->patterns, pattern_index)->is_rooted;
}

bool ts_query_is_pattern_non_local(
  const TSQuery *self,
  uint32_t pattern_index
) {
  if (pattern_index < self->patterns.size) {
    return array_get(&self->patterns, pattern_index)->is_non_local;
  } else {
    return false;
  }
}

bool ts_query_is_pattern_guaranteed_at_step(
  const TSQuery *self,
  uint32_t byte_offset
) {
  uint32_t step_index = UINT32_MAX;
  for (uint32_t i = 0; i < self->step_offsets.size; i++) {
    StepOffset *step_offset = array_get(&self->step_offsets, i);
    if (step_offset->byte_offset > byte_offset) break;
    step_index = step_offset->step_index;
  }
  if (step_index < self->steps.size) {
    return array_get(&self->steps, step_index)->root_pattern_guaranteed;
  } else {
    return false;
  }
}

void ts_query_disable_capture(
  TSQuery *self,
  const char *name,
  uint32_t length
) {
  // Remove capture information for any pattern step that previously
  // captured with the given name.
  int32_t id = symbol_table_id_for_name(&self->captures, name, length);
  if (id != -1) {
    for (uint32_t i = 0; i < self->steps.size; i++) {
      QueryStep *step = array_get(&self->steps, i);
      query_step__remove_capture(step, id);
    }
  }
}

void ts_query_disable_pattern(
  TSQuery *self,
  uint32_t pattern_index
) {
  // Remove the given pattern from the pattern map. Its steps will still
  // be in the `steps` array, but they will never be read.
  for (uint32_t i = 0; i < self->pattern_map.size; i++) {
    PatternEntry *pattern = array_get(&self->pattern_map, i);
    if (pattern->pattern_index != pattern_index) continue;
    array_erase(&self->pattern_map, i);
    if (i < self->wildcard_root_pattern_count) {
      self->wildcard_root_pattern_count--;
    }
    i--;
  }
  ts_query__build_symbol_pattern_map(self);
}

/***************
 * QueryCursor
 ***************/

TSQueryCursor *ts_query_cursor_new(void) {
  TSQueryCursor *self = ts_malloc(sizeof(TSQueryCursor));
  *self = (TSQueryCursor) {
    .has_included_range = false,
    .has_containing_range = false,
    .did_exceed_match_limit = false,
    .ascending = false,
    .halted = false,
    .states = array_new(),
    .finished_states = array_new(),
    .capture_list_pool = capture_list_pool_new(),
    .included_range = {
      .start_point = {0, 0},
      .end_point = POINT_MAX,
      .start_byte = 0,
      .end_byte = UINT32_MAX,
    },
    .containing_range = {
      .start_point = {0, 0},
      .end_point = POINT_MAX,
      .start_byte = 0,
      .end_byte = UINT32_MAX,
    },
    .max_start_depth = UINT32_MAX,
    .work_count = 0,
  };
  array_reserve(&self->states, 8);
  array_reserve(&self->finished_states, 8);
  return self;
}

void ts_query_cursor_delete(TSQueryCursor *self) {
  array_delete(&self->states);
  array_delete(&self->finished_states);
  ts_tree_cursor_delete(&self->cursor);
  capture_list_pool_delete(&self->capture_list_pool);
  ts_free(self);
}

bool ts_query_cursor_did_exceed_match_limit(const TSQueryCursor *self) {
  return self->did_exceed_match_limit;
}

uint32_t ts_query_cursor_match_limit(const TSQueryCursor *self) {
  return self->capture_list_pool.max_capture_list_count;
}

void ts_query_cursor_set_match_limit(TSQueryCursor *self, uint32_t limit) {
  self->capture_list_pool.max_capture_list_count = limit;
}

#ifdef DEBUG_EXECUTE_QUERY
#define LOG(...) fprintf(stderr, __VA_ARGS__)
#else
#define LOG(...)
#endif

static inline bool ts_range_is_unbounded(const TSRange *range) {
  return (
    range->start_byte == 0 &&
    range->end_byte == UINT32_MAX &&
    range->start_point.row == 0 &&
    range->start_point.column == 0 &&
    range->end_point.row == UINT32_MAX &&
    range->end_point.column == UINT32_MAX
  );
}

// A freshly parsed, unshifted root with the default included range has
// finite positions throughout. Edited trees, shifted roots and disjoint
// input ranges still require per-node boundary checks.
static bool ts_query_cursor__covers_tree(const TSQueryCursor *self, TSNode node) {
  if (self->has_included_range || self->has_containing_range || !node.tree) return false;
  if (node.id != &node.tree->root || ts_node_has_changes(node)) return false;
  if (node.tree->included_range_count != 1 || !ts_range_is_unbounded(node.tree->included_ranges)) return false;
  Length start = ts_subtree_padding(node.tree->root);
  return ts_node_start_byte(node) == start.bytes && point_eq(ts_node_start_point(node), start.extent) &&
    ts_node_end_byte(node) != UINT32_MAX;
}

void ts_query_cursor_exec(
  TSQueryCursor *self,
  const TSQuery *query,
  TSNode node
) {
  if (query) {
    LOG("query steps:\n");
    for (uint32_t i = 0; i < query->steps.size; i++) {
      QueryStep *step = array_get(&query->steps, i);
      LOG("  %u: {", i);
      if (step->depth == PATTERN_DONE_MARKER) {
        LOG("DONE");
      } else if (step->symbol != WILDCARD_SYMBOL) {
        LOG("symbol: %s", query->language->symbol_names[step->symbol]);
      } else {
        LOG("symbol: *");
      }
      if (step->field) {
        LOG(", field: %s", query->language->field_names[step->field]);
      }
      LOG("},\n");
    }
  }

  array_clear(&self->states);
  array_clear(&self->finished_states);
  self->finished_states_heap_size = 0;
  ts_tree_cursor_reset(&self->cursor, node);
  capture_list_pool_reset(&self->capture_list_pool);
  self->on_visible_node = true;
  self->visible_intersects_mask = 0;
  self->whole_tree = ts_query_cursor__covers_tree(self, node);
  self->visible_intersects_valid = !self->whole_tree;
  self->next_state_id = 0;
  self->next_finished_state_id = 0;
  self->depth = 0;
  self->ascending = false;
  self->halted = false;
  self->query = query;
  self->write_match = NULL;
  self->write_payload = NULL;
  self->did_exceed_match_limit = false;
  self->did_change_states = false;
  self->work_count = 0;
  self->query_options = NULL;
  self->query_state = (TSQueryCursorState) {0};
  self->chunk_predicate_mask = NULL;
  self->chunk_predicate_mask_words = 0;
  self->track_capture_chunks = false;
}

static inline bool ts_query_cursor__pattern_has_predicates(
  const TSQueryCursor *self,
  uint32_t pattern_index
) {
  if (!self->chunk_predicate_mask) return false;
  uint32_t word_index = pattern_index >> 5;
  if (word_index >= self->chunk_predicate_mask_words) return false;
  return (self->chunk_predicate_mask[word_index] & (1u << (pattern_index & 31))) != 0;
}

void ts_query_cursor_enable_capture_chunks(
  TSQueryCursor *self,
  const uint32_t *predicate_mask,
  uint32_t predicate_mask_words
) {
  self->chunk_predicate_mask = predicate_mask;
  self->chunk_predicate_mask_words = predicate_mask_words;
  self->track_capture_chunks = predicate_mask != NULL && predicate_mask_words > 0;
}

void ts_query_cursor_disable_capture_chunks(TSQueryCursor *self) {
  self->chunk_predicate_mask = NULL;
  self->chunk_predicate_mask_words = 0;
  self->track_capture_chunks = false;
  capture_list_pool_delete_chunks(&self->capture_list_pool);
}

void ts_query_cursor_exec_with_options(
  TSQueryCursor *self,
  const TSQuery *query,
  TSNode node,
  const TSQueryCursorOptions *query_options
) {
  ts_query_cursor_exec(self, query, node);
  if (query_options) {
    self->query_options = query_options;
    self->query_state = (TSQueryCursorState) {
      .payload = query_options->payload
    };
  }
}

bool ts_query_cursor_set_byte_range(
  TSQueryCursor *self,
  uint32_t start_byte,
  uint32_t end_byte
) {
  if (end_byte == 0) {
    end_byte = UINT32_MAX;
  }
  if (start_byte > end_byte) {
    return false;
  }
  self->included_range.start_byte = start_byte;
  self->included_range.end_byte = end_byte;
  self->has_included_range = !ts_range_is_unbounded(&self->included_range);
  self->visible_intersects_valid = false;
  self->whole_tree = false;
  return true;
}

bool ts_query_cursor_set_point_range(
  TSQueryCursor *self,
  TSPoint start_point,
  TSPoint end_point
) {
  if (end_point.row == 0 && end_point.column == 0) {
    end_point = POINT_MAX;
  }
  if (point_gt(start_point, end_point)) {
    return false;
  }
  self->included_range.start_point = start_point;
  self->included_range.end_point = end_point;
  self->has_included_range = !ts_range_is_unbounded(&self->included_range);
  self->visible_intersects_valid = false;
  self->whole_tree = false;
  return true;
}

bool ts_query_cursor_set_containing_byte_range(
  TSQueryCursor *self,
  uint32_t start_byte,
  uint32_t end_byte
) {
  if (end_byte == 0) {
    end_byte = UINT32_MAX;
  }
  if (start_byte > end_byte) {
    return false;
  }
  self->containing_range.start_byte = start_byte;
  self->containing_range.end_byte = end_byte;
  self->has_containing_range = !ts_range_is_unbounded(&self->containing_range);
  self->whole_tree = false;
  return true;
}

bool ts_query_cursor_set_containing_point_range(
  TSQueryCursor *self,
  TSPoint start_point,
  TSPoint end_point
) {
  if (end_point.row == 0 && end_point.column == 0) {
    end_point = POINT_MAX;
  }
  if (point_gt(start_point, end_point)) {
    return false;
  }
  self->containing_range.start_point = start_point;
  self->containing_range.end_point = end_point;
  self->has_containing_range = !ts_range_is_unbounded(&self->containing_range);
  self->whole_tree = false;
  return true;
}

// Search through all of the in-progress states, and find the captured
// node that occurs earliest in the document.
// Determine if a state that is sure to match can still be dropped in favor of another one with
// the same captures. Then the other state would return these captures again.
static inline bool ts_query_cursor__can_drop_state(const QueryState *state, const QueryStep *step) {
  if (step->capture_ids[0] == NONE) return state->is_superseded || state->has_in_progress_alternatives;
  return step->is_replaceable && state->has_in_progress_alternatives;
}

static bool ts_query_cursor__first_in_progress_capture(
  TSQueryCursor *self,
  uint32_t *state_index,
  uint32_t *byte_offset,
  uint32_t *pattern_index,
  bool *is_definite
) {
  bool result = false;
  *state_index = UINT32_MAX;
  *byte_offset = UINT32_MAX;
  *pattern_index = UINT32_MAX;
  for (uint32_t i = 0; i < self->states.size; i++) {
    QueryState *state = array_get(&self->states, i);
    if (state->dead) continue;

    const CaptureList *captures = capture_list_pool_get(
      &self->capture_list_pool,
      state->capture_list_id
    );
    if (state->consumed_capture_count >= captures->size) {
      continue;
    }

    TSNode node = array_get(captures, state->consumed_capture_count)->node;
    if (
      ts_node_end_byte(node) <= self->included_range.start_byte ||
      point_lte(ts_node_end_point(node), self->included_range.start_point)
    ) {
      state->consumed_capture_count++;
      i--;
      continue;
    }

    uint32_t node_start_byte = ts_node_start_byte(node);
    if (
      !result ||
      node_start_byte < *byte_offset ||
      (node_start_byte == *byte_offset && state->pattern_index < *pattern_index)
    ) {
      QueryStep *step = array_get(&self->query->steps, state->step_index);
      // If not all nodes are allowed before the next step's node, then this capture
      // might end up being discarded if the following node in the tree isn't the
      // required node for this step.
      bool state_is_definite =
        step->root_pattern_guaranteed &&
        state->gap == QueryGapAnyNodes &&
        !state->did_repeat_group &&
        !state->is_retry;
      if (is_definite) {
        *is_definite = state_is_definite && !ts_query_cursor__can_drop_state(state, step);
      } else if (state_is_definite) {
        continue;
      }

      result = true;
      *state_index = i;
      *byte_offset = node_start_byte;
      *pattern_index = state->pattern_index;
    }
  }
  return result;
}

// Determine which node is first in a depth-first traversal
int32_t ts_query_cursor__compare_nodes(TSNode left, TSNode right) {
  if (left.id != right.id) {
    uint32_t left_start = ts_node_start_byte(left);
    uint32_t right_start = ts_node_start_byte(right);
    if (left_start < right_start) return -1;
    if (left_start > right_start) return 1;
    uint32_t left_node_count = ts_node_end_byte(left);
    uint32_t right_node_count = ts_node_end_byte(right);
    if (left_node_count > right_node_count) return -1;
    if (left_node_count < right_node_count) return 1;
  }
  return 0;
}

// Determine if either state contains a superset of the other state's captures.
void ts_query_cursor__compare_captures(
  TSQueryCursor *self,
  QueryState *left_state,
  QueryState *right_state,
  bool *left_contains_right,
  bool *right_contains_left
) {
  const CaptureList *left_captures = capture_list_pool_get(
    &self->capture_list_pool,
    left_state->capture_list_id
  );
  const CaptureList *right_captures = capture_list_pool_get(
    &self->capture_list_pool,
    right_state->capture_list_id
  );
  *left_contains_right = true;
  *right_contains_left = true;
  uint32_t i = 0, j = 0;
  for (;;) {
    if (i < left_captures->size) {
      if (j < right_captures->size) {
        TSQueryCapture *left = array_get(left_captures, i);
        TSQueryCapture *right = array_get(right_captures, j);
        if (left->node.id == right->node.id && left->index == right->index) {
          i++;
          j++;
        } else {
          switch (ts_query_cursor__compare_nodes(left->node, right->node)) {
            case -1:
              *right_contains_left = false;
              i++;
              break;
            case 1:
              *left_contains_right = false;
              j++;
              break;
            default:
              *right_contains_left = false;
              *left_contains_right = false;
              i++;
              j++;
              break;
          }
        }
      } else {
        *right_contains_left = false;
        break;
      }
    } else {
      if (j < right_captures->size) {
        *left_contains_right = false;
      }
      break;
    }
  }
}

// Order two in-progress states for the longest-match dedup pass. Within a
// (start_depth, pattern_index) group, states with no captures sort first, as they are a
// subset of every other state (so the dedup pass must always compare them). The rest
// sort by the start byte of their first capture.
static bool ts_query_cursor__state_precedes(
  const TSQueryCursor *self,
  const QueryState *a,
  const QueryState *b
) {
  if (a->start_depth != b->start_depth) return a->start_depth < b->start_depth;
  if (a->pattern_index != b->pattern_index) return a->pattern_index < b->pattern_index;
  const CaptureList *a_caps = capture_list_pool_get(&self->capture_list_pool, a->capture_list_id);
  const CaptureList *b_caps = capture_list_pool_get(&self->capture_list_pool, b->capture_list_id);
  if ((a_caps->size == 0) != (b_caps->size == 0)) return a_caps->size == 0;
  if (a_caps->size == 0) return false;
  return
    ts_node_start_byte(array_get(a_caps, 0)->node) <
    ts_node_start_byte(array_get(b_caps, 0)->node);
}

// Stable-sort the in-progress states with the order dictated by `ts_query_cursor__state_precedes`.
// This runs once per node, right before the dedup pass.
static void ts_query_cursor__sort_states_by_capture(TSQueryCursor *self) {
  QueryStateList *states = &self->states;
  for (uint32_t i = 1; i < states->size; i++) {
    // Fast+common path: this state is already ordered after its predecessor, so it does not need
    // to move.
    if (!ts_query_cursor__state_precedes(
      self, array_get(states, i), array_get(states, i - 1)
    )) continue;
    QueryState key = *array_get(states, i);
    uint32_t j = i;
    do {
      *array_get(states, j) = *array_get(states, j - 1);
      j--;
    } while (j > 0 && ts_query_cursor__state_precedes(self, &key, array_get(states, j - 1)));
    *array_get(states, j) = key;
  }
}

static void ts_query_cursor__add_state(
  TSQueryCursor *self,
  const PatternEntry *pattern
) {
  QueryStep *step = array_get(&self->query->steps, pattern->step_index);
  uint32_t start_depth = self->depth - step->depth;

  // Keep the states array in ascending order of start_depth and pattern_index,
  // so that it can be processed more efficiently elsewhere. Usually, there is
  // no work to do here because of two facts:
  // * States with lower start_depth are naturally added first due to the
  //   order in which nodes are visited.
  // * Earlier patterns are naturally added first because of the ordering of the
  //   pattern_map data structure that's used to initiate matches.
  //
  // This loop is only needed in cases where two conditions hold:
  // * A pattern consists of more than one sibling node, so that its states
  //   remain in progress after exiting the node that started the match.
  // * The first node in the pattern matches against multiple nodes at the
  //   same depth.
  //
  // An example of this is the pattern '((comment)* (function))'. If multiple
  // `comment` nodes appear in a row, then we may initiate a new state for this
  // pattern while another state for the same pattern is already in progress.
  // If there are multiple patterns like this in a query, then this loop will
  // need to execute in order to keep the states ordered by pattern_index.
  uint32_t index = self->states.size;
  while (index > 0) {
    QueryState *prev_state = array_get(&self->states, index - 1);
    if (prev_state->start_depth < start_depth) break;
    if (prev_state->start_depth == start_depth) {
      // Avoid inserting an unnecessary duplicate state, which would be
      // immediately pruned by the longest-match criteria.
      if (
        prev_state->pattern_index == pattern->pattern_index &&
        prev_state->step_index == pattern->step_index
      ) return;
      if (prev_state->pattern_index <= pattern->pattern_index) break;
    }
    index--;
  }

  LOG(
    "  start state. pattern:%u, step:%u\n",
    pattern->pattern_index,
    pattern->step_index
  );
  array_insert(&self->states, index, ((QueryState) {
    .id = UINT32_MAX,
    .capture_list_id = CAPTURE_LIST_NONE,
    .heap_insert_order = UINT32_MAX,
    .step_index = pattern->step_index,
    .pattern_index = pattern->pattern_index,
    .start_depth = start_depth,
    .consumed_capture_count = 0,
    .gap = QueryGapNoNodes,
    .has_in_progress_alternatives = false,
    .needs_parent = step->depth == 1,
    .dead = false,
  }));
  self->did_change_states = true;
}

// Acquire a capture list for this state. If there are no capture lists left in the
// pool, this will steal the capture list from another existing state, and mark that
// other state as 'dead'.
static CaptureList *ts_query_cursor__prepare_to_capture(
  TSQueryCursor *self,
  QueryState *state,
  uint32_t state_index_to_preserve
) {
  if (state->capture_list_id != CAPTURE_LIST_NONE) {
    return capture_list_pool_get_mut(&self->capture_list_pool, state->capture_list_id);
  }
  state->capture_list_id = capture_list_pool_acquire(&self->capture_list_pool);
  if (state->capture_list_id != CAPTURE_LIST_NONE) {
    return capture_list_pool_get_mut(&self->capture_list_pool, state->capture_list_id);
  }

  // If there are no capture lists left in the pool, then terminate whichever
  // state has captured the earliest node in the document, and steal its
  // capture list.
  self->did_exceed_match_limit = true;
  uint32_t state_index, byte_offset, pattern_index;
  bool found = ts_query_cursor__first_in_progress_capture(
    self,
    &state_index,
    &byte_offset,
    &pattern_index,
    NULL
  );
  if (!found || state_index == state_index_to_preserve) {
    LOG("  ran out of capture lists");
    return NULL;
  }

  LOG(
    "  abandon state. index:%u, pattern:%u, offset:%u.\n",
    state_index, pattern_index, byte_offset
  );
  QueryState *other_state = array_get(&self->states, state_index);
  state->capture_list_id = other_state->capture_list_id;
  other_state->capture_list_id = CAPTURE_LIST_NONE;
  other_state->dead = true;
  self->did_change_states = true;
  CaptureList *list = capture_list_pool_get_mut(
    &self->capture_list_pool,
    state->capture_list_id
  );
  array_clear(list);
  capture_list_pool_clear_chunk_cursor(&self->capture_list_pool, state->capture_list_id);
  return list;
}

static void ts_query_cursor__capture(
  TSQueryCursor *self,
  QueryState *state,
  QueryStep *step,
  TSNode node
) {
  if (state->dead) return;
  CaptureList *capture_list = ts_query_cursor__prepare_to_capture(self, state, UINT32_MAX);
  if (!capture_list) {
    state->dead = true;
    return;
  }

  for (uint32_t j = 0; j < MAX_STEP_CAPTURE_COUNT; j++) {
    uint16_t capture_id = step->capture_ids[j];
    if (step->capture_ids[j] == NONE) break;
    array_push(capture_list, ((TSQueryCapture) { node, capture_id }));
    state->is_superseded = false;
    LOG(
      "  capture node. type:%s, pattern:%u, capture_id:%u, capture_count:%u\n",
      ts_node_type(node),
      state->pattern_index,
      capture_id,
      capture_list->size
    );
  }
}

// Duplicate the given state and insert the newly-created state immediately after
// the given state in the `states` array. Ensures that the given state reference is
// still valid, even if the states array is reallocated.
static QueryState *ts_query_cursor__copy_state(
  TSQueryCursor *self,
  QueryState **state_ref
) {
  const QueryState *state = *state_ref;
  uint32_t state_index = (uint32_t)(state - self->states.contents);
  QueryState copy = *state;
  copy.capture_list_id = CAPTURE_LIST_NONE;

  // If the state has captures, copy its capture list.
  if (state->capture_list_id != CAPTURE_LIST_NONE) {
    CaptureList *new_captures = ts_query_cursor__prepare_to_capture(self, &copy, state_index);
    if (!new_captures) return NULL;
    const CaptureList *old_captures = capture_list_pool_get(
      &self->capture_list_pool,
      state->capture_list_id
    );
    array_push_all(new_captures, old_captures);
    if (
      self->track_capture_chunks &&
      ts_query_cursor__pattern_has_predicates(self, state->pattern_index)
    ) {
      capture_list_pool_share_chunk(
        &self->capture_list_pool,
        state->capture_list_id,
        copy.capture_list_id,
        old_captures->size
      );
    }
  }

  array_insert(&self->states, state_index + 1, copy);
  *state_ref = array_get(&self->states, state_index);
  return array_get(&self->states, state_index + 1);
}

// Determine whether the last matched node of a state meets a condition in a list. The node is either
// the current one, or one of its ancestors.
static inline bool ts_query_cursor__meets_condition(
  const TSQueryCursor *self,
  QueryTransition condition,
  uint32_t start_depth,
  bool has_later_named_siblings
) {
  if (condition.kind == QueryTransitionNoChildren) {
    return ts_node_named_child_count(ts_tree_cursor_current_node(&self->cursor)) == 0;
  }
  uint32_t depth = start_depth + condition.index;
  if (depth == self->depth) return !has_later_named_siblings;
  return !ts_tree_cursor_ancestor_has_later_named_siblings(&self->cursor, self->depth - depth);
}

// Move a state that matched a step's node on to every step that can match next. The first of these
// steps reuses the state, and the others get copies of it, which are inserted after it in the same
// order. Return the number of steps. It is zero if the pattern cannot go on from this node.
static inline uint32_t ts_query_cursor__advance_state(
  TSQueryCursor *self,
  uint32_t state_index,
  const QueryStep *step,
  bool has_later_named_siblings,
  bool *has_definite_step
) {
  uint32_t count = 0;
  uint32_t start_depth = array_get(&self->states, state_index)->start_depth;
  bool is_superseded = array_get(&self->states, state_index)->is_superseded;
  bool did_repeat_group = array_get(&self->states, state_index)->did_repeat_group;
  QueryTransition transition;
  QueryTransitionIterator iterator;
  ts_query_transition_iterator_init(&iterator, &self->query->transitions, step->next_steps);
  while (ts_query_transition_iterator_next(&iterator, &transition)) {
    if (ts_query_transition__is_condition(transition)) {
      if (!ts_query_cursor__meets_condition(self, transition, start_depth, has_later_named_siblings)) {
        ts_query_transition_iterator_skip_list(&iterator);
      }
      continue;
    }

    const QueryStep *next_step = array_get(&self->query->steps, transition.index);
    bool is_finished = next_step->depth == PATTERN_DONE_MARKER;
    if (is_finished && is_superseded) continue;

    QueryState *state = array_get(&self->states, state_index);
    if (count > 0) {
      QueryState *copy = ts_query_cursor__copy_state(self, &state);
      if (!copy) continue;
      state = copy;
      state_index++;
    }
    count++;

    state->step_index = transition.index;
    state->gap = transition.gap;
    state->did_just_finish = is_finished;
    state->is_retry = false;
    state->did_repeat_group = did_repeat_group || transition.kind == QueryTransitionRepeatedGroup;

    // Typically, anchors do not consider anonymous nodes. But a bare `_` matches them, so an
    // anchor after it does not allow any nodes, regardless of whether they are named or not.
    bool matches_any_node = step->symbol == WILDCARD_SYMBOL && !step->is_named && !step->supertype_symbol;
    if (transition.gap == QueryGapAnonymousNodes && matches_any_node && next_step->depth == step->depth) {
      state->gap = QueryGapNoNodes;
    }
    if (transition.gap == QueryGapAnyNodes && next_step->root_pattern_guaranteed && !did_repeat_group) {
      *has_definite_step = true;
    }
    LOG(
      "  advance state. pattern:%u, step:%u, gap:%u\n",
      state->pattern_index,
      state->step_index,
      state->gap
    );
  }
  return count;
}

// States are kept in ascending order of start depth and pattern index. Determine if two of them
// have both in common. They then also have the same root node, unless `did_leave_root` is set.
static inline bool ts_query_cursor__states_are_in_group(const QueryState *a, const QueryState *b) {
  return a->start_depth == b->start_depth && a->pattern_index == b->pattern_index;
}

// Enforce the longest-match criteria between a state and the ones after it. When a query pattern
// contains optional or repeated nodes, this is necessary to avoid multiple redundant states, where
// one state has a strict subset of another state's captures. Return whether the state was removed.
static bool ts_query_cursor__compare_with_later_states(TSQueryCursor *self, uint32_t state_index) {
  uint32_t other_index = state_index + 1;
  if (other_index >= self->states.size) return false;
  QueryState *state = array_get(&self->states, state_index);
  if (!ts_query_cursor__states_are_in_group(state, array_get(&self->states, other_index))) return false;
  if (state->did_leave_root) return false;

  const CaptureList *captures = capture_list_pool_get(&self->capture_list_pool, state->capture_list_id);
  uint32_t end_byte = captures->size > 0 ? ts_node_end_byte(array_back(captures)->node) : UINT32_MAX;

  while (other_index < self->states.size) {
    QueryState *other_state = array_get(&self->states, other_index);
    if (!ts_query_cursor__states_are_in_group(state, other_state)) return false;
    if (other_state->did_leave_root) {
      other_index++;
      continue;
    }

    // States in a group acquire their first capture in tree-traversal order, so the
    // group is ordered by first-capture position. Once `other_state`'s captures begin
    // at or after where `state`'s captures end, `other_state` (and every state after
    // it in the group) is disjoint from `state`: neither can be a capture-subset of
    // the other, so there is nothing to drop and no longest-match alternative to
    // record. Stop scanning `state` against the rest of the group.
    const CaptureList *other_captures =
      capture_list_pool_get(&self->capture_list_pool, other_state->capture_list_id);
    if (other_captures->size > 0 && ts_node_start_byte(array_front(other_captures)->node) >= end_byte) {
      return false;
    }

    bool left_contains_right, right_contains_left;
    ts_query_cursor__compare_captures(
      self,
      state,
      other_state,
      &left_contains_right,
      &right_contains_left
    );
    bool is_same_step = state->step_index == other_state->step_index;
    if (left_contains_right && is_same_step && state->gap <= other_state->gap) {
      LOG(
        "  drop shorter state. pattern: %u, step_index: %u\n",
        state->pattern_index,
        state->step_index
      );
      capture_list_pool_release(&self->capture_list_pool, other_state->capture_list_id);
      array_erase(&self->states, other_index);
      continue;
    }
    if (left_contains_right) {
      other_state->has_in_progress_alternatives = true;
      if (state->did_just_finish) other_state->is_superseded = true;
    }
    if (right_contains_left && is_same_step && other_state->gap <= state->gap) {
      LOG(
        "  drop shorter state. pattern: %u, step_index: %u\n",
        state->pattern_index,
        state->step_index
      );
      capture_list_pool_release(&self->capture_list_pool, state->capture_list_id);
      array_erase(&self->states, state_index);
      return true;
    }
    if (right_contains_left) {
      state->has_in_progress_alternatives = true;
      if (other_state->did_just_finish) state->is_superseded = true;
    }
    other_index++;
  }
  return false;
}

// Compare the states with each other, and move the ones that are at the end of their pattern to
// the list of finished states. Return whether there are any. The result only depends on the
// states, so this is not necessary at a node that did not change any of them.
static bool ts_query_cursor__finish_states(TSQueryCursor *self) {
  bool did_match = false;
  self->did_change_states = false;
  for (uint32_t i = 0; i < self->states.size; i++) {
    array_get(&self->states, i)->has_in_progress_alternatives = false;
  }

  // Order states by capture position, so that comparing a state with the rest of its group can
  // stop once the remaining states are disjoint from it.
  ts_query_cursor__sort_states_by_capture(self);

  uint32_t index = 0;
  while (index < self->states.size) {
    if (array_get(&self->states, index)->dead) {
      array_erase(&self->states, index);
      continue;
    }
    if (ts_query_cursor__compare_with_later_states(self, index)) continue;

    QueryState *state = array_get(&self->states, index);
    LOG(
      "  keep state. pattern: %u, start_depth: %u, step_index: %u, capture_count: %u\n",
      state->pattern_index,
      state->start_depth,
      state->step_index,
      capture_list_pool_get(&self->capture_list_pool, state->capture_list_id)->size
    );
    if (array_get(&self->query->steps, state->step_index)->depth != PATTERN_DONE_MARKER) {
      index++;
      continue;
    }
    if (state->has_in_progress_alternatives) {
      LOG("  defer finishing pattern %u\n", state->pattern_index);
      index++;
      continue;
    }
    LOG("  finish pattern %u\n", state->pattern_index);
    ts_query_cursor__push_finished_state(self, state);
    array_erase(&self->states, index);
    did_match = true;
  }
  return did_match;
}

static inline bool ts_query_cursor__should_descend(
  TSQueryCursor *self,
  bool node_intersects_range
) {

  if (node_intersects_range && self->depth < self->max_start_depth) {
    return true;
  }

  // If there are in-progress matches whose remaining steps occur
  // deeper in the tree, then descend.
  for (uint32_t i = 0; i < self->states.size; i++) {
    QueryState *state = array_get(&self->states, i);
    QueryStep *next_step = array_get(&self->query->steps, state->step_index);
    if (
      next_step->depth != PATTERN_DONE_MARKER &&
      state->start_depth + next_step->depth > self->depth
    ) {
      return true;
    }
  }

  if (self->depth >= self->max_start_depth) {
    return false;
  }

  // If the current node is hidden, then a non-rooted pattern might match
  // one if its roots inside of this node, and match another of its roots
  // as part of a sibling node, so we may need to descend.
  if (!self->on_visible_node) {
    // Descending into a repetition node outside of the range can be
    // expensive, because these nodes can have many visible children.
    // Avoid descending into repetition nodes unless we have already
    // determined that this query can match rootless patterns inside
    // of this type of repetition node.
    Subtree subtree = ts_tree_cursor_current_subtree(&self->cursor);
    if (ts_subtree_is_repetition(subtree)) {
      bool exists;
      uint32_t index;
      array_search_sorted_by(
        &self->query->repeat_symbols_with_rootless_patterns,,
        ts_subtree_symbol(subtree),
        &index,
        &exists
      );
      return exists;
    }

    return true;
  }

  return false;
}

bool range_intersects(const TSRange *a, const TSRange *b) {
  bool is_empty = a->start_byte == a->end_byte;
  return (
    (
      a->end_byte > b->start_byte ||
      (is_empty && a->end_byte == b->start_byte)
    ) &&
    (
      point_gt(a->end_point, b->start_point) ||
      (is_empty && point_eq(a->end_point, b->start_point))
    ) &&
    a->start_byte < b->end_byte &&
    point_lt(a->start_point, b->end_point)
  );
}

bool range_within(const TSRange *a, const TSRange *b) {
  return (
    a->start_byte >= b->start_byte &&
    point_gte(a->start_point, b->start_point) &&
    a->end_byte <= b->end_byte &&
    point_lte(a->end_point, b->end_point)
  );
}

typedef struct {
  TSNode parent_node;
  bool has_parent_node;
  bool parent_intersects_range;
  bool node_intersects_range;
  bool node_intersects_containing_range;
  bool node_within_containing_range;
} QueryCursorRangeCheck;

static inline bool ts_node_intersects_unbounded(TSNode node) {
  uint32_t start_byte = ts_node_start_byte(node);
  uint32_t end_byte = ts_node_end_byte(node);
  if (start_byte >= UINT32_MAX) return false;
  if (end_byte == 0 && start_byte != 0) return false;
  TSPoint start_point = ts_node_start_point(node);
  if (!point_lt(start_point, POINT_MAX)) return false;
  TSPoint end_point = ts_node_end_point(node);
  if (end_point.row == 0 && end_point.column == 0 && start_byte != end_byte) return false;
  return true;
}

static inline TSRange ts_query_cursor__node_range(TSNode node) {
  return (TSRange) {
    .start_point = ts_node_start_point(node),
    .end_point = ts_node_end_point(node),
    .start_byte = ts_node_start_byte(node),
    .end_byte = ts_node_end_byte(node),
  };
}

static inline bool ts_query_cursor__parent_intersects(
  TSQueryCursor *self,
  QueryCursorRangeCheck *check
) {
  if (self->on_visible_node && self->depth == 0) return true;
  uint32_t parent_depth = self->on_visible_node ? self->depth - 1 : self->depth;
  if (self->visible_intersects_valid && parent_depth < 64) {
    return (self->visible_intersects_mask >> parent_depth) & 1ULL;
  }
  check->parent_node = ts_tree_cursor_parent_node(&self->cursor);
  check->has_parent_node = true;
  if (ts_node_is_null(check->parent_node)) return true;
  TSRange range = ts_query_cursor__node_range(check->parent_node);
  return range_intersects(&range, &self->included_range);
}

static inline void ts_query_cursor__record_intersects(
  TSQueryCursor *self,
  bool self_intersects
) {
  if (!self->visible_intersects_valid || !self->on_visible_node || self->depth >= 64) return;
  uint64_t bit = 1ULL << self->depth;
  self->visible_intersects_mask = self_intersects
    ? (self->visible_intersects_mask | bit)
    : (self->visible_intersects_mask & ~bit);
}

static inline QueryCursorRangeCheck ts_query_cursor__check_ranges(
  TSQueryCursor *self,
  TSNode node
) {
  QueryCursorRangeCheck check = {
    .parent_node = { .id = NULL },
    .has_parent_node = false,
    .parent_intersects_range = true,
    .node_intersects_range = true,
    .node_intersects_containing_range = true,
    .node_within_containing_range = true,
  };
  if (self->whole_tree) return check;
  // Parent intersection is independent of the child. Cache it for bounded
  // queries too, and invalidate the mask if the caller changes the range
  // in the middle of a traversal.
  check.parent_intersects_range = ts_query_cursor__parent_intersects(self, &check);
  bool intersects;
  if (!self->has_included_range && !self->has_containing_range) {
    intersects = ts_node_intersects_unbounded(node);
    check.node_intersects_containing_range = intersects;
  } else {
    TSRange range = ts_query_cursor__node_range(node);
    intersects = range_intersects(&range, &self->included_range);
    check.node_intersects_containing_range = range_intersects(&range, &self->containing_range);
    check.node_within_containing_range = range_within(&range, &self->containing_range);
  }
  ts_query_cursor__record_intersects(self, intersects);
  check.node_intersects_range = check.parent_intersects_range && intersects;
  return check;
}

// Single-node patterns cannot fork. With no earlier captures waiting in
// the heap their match order and capture order are both pattern order.
static void ts_query_cursor__write_atoms(
  TSQueryCursor *self, TSNode node, const PatternEntry *patterns
) {
  TSQueryCapture capture = {.node = node};
  TSQueryMatch match = {.captures = &capture};
  for (uint32_t i = 0; i < patterns->atom_count; i++) {
    const PatternEntry *entry = &patterns[i];
    const QueryStep *step = array_get(&self->query->steps, entry->step_index);
    capture.index = step->capture_ids[0];
    match.pattern_index = entry->pattern_index;
    match.id = self->next_state_id++;
    match.capture_count = capture.index != NONE;
    self->write_match(self->write_payload, &match);
  }
}

static inline const PatternEntry *ts_query_cursor__atoms(const TSQueryCursor *self, uint32_t index) {
  const PatternEntry *patterns = array_get(&self->query->pattern_map, index);
  if (!patterns->atom_count || self->query->needs_root_status ||
      self->depth > UINT16_MAX || self->depth > self->max_start_depth ||
      self->capture_list_pool.max_capture_list_count != UINT32_MAX) return NULL;
  // Older states finish first. A sibling pattern at the same depth could
  // interleave with this group and must go through the normal state list.
  if (self->states.size && array_back(&self->states)->start_depth >= self->depth) return NULL;
  return patterns;
}

static inline bool ts_query_cursor__finish_atoms(
  TSQueryCursor *self, TSNode node, const PatternEntry *patterns, bool ordered_captures
) {
  if (!patterns) return false;
  bool can_stream = self->write_match && !self->finished_states.size;
  if (ordered_captures && can_stream) {
    // A pending match can emit an earlier capture. Zero-width nodes also
    // require the capture iterator's stricter range-start check.
    can_stream = !self->states.size && ts_node_start_byte(node) != ts_node_end_byte(node);
  }
  if (can_stream) {
    ts_query_cursor__write_atoms(self, node, patterns);
    return false;
  }
  for (uint32_t i = 0; i < patterns->atom_count; i++) {
    const PatternEntry *entry = &patterns[i];
    QueryState state = {
      .id = UINT32_MAX,
      .pattern_index = entry->pattern_index,
      .step_index = entry->step_index + 1,
      .start_depth = (uint16_t)self->depth,
      .capture_list_id = CAPTURE_LIST_NONE,
    };
    QueryStep *step = array_get(&self->query->steps, entry->step_index);
    if (step->capture_ids[0] != NONE) ts_query_cursor__capture(self, &state, step, node);
    ts_query_cursor__push_finished_state(self, &state);
  }
  return true;
}

static inline bool ts_query_cursor__should_process_visible_node(
  TSQueryCursor *self,
  TSNode node,
  bool node_within_containing_range,
  bool intersects,
  const PatternEntry **atoms,
  TSSymbol *symbol_out,
  uint32_t *pattern_map_index_out,
  bool *has_symbol_patterns_out,
  bool *has_wildcard_patterns_out
) {
  if (!node_within_containing_range || !self->on_visible_node) return false;
  TSSymbol symbol = ts_node_symbol(node);
  bool node_is_error = symbol == ts_builtin_sym_error;
  uint32_t pattern_map_index = 0;
  bool has_symbol_patterns = ts_query__pattern_map_lookup(self->query, symbol, &pattern_map_index);
  bool has_wildcard_patterns = !node_is_error && self->query->wildcard_root_pattern_count > 0;
  if (intersects && has_symbol_patterns) {
    *atoms = ts_query_cursor__atoms(self, pattern_map_index);
    if (*atoms) has_symbol_patterns = false;
  }
  if (self->states.size == 0 && !has_symbol_patterns && !has_wildcard_patterns) return false;
  *symbol_out = symbol;
  *pattern_map_index_out = pattern_map_index;
  *has_symbol_patterns_out = has_symbol_patterns;
  *has_wildcard_patterns_out = has_wildcard_patterns;
  return true;
}

static inline bool ts_query_cursor__parent_is_error(
  TSQueryCursor *self,
  TSNode parent_node,
  bool has_parent_node
) {
  if (!self->query->needs_root_status) return false;
  if (!has_parent_node) {
    parent_node = ts_tree_cursor_parent_node(&self->cursor);
  }
  return (
    !ts_node_is_null(parent_node) &&
    ts_node_symbol(parent_node) == ts_builtin_sym_error
  );
}

// Rooted patterns start with an immediate match. Without a field, a supertype
// or an end anchor, including one moved to the root by skipping an optional
// child, their first step never needs sibling facts.
static inline void ts_query_cursor__status(
  const TSQueryCursor *self,
  TSFieldId *field,
  bool *later,
  bool *later_named,
  bool *same_field,
  TSSymbol *supertypes,
  uint32_t *count
) {
  if (self->states.size || self->query->needs_root_status) {
    ts_tree_cursor_current_status(&self->cursor, field, later, later_named, same_field, supertypes, count);
    return;
  }
  *later = *later_named = *same_field = false;
  *count = 0;
}

// Walk the tree, processing patterns until at least one pattern finishes,
// If one or more patterns finish, return `true` and store their states in the
// `finished_states` array. Multiple patterns can finish on the same node. If
// there are no more matches, return `false`.
static inline bool ts_query_cursor__advance(
  TSQueryCursor *self,
  bool stop_on_definite_step
) {
  bool did_match = false;
  for (;;) {
    if (self->halted) {
      while (self->states.size > 0) {
        QueryState state = array_pop(&self->states);
        capture_list_pool_release(
          &self->capture_list_pool,
          state.capture_list_id
        );
      }
    }

    if (did_match || self->halted) return did_match;

    // Consult the progress callback after a bounded amount of work.
    // Only iterations that do work are charged.
    self->work_count += 1 + self->states.size;
    if (self->work_count >= WORK_PER_QUERY_CALLBACK_CHECK) {
      self->work_count = 0;
      if (self->query_options && self->query_options->progress_callback) {
        self->query_state.current_byte_offset = ts_node_start_byte(ts_tree_cursor_current_node(&self->cursor));
        if (self->query_options->progress_callback(&self->query_state)) {
          // Halt the same way reaching the end of the tree does. The next iteration
          // discards the in-progress states, so only finished matches are returned.
          self->halted = true;
          continue;
        }
      }
    }

    // Exit the current node.
    if (self->ascending) {
      if (self->on_visible_node) {
        LOG(
          "leave node. depth:%u, type:%s\n",
          self->depth,
          ts_node_type(ts_tree_cursor_current_node(&self->cursor))
        );

        // After leaving a node, remove any states that cannot make further progress.
        uint32_t deleted_count = 0;
        for (uint32_t i = 0, n = self->states.size; i < n; i++) {
          QueryState *state = array_get(&self->states, i);
          QueryStep *step = array_get(&self->query->steps, state->step_index);

          // If a state completed its pattern inside of this node, but was deferred from finishing
          // in order to search for longer matches, mark it as finished.
          if (
            step->depth == PATTERN_DONE_MARKER &&
            (state->start_depth > self->depth || self->depth == 0)
          ) {
            LOG("  finish pattern %u\n", state->pattern_index);
            ts_query_cursor__push_finished_state(self, state);
            did_match = true;
            deleted_count++;
          }

          // If a state needed to match something within this node, then remove that state
          // as it has failed to match.
          else if (
            step->depth != PATTERN_DONE_MARKER &&
            (uint32_t)state->start_depth + (uint32_t)step->depth > self->depth
          ) {
            LOG(
              "  failed to match. pattern:%u, step:%u\n",
              state->pattern_index,
              state->step_index
            );
            capture_list_pool_release(
              &self->capture_list_pool,
              state->capture_list_id
            );
            deleted_count++;
          }

          else {
            if (step->depth == PATTERN_DONE_MARKER && state->start_depth == self->depth) {
              state->did_leave_root = array_get(&self->query->patterns, state->pattern_index)->has_single_root;
              self->did_change_states = true;
            }
            if (deleted_count > 0) *array_get(&self->states, i - deleted_count) = *state;
          }
        }
        self->states.size -= deleted_count;
        if (deleted_count > 0) self->did_change_states = true;
      }

      // Leave this node by stepping to its next sibling or to its parent.
      switch (ts_tree_cursor_goto_next_sibling_internal(&self->cursor)) {
        case TreeCursorStepVisible:
          if (!self->on_visible_node) {
            self->depth++;
            self->on_visible_node = true;
          }
          self->ascending = false;
          break;
        case TreeCursorStepHidden:
          if (self->on_visible_node) {
            self->depth--;
            self->on_visible_node = false;
          }
          self->ascending = false;
          break;
        default:
          if (ts_tree_cursor_goto_parent(&self->cursor)) {
            self->depth--;
          } else {
            LOG("halt at root\n");
            self->halted = true;
          }
      }
    }

    // Enter a new node.
    else {
      TSNode node = self->whole_tree && !self->on_visible_node
        ? (TSNode) {0} : ts_tree_cursor_current_node(&self->cursor);
      QueryCursorRangeCheck range_check = ts_query_cursor__check_ranges(self, node);
      TSNode parent_node = range_check.parent_node;
      bool has_parent_node = range_check.has_parent_node;
      bool parent_intersects_range = range_check.parent_intersects_range;
      bool node_intersects_range = range_check.node_intersects_range;
      bool node_intersects_containing_range = range_check.node_intersects_containing_range;
      bool node_within_containing_range = range_check.node_within_containing_range;

      TSSymbol symbol = 0;
      uint32_t pattern_map_index = 0;
      bool has_symbol_patterns = false;
      bool has_wildcard_patterns = false;
      const PatternEntry *atoms = NULL;
      if (ts_query_cursor__should_process_visible_node(
        self,
        node,
        node_within_containing_range,
        node_intersects_range,
        &atoms,
        &symbol,
        &pattern_map_index,
        &has_symbol_patterns,
        &has_wildcard_patterns
      )) {
        bool node_is_error = symbol == ts_builtin_sym_error;
        bool is_named = ts_node_is_named(node);
        bool is_missing = ts_node_is_missing(node);
        bool has_later_siblings;
        bool has_later_named_siblings;
        bool can_have_later_siblings_with_this_field;
        TSFieldId field_id = 0;
        TSSymbol supertypes[8] = {0};
        uint32_t supertype_count = 8;
        ts_query_cursor__status(
          self,
          &field_id,
          &has_later_siblings,
          &has_later_named_siblings,
          &can_have_later_siblings_with_this_field,
          supertypes,
          &supertype_count
        );
        LOG(
          "enter node. depth:%u, type:%s, field:%s, row:%u state_count:%u, finished_state_count:%u\n",
          self->depth,
          ts_node_type(node),
          ts_language_field_name_for_id(self->query->language, field_id),
          ts_node_start_point(node).row,
          self->states.size,
          self->finished_states.size
        );

        bool parent_is_error = (has_symbol_patterns || has_wildcard_patterns)
          ? ts_query_cursor__parent_is_error(self, parent_node, has_parent_node)
          : false;

        // Add new states for any patterns whose root node is a wildcard.
        if (has_wildcard_patterns) {
          for (uint32_t i = 0; i < self->query->wildcard_root_pattern_count; i++) {
            PatternEntry *pattern = array_get(&self->query->pattern_map, i);

            // If this node matches the first step of the pattern, then add a new
            // state at the start of this pattern.
            QueryStep *step = array_get(&self->query->steps, pattern->step_index);
            uint32_t start_depth = self->depth - step->depth;
            if (
              (pattern->is_rooted ?
                node_intersects_range :
                (parent_intersects_range && !parent_is_error)) &&
              (!step->field || field_id == step->field) &&
              (!step->supertype_symbol || supertype_count > 0) &&
              (start_depth <= self->max_start_depth)
            ) {
              ts_query_cursor__add_state(self, pattern);
            }
          }
        }

        // Add new states for any patterns whose root node matches this node.
        if (has_symbol_patterns) {
          uint32_t i = pattern_map_index;
          PatternEntry *pattern = array_get(&self->query->pattern_map, i);

          QueryStep *step = array_get(&self->query->steps, pattern->step_index);
          uint32_t start_depth = self->depth - step->depth;
          do {
            // If this node matches the first step of the pattern, then add a new
            // state at the start of this pattern.
            if (
              (pattern->is_rooted ?
                node_intersects_range :
                (parent_intersects_range && !parent_is_error)) &&
              (!step->field || field_id == step->field) &&
              (start_depth <= self->max_start_depth)
            ) {
              ts_query_cursor__add_state(self, pattern);
            }

            // Advance to the next pattern whose root node matches this node.
            i++;
            if (i == self->query->pattern_map.size) break;
            pattern = array_get(&self->query->pattern_map, i);
            step = array_get(&self->query->steps, pattern->step_index);
          } while (step->symbol == symbol);
        }

        // Update all of the in-progress states with current node.
        for (uint32_t j = 0, copy_count = 0; j < self->states.size; j += 1 + copy_count) {
          QueryState *state = array_get(&self->states, j);
          QueryStep *step = array_get(&self->query->steps, state->step_index);
          state->did_just_finish = false;
          copy_count = 0;

          // Check that the node matches all of the criteria for the next
          // step of the pattern.
          if ((uint32_t)state->start_depth + (uint32_t)step->depth != self->depth) continue;

          // Determine if this node matches this step of the pattern, and also
          // if this node can have later siblings that match this step of the
          // pattern.
          bool node_does_match = false;
          if (step->symbol == WILDCARD_SYMBOL) {
            if (step->is_missing) {
              node_does_match = is_missing;
            } else {
              node_does_match = !node_is_error && (is_named || !step->is_named);
            }
          } else {
            node_does_match = symbol == step->symbol && (!step->is_missing || is_missing);
          }
          bool later_sibling_can_match = has_later_siblings;
          if (state->gap == QueryGapNoNodes || (state->gap == QueryGapAnonymousNodes && is_named)) {
            later_sibling_can_match = false;
          }
          if (step->is_last_child && has_later_named_siblings) {
            node_does_match = false;
          }
          if (step->supertype_symbol) {
            bool has_supertype = false;
            for (uint32_t k = 0; k < supertype_count; k++) {
              if (supertypes[k] == step->supertype_symbol) {
                has_supertype = true;
                break;
              }
            }
            if (!has_supertype) node_does_match = false;
          }
          if (step->field) {
            if (step->field == field_id) {
              if (!can_have_later_siblings_with_this_field) {
                later_sibling_can_match = false;
              }
            } else {
              node_does_match = false;
            }
          }

          if (step->negated_field_list_id) {
            TSFieldId *negated_field_ids = array_get(&self->query->negated_fields, step->negated_field_list_id);
            for (;;) {
              TSFieldId negated_field_id = *negated_field_ids;
              if (negated_field_id) {
                negated_field_ids++;
                if (ts_node_child_by_field_id(node, negated_field_id).id) {
                  node_does_match = false;
                  break;
                }
              } else {
                break;
              }
            }
          }

          // Remove states immediately if it is ever clear that they cannot match.
          if (!node_does_match) {
            if (!later_sibling_can_match) {
              LOG(
                "  discard state. pattern:%u, step:%u\n",
                state->pattern_index,
                state->step_index
              );
              capture_list_pool_release(
                &self->capture_list_pool,
                state->capture_list_id
              );
              array_erase(&self->states, j);
              self->did_change_states = true;
              j--;
            }
            continue;
          }
          self->did_change_states = true;

          // Some patterns can match their root node in multiple ways, capturing different
          // children. If this pattern step could match later children within the same
          // parent, then this query state cannot simply be updated in place. It must be
          // split into two states: one that matches this node, and one which skips over
          // this node, to preserve the possibility of matching later siblings.
          if (later_sibling_can_match && step->tries_later_siblings) {
            QueryState *copy = ts_query_cursor__copy_state(self, &state);
            if (copy) {
              copy->is_retry = true;
              LOG(
                "  split state for capture. pattern:%u, step:%u\n",
                state->pattern_index,
                state->step_index
              );
              copy_count++;
            }
          }

          // If this pattern started with a wildcard, such that the pattern map
          // actually points to the *second* step of the pattern, then check
          // that the node has a parent, and capture the parent node if necessary.
          if (state->needs_parent) {
            TSNode parent = ts_tree_cursor_parent_node(&self->cursor);
            if (ts_node_is_null(parent)) {
              LOG("  missing parent node\n");
              state->dead = true;
            } else {
              state->needs_parent = false;
              QueryStep *skipped_wildcard_step = step;
              do {
                skipped_wildcard_step--;
              } while (skipped_wildcard_step->depth > 0);
              if (skipped_wildcard_step->capture_ids[0] != NONE) {
                LOG("  capture wildcard parent\n");
                ts_query_cursor__capture(
                  self,
                  state,
                  skipped_wildcard_step,
                  parent
                );
              }
            }
          }

          // If the current node is captured in this pattern, add it to the capture list.
          if (step->capture_ids[0] != NONE) {
            ts_query_cursor__capture(self, state, step, node);
          }

          if (state->dead) {
            array_erase(&self->states, j);
            j--;
            continue;
          }

          // Advance this state to the next steps of its pattern.
          bool has_definite_step = false;
          uint32_t step_count = ts_query_cursor__advance_state(
            self,
            j,
            step,
            has_later_named_siblings,
            &has_definite_step
          );
          if (stop_on_definite_step && has_definite_step) did_match = true;
          if (step_count == 0) {
            state = array_get(&self->states, j);
            capture_list_pool_release(&self->capture_list_pool, state->capture_list_id);
            array_erase(&self->states, j);
            j--;
            continue;
          }
          copy_count += step_count - 1;
        }

        if (self->did_change_states && ts_query_cursor__finish_states(self)) did_match = true;
      }

      did_match |= ts_query_cursor__finish_atoms(self, node, atoms, stop_on_definite_step);
      if (node_intersects_containing_range && ts_subtree_visible_child_count(ts_tree_cursor_current_subtree(&self->cursor)) &&
          ts_query_cursor__should_descend(self, node_intersects_range)) {
        switch (ts_tree_cursor_goto_first_child_internal(&self->cursor)) {
          case TreeCursorStepVisible:
            self->depth++;
            self->on_visible_node = true;
            continue;
          case TreeCursorStepHidden:
            self->on_visible_node = false;
            continue;
          default:
            break;
        }
      }

      self->ascending = true;
    }
  }
}

bool ts_query_cursor_next_match(
  TSQueryCursor *self,
  TSQueryMatch *match
) {
  if (self->finished_states.size == 0) {
    if (!ts_query_cursor__advance(self, false)) {
      return false;
    }
  }
  if (self->finished_states_heap_size > 0) {
    ts_query_cursor__heapify_finished_states(self);
  }

  uint32_t state_index = 0;
  if (self->finished_states_heap_size > 0) {
    for (uint32_t i = 1; i < self->finished_states.size; i++) {
      QueryState *state = array_get(&self->finished_states, i);
      QueryState *earliest_state = array_get(&self->finished_states, state_index);
      if (state->heap_insert_order < earliest_state->heap_insert_order) {
        state_index = i;
      }
    }
  }

  QueryState *state = array_get(&self->finished_states, state_index);
  if (state->id == UINT32_MAX) state->id = self->next_state_id++;
  match->id = state->id;
  match->pattern_index = state->pattern_index;
  const CaptureList *captures = capture_list_pool_get(
    &self->capture_list_pool,
    state->capture_list_id
  );
  match->captures = captures->contents;
  match->capture_count = captures->size;
  capture_list_pool_release(&self->capture_list_pool, state->capture_list_id);
  if (self->finished_states_heap_size > 0) {
    finished_state_erase(&self->finished_states, state_index, &self->capture_list_pool);
    self->finished_states_heap_size = self->finished_states.size;
  } else {
    array_erase(&self->finished_states, state_index);
  }
  return true;
}

void ts_query_cursor_set_match_writer(
  TSQueryCursor *self, TSQueryMatchWriter write, void *payload
) {
  self->write_match = write;
  self->write_payload = payload;
}

void ts_query_cursor_remove_match(
  TSQueryCursor *self,
  uint32_t match_id
) {
  if (self->finished_states_heap_size > 0) {
    ts_query_cursor__heapify_finished_states(self);
  }

  for (uint32_t i = 0; i < self->finished_states.size; i++) {
    const QueryState *state = array_get(&self->finished_states, i);
    if (state->id == match_id) {
      capture_list_pool_release(
        &self->capture_list_pool,
        state->capture_list_id
      );
      if (self->finished_states_heap_size > 0) {
        finished_state_erase(&self->finished_states, i, &self->capture_list_pool);
        self->finished_states_heap_size = self->finished_states.size;
      } else {
        array_erase(&self->finished_states, i);
      }
      return;
    }
  }

  // Remove unfinished query states as well to prevent future
  // captures for a match being removed.
  for (uint32_t i = 0; i < self->states.size; i++) {
    const QueryState *state = array_get(&self->states, i);
    if (state->id == match_id) {
      capture_list_pool_release(
        &self->capture_list_pool,
        state->capture_list_id
      );
      array_erase(&self->states, i);
      self->did_change_states = true;
      return;
    }
  }
}

static bool ts_query_cursor__next_capture(
  TSQueryCursor *self,
  TSQueryMatch *match,
  uint32_t *capture_index,
  uint32_t *capture_list_id_out
) {
  // The goal here is to return captures in order, even though they may not
  // be discovered in order, because patterns can overlap. Search for matches
  // until there is a finished capture that is before any unfinished capture.
  for (;;) {
    // Sift any newly pushed finished states into the heap.
    ts_query_cursor__heapify_finished_states(self);

    // First, find the earliest capture in an unfinished match.
    uint32_t first_unfinished_capture_byte;
    uint32_t first_unfinished_pattern_index;
    uint32_t first_unfinished_state_index;
    bool first_unfinished_state_is_definite = false;
    bool found_unfinished_state = ts_query_cursor__first_in_progress_capture(
      self,
      &first_unfinished_state_index,
      &first_unfinished_capture_byte,
      &first_unfinished_pattern_index,
      &first_unfinished_state_is_definite
    );

    // Then find the earliest capture in a finished match. The finished_states
    // array is maintained as a min-heap, so the earliest is always at index 0.
    // Clean up fully-consumed and out-of-range states from the heap root first.
    QueryState *first_finished_state = NULL;
    uint32_t first_finished_capture_byte = first_unfinished_capture_byte;
    uint32_t first_finished_pattern_index = first_unfinished_pattern_index;
    while (self->finished_states.size > 0) {
      QueryState *state = array_get(&self->finished_states, 0);
      const CaptureList *captures = capture_list_pool_get(
        &self->capture_list_pool,
        state->capture_list_id
      );

      // Remove states whose captures are all consumed.
      if (state->consumed_capture_count >= captures->size) {
        capture_list_pool_release(
          &self->capture_list_pool,
          state->capture_list_id
        );
        finished_state_pop(&self->finished_states, &self->capture_list_pool);
        self->finished_states_heap_size = self->finished_states.size;
        continue;
      }

      TSNode node = array_get(captures, state->consumed_capture_count)->node;

      bool node_precedes_range = (
        ts_node_end_byte(node) <= self->included_range.start_byte ||
        point_lte(ts_node_end_point(node), self->included_range.start_point)
      );
      bool node_follows_range = (
        ts_node_start_byte(node) >= self->included_range.end_byte ||
        point_gte(ts_node_start_point(node), self->included_range.end_point)
      );
      bool node_outside_of_range = node_precedes_range || node_follows_range;

      // Skip captures that are outside of the cursor's range.
      if (node_outside_of_range) {
        state->consumed_capture_count++;
        finished_state_sift_down(&self->finished_states, 0, &self->capture_list_pool);
        continue;
      }

      uint32_t node_start_byte = ts_node_start_byte(node);
      if (
        node_start_byte < first_finished_capture_byte ||
        (
          node_start_byte == first_finished_capture_byte &&
          state->pattern_index < first_finished_pattern_index
        )
      ) {
        first_finished_state = state;
        first_finished_capture_byte = node_start_byte;
        first_finished_pattern_index = state->pattern_index;
      }
      break;
    }

    // If there is finished capture that is clearly before any unfinished
    // capture, then return its match, and its capture index. Internally
    // record the fact that the capture has been 'consumed'.
    QueryState *state;
    if (first_finished_state) {
      state = first_finished_state;
    } else if (first_unfinished_state_is_definite) {
      state = array_get(&self->states, first_unfinished_state_index);
    } else {
      state = NULL;
    }

    if (state) {
      if (state->id == UINT32_MAX) state->id = self->next_state_id++;
      match->id = state->id;
      match->pattern_index = state->pattern_index;
      const CaptureList *captures = capture_list_pool_get(
        &self->capture_list_pool,
        state->capture_list_id
      );
      match->captures = captures->contents;
      match->capture_count = captures->size;
      *capture_index = state->consumed_capture_count;
      // A finished single capture carries its entire predicate input.
      // Only multi-capture matches and live prefixes need a chunk chain.
      bool needs_list = captures->size != 1 || state != first_finished_state;
      if (capture_list_id_out && needs_list) *capture_list_id_out = state->capture_list_id;
      state->consumed_capture_count++;
      // If this state is in the finished_states heap, its sort key has changed
      // (next capture is now later in the document). Restore heap order.
      if (state == first_finished_state) {
        finished_state_sift_down(&self->finished_states, 0, &self->capture_list_pool);
      }
      return true;
    }

    if (capture_list_pool_is_empty(&self->capture_list_pool) && found_unfinished_state) {
      LOG(
        "  abandon state. index:%u, pattern:%u, offset:%u.\n",
        first_unfinished_state_index,
        first_unfinished_pattern_index,
        first_unfinished_capture_byte
      );
      capture_list_pool_release(
        &self->capture_list_pool,
        array_get(&self->states, first_unfinished_state_index)->capture_list_id
      );
      array_erase(&self->states, first_unfinished_state_index);
      self->did_change_states = true;
    }

    // If there are no finished matches that are ready to be returned, then
    // continue finding more matches.
    if (
      !ts_query_cursor__advance(self, true) &&
      self->finished_states.size == 0
    ) return false;
  }
}

bool ts_query_cursor_next_capture(
  TSQueryCursor *self,
  TSQueryMatch *match,
  uint32_t *capture_index
) {
  return ts_query_cursor__next_capture(self, match, capture_index, NULL);
}

bool ts_query_cursor_next_capture_chunked(
  TSQueryCursor *self,
  TSQueryMatch *match,
  uint32_t *capture_index,
  uint32_t *chunk_id
) {
  uint32_t capture_list_id = CAPTURE_LIST_NONE;
  if (!ts_query_cursor__next_capture(self, match, capture_index, &capture_list_id)) {
    return false;
  }
  bool needs_chunk = capture_list_id != CAPTURE_LIST_NONE && self->track_capture_chunks &&
    ts_query_cursor__pattern_has_predicates(self, match->pattern_index);
  *chunk_id = needs_chunk
    ? capture_list_pool_freeze_chunk(&self->capture_list_pool, capture_list_id)
    : 0;
  return true;
}

bool ts_query_cursor_get_capture_chunk(
  const TSQueryCursor *self,
  uint32_t chunk_id,
  TSQueryCaptureChunk *out
) {
  if (chunk_id == 0 || chunk_id > self->capture_list_pool.chunks.size) return false;
  const CaptureChunkNode *node = array_get(&self->capture_list_pool.chunks, chunk_id - 1);
  out->parent_id = node->parent_id;
  out->base_len = node->base_len;
  out->total_len = node->total_len;
  return true;
}

bool ts_query_cursor_capture_chunk_is_emitted(
  const TSQueryCursor *self,
  uint32_t chunk_id
) {
  if (chunk_id == 0 || chunk_id > self->capture_list_pool.chunks.size) return true;
  return array_get(&self->capture_list_pool.chunks, chunk_id - 1)->emitted;
}

void ts_query_cursor_mark_capture_chunk_emitted(
  TSQueryCursor *self,
  uint32_t chunk_id
) {
  if (chunk_id == 0 || chunk_id > self->capture_list_pool.chunks.size) return;
  array_get(&self->capture_list_pool.chunks, chunk_id - 1)->emitted = true;
}

void ts_query_cursor_set_max_start_depth(
  TSQueryCursor *self,
  uint32_t max_start_depth
) {
  self->max_start_depth = max_start_depth;
}

#undef LOG
