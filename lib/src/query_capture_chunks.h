#ifndef TREE_SITTER_QUERY_CAPTURE_CHUNKS_H_
#define TREE_SITTER_QUERY_CAPTURE_CHUNKS_H_

#include <stdbool.h>
#include <stdint.h>
#include "tree_sitter/api.h"

typedef struct {
  uint32_t parent_id;
  uint32_t base_len;
  uint32_t total_len;
} TSQueryCaptureChunk;

// Internal batch consumer. The match and its captures are borrowed until
// the callback returns. No cursor operations may be called from it.
typedef void (*TSQueryMatchWriter)(void *, const TSQueryMatch *);
void ts_query_cursor_set_match_writer(TSQueryCursor *, TSQueryMatchWriter, void *);

void ts_query_cursor_enable_capture_chunks(
  TSQueryCursor *self,
  const uint32_t *predicate_mask,
  uint32_t predicate_mask_words
);

void ts_query_cursor_disable_capture_chunks(TSQueryCursor *self);

// A zero chunk id means that this capture can be decoded independently.
bool ts_query_cursor_next_capture_chunked(
  TSQueryCursor *self,
  TSQueryMatch *match,
  uint32_t *capture_index,
  uint32_t *chunk_id
);

bool ts_query_cursor_get_capture_chunk(
  const TSQueryCursor *self,
  uint32_t chunk_id,
  TSQueryCaptureChunk *out
);

bool ts_query_cursor_capture_chunk_is_emitted(
  const TSQueryCursor *self,
  uint32_t chunk_id
);

void ts_query_cursor_mark_capture_chunk_emitted(
  TSQueryCursor *self,
  uint32_t chunk_id
);

#endif // TREE_SITTER_QUERY_CAPTURE_CHUNKS_H_
