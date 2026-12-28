#define TS_PACKED_TABLES
static TSStateId ts_primary_state_ids[STATE_COUNT];
#if LANGUAGE_VERSION >= 15
static TSLexerMode ts_lex_modes[STATE_COUNT];
#else
static TSLexMode ts_lex_modes[STATE_COUNT];
#endif
static TSParseActionEntry ts_parse_actions[TS_ACTION_WORDS];
static uint16_t ts_parse_table[LARGE_STATE_COUNT][SYMBOL_COUNT];
#if STATE_COUNT > LARGE_STATE_COUNT
static uint16_t ts_small_parse_table[TS_SMALL_WORDS];
static uint32_t ts_small_parse_table_map[STATE_COUNT - LARGE_STATE_COUNT];
#endif

static uint32_t ts_read_word(const uint8_t **p) {
  uint32_t value = 0, shift = 0;
  uint8_t b;
  do {
    b = *(*p)++;
    value |= (uint32_t)(b & 127) << shift;
    shift += 7;
  } while (b >= 128);
  return value;
}

static uint16_t ts_read_delta(const uint8_t **p, uint16_t previous) {
  uint32_t delta = ts_read_word(p);
  return (uint16_t)(previous + ((delta >> 1) ^ -(delta & 1)));
}

static void ts_unpack_modes(void) {
  const uint8_t *primary = ts_primary, *runs = ts_mode_runs, *ids = ts_mode_ids;
  unsigned i = 0;
  while (i < STATE_COUNT) {
    unsigned mode = ts_read_word(&ids);
    for (unsigned n = ts_read_word(&runs); n; n--) {
      ts_primary_state_ids[i] = (TSStateId)(i - ts_read_word(&primary));
      ts_lex_modes[i++] = ts_modes[mode];
    }
  }
}

static void ts_unpack_action(TSParseAction *action, uint32_t type, const uint8_t **target, uint16_t *last, const uint8_t **reduce) {
  action->type = (uint8_t)(type & 3);
  if (action->type == TSParseActionTypeReduce) {
    action->reduce.symbol = (TSSymbol)ts_read_word(reduce);
    action->reduce.child_count = (uint8_t)ts_read_word(reduce);
    action->reduce.dynamic_precedence = (int16_t)ts_read_word(reduce);
    action->reduce.production_id = (uint16_t)ts_read_word(reduce);
    return;
  }
  if (action->type != TSParseActionTypeShift) return;
  action->shift.extra = type == 4;
  action->shift.repetition = type == 8;
  if (type != 4) action->shift.state = *last = ts_read_delta(target, *last);
}

static void ts_unpack_actions(void) {
  const uint8_t *list = ts_lists, *action = ts_actions, *target = ts_targets, *reduce = ts_reductions;
  uint16_t last = 0;
  unsigned i = 0;
  while (i < TS_ACTION_WORDS) {
    uint32_t tag = ts_read_word(&list);
    ts_parse_actions[i].entry.count = (uint8_t)(tag >> 1);
    ts_parse_actions[i++].entry.reusable = tag & 1;
    for (unsigned n = tag >> 1; n; n--) {
      ts_unpack_action(&ts_parse_actions[i++].action, *action++, &target, &last, &reduce);
    }
  }
}

static void ts_patch(uint16_t *row, const uint8_t **positions, uint32_t count, uint16_t value) {
  unsigned index = 0;
  for (unsigned i = 0; i < count; i++) {
    index += ts_read_word(positions);
    row[index] = value;
  }
}

static void ts_unpack_dense(void) {
  const uint8_t *base = ts_bases, *groups = ts_changes, *values = ts_values;
  const uint8_t *positions = ts_positions, *lengths = ts_lengths;
  for (unsigned i = 0; i < LARGE_STATE_COUNT; i++) {
    unsigned distance = ts_read_word(&base);
    uint16_t *row = ts_parse_table[i];
    if (distance) __builtin_memcpy(row, ts_parse_table[i - distance], sizeof(ts_parse_table[0]));
    for (unsigned n = ts_read_word(&groups); n; n--) {
      ts_patch(row, &positions, ts_read_word(&lengths), (uint16_t)ts_read_word(&values));
    }
  }
}

#if STATE_COUNT > LARGE_STATE_COUNT
static uint16_t *ts_copy_groups(
  uint16_t *out, const uint16_t *base, const uint8_t **deltas, unsigned *bit
) {
  unsigned count = *out++ = *base++;
  for (unsigned j = 0; j < count; j++) {
    unsigned index = (*bit)++;
    bool changed = ts_changed[index / 8] & (1u << (index % 8));
    *out++ = changed ? ts_read_delta(deltas, *base) : *base;
    base++;
    unsigned length = *base + 1;
    __builtin_memcpy(out, base, length * sizeof(*out));
    out += length;
    base += length;
  }
  return out;
}

static uint16_t *ts_unpack_small_row(
  uint16_t *out, unsigned count, const uint8_t **keys, const uint8_t **values,
  const uint8_t **literals, const uint16_t **groups
) {
  *out++ = (uint16_t)count;
  for (unsigned j = 0; j < count; j++) {
    unsigned key = ts_read_word(keys);
    *out++ = (uint16_t)ts_read_word(values);
    const uint16_t *prior = groups[key];
    groups[key] = out;
    unsigned length = *out++ = prior ? *prior++ : (uint16_t)ts_read_word(literals);
    for (unsigned k = 0; k < length; k++) {
      *out++ = prior ? *prior++ : (uint16_t)ts_read_word(literals);
    }
  }
  return out;
}

static void ts_unpack_small(void) {
  const uint8_t *rows = ts_rows, *keys = ts_keys, *values = ts_small_values;
  const uint8_t *literals = ts_literals, *deltas = ts_deltas;
  static const uint16_t *groups[TS_GROUPS + 1];
  uint16_t *out = ts_small_parse_table;
  unsigned bit = 0;
  for (unsigned i = 0; i < STATE_COUNT - LARGE_STATE_COUNT; i++) {
    unsigned tag = ts_read_word(&rows);
    unsigned offset = (unsigned)(out - ts_small_parse_table);
    ts_small_parse_table_map[i] = offset;
    if (!tag) {
      ts_small_parse_table_map[i] = ts_small_parse_table_map[i - ts_read_word(&rows)];
      continue;
    }
    if (tag == 1) {
      unsigned base = ts_small_parse_table_map[i - ts_read_word(&rows)];
      out = ts_copy_groups(out, ts_small_parse_table + base, &deltas, &bit);
      continue;
    }
    out = ts_unpack_small_row(out, tag - 2, &keys, &values, &literals, groups);
  }
}
#endif

static void ts_unpack_tables(void) {
  static bool initialized;
  if (initialized) return;
  ts_unpack_modes();
  ts_unpack_actions();
  ts_unpack_dense();
#if STATE_COUNT > LARGE_STATE_COUNT
  ts_unpack_small();
#endif
  initialized = true;
}
