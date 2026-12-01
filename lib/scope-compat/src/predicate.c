#include "internal.h"
#include <string.h>

static bool scalar(const char *input, uint32_t length, uint32_t *at, uint32_t *out) {
  uint32_t c = (unsigned char)input[(*at)++];
  if (c < 0x80) { *out = c; return true; }
  if (c < 0xc2 || c > 0xf4) return false;
  uint32_t extra = c < 0xe0 ? 1 : c < 0xf0 ? 2 : 3;
  uint32_t minimum = extra == 1 ? 0x80 : extra == 2 ? 0x800 : 0x10000;
  c &= (1u << (6 - extra)) - 1;
  if (extra > length - *at) return false;
  for (uint32_t i = 0; i < extra; ++i) {
    uint32_t next = (unsigned char)input[(*at)++];
    if ((next & 0xc0) != 0x80) return false;
    c = (c << 6) | (next & 0x3f);
  }
  if (c < minimum || c > 0x10ffff || (c >= 0xd800 && c <= 0xdfff)) return false;
  *out = c;
  return true;
}

uint32_t sc_text_decode(const char *input, uint32_t length, ScText *out) {
  out->text = sc_alloc(length, sizeof *out->text);
  if (!out->text) return SCOPE_COMPAT_NO_MEMORY;
  for (uint32_t i = 0; i < length;) {
    uint32_t c;
    if (!scalar(input, length, &i, &c)) return SCOPE_COMPAT_INVALID;
    if (c <= 0xffff) { out->text[out->length++] = (uint16_t)c; continue; }
    c -= 0x10000;
    out->text[out->length++] = (uint16_t)(0xd800 + (c >> 10));
    out->text[out->length++] = (uint16_t)(0xdc00 + (c & 0x3ff));
  }
  return SCOPE_COMPAT_OK;
}

typedef struct { uint32_t start, end; } ScTextRange;

static ScTextRange node_range(TSNode node) {
  return (ScTextRange){ts_node_start_byte(node) / 2, ts_node_end_byte(node) / 2};
}

static uint32_t range_length(ScTextRange range) {
  return range.end - range.start;
}

static ScTruth compare_literal(const ScSource *source, ScTextRange range, ScText literal, bool positive) {
  if (range_length(range) != literal.length) return !positive;
  if (!literal.length) return positive;
  const uint16_t *units = sc_source_read(source, range.start, range.end);
  if (!units) return SC_PRED_UNKNOWN;
  return (!memcmp(units, literal.text, (size_t)literal.length * 2)) == positive;
}

static ScTruth compare_ranges(const ScSource *source, ScTextRange left, ScTextRange right, bool positive) {
  uint32_t length = range_length(left);
  if (length != range_length(right)) return !positive;
  if (!length) return positive;
  const uint16_t *a = sc_source_read(source, left.start, left.end);
  const uint16_t *b = sc_source_read(source, right.start, right.end);
  if (!a || !b) return SC_PRED_UNKNOWN;
  return (!memcmp(a, b, (size_t)length * 2)) == positive;
}

static ScTruth combine(ScTruth current, ScTruth next, ScTruth decisive) {
  if (current == SC_PRED_UNKNOWN || next == SC_PRED_UNKNOWN) return SC_PRED_UNKNOWN;
  return next == decisive ? next : current;
}

static bool discovery_failed(const ScSource *source) {
  return source->discovery && source->discovery->status != SCOPE_COMPAT_OK;
}

static ScTruth witness(const ScopeCompatPack *p, const ScEquality *op, const TSQueryMatch *match,
                       ScTextRange range, const ScSource *source) {
  const TSQueryPredicateStep *target = &op->arguments[1];
  if (target->type == TSQueryPredicateStepTypeString) {
    return compare_literal(source, range, p->strings[target->value_id], op->positive);
  }
  ScTruth result = SC_PRED_FALSE;
  for (uint32_t i = 0; i < match->capture_count; ++i) {
    if (match->captures[i].index != target->value_id) continue;
    ScTruth next = compare_ranges(source, range, node_range(match->captures[i].node), op->positive);
    result = combine(result, next, SC_PRED_TRUE);
    if (result == SC_PRED_TRUE || discovery_failed(source)) break;
  }
  return result;
}

static ScTruth equality(const ScopeCompatPack *p, const ScEquality *op, const TSQueryMatch *match,
                        const ScSource *source) {
  ScTruth result = !op->any;
  for (uint32_t i = 0; i < match->capture_count; ++i) {
    if (match->captures[i].index != op->capture) continue;
    ScTruth next = witness(p, op, match, node_range(match->captures[i].node), source);
    result = combine(result, next, op->any);
    if (result == op->any || discovery_failed(source)) break;
  }
  return result;
}

static ScTruth membership(const ScopeCompatPack *p, const ScMembership *op, ScTextRange range,
                          const ScSource *source) {
  const uint16_t *units = NULL;
  uint32_t length = range_length(range);
  for (uint32_t i = 1; i < op->count; ++i) {
    ScText literal = p->strings[op->arguments[i].value_id];
    if (literal.length != length) continue;
    if (!length) return op->positive;
    if (!units) units = sc_source_read(source, range.start, range.end);
    if (!units) return SC_PRED_UNKNOWN;
    if (!memcmp(units, literal.text, (size_t)length * 2)) return op->positive;
  }
  return !op->positive;
}

static ScTruth member_match(const ScopeCompatPack *p, const ScMembership *op, const TSQueryMatch *match,
                            const ScSource *source) {
  ScTruth result = SC_PRED_TRUE;
  bool seen = false;
  for (uint32_t i = 0; i < match->capture_count; ++i) {
    if (match->captures[i].index != op->capture) continue;
    seen = true;
    ScTruth next = membership(p, op, node_range(match->captures[i].node), source);
    result = combine(result, next, SC_PRED_FALSE);
    if (result == SC_PRED_FALSE || discovery_failed(source)) break;
  }
  return seen ? result : !op->positive;
}

static bool contains(ScAsciiSet set, uint16_t unit) {
  return unit < 128 && (set.words[unit / 64] & (UINT64_C(1) << (unit % 64)));
}

static bool test_class(const uint16_t *units, uint32_t length, const ScClass *op) {
  if (!contains(op->first, units[0])) return false;
  for (uint32_t i = 1; i < length; ++i) {
    if (!contains(op->tail, units[i])) return false;
  }
  return true;
}

static ScTruth text_test(const ScopeCompatPack *p, const ScPredicate *op, ScTextRange range,
                         const ScSource *source) {
  if (op->kind == SC_PREFIX) {
    ScText literal = p->strings[op->data.prefix.literal];
    if (literal.length > range_length(range)) return !op->data.prefix.positive;
    range.end = range.start + literal.length;
    return compare_literal(source, range, literal, op->data.prefix.positive);
  }
  const ScClass *spec = op->kind == SC_CLASS ? &op->data.text_class : &op->data.text_class_last.body;
  uint32_t length = range_length(range);
  if (!length) return !spec->positive;
  const uint16_t *units = sc_source_read(source, range.start, range.end);
  if (!units) return SC_PRED_UNKNOWN;
  bool accepted = test_class(units, length, spec);
  if (accepted && op->kind == SC_CLASS_LAST) accepted = contains(op->data.text_class_last.last, units[length - 1]);
  return accepted == spec->positive;
}

ScTruth sc_predicate(const ScopeCompatPack *p, const ScPredicate *op, const TSQueryMatch *match,
                     const ScSource *source) {
  if (op->kind == SC_EQ) return equality(p, &op->data.equality, match, source);
  if (op->kind == SC_MEMBERSHIP) return member_match(p, &op->data.membership, match, source);
  uint32_t capture;
  switch (op->kind) {
    case SC_PREFIX: capture = op->data.prefix.capture; break;
    case SC_CLASS: capture = op->data.text_class.capture; break;
    case SC_CLASS_LAST: capture = op->data.text_class_last.body.capture; break;
    default: return SC_PRED_TRUE;
  }
  ScTruth result = SC_PRED_TRUE;
  for (uint32_t i = 0; i < match->capture_count; ++i) {
    if (match->captures[i].index != capture) continue;
    ScTruth next = text_test(p, op, node_range(match->captures[i].node), source);
    result = combine(result, next, SC_PRED_FALSE);
    if (result == SC_PRED_FALSE || discovery_failed(source)) break;
  }
  return result;
}
