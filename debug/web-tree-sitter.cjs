"use strict";
var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __name = (target, value) => __defProp(target, "name", { value, configurable: true });
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// src/index.ts
var index_exports = {};
__export(index_exports, {
  CaptureQuantifier: () => CaptureQuantifier,
  Edit: () => Edit,
  LANGUAGE_VERSION: () => LANGUAGE_VERSION,
  Language: () => Language,
  LookaheadIterator: () => LookaheadIterator,
  MIN_COMPATIBLE_VERSION: () => MIN_COMPATIBLE_VERSION,
  Node: () => Node,
  Parser: () => Parser,
  Query: () => Query,
  TextBuffer: () => TextBuffer,
  Tree: () => Tree,
  TreeCursor: () => TreeCursor,
  heap: () => heap,
  loadExtension: () => loadExtension
});
module.exports = __toCommonJS(index_exports);

// script/import-meta-url.cjs
var importMetaUrl = require("url").pathToFileURL(__filename).href;

// src/edit.ts
var Edit = class {
  static {
    __name(this, "Edit");
  }
  /** The start position of the change. */
  startPosition;
  /** The end position of the change before the edit. */
  oldEndPosition;
  /** The end position of the change after the edit. */
  newEndPosition;
  /** The start index of the change. */
  startIndex;
  /** The end index of the change before the edit. */
  oldEndIndex;
  /** The end index of the change after the edit. */
  newEndIndex;
  constructor({
    startIndex,
    oldEndIndex,
    newEndIndex,
    startPosition,
    oldEndPosition,
    newEndPosition
  }) {
    this.startIndex = startIndex >>> 0;
    this.oldEndIndex = oldEndIndex >>> 0;
    this.newEndIndex = newEndIndex >>> 0;
    this.startPosition = startPosition;
    this.oldEndPosition = oldEndPosition;
    this.newEndPosition = newEndPosition;
  }
  /**
   * Edit a point and index to keep it in-sync with source code that has been edited.
   *
   * This function updates a single point's byte offset and row/column position
   * based on an edit operation. This is useful for editing points without
   * requiring a tree or node instance.
   */
  editPoint(point, index) {
    let newIndex = index;
    const newPoint = { ...point };
    if (index >= this.oldEndIndex) {
      newIndex = this.newEndIndex + (index - this.oldEndIndex);
      const originalRow = point.row;
      newPoint.row = this.newEndPosition.row + (point.row - this.oldEndPosition.row);
      newPoint.column = originalRow === this.oldEndPosition.row ? this.newEndPosition.column + (point.column - this.oldEndPosition.column) : point.column;
    } else if (index > this.startIndex) {
      newIndex = this.newEndIndex;
      newPoint.row = this.newEndPosition.row;
      newPoint.column = this.newEndPosition.column;
    }
    return { point: newPoint, index: newIndex };
  }
  /**
   * Edit a range to keep it in-sync with source code that has been edited.
   *
   * This function updates a range's start and end positions based on an edit
   * operation. This is useful for editing ranges without requiring a tree
   * or node instance.
   */
  editRange(range) {
    const newRange = {
      startIndex: range.startIndex,
      startPosition: { ...range.startPosition },
      endIndex: range.endIndex,
      endPosition: { ...range.endPosition }
    };
    if (range.endIndex >= this.oldEndIndex) {
      if (range.endIndex !== Number.MAX_SAFE_INTEGER) {
        newRange.endIndex = this.newEndIndex + (range.endIndex - this.oldEndIndex);
        newRange.endPosition = {
          row: this.newEndPosition.row + (range.endPosition.row - this.oldEndPosition.row),
          column: range.endPosition.row === this.oldEndPosition.row ? this.newEndPosition.column + (range.endPosition.column - this.oldEndPosition.column) : range.endPosition.column
        };
        if (newRange.endIndex < this.newEndIndex) {
          newRange.endIndex = Number.MAX_SAFE_INTEGER;
          newRange.endPosition = { row: Number.MAX_SAFE_INTEGER, column: Number.MAX_SAFE_INTEGER };
        }
      }
    } else if (range.endIndex > this.startIndex) {
      newRange.endIndex = this.startIndex;
      newRange.endPosition = { ...this.startPosition };
    }
    if (range.startIndex >= this.oldEndIndex) {
      newRange.startIndex = this.newEndIndex + (range.startIndex - this.oldEndIndex);
      newRange.startPosition = {
        row: this.newEndPosition.row + (range.startPosition.row - this.oldEndPosition.row),
        column: range.startPosition.row === this.oldEndPosition.row ? this.newEndPosition.column + (range.startPosition.column - this.oldEndPosition.column) : range.startPosition.column
      };
      if (newRange.startIndex < this.newEndIndex) {
        newRange.startIndex = Number.MAX_SAFE_INTEGER;
        newRange.startPosition = { row: Number.MAX_SAFE_INTEGER, column: Number.MAX_SAFE_INTEGER };
      }
    } else if (range.startIndex > this.startIndex) {
      newRange.startIndex = this.startIndex;
      newRange.startPosition = { ...this.startPosition };
    }
    return newRange;
  }
};

// src/constants.ts
var SIZE_OF_SHORT = 2;
var SIZE_OF_INT = 4;
var SIZE_OF_CURSOR = 4 * SIZE_OF_INT;
var SIZE_OF_NODE = 5 * SIZE_OF_INT;
var SIZE_OF_POINT = 2 * SIZE_OF_INT;
var SIZE_OF_RANGE = 2 * SIZE_OF_INT + 2 * SIZE_OF_POINT;
var ZERO_POINT = { row: 0, column: 0 };
var INTERNAL = /* @__PURE__ */ Symbol("INTERNAL");
function assertInternal(x) {
  if (x !== INTERNAL) throw new Error("Illegal constructor");
}
__name(assertInternal, "assertInternal");
function isPoint(point) {
  return !!point && typeof point.row === "number" && typeof point.column === "number";
}
__name(isPoint, "isPoint");
function setModule(module2) {
  C = module2;
}
__name(setModule, "setModule");
var C;

// src/finalization_registry.ts
function newFinalizer(handler) {
  try {
    return new FinalizationRegistry(handler);
  } catch (e) {
    console.error("Unsupported FinalizationRegistry:", e);
    return;
  }
}
__name(newFinalizer, "newFinalizer");

// src/lookahead_iterator.ts
var finalizer = newFinalizer((address) => {
  C._ts_lookahead_iterator_delete(address);
});
var LookaheadIterator = class {
  static {
    __name(this, "LookaheadIterator");
  }
  /** @internal */
  [0] = 0;
  // Internal handle for Wasm
  /** @internal */
  language;
  /** @internal */
  positioned = false;
  /** @internal */
  constructor(internal, address, language) {
    assertInternal(internal);
    this[0] = address;
    this.language = language;
    finalizer?.register(this, address, this);
  }
  /**
   * Get the current symbol of the lookahead iterator.
   *
   * Returns `null` if the iterator is not positioned on a symbol:
   *
   * - Before the first iteration step
   * - After the iterator is exhausted
   * - After a {@link reset} or {@link resetState} call
   */
  get currentTypeId() {
    return this.positioned ? C._ts_lookahead_iterator_current_symbol(this[0]) : null;
  }
  /**
   * Get the current symbol name of the lookahead iterator.
   *
   * Returns `null` if the iterator is not positioned on a symbol.
   */
  get currentType() {
    const id = this.currentTypeId;
    if (id === null) return null;
    return this.language.types[id] ?? C.UTF8ToString(C._ts_language_symbol_name(this.language[0], id));
  }
  /** Delete the lookahead iterator, freeing its resources. */
  delete() {
    finalizer?.unregister(this);
    C._ts_lookahead_iterator_delete(this[0]);
    this[0] = 0;
  }
  /**
   * Reset the lookahead iterator.
   *
   * This returns `true` if the language was set successfully and `false`
   * otherwise.
   */
  reset(language, stateId) {
    if (C._ts_lookahead_iterator_reset(this[0], language[0], stateId)) {
      this.language = language;
      this.positioned = false;
      return true;
    }
    return false;
  }
  /**
   * Reset the lookahead iterator to another state.
   *
   * This returns `true` if the iterator was reset to the given state and
   * `false` otherwise.
   */
  resetState(stateId) {
    if (!C._ts_lookahead_iterator_reset_state(this[0], stateId)) return false;
    this.positioned = false;
    return true;
  }
  /**
   * Returns an iterator that iterates over the symbols of the lookahead iterator.
   *
   * The iterator will yield the current symbol name as a string for each step
   * until there are no more symbols to iterate over.
   */
  [Symbol.iterator]() {
    return {
      next: /* @__PURE__ */ __name(() => {
        this.positioned = Boolean(C._ts_lookahead_iterator_next(this[0]));
        const value = this.currentType;
        return value === null ? { done: true, value: "" } : { done: false, value };
      }, "next")
    };
  }
};

// src/tree.ts
function getText(tree, startIndex, endIndex, startPosition) {
  const length = endIndex - startIndex;
  let result = tree.textCallback(startIndex, startPosition, endIndex);
  if (result) {
    startIndex += result.length;
    while (startIndex < endIndex) {
      const string = tree.textCallback(startIndex, startPosition, endIndex);
      if (string && string.length > 0) {
        startIndex += string.length;
        result += string;
      } else {
        break;
      }
    }
    if (startIndex > endIndex) {
      result = result.slice(0, length);
    }
  }
  return result ?? "";
}
__name(getText, "getText");
var finalizer2 = newFinalizer((address) => {
  C._ts_tree_delete(address);
});
var Tree = class _Tree {
  static {
    __name(this, "Tree");
  }
  /** @internal */
  [0] = 0;
  // Internal handle for Wasm
  /** @internal */
  textCallback;
  /** The language that was used to parse the syntax tree. */
  language;
  /** @internal */
  constructor(internal, address, language, textCallback) {
    assertInternal(internal);
    this[0] = address;
    this.language = language;
    this.textCallback = textCallback;
    finalizer2?.register(this, address, this);
  }
  /** Create a shallow copy of the syntax tree. This is very fast. */
  copy() {
    const address = C._ts_tree_copy(this[0]);
    return new _Tree(INTERNAL, address, this.language, this.textCallback);
  }
  /** Delete the syntax tree, freeing its resources. */
  delete() {
    C._ts_tree_delete(this[0]);
    finalizer2?.unregister(this);
    this[0] = 0;
  }
  /** Get the root node of the syntax tree. */
  get rootNode() {
    C._ts_tree_root_node_wasm(this[0]);
    return unmarshalNode(this);
  }
  /**
   * Get the root node of the syntax tree, but with its position shifted
   * forward by the given offset.
   */
  rootNodeWithOffset(offsetBytes, offsetExtent) {
    const address = TRANSFER_BUFFER + SIZE_OF_NODE;
    C.setValue(address, offsetBytes, "i32");
    marshalPoint(address + SIZE_OF_INT, offsetExtent);
    C._ts_tree_root_node_with_offset_wasm(this[0]);
    return unmarshalNode(this);
  }
  /**
   * Edit the syntax tree to keep it in sync with source code that has been
   * edited.
   *
   * You must describe the edit both in terms of byte offsets and in terms of
   * row/column coordinates.
   */
  edit(edit) {
    marshalEdit(edit);
    C._ts_tree_edit_wasm(this[0]);
  }
  /** Create a new {@link TreeCursor} starting from the root of the tree. */
  walk() {
    return this.rootNode.walk();
  }
  /**
   * Compare this old edited syntax tree to a new syntax tree representing
   * the same document, returning a sequence of ranges whose syntactic
   * structure has changed.
   *
   * For this to work correctly, this syntax tree must have been edited such
   * that its ranges match up to the new tree. Generally, you'll want to
   * call this method right after calling one of the [`Parser::parse`]
   * functions. Call it on the old tree that was passed to parse, and
   * pass the new tree that was returned from `parse`.
   */
  getChangedRanges(other) {
    if (!(other instanceof _Tree)) {
      throw new TypeError("Argument must be a Tree");
    }
    C._ts_tree_get_changed_ranges_wasm(this[0], other[0]);
    const count = C.getValue(TRANSFER_BUFFER, "i32");
    const buffer = C.getValue(TRANSFER_BUFFER + SIZE_OF_INT, "i32");
    const result = new Array(count);
    if (count > 0) {
      let address = buffer;
      for (let i = 0; i < count; i++) {
        result[i] = unmarshalRange(address);
        address += SIZE_OF_RANGE;
      }
      C._free(buffer);
    }
    return result;
  }
  /** Get the included ranges that were used to parse the syntax tree. */
  getIncludedRanges() {
    C._ts_tree_included_ranges_wasm(this[0]);
    const count = C.getValue(TRANSFER_BUFFER, "i32");
    const buffer = C.getValue(TRANSFER_BUFFER + SIZE_OF_INT, "i32");
    const result = new Array(count);
    if (count > 0) {
      let address = buffer;
      for (let i = 0; i < count; i++) {
        result[i] = unmarshalRange(address);
        address += SIZE_OF_RANGE;
      }
      C._free(buffer);
    }
    return result;
  }
};

// src/tree_cursor.ts
var finalizer3 = newFinalizer((handles) => {
  marshalTreeCursor({ handles });
  C._ts_tree_cursor_delete_wasm(0);
});
var TreeCursor = class _TreeCursor {
  static {
    __name(this, "TreeCursor");
  }
  /** @internal */
  handles = [0, 0, 0, 0];
  // Internal handles for Wasm, shared with the finalizer.
  /** @internal */
  tree;
  /** @internal */
  constructor(internal, tree) {
    assertInternal(internal);
    this.tree = tree;
    unmarshalTreeCursor(this);
    finalizer3?.register(this, this.handles, this);
  }
  /** Creates a deep copy of the tree cursor. This allocates new memory. */
  copy() {
    marshalTreeCursor(this);
    C._ts_tree_cursor_copy_wasm(this.tree[0]);
    return new _TreeCursor(INTERNAL, this.tree);
  }
  /** Delete the tree cursor, freeing its resources. */
  delete() {
    finalizer3?.unregister(this);
    marshalTreeCursor(this);
    C._ts_tree_cursor_delete_wasm(this.tree[0]);
    this.handles.fill(0);
  }
  /** Get the tree cursor's current {@link Node}. */
  get currentNode() {
    marshalTreeCursor(this);
    C._ts_tree_cursor_current_node_wasm(this.tree[0]);
    return unmarshalNode(this.tree);
  }
  /**
   * Get the numerical field id of this tree cursor's current node.
   *
   * See also {@link TreeCursor#currentFieldName}.
   */
  get currentFieldId() {
    marshalTreeCursor(this);
    return C._ts_tree_cursor_current_field_id_wasm(this.tree[0]);
  }
  /** Get the field name of this tree cursor's current node. */
  get currentFieldName() {
    return this.tree.language.fields[this.currentFieldId];
  }
  /**
   * Get the depth of the cursor's current node relative to the original
   * node that the cursor was constructed with.
   */
  get currentDepth() {
    marshalTreeCursor(this);
    return C._ts_tree_cursor_current_depth_wasm(this.tree[0]);
  }
  /**
   * Get the index of the cursor's current node out of all of the
   * descendants of the original node that the cursor was constructed with.
   */
  get currentDescendantIndex() {
    marshalTreeCursor(this);
    return C._ts_tree_cursor_current_descendant_index_wasm(this.tree[0]);
  }
  /** Get the type of the cursor's current node. */
  get nodeType() {
    return this.tree.language.types[this.nodeTypeId] || "ERROR";
  }
  /** Get the type id of the cursor's current node. */
  get nodeTypeId() {
    marshalTreeCursor(this);
    return C._ts_tree_cursor_current_node_type_id_wasm(this.tree[0]);
  }
  /** Get the state id of the cursor's current node. */
  get nodeStateId() {
    marshalTreeCursor(this);
    return C._ts_tree_cursor_current_node_state_id_wasm(this.tree[0]);
  }
  /** Get the id of the cursor's current node. */
  get nodeId() {
    marshalTreeCursor(this);
    return C._ts_tree_cursor_current_node_id_wasm(this.tree[0]);
  }
  /**
   * Check if the cursor's current node is *named*.
   *
   * Named nodes correspond to named rules in the grammar, whereas
   * *anonymous* nodes correspond to string literals in the grammar.
   */
  get nodeIsNamed() {
    marshalTreeCursor(this);
    return C._ts_tree_cursor_current_node_is_named_wasm(this.tree[0]) === 1;
  }
  /**
   * Check if the cursor's current node is *missing*.
   *
   * Missing nodes are inserted by the parser in order to recover from
   * certain kinds of syntax errors.
   */
  get nodeIsMissing() {
    marshalTreeCursor(this);
    return C._ts_tree_cursor_current_node_is_missing_wasm(this.tree[0]) === 1;
  }
  /** Get the string content of the cursor's current node. */
  get nodeText() {
    marshalTreeCursor(this);
    const startIndex = C._ts_tree_cursor_start_index_wasm(this.tree[0]);
    const endIndex = C._ts_tree_cursor_end_index_wasm(this.tree[0]);
    C._ts_tree_cursor_start_position_wasm(this.tree[0]);
    const startPosition = unmarshalPoint(TRANSFER_BUFFER);
    return getText(this.tree, startIndex, endIndex, startPosition);
  }
  /** Get the start position of the cursor's current node. */
  get startPosition() {
    marshalTreeCursor(this);
    C._ts_tree_cursor_start_position_wasm(this.tree[0]);
    return unmarshalPoint(TRANSFER_BUFFER);
  }
  /** Get the end position of the cursor's current node. */
  get endPosition() {
    marshalTreeCursor(this);
    C._ts_tree_cursor_end_position_wasm(this.tree[0]);
    return unmarshalPoint(TRANSFER_BUFFER);
  }
  /** Get the start index of the cursor's current node. */
  get startIndex() {
    marshalTreeCursor(this);
    return C._ts_tree_cursor_start_index_wasm(this.tree[0]);
  }
  /** Get the end index of the cursor's current node. */
  get endIndex() {
    marshalTreeCursor(this);
    return C._ts_tree_cursor_end_index_wasm(this.tree[0]);
  }
  /**
   * Move this cursor to the first child of its current node.
   *
   * This returns `true` if the cursor successfully moved, and returns
   * `false` if there were no children.
   */
  gotoFirstChild() {
    marshalTreeCursor(this);
    const result = C._ts_tree_cursor_goto_first_child_wasm(this.tree[0]);
    unmarshalTreeCursor(this);
    return result === 1;
  }
  /**
   * Move this cursor to the last child of its current node.
   *
   * This returns `true` if the cursor successfully moved, and returns
   * `false` if there were no children.
   *
   * Note that this function may be slower than
   * {@link TreeCursor#gotoFirstChild} because it needs to
   * iterate through all the children to compute the child's position.
   */
  gotoLastChild() {
    marshalTreeCursor(this);
    const result = C._ts_tree_cursor_goto_last_child_wasm(this.tree[0]);
    unmarshalTreeCursor(this);
    return result === 1;
  }
  /**
   * Move this cursor to the parent of its current node.
   *
   * This returns `true` if the cursor successfully moved, and returns
   * `false` if there was no parent node (the cursor was already on the
   * root node).
   *
   * Note that the node the cursor was constructed with is considered the root
   * of the cursor, and the cursor cannot walk outside this node.
   */
  gotoParent() {
    marshalTreeCursor(this);
    const result = C._ts_tree_cursor_goto_parent_wasm(this.tree[0]);
    unmarshalTreeCursor(this);
    return result === 1;
  }
  /**
   * Move this cursor to the next sibling of its current node.
   *
   * This returns `true` if the cursor successfully moved, and returns
   * `false` if there was no next sibling node.
   *
   * Note that the node the cursor was constructed with is considered the root
   * of the cursor, and the cursor cannot walk outside this node.
   */
  gotoNextSibling() {
    marshalTreeCursor(this);
    const result = C._ts_tree_cursor_goto_next_sibling_wasm(this.tree[0]);
    unmarshalTreeCursor(this);
    return result === 1;
  }
  /**
   * Move this cursor to the previous sibling of its current node.
   *
   * This returns `true` if the cursor successfully moved, and returns
   * `false` if there was no previous sibling node.
   *
   * Note that this function may be slower than
   * {@link TreeCursor#gotoNextSibling} due to how node
   * positions are stored. In the worst case, this will need to iterate
   * through all the children up to the previous sibling node to recalculate
   * its position. Also note that the node the cursor was constructed with is
   * considered the root of the cursor, and the cursor cannot walk outside this node.
   */
  gotoPreviousSibling() {
    marshalTreeCursor(this);
    const result = C._ts_tree_cursor_goto_previous_sibling_wasm(this.tree[0]);
    unmarshalTreeCursor(this);
    return result === 1;
  }
  /**
   * Move the cursor to the node that is the nth descendant of
   * the original node that the cursor was constructed with, where
   * zero represents the original node itself.
   */
  gotoDescendant(goalDescendantIndex) {
    marshalTreeCursor(this);
    C._ts_tree_cursor_goto_descendant_wasm(this.tree[0], goalDescendantIndex);
    unmarshalTreeCursor(this);
  }
  /**
   * Move this cursor to the first child of its current node that contains or
   * starts after the given document-relative UTF-16 code unit index.
   *
   * This returns `true` if the cursor successfully moved to a child node, and returns
   * `false` if no such child was found.
   */
  gotoFirstChildForIndex(goalIndex) {
    marshalTreeCursor(this);
    C.setValue(TRANSFER_BUFFER + SIZE_OF_CURSOR, goalIndex, "i32");
    const result = C._ts_tree_cursor_goto_first_child_for_index_wasm(this.tree[0]);
    unmarshalTreeCursor(this);
    return result === 1;
  }
  /**
   * Move this cursor to the first child of its current node that contains or
   * starts after the given document-relative position. Columns count UTF-16 code units.
   *
   * This returns `true` if the cursor successfully moved to a child node, and returns
   * `false` if no such child was found.
   */
  gotoFirstChildForPosition(goalPosition) {
    marshalTreeCursor(this);
    marshalPoint(TRANSFER_BUFFER + SIZE_OF_CURSOR, goalPosition);
    const result = C._ts_tree_cursor_goto_first_child_for_position_wasm(this.tree[0]);
    unmarshalTreeCursor(this);
    return result === 1;
  }
  /**
   * Re-initialize this tree cursor to start at the original node that the
   * cursor was constructed with.
   */
  reset(node) {
    marshalNode(node);
    marshalTreeCursor(this, TRANSFER_BUFFER + SIZE_OF_NODE);
    C._ts_tree_cursor_reset_wasm(node.tree[0]);
    unmarshalTreeCursor(this);
    this.tree = node.tree;
  }
  /**
   * Re-initialize a tree cursor to the same position as another cursor.
   *
   * Unlike {@link TreeCursor#reset}, this will not lose parent
   * information and allows reusing already created cursors.
   */
  resetTo(cursor) {
    marshalTreeCursor(this, TRANSFER_BUFFER);
    marshalTreeCursor(cursor, TRANSFER_BUFFER + SIZE_OF_CURSOR);
    C._ts_tree_cursor_reset_to_wasm(this.tree[0], cursor.tree[0]);
    unmarshalTreeCursor(this);
    this.tree = cursor.tree;
  }
};

// src/node.ts
var Node = class {
  static {
    __name(this, "Node");
  }
  /** @internal */
  // @ts-expect-error: never read
  [0] = 0;
  // Internal handle for Wasm
  /** @internal */
  _children;
  /** @internal */
  _namedChildren;
  /** @internal */
  constructor(internal, {
    id,
    tree,
    startIndex,
    startPosition,
    other
  }) {
    assertInternal(internal);
    this[0] = other;
    this.id = id;
    this.tree = tree;
    this.startIndex = startIndex;
    this.startPosition = startPosition;
  }
  /**
   * The numeric id for this node that is unique.
   *
   * Within a given syntax tree, no two nodes have the same id. However:
   *
   * * If a new tree is created based on an older tree, and a node from the old tree is reused in
   *   the process, then that node will have the same id in both trees.
   *
   * * A node not marked as having changes does not guarantee it was reused.
   *
   * * If a node is marked as having changed in the old tree, it will not be reused.
   */
  id;
  /** The byte index where this node starts. */
  startIndex;
  /** The position where this node starts. */
  startPosition;
  /** The tree that this node belongs to. */
  tree;
  /** Get this node's type as a numerical id. */
  get typeId() {
    marshalNode(this);
    return C._ts_node_symbol_wasm(this.tree[0]);
  }
  /**
   * Get the node's type as a numerical id as it appears in the grammar,
   * ignoring aliases.
   */
  get grammarId() {
    marshalNode(this);
    return C._ts_node_grammar_symbol_wasm(this.tree[0]);
  }
  /** Get this node's type as a string. */
  get type() {
    return this.tree.language.types[this.typeId] || "ERROR";
  }
  /**
   * Get this node's symbol name as it appears in the grammar, ignoring
   * aliases as a string.
   */
  get grammarType() {
    return this.tree.language.types[this.grammarId] || "ERROR";
  }
  /**
   * Check if this node is *named*.
   *
   * Named nodes correspond to named rules in the grammar, whereas
   * *anonymous* nodes correspond to string literals in the grammar.
   */
  get isNamed() {
    marshalNode(this);
    return C._ts_node_is_named_wasm(this.tree[0]) === 1;
  }
  /**
   * Check if this node is *extra*.
   *
   * Extra nodes represent things like comments, which are not required
   * by the grammar, but can appear anywhere.
   */
  get isExtra() {
    marshalNode(this);
    return C._ts_node_is_extra_wasm(this.tree[0]) === 1;
  }
  /**
   * Check if this node represents a syntax error.
   *
   * Syntax errors represent parts of the code that could not be incorporated
   * into a valid syntax tree.
   */
  get isError() {
    marshalNode(this);
    return C._ts_node_is_error_wasm(this.tree[0]) === 1;
  }
  /**
   * Check if this node is *missing*.
   *
   * Missing nodes are inserted by the parser in order to recover from
   * certain kinds of syntax errors.
   */
  get isMissing() {
    marshalNode(this);
    return C._ts_node_is_missing_wasm(this.tree[0]) === 1;
  }
  /** Check if this node has been edited. */
  get hasChanges() {
    marshalNode(this);
    return C._ts_node_has_changes_wasm(this.tree[0]) === 1;
  }
  /**
   * Check if this node represents a syntax error or contains any syntax
   * errors anywhere within it.
   */
  get hasError() {
    marshalNode(this);
    return C._ts_node_has_error_wasm(this.tree[0]) === 1;
  }
  /** Get the byte index where this node ends. */
  get endIndex() {
    marshalNode(this);
    return C._ts_node_end_index_wasm(this.tree[0]);
  }
  /** Get the position where this node ends. */
  get endPosition() {
    marshalNode(this);
    C._ts_node_end_point_wasm(this.tree[0]);
    return unmarshalPoint(TRANSFER_BUFFER);
  }
  /** Get the string content of this node. */
  get text() {
    return getText(this.tree, this.startIndex, this.endIndex, this.startPosition);
  }
  /** Get this node's parse state. */
  get parseState() {
    marshalNode(this);
    return C._ts_node_parse_state_wasm(this.tree[0]);
  }
  /** Get the parse state after this node. */
  get nextParseState() {
    marshalNode(this);
    return C._ts_node_next_parse_state_wasm(this.tree[0]);
  }
  /** Check if this node is equal to another node. */
  equals(other) {
    return this.tree === other.tree && this.id === other.id;
  }
  /**
   * Get the node's child at the given index, where zero represents the first child.
   *
   * This method is fairly fast, but its cost is technically log(n), so if
   * you might be iterating over a long list of children, you should use
   * {@link Node#children} instead.
   */
  child(index) {
    marshalNode(this);
    C._ts_node_child_wasm(this.tree[0], index);
    return unmarshalNode(this.tree);
  }
  /**
   * Get this node's *named* child at the given index.
   *
   * See also {@link Node#isNamed}.
   * This method is fairly fast, but its cost is technically log(n), so if
   * you might be iterating over a long list of children, you should use
   * {@link Node#namedChildren} instead.
   */
  namedChild(index) {
    marshalNode(this);
    C._ts_node_named_child_wasm(this.tree[0], index);
    return unmarshalNode(this.tree);
  }
  /**
   * Get this node's child with the given numerical field id.
   *
   * See also {@link Node#childForFieldName}. You can
   * convert a field name to an id using {@link Language#fieldIdForName}.
   */
  childForFieldId(fieldId) {
    marshalNode(this);
    C._ts_node_child_by_field_id_wasm(this.tree[0], fieldId);
    return unmarshalNode(this.tree);
  }
  /**
   * Get the first child with the given field name.
   *
   * If multiple children may have the same field name, access them using
   * {@link Node#childrenForFieldName}.
   */
  childForFieldName(fieldName) {
    const fieldId = this.tree.language.fields.indexOf(fieldName);
    if (fieldId !== -1) return this.childForFieldId(fieldId);
    return null;
  }
  /** Get the field name of this node's child at the given index. */
  fieldNameForChild(index) {
    marshalNode(this);
    const address = C._ts_node_field_name_for_child_wasm(this.tree[0], index);
    if (!address) return null;
    return C.AsciiToString(address);
  }
  /** Get the field name of this node's named child at the given index. */
  fieldNameForNamedChild(index) {
    marshalNode(this);
    const address = C._ts_node_field_name_for_named_child_wasm(this.tree[0], index);
    if (!address) return null;
    return C.AsciiToString(address);
  }
  /**
   * Get an array of this node's children with a given field name.
   *
   * See also {@link Node#children}.
   */
  childrenForFieldName(fieldName) {
    const fieldId = this.tree.language.fields.indexOf(fieldName);
    if (fieldId !== -1 && fieldId !== 0) return this.childrenForFieldId(fieldId);
    return [];
  }
  /**
    * Get an array of this node's children with a given field id.
    *
    * See also {@link Node#childrenForFieldName}.
    */
  childrenForFieldId(fieldId) {
    marshalNode(this);
    C._ts_node_children_by_field_id_wasm(this.tree[0], fieldId);
    const count = C.getValue(TRANSFER_BUFFER, "i32");
    const buffer = C.getValue(TRANSFER_BUFFER + SIZE_OF_INT, "i32");
    const result = new Array(count);
    if (count > 0) {
      let address = buffer;
      for (let i = 0; i < count; i++) {
        result[i] = unmarshalNode(this.tree, address);
        address += SIZE_OF_NODE;
      }
      C._free(buffer);
    }
    return result;
  }
  /** Get the node's first child that contains or starts after the given byte offset. */
  firstChildForIndex(index) {
    marshalNode(this);
    const address = TRANSFER_BUFFER + SIZE_OF_NODE;
    C.setValue(address, index, "i32");
    C._ts_node_first_child_for_byte_wasm(this.tree[0]);
    return unmarshalNode(this.tree);
  }
  /** Get the node's first named child that contains or starts after the given byte offset. */
  firstNamedChildForIndex(index) {
    marshalNode(this);
    const address = TRANSFER_BUFFER + SIZE_OF_NODE;
    C.setValue(address, index, "i32");
    C._ts_node_first_named_child_for_byte_wasm(this.tree[0]);
    return unmarshalNode(this.tree);
  }
  /** Get this node's number of children. */
  get childCount() {
    marshalNode(this);
    return C._ts_node_child_count_wasm(this.tree[0]);
  }
  /**
   * Get this node's number of *named* children.
   *
   * See also {@link Node#isNamed}.
   */
  get namedChildCount() {
    marshalNode(this);
    return C._ts_node_named_child_count_wasm(this.tree[0]);
  }
  /** Get this node's first child. */
  get firstChild() {
    return this.child(0);
  }
  /**
   * Get this node's first named child.
   *
   * See also {@link Node#isNamed}.
   */
  get firstNamedChild() {
    return this.namedChild(0);
  }
  /** Get this node's last child. */
  get lastChild() {
    return this.child(this.childCount - 1);
  }
  /**
   * Get this node's last named child.
   *
   * See also {@link Node#isNamed}.
   */
  get lastNamedChild() {
    return this.namedChild(this.namedChildCount - 1);
  }
  /**
   * Iterate over this node's children.
   *
   * If you're walking the tree recursively, you may want to use the
   * {@link TreeCursor} APIs directly instead.
   */
  get children() {
    if (!this._children) {
      marshalNode(this);
      C._ts_node_children_wasm(this.tree[0]);
      const count = C.getValue(TRANSFER_BUFFER, "i32");
      const buffer = C.getValue(TRANSFER_BUFFER + SIZE_OF_INT, "i32");
      this._children = new Array(count);
      if (count > 0) {
        let address = buffer;
        for (let i = 0; i < count; i++) {
          this._children[i] = unmarshalNode(this.tree, address);
          address += SIZE_OF_NODE;
        }
        C._free(buffer);
      }
    }
    return this._children;
  }
  /**
   * Iterate over this node's named children.
   *
   * See also {@link Node#children}.
   */
  get namedChildren() {
    if (!this._namedChildren) {
      marshalNode(this);
      C._ts_node_named_children_wasm(this.tree[0]);
      const count = C.getValue(TRANSFER_BUFFER, "i32");
      const buffer = C.getValue(TRANSFER_BUFFER + SIZE_OF_INT, "i32");
      this._namedChildren = new Array(count);
      if (count > 0) {
        let address = buffer;
        for (let i = 0; i < count; i++) {
          this._namedChildren[i] = unmarshalNode(this.tree, address);
          address += SIZE_OF_NODE;
        }
        C._free(buffer);
      }
    }
    return this._namedChildren;
  }
  /**
   * Get the descendants of this node that are the given type, or in the given types array.
   *
   * The types array should contain node type strings, which can be retrieved from {@link Language#types}.
   *
   * Additionally, a `startPosition` and `endPosition` can be passed in to restrict the search to a byte range.
   */
  descendantsOfType(types, startPosition = ZERO_POINT, endPosition = ZERO_POINT) {
    if (!Array.isArray(types)) types = [types];
    const symbols = [];
    const typesBySymbol = this.tree.language.types;
    for (let i = 0, n = typesBySymbol.length; i < n; i++) {
      if (types.includes(typesBySymbol[i])) {
        symbols.push(i);
      }
    }
    if (types.includes("ERROR")) {
      symbols.push(65535);
    }
    const symbolsAddress = C._malloc(SIZE_OF_INT * symbols.length);
    for (let i = 0, n = symbols.length; i < n; i++) {
      C.setValue(symbolsAddress + i * SIZE_OF_INT, symbols[i], "i32");
    }
    marshalNode(this);
    C._ts_node_descendants_of_type_wasm(
      this.tree[0],
      symbolsAddress,
      symbols.length,
      startPosition.row,
      startPosition.column,
      endPosition.row,
      endPosition.column
    );
    const descendantCount = C.getValue(TRANSFER_BUFFER, "i32");
    const descendantAddress = C.getValue(TRANSFER_BUFFER + SIZE_OF_INT, "i32");
    const result = new Array(descendantCount);
    if (descendantCount > 0) {
      let address = descendantAddress;
      for (let i = 0; i < descendantCount; i++) {
        result[i] = unmarshalNode(this.tree, address);
        address += SIZE_OF_NODE;
      }
    }
    C._free(descendantAddress);
    C._free(symbolsAddress);
    return result;
  }
  /** Get this node's next sibling. */
  get nextSibling() {
    marshalNode(this);
    C._ts_node_next_sibling_wasm(this.tree[0]);
    return unmarshalNode(this.tree);
  }
  /** Get this node's previous sibling. */
  get previousSibling() {
    marshalNode(this);
    C._ts_node_prev_sibling_wasm(this.tree[0]);
    return unmarshalNode(this.tree);
  }
  /**
   * Get this node's next *named* sibling.
   *
   * See also {@link Node#isNamed}.
   */
  get nextNamedSibling() {
    marshalNode(this);
    C._ts_node_next_named_sibling_wasm(this.tree[0]);
    return unmarshalNode(this.tree);
  }
  /**
   * Get this node's previous *named* sibling.
   *
   * See also {@link Node#isNamed}.
   */
  get previousNamedSibling() {
    marshalNode(this);
    C._ts_node_prev_named_sibling_wasm(this.tree[0]);
    return unmarshalNode(this.tree);
  }
  /** Get the node's number of descendants, including one for the node itself. */
  get descendantCount() {
    marshalNode(this);
    return C._ts_node_descendant_count_wasm(this.tree[0]);
  }
  /**
   * Get this node's immediate parent.
   * Prefer {@link Node#childWithDescendant} for iterating over this node's ancestors.
   */
  get parent() {
    marshalNode(this);
    C._ts_node_parent_wasm(this.tree[0]);
    return unmarshalNode(this.tree);
  }
  /**
   * Get the node that contains `descendant`.
   *
   * Note that this can return `descendant` itself.
   */
  childWithDescendant(descendant) {
    marshalNode(this);
    marshalNode(descendant, 1);
    C._ts_node_child_with_descendant_wasm(this.tree[0]);
    return unmarshalNode(this.tree);
  }
  /** Get the smallest node within this node that spans the given byte range. */
  descendantForIndex(start, end = start) {
    if (typeof start !== "number" || typeof end !== "number") {
      throw new Error("Arguments must be numbers");
    }
    marshalNode(this);
    const address = TRANSFER_BUFFER + SIZE_OF_NODE;
    C.setValue(address, start, "i32");
    C.setValue(address + SIZE_OF_INT, end, "i32");
    C._ts_node_descendant_for_index_wasm(this.tree[0]);
    return unmarshalNode(this.tree);
  }
  /** Get the smallest named node within this node that spans the given byte range. */
  namedDescendantForIndex(start, end = start) {
    if (typeof start !== "number" || typeof end !== "number") {
      throw new Error("Arguments must be numbers");
    }
    marshalNode(this);
    const address = TRANSFER_BUFFER + SIZE_OF_NODE;
    C.setValue(address, start, "i32");
    C.setValue(address + SIZE_OF_INT, end, "i32");
    C._ts_node_named_descendant_for_index_wasm(this.tree[0]);
    return unmarshalNode(this.tree);
  }
  /** Get the smallest node within this node that spans the given point range. */
  descendantForPosition(start, end = start) {
    if (!isPoint(start) || !isPoint(end)) {
      throw new Error("Arguments must be {row, column} objects");
    }
    marshalNode(this);
    const address = TRANSFER_BUFFER + SIZE_OF_NODE;
    marshalPoint(address, start);
    marshalPoint(address + SIZE_OF_POINT, end);
    C._ts_node_descendant_for_position_wasm(this.tree[0]);
    return unmarshalNode(this.tree);
  }
  /** Get the smallest named node within this node that spans the given point range. */
  namedDescendantForPosition(start, end = start) {
    if (!isPoint(start) || !isPoint(end)) {
      throw new Error("Arguments must be {row, column} objects");
    }
    marshalNode(this);
    const address = TRANSFER_BUFFER + SIZE_OF_NODE;
    marshalPoint(address, start);
    marshalPoint(address + SIZE_OF_POINT, end);
    C._ts_node_named_descendant_for_position_wasm(this.tree[0]);
    return unmarshalNode(this.tree);
  }
  /**
   * Create a new {@link TreeCursor} starting from this node.
   *
   * Note that the given node is considered the root of the cursor,
   * and the cursor cannot walk outside this node.
   */
  walk() {
    marshalNode(this);
    C._ts_tree_cursor_new_wasm(this.tree[0]);
    return new TreeCursor(INTERNAL, this.tree);
  }
  /**
   * Edit this node to keep it in-sync with source code that has been edited.
   *
   * This function is only rarely needed. When you edit a syntax tree with
   * the {@link Tree#edit} method, all of the nodes that you retrieve from
   * the tree afterward will already reflect the edit. You only need to
   * use {@link Node#edit} when you have a specific {@link Node} instance that
   * you want to keep and continue to use after an edit.
   */
  edit(edit) {
    const { point, index } = edit.editPoint(this.startPosition, this.startIndex);
    this.startPosition = point;
    this.startIndex = index;
  }
  /** Get the S-expression representation of this node. */
  toString() {
    marshalNode(this);
    const address = C._ts_node_to_string_wasm(this.tree[0]);
    const result = C.AsciiToString(address);
    C._free(address);
    return result;
  }
};

// src/marshal.ts
function marshalNode(node, index = 0) {
  const heap32 = C.HEAP32;
  const word = TRANSFER_BUFFER + index * SIZE_OF_NODE >>> 2;
  heap32[word] = node.id;
  heap32[word + 1] = node.startIndex;
  heap32[word + 2] = node.startPosition.row;
  heap32[word + 3] = node.startPosition.column;
  heap32[word + 4] = node[0];
}
__name(marshalNode, "marshalNode");
function unmarshalNode(tree, address = TRANSFER_BUFFER) {
  const heap32 = C.HEAP32;
  const word = address >>> 2;
  const id = heap32[word];
  if (id === 0) return null;
  return new Node(INTERNAL, {
    id,
    tree,
    startIndex: heap32[word + 1],
    startPosition: { row: heap32[word + 2], column: heap32[word + 3] },
    other: heap32[word + 4]
  });
}
__name(unmarshalNode, "unmarshalNode");
function marshalTreeCursor({ handles }, address = TRANSFER_BUFFER) {
  const heap32 = C.HEAP32;
  const word = address >>> 2;
  heap32[word] = handles[0];
  heap32[word + 1] = handles[1];
  heap32[word + 2] = handles[2];
  heap32[word + 3] = handles[3];
}
__name(marshalTreeCursor, "marshalTreeCursor");
function unmarshalTreeCursor({ handles }) {
  const heap32 = C.HEAP32;
  const word = TRANSFER_BUFFER >>> 2;
  handles[0] = heap32[word];
  handles[1] = heap32[word + 1];
  handles[2] = heap32[word + 2];
  handles[3] = heap32[word + 3];
}
__name(unmarshalTreeCursor, "unmarshalTreeCursor");
function marshalPoint(address, point) {
  const heap32 = C.HEAP32;
  const word = address >>> 2;
  heap32[word] = point.row;
  heap32[word + 1] = point.column;
}
__name(marshalPoint, "marshalPoint");
function unmarshalPoint(address) {
  const heapU32 = C.HEAPU32;
  const word = address >>> 2;
  return {
    row: heapU32[word],
    column: heapU32[word + 1]
  };
}
__name(unmarshalPoint, "unmarshalPoint");
function marshalRange(address, range) {
  const heap32 = C.HEAP32;
  const word = address >>> 2;
  heap32[word] = range.startPosition.row;
  heap32[word + 1] = range.startPosition.column;
  heap32[word + 2] = range.endPosition.row;
  heap32[word + 3] = range.endPosition.column;
  heap32[word + 4] = range.startIndex;
  heap32[word + 5] = range.endIndex;
}
__name(marshalRange, "marshalRange");
function unmarshalRange(address) {
  const heapU32 = C.HEAPU32;
  const word = address >>> 2;
  return {
    startPosition: { row: heapU32[word], column: heapU32[word + 1] },
    endPosition: { row: heapU32[word + 2], column: heapU32[word + 3] },
    startIndex: heapU32[word + 4],
    endIndex: heapU32[word + 5]
  };
}
__name(unmarshalRange, "unmarshalRange");
function marshalEdit(edit, address = TRANSFER_BUFFER) {
  const heap32 = C.HEAP32;
  const word = address >>> 2;
  heap32[word] = edit.startPosition.row;
  heap32[word + 1] = edit.startPosition.column;
  heap32[word + 2] = edit.oldEndPosition.row;
  heap32[word + 3] = edit.oldEndPosition.column;
  heap32[word + 4] = edit.newEndPosition.row;
  heap32[word + 5] = edit.newEndPosition.column;
  heap32[word + 6] = edit.startIndex;
  heap32[word + 7] = edit.oldEndIndex;
  heap32[word + 8] = edit.newEndIndex;
}
__name(marshalEdit, "marshalEdit");
function unmarshalLanguageMetadata(address) {
  const heap32 = C.HEAP32;
  const word = address >>> 2;
  return {
    major_version: heap32[word],
    minor_version: heap32[word + 1],
    patch_version: heap32[word + 2]
  };
}
__name(unmarshalLanguageMetadata, "unmarshalLanguageMetadata");

// src/wasi-module.ts
var queryExecutions = /* @__PURE__ */ new WeakMap();
function withQueryCursor(module2, query, tree, callback, action) {
  if (queryExecutions.has(module2)) throw new Error("A query is already running");
  if (!query) throw new Error("Cannot execute a deleted query");
  if (!tree) throw new Error("Cannot execute on a deleted tree");
  const previous = module2.currentQueryProgressCallback;
  queryExecutions.set(module2, { query, tree, failure: null });
  module2.currentQueryProgressCallback = callback;
  try {
    return action();
  } finally {
    module2.currentQueryProgressCallback = previous;
    queryExecutions.delete(module2);
  }
}
__name(withQueryCursor, "withQueryCursor");
function checkQueryProgress(module2) {
  const failure = queryExecutions.get(module2)?.failure;
  if (failure) throw failure.error;
}
__name(checkQueryProgress, "checkQueryProgress");
var ERRNO_BADF = 8;
var ERRNO_NOSYS = 52;
function wasiImports(module2) {
  const wasi = {};
  for (const { module: from, name } of WebAssembly.Module.imports(module2)) {
    if (from !== "wasi_snapshot_preview1") continue;
    if (name === "proc_exit") {
      wasi[name] = () => {
        throw new Error("tree-sitter runtime exited");
      };
    } else {
      wasi[name] = name.startsWith("fd_") ? () => ERRNO_BADF : () => ERRNO_NOSYS;
    }
  }
  return wasi;
}
__name(wasiImports, "wasiImports");
var utf8Decoder = new TextDecoder();
var utf8Encoder = new TextEncoder();
var INPUT_BUFFER_SIZE = 10 * 1024;
var UTF16_CHUNK_SIZE = 4096;
function readLeb(bytes, cursor) {
  let result = 0;
  for (let shift = 0; shift <= 28; shift += 7) {
    if (cursor.at >= bytes.length) throw new Error("Truncated dylink.0 integer");
    const byte = bytes[cursor.at++];
    if (shift === 28 && byte > 15) throw new Error("dylink.0 integer overflow");
    result += (byte & 127) * 2 ** shift;
    if (!(byte & 128)) return result;
  }
  throw new Error("dylink.0 integer overflow");
}
__name(readLeb, "readLeb");
function dylinkInfo(module2) {
  const sections = WebAssembly.Module.customSections(module2, "dylink.0");
  if (sections.length === 0) throw new Error("Language module has no dylink.0 section");
  if (sections.length !== 1) throw new Error("Duplicate dylink.0 sections");
  let info;
  const bytes = new Uint8Array(sections[0]);
  const cursor = { at: 0 };
  while (cursor.at < bytes.length) {
    const type = bytes[cursor.at++];
    const size = readLeb(bytes, cursor);
    const end = cursor.at + size;
    if (end > bytes.length) throw new Error("Truncated dylink.0 subsection");
    if (type === 1) {
      if (info) throw new Error("Duplicate dylink.0 memory info");
      const record = bytes.subarray(cursor.at, end);
      const position = { at: 0 };
      info = {
        memorySize: readLeb(record, position),
        memoryAlign: readLeb(record, position),
        tableSize: readLeb(record, position),
        tableAlign: readLeb(record, position)
      };
      if (position.at !== record.length) throw new Error("Invalid dylink.0 memory info size");
      if (info.memoryAlign > 31 || info.tableAlign > 31) throw new Error("Invalid dylink.0 alignment");
      if (info.memorySize + Math.max(16, 2 ** info.memoryAlign) - 1 > 4294967295) throw new Error("dylink.0 allocation size overflow");
    }
    cursor.at = end;
  }
  if (!info) throw new Error("Missing dylink.0 memory info");
  return info;
}
__name(dylinkInfo, "dylinkInfo");
function sideImports(wasmModule, exports2) {
  const env = /* @__PURE__ */ Object.create(null);
  Object.assign(env, { memory: exports2.memory, __indirect_function_table: exports2.__indirect_function_table, __stack_pointer: exports2.__stack_pointer });
  const kinds = {
    memory: "memory",
    __indirect_function_table: "table",
    __stack_pointer: "global",
    __memory_base: "global",
    __table_base: "global"
  };
  const symbols = new Map(WebAssembly.Module.exports(wasmModule).map((symbol) => [symbol.name, symbol.kind]));
  const memoryGot = /* @__PURE__ */ new Map();
  const functionGot = /* @__PURE__ */ new Map();
  const got = {
    "GOT.mem": /* @__PURE__ */ Object.create(null),
    "GOT.func": /* @__PURE__ */ Object.create(null)
  };
  for (const { module: from, name, kind } of WebAssembly.Module.imports(wasmModule)) {
    if (from === "env" && Object.hasOwn(kinds, name) && kinds[name] === kind) continue;
    const runtimeSymbol = Object.hasOwn(exports2, name) ? exports2[name] : void 0;
    if (from === "env" && !Object.hasOwn(kinds, name) && kind === "function" && typeof runtimeSymbol === "function") {
      env[name] = runtimeSymbol;
      continue;
    }
    if (from !== "GOT.mem" && from !== "GOT.func" || kind !== "global") throw new Error(`Language module imports unsupported ${from}.${name} (${kind})`);
    const expected = from === "GOT.mem" ? "global" : "function";
    const symbol = symbols.get(name);
    if (symbol !== expected && !(from === "GOT.func" && symbol === void 0 && typeof runtimeSymbol === "function")) throw new Error(`Language module has no ${expected} symbol ${name}`);
    const slots = from === "GOT.mem" ? memoryGot : functionGot;
    if (slots.has(name)) continue;
    const slot = new WebAssembly.Global({ value: "i32", mutable: true }, 0);
    got[from][name] = slot;
    slots.set(name, slot);
  }
  for (const name of ["__wasm_apply_data_relocs", "__wasm_call_ctors"]) {
    if (symbols.has(name) && symbols.get(name) !== "function") throw new Error(`Invalid language module function ${name}`);
  }
  return { env, got, memoryGot, functionGot };
}
__name(sideImports, "sideImports");
function isFileInput(input) {
  if (typeof input !== "string") return input.protocol === "file:";
  return /^[a-z]:/i.test(input) || !/^[a-z][a-z\d+.-]*:/i.test(input);
}
__name(isFileInput, "isFileInput");
async function runtimeBytes(options) {
  if (options.wasmBinary) return options.wasmBinary;
  const base = new URL(".", importMetaUrl).href;
  const location = options.locateFile?.("web-tree-sitter.wasm", base) ?? new URL("web-tree-sitter.wasm", importMetaUrl).href;
  if (typeof process !== "undefined" && process.versions.node && isFileInput(location)) {
    const { readFile } = await import("fs/promises");
    return readFile(location);
  }
  const url = new URL(location, base);
  if (url.protocol === "file:") {
    const { readFile } = await import("fs/promises");
    return readFile(url).catch((error) => {
      if (options.locateFile) throw error;
      return readFile(new URL("../lib/web-tree-sitter.wasm", importMetaUrl));
    });
  }
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Failed to load ${url.href}: ${response.status}`);
  return response.arrayBuffer();
}
__name(runtimeBytes, "runtimeBytes");
async function createModule(options = {}) {
  const module2 = {
    currentParseCallback: null,
    currentLogCallback: null,
    currentProgressCallback: null,
    currentQueryProgressCallback: null
  };
  const utf16Scratch = new Uint16Array(UTF16_CHUNK_SIZE);
  const getValue = /* @__PURE__ */ __name((ptr, type = "i8") => {
    refreshHeap();
    ptr >>>= 0;
    switch (type) {
      case "i32":
      case "*":
        return heap32[ptr >>> 2];
      case "i16":
        return heap16[ptr >>> 1];
      case "i1":
      case "i8":
        return heap8[ptr];
      case "i64":
        return Number(heap2.getBigInt64(ptr, true));
      case "float":
        return heap2.getFloat32(ptr, true);
      case "double":
        return heap2.getFloat64(ptr, true);
      default:
        throw new Error(`getValue: invalid type ${type}`);
    }
  }, "getValue");
  const setValue = /* @__PURE__ */ __name((ptr, value, type = "i8") => {
    refreshHeap();
    ptr >>>= 0;
    switch (type) {
      case "i32":
      case "*":
        heap32[ptr >>> 2] = value;
        return;
      case "i16":
        heap16[ptr >>> 1] = value;
        return;
      case "i1":
      case "i8":
        heap8[ptr] = value;
        return;
      case "i64":
        heap2.setBigInt64(ptr, BigInt(value), true);
        return;
      case "float":
        heap2.setFloat32(ptr, value, true);
        return;
      case "double":
        heap2.setFloat64(ptr, value, true);
        return;
      default:
        throw new Error(`setValue: invalid type ${type}`);
    }
  }, "setValue");
  const UTF8ToString = /* @__PURE__ */ __name((ptr, maxBytesToRead, ignoreNul) => {
    if (!ptr) return "";
    refreshHeap();
    ptr >>>= 0;
    const limit = maxBytesToRead === void 0 ? heapU8.length : Math.min(heapU8.length, ptr + maxBytesToRead);
    let end = ptr;
    if (ignoreNul) end = limit;
    else while (end < limit && heapU8[end]) end++;
    return utf8Decoder.decode(heapU8.slice(ptr, end));
  }, "UTF8ToString");
  const AsciiToString = /* @__PURE__ */ __name((ptr) => {
    refreshHeap();
    ptr >>>= 0;
    let result = "";
    for (let at = ptr; heapU8[at]; at++) result += String.fromCharCode(heapU8[at]);
    return result;
  }, "AsciiToString");
  const lengthBytesUTF8 = /* @__PURE__ */ __name((str) => utf8Encoder.encode(str).length, "lengthBytesUTF8");
  const stringToUTF8 = /* @__PURE__ */ __name((str, outPtr, maxBytesToWrite) => {
    if (maxBytesToWrite <= 0) return 0;
    refreshHeap();
    outPtr >>>= 0;
    const target = heapU8.subarray(outPtr, outPtr + maxBytesToWrite - 1);
    const scratch = new Uint8Array(target.length);
    const { written } = utf8Encoder.encodeInto(str, scratch);
    target.set(scratch.subarray(0, written));
    heapU8[outPtr + written] = 0;
    return written;
  }, "stringToUTF8");
  const stringToUTF16 = /* @__PURE__ */ __name((str, outPtr, maxBytesToWrite = 2147483647) => {
    if (maxBytesToWrite < 2) return 0;
    refreshHeap();
    outPtr >>>= 0;
    const length = Math.min(str.length, Math.floor((maxBytesToWrite - 2) / 2));
    for (let at = 0; at < length; at += UTF16_CHUNK_SIZE) {
      const count = Math.min(length - at, UTF16_CHUNK_SIZE);
      for (let i = 0; i < count; i++) utf16Scratch[i] = str.charCodeAt(at + i);
      heap16.set(utf16Scratch.subarray(0, count), (outPtr >>> 1) + at);
    }
    heap16[(outPtr >>> 1) + length] = 0;
    return 2 * length;
  }, "stringToUTF16");
  const imports = {
    env: {
      tree_sitter_parse_callback(inputBufferAddress, index, row, column, lengthAddress) {
        const text = module2.currentParseCallback?.(index, { row, column });
        if (typeof text === "string") {
          setValue(lengthAddress, text.length, "i32");
          stringToUTF16(text, inputBufferAddress, INPUT_BUFFER_SIZE);
        } else {
          setValue(lengthAddress, 0, "i32");
        }
      },
      tree_sitter_log_callback(isLexMessage, messageAddress) {
        module2.currentLogCallback?.(UTF8ToString(messageAddress), isLexMessage !== 0);
      },
      // A progress callback returns true to cancel, although MainModule types it as void.
      tree_sitter_progress_callback(currentOffset, hasError) {
        const cancel = module2.currentProgressCallback?.({ currentOffset, hasError: hasError !== 0 });
        return Number(!!cancel);
      },
      tree_sitter_query_progress_callback(currentOffset) {
        const execution = queryExecutions.get(module2);
        if (execution?.failure) return 1;
        try {
          const cancel = module2.currentQueryProgressCallback?.({ currentOffset });
          return Number(!!cancel);
        } catch (error) {
          if (execution) execution.failure = { error };
          return 1;
        }
      }
    }
  };
  const source = await runtimeBytes(options);
  const compiled = source instanceof WebAssembly.Module ? source : await WebAssembly.compile(source);
  const instance = await WebAssembly.instantiate(compiled, { ...imports, wasi_snapshot_preview1: wasiImports(compiled) });
  const exports2 = instance.exports;
  let heapBuffer = typeof exports2.memory.toResizableBuffer === "function" ? exports2.memory.toResizableBuffer() : exports2.memory.buffer;
  const resizable = heapBuffer.resizable;
  let heap2 = new DataView(heapBuffer);
  let heap8 = new Int8Array(heapBuffer);
  let heapU8 = new Uint8Array(heapBuffer);
  let heap16 = new Int16Array(heapBuffer);
  let heap32 = new Int32Array(heapBuffer);
  let heapU32 = new Uint32Array(heapBuffer);
  function refreshHeap() {
    if (resizable || heapBuffer === exports2.memory.buffer) return;
    heapBuffer = exports2.memory.buffer;
    heap2 = new DataView(heapBuffer);
    heap8 = new Int8Array(heapBuffer);
    heapU8 = new Uint8Array(heapBuffer);
    heap16 = new Int16Array(heapBuffer);
    heap32 = new Int32Array(heapBuffer);
    heapU32 = new Uint32Array(heapBuffer);
  }
  __name(refreshHeap, "refreshHeap");
  exports2._initialize();
  const freeTableRanges = [];
  function planTable(size, alignment) {
    const table = exports2.__indirect_function_table;
    const available = freeTableRanges.findIndex((range) => Math.ceil(range.start / alignment) * alignment + size <= range.end);
    const start = available === -1 ? table.length : freeTableRanges[available].start;
    const base = Math.ceil(start / alignment) * alignment;
    const end = base + size;
    if (end > 4294967295) throw new Error("dylink.0 table offset overflow");
    return { start, end: size === 0 ? start : end, base, available };
  }
  __name(planTable, "planTable");
  function reserveTable(reservation) {
    const { start, end, available } = reservation;
    if (start === end) return reservation;
    if (available === -1) exports2.__indirect_function_table.grow(end - start);
    else {
      const range = freeTableRanges[available];
      freeTableRanges.splice(available, 1);
      if (range.end > end) freeTableRanges.splice(available, 0, { start: end, end: range.end });
    }
    return reservation;
  }
  __name(reserveTable, "reserveTable");
  function releaseTable(reservation) {
    const { start, end } = reservation;
    if (start === end) return;
    for (let index = start; index < end; index++) exports2.__indirect_function_table.set(index, null);
    freeTableRanges.push({ start, end });
    freeTableRanges.sort((a, b) => a.start - b.start);
    for (let index = 1; index < freeTableRanges.length; ) {
      const previous = freeTableRanges[index - 1];
      const current = freeTableRanges[index];
      if (previous.end !== current.start) {
        index++;
        continue;
      }
      previous.end = current.end;
      freeTableRanges.splice(index, 1);
    }
  }
  __name(releaseTable, "releaseTable");
  function relocate(side, memoryBase, tableBase, imports2) {
    for (const [name, slot] of imports2.memoryGot) {
      const symbol = side[name];
      if (!(symbol instanceof WebAssembly.Global) || typeof symbol.value !== "number") throw new Error(`Language module has no data symbol ${name}`);
      const address = memoryBase + (symbol.value >>> 0);
      if (address > 4294967295) throw new Error("dylink.0 data symbol offset overflow");
      slot.value = address;
    }
    let index = tableBase;
    for (const [name, slot] of imports2.functionGot) {
      const fn = side[name] ?? exports2[name];
      if (typeof fn !== "function") throw new Error(`Language module has no function ${name}`);
      exports2.__indirect_function_table.set(index, fn);
      slot.value = index++;
    }
    side.__wasm_apply_data_relocs?.();
    side.__wasm_call_ctors?.();
  }
  __name(relocate, "relocate");
  function rollbackLink(allocation, reservation, stack, imports2) {
    try {
      for (const slot of imports2.memoryGot.values()) slot.value = 0;
      for (const slot of imports2.functionGot.values()) slot.value = 0;
      if (reservation) releaseTable(reservation);
    } finally {
      try {
        if (allocation) exports2.free(allocation);
      } finally {
        exports2.__stack_pointer.value = stack;
      }
    }
  }
  __name(rollbackLink, "rollbackLink");
  function link(wasmModule) {
    const info = dylinkInfo(wasmModule);
    const imports2 = sideImports(wasmModule, exports2);
    const tableSize = info.tableSize + imports2.functionGot.size;
    if (tableSize > 4294967295) throw new Error("dylink.0 table size overflow");
    const tablePlan = planTable(tableSize, 2 ** info.tableAlign);
    const alignment = Math.max(2 ** info.memoryAlign, 16);
    const stack = exports2.__stack_pointer.value;
    let allocation = 0;
    let reservation;
    try {
      let memoryBase = 0;
      if (info.memorySize) {
        const size = info.memorySize + alignment - 1;
        allocation = exports2.malloc(size) >>> 0;
        if (!allocation) throw new Error("Language module allocation failed");
        memoryBase = Math.ceil(allocation / alignment) * alignment;
        refreshHeap();
        if (allocation + size > 2 ** 32 || memoryBase + info.memorySize > heapU8.length) throw new Error("Language module allocation overflow or out of bounds");
        heapU8.fill(0, memoryBase, memoryBase + info.memorySize);
      }
      reservation = reserveTable(tablePlan);
      imports2.env.__memory_base = new WebAssembly.Global({ value: "i32", mutable: false }, memoryBase);
      imports2.env.__table_base = new WebAssembly.Global({ value: "i32", mutable: false }, reservation.base);
      const side = new WebAssembly.Instance(wasmModule, { env: imports2.env, ...imports2.got }).exports;
      relocate(side, memoryBase, reservation.base + info.tableSize, imports2);
      return side;
    } catch (error) {
      try {
        rollbackLink(allocation, reservation, stack, imports2);
      } catch {
      }
      throw error;
    }
  }
  __name(link, "link");
  function loadWebAssemblyModule(binary, flags) {
    if (!flags.loadAsync) {
      return link(binary instanceof WebAssembly.Module ? binary : new WebAssembly.Module(binary));
    }
    const compiled2 = binary instanceof WebAssembly.Module ? Promise.resolve(binary) : WebAssembly.compile(binary);
    return compiled2.then(link);
  }
  __name(loadWebAssemblyModule, "loadWebAssemblyModule");
  Object.assign(module2, {
    getValue,
    setValue,
    UTF8ToString,
    AsciiToString,
    lengthBytesUTF8,
    stringToUTF8,
    stringToUTF16,
    loadWebAssemblyModule
  });
  Object.defineProperties(module2, {
    HEAPU8: { get() {
      refreshHeap();
      return heapU8;
    } },
    HEAP32: { get() {
      refreshHeap();
      return heap32;
    } },
    HEAPU32: { get() {
      refreshHeap();
      return heapU32;
    } }
  });
  for (const [name, value] of Object.entries(exports2)) {
    if (typeof value === "function") module2[`_${name}`] = value;
  }
  const deleteQuery = exports2.ts_query_delete;
  if (deleteQuery) {
    module2._ts_query_delete = (address) => {
      if (queryExecutions.get(module2)?.query === address) throw new Error("Cannot delete an active query");
      deleteQuery(address);
    };
  }
  const deleteTree = exports2.ts_tree_delete;
  if (deleteTree) {
    module2._ts_tree_delete = (address) => {
      if (queryExecutions.get(module2)?.tree === address) throw new Error("Cannot delete an active tree");
      deleteTree(address);
    };
  }
  return module2;
}
__name(createModule, "createModule");

// src/language.ts
var LANGUAGE_FUNCTION_REGEX = /^tree_sitter_\w+$/;
var Language = class _Language {
  static {
    __name(this, "Language");
  }
  /** @internal */
  [0] = 0;
  // Internal handle for Wasm
  /**
   * A list of all node types in the language. The index of each type in this
   * array is its node type id.
   */
  types;
  /**
   * A list of all field names in the language. The index of each field name in
   * this array is its field id.
   */
  fields;
  /** @internal */
  constructor(internal, address) {
    assertInternal(internal);
    this[0] = address;
    this.types = new Array(C._ts_language_symbol_count(this[0]));
    for (let i = 0, n = this.types.length; i < n; i++) {
      if (C._ts_language_symbol_type(this[0], i) < 2) {
        this.types[i] = C.UTF8ToString(C._ts_language_symbol_name(this[0], i));
      }
    }
    this.fields = new Array(C._ts_language_field_count(this[0]) + 1);
    for (let i = 0, n = this.fields.length; i < n; i++) {
      const fieldName = C._ts_language_field_name_for_id(this[0], i);
      if (fieldName !== 0) {
        this.fields[i] = C.UTF8ToString(fieldName);
      } else {
        this.fields[i] = null;
      }
    }
  }
  /**
   * Gets the name of the language.
   */
  get name() {
    const ptr = C._ts_language_name(this[0]);
    if (ptr === 0) return null;
    return C.UTF8ToString(ptr);
  }
  /**
   * Gets the ABI version of the language.
   */
  get abiVersion() {
    return C._ts_language_abi_version(this[0]);
  }
  /**
  * Get the metadata for this language. This information is generated by the
  * CLI, and relies on the language author providing the correct metadata in
  * the language's `tree-sitter.json` file.
  */
  get metadata() {
    C._ts_language_metadata_wasm(this[0]);
    const length = C.getValue(TRANSFER_BUFFER, "i32");
    if (length === 0) return null;
    return unmarshalLanguageMetadata(TRANSFER_BUFFER + SIZE_OF_INT);
  }
  /**
   * Gets the number of fields in the language.
   */
  get fieldCount() {
    return this.fields.length - 1;
  }
  /**
   * Gets the number of states in the language.
   */
  get stateCount() {
    return C._ts_language_state_count(this[0]);
  }
  /**
   * Get the field id for a field name.
   */
  fieldIdForName(fieldName) {
    const result = this.fields.indexOf(fieldName);
    return result !== -1 ? result : null;
  }
  /**
   * Get the field name for a field id.
   */
  fieldNameForId(fieldId) {
    return this.fields[fieldId] ?? null;
  }
  /**
   * Get the node type id for a node type name.
   */
  idForNodeType(type, named) {
    const typeLength = C.lengthBytesUTF8(type);
    const typeAddress = C._malloc(typeLength + 1);
    C.stringToUTF8(type, typeAddress, typeLength + 1);
    const result = C._ts_language_symbol_for_name(this[0], typeAddress, typeLength, named ? 1 : 0);
    C._free(typeAddress);
    return result || null;
  }
  /**
   * Gets the number of node types in the language.
   */
  get nodeTypeCount() {
    return C._ts_language_symbol_count(this[0]);
  }
  /**
   * Get the node type name for a node type id.
   */
  nodeTypeForId(typeId) {
    const name = C._ts_language_symbol_name(this[0], typeId);
    return name ? C.UTF8ToString(name) : null;
  }
  /**
   * Check if a node type is named.
   *
   * @see {@link https://tree-sitter.github.io/tree-sitter/using-parsers/2-basic-parsing.html#named-vs-anonymous-nodes}
   */
  nodeTypeIsNamed(typeId) {
    return C._ts_language_type_is_named_wasm(this[0], typeId) ? true : false;
  }
  /**
   * Check if a node type is visible.
   */
  nodeTypeIsVisible(typeId) {
    return C._ts_language_type_is_visible_wasm(this[0], typeId) ? true : false;
  }
  /**
   * Get the supertypes ids of this language.
   *
   * @see {@link https://tree-sitter.github.io/tree-sitter/using-parsers/6-static-node-types.html?highlight=supertype#supertype-nodes}
   */
  get supertypes() {
    C._ts_language_supertypes_wasm(this[0]);
    const count = C.getValue(TRANSFER_BUFFER, "i32");
    const buffer = C.getValue(TRANSFER_BUFFER + SIZE_OF_INT, "i32");
    const result = new Array(count);
    if (count > 0) {
      let address = buffer;
      for (let i = 0; i < count; i++) {
        result[i] = C.getValue(address, "i16");
        address += SIZE_OF_SHORT;
      }
    }
    return result;
  }
  /**
   * Get the subtype ids for a given supertype node id.
   */
  subtypes(supertype) {
    C._ts_language_subtypes_wasm(this[0], supertype);
    const count = C.getValue(TRANSFER_BUFFER, "i32");
    const buffer = C.getValue(TRANSFER_BUFFER + SIZE_OF_INT, "i32");
    const result = new Array(count);
    if (count > 0) {
      let address = buffer;
      for (let i = 0; i < count; i++) {
        result[i] = C.getValue(address, "i16");
        address += SIZE_OF_SHORT;
      }
    }
    return result;
  }
  /**
   * Get the next state id for a given state id and node type id.
   */
  nextState(stateId, typeId) {
    return C._ts_language_next_state(this[0], stateId, typeId);
  }
  /**
   * Create a new lookahead iterator for this language and parse state.
   *
   * This returns `null` if state is invalid for this language.
   *
   * Iterating {@link LookaheadIterator} will yield valid symbols in the given
   * parse state. A newly created iterator is not positioned on a symbol, so
   * {@link LookaheadIterator#currentType} returns `null` until the first
   * iteration step.
   *
   * Lookahead iterators can be useful for generating suggestions and improving
   * syntax error diagnostics. To get symbols valid in an `ERROR` node, use the
   * lookahead iterator on its first leaf node state. For `MISSING` nodes, a
   * lookahead iterator created on the previous non-extra leaf node may be
   * appropriate.
   */
  lookaheadIterator(stateId) {
    const address = C._ts_lookahead_iterator_new(this[0], stateId);
    if (address) return new LookaheadIterator(INTERNAL, address, this);
    return null;
  }
  /**
   * Load a language from a WebAssembly module.
   * The module can be provided as a path to a file, a `URL` to a file, or as a
   * buffer.
   */
  static async load(input) {
    let binary;
    if (input instanceof Uint8Array) {
      binary = input;
    } else if (globalThis.process?.versions.node && isFileInput(input)) {
      const fs = await import("fs/promises");
      binary = await fs.readFile(input);
    } else {
      const response = await fetch(input);
      if (!response.ok) {
        const body = await response.text();
        throw new Error(`Language.load failed with status ${response.status}.

${body}`);
      }
      const retryResp = response.clone();
      try {
        binary = await WebAssembly.compileStreaming(response);
      } catch (reason) {
        console.error("wasm streaming compile failed:", reason);
        console.error("falling back to ArrayBuffer instantiation");
        binary = new Uint8Array(await retryResp.arrayBuffer());
      }
    }
    const mod = await C.loadWebAssemblyModule(binary, { loadAsync: true });
    return _Language.loadFromWasmExports(mod, { sync: false });
  }
  static loadFromWasmExports(mod, { sync }) {
    const symbolNames = Object.keys(mod);
    const functionName = symbolNames.find((key) => LANGUAGE_FUNCTION_REGEX.test(key) && !key.includes("external_scanner_"));
    if (!functionName) {
      console.log(`Couldn't find language function in Wasm file. Symbols:
${JSON.stringify(symbolNames, null, 2)}`);
      throw new Error(`Language.${sync ? "loadSync" : "load"} failed: no language function found in Wasm file`);
    }
    const languageAddress = mod[functionName]();
    return new _Language(INTERNAL, languageAddress);
  }
  /**
   * Load a language synchronously from a pre-compiled WebAssembly module.
   * Use this when the host environment provides a `WebAssembly.Module` directly.
   */
  static loadSync(wasmModule) {
    const mod = C.loadWebAssemblyModule(wasmModule, { loadAsync: false });
    return _Language.loadFromWasmExports(mod, { sync: true });
  }
};

// src/bindings.ts
var Module = null;
var initialization = null;
async function initializeBinding(moduleOptions) {
  if (Module) return Module;
  initialization ??= createModule(moduleOptions).then((module2) => {
    Module = module2;
    return module2;
  }).catch((error) => {
    initialization = null;
    throw error;
  });
  return initialization;
}
__name(initializeBinding, "initializeBinding");
function checkModule() {
  return !!Module;
}
__name(checkModule, "checkModule");

// src/text_buffer.ts
var finalizer4 = newFinalizer((address) => {
  C._free(address);
});
var DECODE_CHUNK = 4096;
var MAX_CODE_UNITS = 2147483647;
function textBufferByteLength(length) {
  if (!Number.isSafeInteger(length) || length < 0 || length > MAX_CODE_UNITS) {
    throw new RangeError(`Invalid text buffer length ${length}`);
  }
  return length * 2;
}
__name(textBufferByteLength, "textBufferByteLength");
var TextBuffer = class {
  static {
    __name(this, "TextBuffer");
  }
  /** @internal */
  [0] = 0;
  // Address of the text
  /** @internal */
  capacity = 0;
  /** The length of the text, in UTF-16 code units. */
  length = 0;
  constructor(text = "") {
    this.set(text);
  }
  /** Replace the whole text. */
  set(text) {
    this.reserve(text.length);
    this.length = text.length;
    this.write(0, text);
  }
  /** Replace the code units in `[startIndex, oldEndIndex)` with `text`. */
  edit(startIndex, oldEndIndex, text) {
    if (!Number.isSafeInteger(startIndex) || !Number.isSafeInteger(oldEndIndex) || startIndex < 0 || oldEndIndex < startIndex || oldEndIndex > this.length) {
      throw new RangeError(`Invalid edit [${startIndex}, ${oldEndIndex}) of a buffer of length ${this.length}`);
    }
    const length = this.length - (oldEndIndex - startIndex) + text.length;
    this.reserve(length);
    const units = this.units(Math.max(length, this.length));
    units.copyWithin(startIndex + text.length, oldEndIndex, this.length);
    this.length = length;
    this.write(startIndex, text);
  }
  /** The text in `[startIndex, endIndex)`. */
  slice(startIndex = 0, endIndex = this.length) {
    const end = Math.min(endIndex, this.length);
    const units = this.units(this.length);
    let result = "";
    for (let at = startIndex; at < end; at += DECODE_CHUNK) {
      result += String.fromCharCode.apply(null, units.subarray(at, Math.min(end, at + DECODE_CHUNK)));
    }
    return result;
  }
  // The last chunk read decoded: node text for query predicates asks for many small
  // ranges near each other, and decoding a chunk per request dominated query time.
  chunkStart = -1;
  chunk = "";
  /** The text from `index` on, in chunks, for {@link Tree#textCallback}. */
  read = /* @__PURE__ */ __name((index, _position, endIndex) => {
    if (endIndex !== void 0 && endIndex <= index) return "";
    const start = index - index % DECODE_CHUNK;
    if (start !== this.chunkStart) {
      this.chunk = this.slice(start, Math.min(this.length, start + DECODE_CHUNK));
      this.chunkStart = start;
    }
    const localStart = index - start;
    if (endIndex === void 0) return this.chunk.slice(localStart);
    const localEnd = endIndex - start;
    return localEnd < this.chunk.length ? this.chunk.slice(localStart, localEnd) : this.chunk.slice(localStart);
  }, "read");
  /** Free the buffer's memory. */
  delete() {
    finalizer4?.unregister(this);
    C._free(this[0]);
    this[0] = 0;
    this.capacity = 0;
    this.length = 0;
  }
  units(length) {
    return new Uint16Array(C.HEAPU8.buffer, this[0], length);
  }
  write(at, text) {
    this.chunkStart = -1;
    const units = this.units(at + text.length);
    for (let i = 0; i < text.length; i++) units[at + i] = text.charCodeAt(i);
  }
  reserve(length) {
    textBufferByteLength(length);
    if (length <= this.capacity && this[0]) return;
    const capacity = Math.min(MAX_CODE_UNITS, Math.max(length, this.capacity * 2, 64));
    const address = C._realloc(this[0], textBufferByteLength(capacity));
    if (!address) throw new Error(`Failed to allocate a text buffer of ${capacity} code units`);
    finalizer4?.unregister(this);
    this[0] = address >>> 0;
    this.capacity = capacity;
    finalizer4?.register(this, address, this);
  }
};

// src/parser.ts
var TRANSFER_BUFFER;
var LANGUAGE_VERSION;
var MIN_COMPATIBLE_VERSION;
var finalizer5 = newFinalizer((addresses) => {
  C._ts_parser_delete(addresses[0]);
  C._free(addresses[1]);
});
function isUnsignedInteger(value, maximum) {
  return Number.isSafeInteger(value) && value >= 0 && value <= maximum;
}
__name(isUnsignedInteger, "isUnsignedInteger");
function validateIncludedRanges(ranges) {
  if (ranges.length > Math.floor(4294967295 / SIZE_OF_RANGE)) throw new RangeError("Too many included ranges");
  let previousIndex = 0;
  let previousPosition = { row: 0, column: 0 };
  for (const range of ranges) {
    const { startIndex, endIndex, startPosition, endPosition } = range;
    if (!isUnsignedInteger(startIndex, 2147483647) || !isUnsignedInteger(endIndex, 2147483647) || !isUnsignedInteger(startPosition.row, 4294967295) || !isUnsignedInteger(endPosition.row, 4294967295) || !isUnsignedInteger(startPosition.column, 2147483647) || !isUnsignedInteger(endPosition.column, 2147483647) || startIndex < previousIndex || endIndex < startIndex || positionBefore(startPosition, previousPosition) || positionBefore(endPosition, startPosition)) {
      throw new RangeError("Invalid included ranges");
    }
    previousIndex = endIndex;
    previousPosition = endPosition;
  }
}
__name(validateIncludedRanges, "validateIncludedRanges");
function positionBefore(left, right) {
  return left.row < right.row || left.row === right.row && left.column < right.column;
}
__name(positionBefore, "positionBefore");
var Parser = class {
  static {
    __name(this, "Parser");
  }
  /** @internal */
  [0] = 0;
  // Internal handle for Wasm
  /** @internal */
  [1] = 0;
  // Internal handle for Wasm
  /** @internal */
  logCallback = null;
  /** The parser's current language. */
  language = null;
  /**
   * This must always be called before creating a Parser.
   *
   * You can optionally pass in options to configure the Wasm module, the most common
   * one being `locateFile` to help the module find the `.wasm` file.
   */
  static async init(moduleOptions) {
    setModule(await initializeBinding(moduleOptions));
    TRANSFER_BUFFER = C._ts_init();
    LANGUAGE_VERSION = C.getValue(TRANSFER_BUFFER, "i32");
    MIN_COMPATIBLE_VERSION = C.getValue(TRANSFER_BUFFER + SIZE_OF_INT, "i32");
  }
  /**
   * Create a new parser.
   */
  constructor() {
    this.initialize();
    finalizer5?.register(this, [this[0], this[1]], this);
  }
  /** @internal */
  initialize() {
    if (!checkModule()) {
      throw new Error("cannot construct a Parser before calling `init()`");
    }
    C._ts_parser_new_wasm();
    this[0] = C.getValue(TRANSFER_BUFFER, "i32");
    this[1] = C.getValue(TRANSFER_BUFFER + SIZE_OF_INT, "i32");
  }
  /** Delete the parser, freeing its resources. */
  delete() {
    finalizer5?.unregister(this);
    C._ts_parser_delete(this[0]);
    C._free(this[1]);
    this[0] = 0;
    this[1] = 0;
  }
  /**
   * Set the language that the parser should use for parsing.
   *
   * If the language was not successfully assigned, an error will be thrown.
   * This happens if the language was generated with an incompatible
   * version of the Tree-sitter CLI. Check the language's version using
   * {@link Language#version} and compare it to this library's
   * {@link LANGUAGE_VERSION} and {@link MIN_COMPATIBLE_VERSION} constants.
   */
  setLanguage(language) {
    let address;
    if (!language) {
      address = 0;
      this.language = null;
    } else if (language.constructor === Language) {
      address = language[0];
      const version = C._ts_language_abi_version(address);
      if (version < MIN_COMPATIBLE_VERSION || LANGUAGE_VERSION < version) {
        throw new Error(
          `Incompatible language version ${version}. Compatibility range ${MIN_COMPATIBLE_VERSION} through ${LANGUAGE_VERSION}.`
        );
      }
      this.language = language;
    } else {
      throw new Error("Argument must be a Language");
    }
    C._ts_parser_set_language(this[0], address);
    return this;
  }
  /**
   * Parse a slice of UTF8 text.
   *
   * @param {string | ParseCallback | TextBuffer} callback - The text to parse, a callback function, or a
   *   {@link TextBuffer}, which is read in place.
   *
   * @param {Tree | null} [oldTree] - A previous syntax tree parsed from the same document. If the text of the
   *   document has changed since `oldTree` was created, then you must edit `oldTree` to match
   *   the new text using {@link Tree#edit}.
   *
   * @param {ParseOptions} [options] - Options for parsing the text.
   *  This can be used to set the included ranges, or a progress callback.
   *
   * @returns {Tree | null} A {@link Tree} if parsing succeeded, or `null` if:
   *  - The parser has not yet had a language assigned with {@link Parser#setLanguage}.
   *  - The progress callback returned true.
   * @throws {RangeError} If included ranges have invalid coordinates, are reversed, or overlap.
   */
  parse(callback, oldTree, options) {
    const ranges = options?.includedRanges ?? [];
    validateIncludedRanges(ranges);
    const byteLength = callback instanceof TextBuffer ? textBufferByteLength(callback.length) : 0;
    const previousParseCallback = C.currentParseCallback;
    const previousLogCallback = C.currentLogCallback;
    const previousProgressCallback = C.currentProgressCallback;
    let rangeAddress = 0;
    try {
      if (callback instanceof TextBuffer) {
        C.currentParseCallback = callback.read;
      } else if (typeof callback === "string") {
        C.currentParseCallback = (index, _position, endIndex) => callback.slice(index, endIndex);
      } else if (typeof callback === "function") {
        C.currentParseCallback = callback;
      } else {
        throw new Error("Argument must be a string or a function");
      }
      const progressCallback = options?.progressCallback ?? null;
      C.currentProgressCallback = progressCallback;
      if (this.logCallback) {
        C.currentLogCallback = this.logCallback;
        C._ts_parser_enable_logger_wasm(this[0], 1);
      } else {
        C.currentLogCallback = null;
        C._ts_parser_enable_logger_wasm(this[0], 0);
      }
      const rangeCount = ranges.length;
      rangeAddress = rangeCount ? C._calloc(rangeCount, SIZE_OF_RANGE) : 0;
      if (rangeCount && !rangeAddress) throw new Error("Failed to allocate included ranges");
      for (let i = 0; i < rangeCount; i++) {
        marshalRange(rangeAddress + i * SIZE_OF_RANGE, ranges[i]);
      }
      C.HEAP32[TRANSFER_BUFFER >>> 2] = progressCallback ? 1 : 0;
      const treeAddress = callback instanceof TextBuffer ? C._ts_parser_parse_utf16_wasm(
        this[0],
        callback[0],
        byteLength,
        oldTree ? oldTree[0] : 0,
        rangeAddress,
        rangeCount
      ) : C._ts_parser_parse_wasm(
        this[0],
        this[1],
        oldTree ? oldTree[0] : 0,
        rangeAddress,
        rangeCount
      );
      if (treeAddress === -1) throw new RangeError("Invalid included ranges");
      if (!treeAddress) {
        return null;
      }
      if (!this.language) {
        throw new Error("Parser must have a language to parse");
      }
      const result = new Tree(INTERNAL, treeAddress, this.language, C.currentParseCallback);
      return result;
    } finally {
      C._free(rangeAddress);
      C.currentParseCallback = previousParseCallback;
      C.currentLogCallback = previousLogCallback;
      C.currentProgressCallback = previousProgressCallback;
    }
  }
  /**
   * Instruct the parser to start the next parse from the beginning.
   *
   * If the parser previously failed because of a callback,
   * then by default, it will resume where it left off on the
   * next call to {@link Parser#parse} or other parsing functions.
   * If you don't want to resume, and instead intend to use this parser to
   * parse some other document, you must call `reset` first.
   */
  reset() {
    C._ts_parser_reset(this[0]);
  }
  /** Get the ranges of text that the parser will include when parsing. */
  getIncludedRanges() {
    C._ts_parser_included_ranges_wasm(this[0]);
    const count = C.getValue(TRANSFER_BUFFER, "i32");
    const buffer = C.getValue(TRANSFER_BUFFER + SIZE_OF_INT, "i32");
    const result = new Array(count);
    if (count > 0) {
      let address = buffer;
      for (let i = 0; i < count; i++) {
        result[i] = unmarshalRange(address);
        address += SIZE_OF_RANGE;
      }
      C._free(buffer);
    }
    return result;
  }
  /** Set the logging callback that a parser should use during parsing. */
  setLogger(callback) {
    if (!callback) {
      this.logCallback = null;
    } else if (typeof callback !== "function") {
      throw new Error("Logger callback must be a function");
    } else {
      this.logCallback = callback;
    }
    return this;
  }
  /** Get the parser's current logger. */
  getLogger() {
    return this.logCallback;
  }
};

// src/extension.ts
async function loadExtension(binary) {
  return C.loadWebAssemblyModule(binary, { loadAsync: true });
}
__name(loadExtension, "loadExtension");
function heap() {
  return C.HEAPU8;
}
__name(heap, "heap");

// src/query.ts
var PREDICATE_STEP_TYPE_CAPTURE = 1;
var PREDICATE_STEP_TYPE_STRING = 2;
var QUERY_WORD_REGEX = /[\w-]+/g;
var CaptureQuantifier = {
  Zero: 0,
  ZeroOrOne: 1,
  ZeroOrMore: 2,
  One: 3,
  OneOrMore: 4
};
var isCaptureStep = /* @__PURE__ */ __name((step) => step.type === "capture", "isCaptureStep");
var isStringStep = /* @__PURE__ */ __name((step) => step.type === "string", "isStringStep");
var CAPTURE_PACKET_TAG_SINGLE = 0;
var CAPTURE_PACKET_TAG_CHUNK = 1;
var CAPTURE_PACKET_TAG_EMIT = 2;
function createCaptureChunk(parent, items) {
  const depth = parent === null ? 1 : parent.depth + 1;
  const baseLen = parent === null ? 0 : parent.totalLen;
  let jump = parent;
  if (parent !== null) {
    const p1 = parent.jump;
    const p2 = p1?.jump ?? null;
    if (p1 !== null && p2 !== null && parent.depth - p1.depth === p1.depth - p2.depth) {
      jump = p2;
    }
  }
  return {
    parent,
    jump,
    depth,
    baseLen,
    totalLen: baseLen + items.length,
    items,
    evalResult: void 0
  };
}
__name(createCaptureChunk, "createCaptureChunk");
function getCaptureAt(chunk, index) {
  let cur = chunk;
  while (index < cur.baseLen) {
    const jump = cur.jump;
    cur = jump !== null && index < jump.totalLen ? jump : cur.parent;
  }
  return cur.items[index - cur.baseLen];
}
__name(getCaptureAt, "getCaptureAt");
function collectChunkSegments(chunk, chunkStack, segments) {
  chunkStack.length = 0;
  for (let cur = chunk; cur !== null; cur = cur.parent) {
    chunkStack.push(cur);
  }
  const len = chunkStack.length;
  segments.length = len;
  for (let i = 0; i < len; i++) {
    segments[i] = chunkStack[len - 1 - i].items;
  }
}
__name(collectChunkSegments, "collectChunkSegments");
function evaluateChunkPredicates(chunk, predicates, readText, chunkStack, segments) {
  if (chunk.evalResult !== void 0) return chunk.evalResult;
  collectChunkSegments(chunk, chunkStack, segments);
  let accepted = true;
  for (const predicate of predicates) {
    if (!predicate(segments, readText)) {
      accepted = false;
      break;
    }
  }
  chunk.evalResult = accepted;
  return accepted;
}
__name(evaluateChunkPredicates, "evaluateChunkPredicates");
function readNodeFromHeap(heap32, word, tree) {
  return new Node(INTERNAL, {
    id: heap32[word],
    tree,
    startIndex: heap32[word + 1],
    startPosition: { row: heap32[word + 2], column: heap32[word + 3] },
    other: heap32[word + 4]
  });
}
__name(readNodeFromHeap, "readNodeFromHeap");
function decodeCaptureChunk(heap32, word, deltaCount, captureNames, tree) {
  const items = new Array(deltaCount);
  for (let j = 0; j < deltaCount; j++) {
    const captureNameId = heap32[word];
    const capturedNode = readNodeFromHeap(heap32, word + 1, tree);
    items[j] = { name: captureNames[captureNameId], node: capturedNode };
    word += 6;
  }
  return items;
}
__name(decodeCaptureChunk, "decodeCaptureChunk");
function materializeCaptureNode(item) {
  if (!item.emitted) {
    item.emitted = true;
    return item.node;
  }
  const src = item.node;
  return new Node(INTERNAL, {
    id: src.id,
    tree: src.tree,
    startIndex: src.startIndex,
    startPosition: { row: src.startPosition.row, column: src.startPosition.column },
    other: src[0]
  });
}
__name(materializeCaptureNode, "materializeCaptureNode");
function ensureRangeScratchPool(pool, count) {
  while (pool.length < count) {
    const rangeNode = { id: 0, startIndex: 0, endIndex: 0, startPosition: { row: 0, column: 0 } };
    pool.push({
      capture: { patternIndex: 0, name: "", node: rangeNode },
      rangeNode
    });
  }
}
__name(ensureRangeScratchPool, "ensureRangeScratchPool");
function acceptsRangeMatch(predicates, heapU32, capturesWord, captureCount, patternIndex, captureNames, scratchPool, scratch, singleSegment, readRangeText) {
  ensureRangeScratchPool(scratchPool, captureCount);
  scratch.length = captureCount;
  let pWord = capturesWord;
  for (let j = 0; j < captureCount; j++) {
    const entry = scratchPool[j];
    const rangeNode = entry.rangeNode;
    rangeNode.id = heapU32[pWord + 1];
    rangeNode.startIndex = heapU32[pWord + 2];
    rangeNode.endIndex = heapU32[pWord + 3];
    rangeNode.startPosition.row = heapU32[pWord + 4];
    rangeNode.startPosition.column = heapU32[pWord + 5];
    const capture = entry.capture;
    capture.patternIndex = patternIndex;
    capture.name = captureNames[heapU32[pWord]];
    scratch[j] = capture;
    pWord += 6;
  }
  singleSegment[0] = scratch;
  for (const predicate of predicates) {
    if (!predicate(singleSegment, readRangeText)) return false;
  }
  return true;
}
__name(acceptsRangeMatch, "acceptsRangeMatch");
function createQueryTextReader() {
  const texts = /* @__PURE__ */ new Map();
  return (node) => {
    const cached = texts.get(node.id);
    if (cached !== void 0) return cached;
    const text = node.text;
    texts.set(node.id, text);
    return text;
  };
}
__name(createQueryTextReader, "createQueryTextReader");
var QueryErrorKind = {
  Syntax: 1,
  NodeName: 2,
  FieldName: 3,
  CaptureName: 4,
  PatternStructure: 5
};
var QueryError = class _QueryError extends Error {
  constructor(kind, info, index, length) {
    super(_QueryError.formatMessage(kind, info));
    this.kind = kind;
    this.info = info;
    this.index = index;
    this.length = length;
    this.name = "QueryError";
  }
  kind;
  info;
  index;
  length;
  static {
    __name(this, "QueryError");
  }
  /** Formats an error message based on the error kind and info */
  static formatMessage(kind, info) {
    switch (kind) {
      case QueryErrorKind.NodeName:
        return `Bad node name '${info.word}'`;
      case QueryErrorKind.FieldName:
        return `Bad field name '${info.word}'`;
      case QueryErrorKind.CaptureName:
        return `Bad capture name @${info.word}`;
      case QueryErrorKind.PatternStructure:
        return `Bad pattern structure at offset ${info.suffix}`;
      case QueryErrorKind.Syntax:
        return `Bad syntax at offset ${info.suffix}`;
    }
  }
};
function matchesCapturePair(text1, nodes2, isPositive, readText) {
  for (const n2 of nodes2) {
    if (text1 === readText(n2) === isPositive) return true;
  }
  return false;
}
__name(matchesCapturePair, "matchesCapturePair");
function collectCapturePairNodes(segments, captureName1, captureName2, nodes1, nodes2) {
  for (const segment of segments) {
    for (const c of segment) {
      if (c.name === captureName1) nodes1.push(c.node);
      if (c.name === captureName2) nodes2.push(c.node);
    }
  }
}
__name(collectCapturePairNodes, "collectCapturePairNodes");
function evalCaptureEquality(segments, captureName1, captureName2, isPositive, matchAll, readText) {
  const nodes1 = [];
  const nodes2 = [];
  collectCapturePairNodes(segments, captureName1, captureName2, nodes1, nodes2);
  if (!nodes2.length) return matchAll && nodes1.length === 0;
  for (const n1 of nodes1) {
    const matched = matchesCapturePair(readText(n1), nodes2, isPositive, readText);
    if (matchAll && !matched) return false;
    if (!matchAll && matched) return true;
  }
  return matchAll;
}
__name(evalCaptureEquality, "evalCaptureEquality");
function evalLiteralEquality(segments, captureName, stringValue, isPositive, matchAll, readText) {
  for (const segment of segments) {
    for (const c of segment) {
      if (c.name !== captureName) continue;
      const matched = readText(c.node) === stringValue === isPositive;
      if (matchAll && !matched) return false;
      if (!matchAll && matched) return true;
    }
  }
  return matchAll;
}
__name(evalLiteralEquality, "evalLiteralEquality");
function evalRegexPredicate(segments, captureName, regex, isPositive, matchAll, readText) {
  let sawCapture = false;
  for (const segment of segments) {
    for (const c of segment) {
      if (c.name !== captureName) continue;
      sawCapture = true;
      const matched = regex.test(readText(c.node)) === isPositive;
      if (matchAll && !matched) return false;
      if (!matchAll && matched) return true;
    }
  }
  return sawCapture ? matchAll : !isPositive;
}
__name(evalRegexPredicate, "evalRegexPredicate");
function evalAnyOfPredicate(segments, captureName, values, isPositive, readText) {
  let sawCapture = false;
  for (const segment of segments) {
    for (const c of segment) {
      if (c.name !== captureName) continue;
      sawCapture = true;
      if (values.has(readText(c.node)) !== isPositive) return false;
    }
  }
  return sawCapture || !isPositive;
}
__name(evalAnyOfPredicate, "evalAnyOfPredicate");
function parseAnyPredicate(steps, index, operator, textPredicates) {
  if (steps.length !== 3) {
    throw new Error(
      `Wrong number of arguments to \`#${operator}\` predicate. Expected 2, got ${steps.length - 1}`
    );
  }
  if (!isCaptureStep(steps[1])) {
    throw new Error(
      `First argument of \`#${operator}\` predicate must be a capture. Got "${steps[1].value}"`
    );
  }
  const isPositive = operator === "eq?" || operator === "any-eq?";
  const matchAll = !operator.startsWith("any-");
  if (isCaptureStep(steps[2])) {
    const captureName1 = steps[1].name;
    const captureName2 = steps[2].name;
    textPredicates[index].push(
      (captures, readText) => evalCaptureEquality(captures, captureName1, captureName2, isPositive, matchAll, readText)
    );
  } else {
    const captureName = steps[1].name;
    const stringValue = steps[2].value;
    textPredicates[index].push(
      (captures, readText) => evalLiteralEquality(captures, captureName, stringValue, isPositive, matchAll, readText)
    );
  }
}
__name(parseAnyPredicate, "parseAnyPredicate");
function parseMatchPredicate(steps, index, operator, textPredicates) {
  if (steps.length !== 3) {
    throw new Error(
      `Wrong number of arguments to \`#${operator}\` predicate. Expected 2, got ${steps.length - 1}.`
    );
  }
  if (steps[1].type !== "capture") {
    throw new Error(
      `First argument of \`#${operator}\` predicate must be a capture. Got "${steps[1].value}".`
    );
  }
  if (steps[2].type !== "string") {
    throw new Error(
      `Second argument of \`#${operator}\` predicate must be a string. Got @${steps[2].name}.`
    );
  }
  const isPositive = operator === "match?" || operator === "any-match?";
  const matchAll = !operator.startsWith("any-");
  const captureName = steps[1].name;
  const regex = new RegExp(steps[2].value);
  textPredicates[index].push(
    (captures, readText) => evalRegexPredicate(captures, captureName, regex, isPositive, matchAll, readText)
  );
}
__name(parseMatchPredicate, "parseMatchPredicate");
function parseAnyOfPredicate(steps, index, operator, textPredicates) {
  if (steps.length < 2) {
    throw new Error(
      `Wrong number of arguments to \`#${operator}\` predicate. Expected at least 1. Got ${steps.length - 1}.`
    );
  }
  if (steps[1].type !== "capture") {
    throw new Error(
      `First argument of \`#${operator}\` predicate must be a capture. Got "${steps[1].value}".`
    );
  }
  const isPositive = operator === "any-of?";
  const captureName = steps[1].name;
  const stringSteps = steps.slice(2);
  if (!stringSteps.every(isStringStep)) {
    throw new Error(
      `Arguments to \`#${operator}\` predicate must be strings.".`
    );
  }
  const values = new Set(stringSteps.map((s) => s.value));
  textPredicates[index].push(
    (captures, readText) => evalAnyOfPredicate(captures, captureName, values, isPositive, readText)
  );
}
__name(parseAnyOfPredicate, "parseAnyOfPredicate");
function parseIsPredicate(steps, index, operator, assertedProperties, refutedProperties) {
  if (steps.length < 2 || steps.length > 3) {
    throw new Error(
      `Wrong number of arguments to \`#${operator}\` predicate. Expected 1 or 2. Got ${steps.length - 1}.`
    );
  }
  if (!steps.every(isStringStep)) {
    throw new Error(
      `Arguments to \`#${operator}\` predicate must be strings.".`
    );
  }
  const properties = operator === "is?" ? assertedProperties : refutedProperties;
  if (!properties[index]) properties[index] = {};
  properties[index][steps[1].value] = steps[2]?.value ?? null;
}
__name(parseIsPredicate, "parseIsPredicate");
function parseSetDirective(steps, index, setProperties) {
  if (steps.length < 2 || steps.length > 3) {
    throw new Error(`Wrong number of arguments to \`#set!\` predicate. Expected 1 or 2. Got ${steps.length - 1}.`);
  }
  if (!steps.every(isStringStep)) {
    throw new Error(`Arguments to \`#set!\` predicate must be strings.".`);
  }
  if (!setProperties[index]) setProperties[index] = {};
  setProperties[index][steps[1].value] = steps[2]?.value ?? null;
}
__name(parseSetDirective, "parseSetDirective");
function parsePattern(index, stepType, stepValueId, captureNames, stringValues, steps, textPredicates, predicates, setProperties, assertedProperties, refutedProperties) {
  if (stepType === PREDICATE_STEP_TYPE_CAPTURE) {
    const name = captureNames[stepValueId];
    steps.push({ type: "capture", name });
  } else if (stepType === PREDICATE_STEP_TYPE_STRING) {
    steps.push({ type: "string", value: stringValues[stepValueId] });
  } else if (steps.length > 0) {
    if (steps[0].type !== "string") {
      throw new Error("Predicates must begin with a literal value");
    }
    const operator = steps[0].value;
    switch (operator) {
      case "any-not-eq?":
      case "not-eq?":
      case "any-eq?":
      case "eq?":
        parseAnyPredicate(steps, index, operator, textPredicates);
        break;
      case "any-not-match?":
      case "not-match?":
      case "any-match?":
      case "match?":
        parseMatchPredicate(steps, index, operator, textPredicates);
        break;
      case "not-any-of?":
      case "any-of?":
        parseAnyOfPredicate(steps, index, operator, textPredicates);
        break;
      case "is?":
      case "is-not?":
        parseIsPredicate(steps, index, operator, assertedProperties, refutedProperties);
        break;
      case "set!":
        parseSetDirective(steps, index, setProperties);
        break;
      default:
        predicates[index].push({ operator, operands: steps.slice(1) });
    }
    steps.length = 0;
  }
}
__name(parsePattern, "parsePattern");
function indexForByteOffset(source, byteOffset) {
  return new TextEncoder().encodeInto(source, new Uint8Array(byteOffset)).read;
}
__name(indexForByteOffset, "indexForByteOffset");
var finalizer6 = newFinalizer((token) => {
  if (token.maskAddress) C._free(token.maskAddress);
  C._ts_query_delete(token.address);
});
function throwQueryError(source, sourceAddress) {
  const errorId = C.getValue(TRANSFER_BUFFER + SIZE_OF_INT, "i32");
  const errorByte = C.getValue(TRANSFER_BUFFER, "i32");
  const errorIndex = C.UTF8ToString(sourceAddress, errorByte).length;
  const suffix = source.slice(errorIndex, errorIndex + 100).split("\n")[0];
  const word = suffix.match(QUERY_WORD_REGEX)?.[0] ?? "";
  switch (errorId) {
    case QueryErrorKind.Syntax:
      throw new QueryError(QueryErrorKind.Syntax, { suffix: `${errorIndex}: '${suffix}'...` }, errorIndex, 0);
    case QueryErrorKind.NodeName:
      throw new QueryError(errorId, { word }, errorIndex, word.length);
    case QueryErrorKind.FieldName:
      throw new QueryError(errorId, { word }, errorIndex, word.length);
    case QueryErrorKind.CaptureName:
      throw new QueryError(errorId, { word }, errorIndex, word.length);
    case QueryErrorKind.PatternStructure:
      throw new QueryError(errorId, { suffix: `${errorIndex}: '${suffix}'...` }, errorIndex, 0);
  }
  throw new Error("Unknown query error");
}
__name(throwQueryError, "throwQueryError");
function readQuery(address) {
  const stringCount = C._ts_query_string_count(address);
  const captureCount = C._ts_query_capture_count(address);
  const patternCount = C._ts_query_pattern_count(address);
  const captureNames = new Array(captureCount);
  const captureQuantifiers = new Array(patternCount);
  const stringValues = new Array(stringCount);
  for (let i = 0; i < captureCount; i++) {
    const nameAddress = C._ts_query_capture_name_for_id(
      address,
      i,
      TRANSFER_BUFFER
    );
    const nameLength = C.getValue(TRANSFER_BUFFER, "i32");
    captureNames[i] = C.UTF8ToString(nameAddress, nameLength);
  }
  for (let i = 0; i < patternCount; i++) {
    const captureQuantifiersArray = new Array(captureCount);
    for (let j = 0; j < captureCount; j++) {
      const quantifier = C._ts_query_capture_quantifier_for_id(address, i, j);
      captureQuantifiersArray[j] = quantifier;
    }
    captureQuantifiers[i] = captureQuantifiersArray;
  }
  for (let i = 0; i < stringCount; i++) {
    const valueAddress = C._ts_query_string_value_for_id(
      address,
      i,
      TRANSFER_BUFFER
    );
    const nameLength = C.getValue(TRANSFER_BUFFER, "i32");
    stringValues[i] = C.UTF8ToString(valueAddress, nameLength, true);
  }
  const setProperties = new Array(patternCount);
  const assertedProperties = new Array(patternCount);
  const refutedProperties = new Array(patternCount);
  const predicates = new Array(patternCount);
  const textPredicates = new Array(patternCount);
  for (let i = 0; i < patternCount; i++) {
    const predicatesAddress = C._ts_query_predicates_for_pattern(address, i, TRANSFER_BUFFER);
    const stepCount = C.getValue(TRANSFER_BUFFER, "i32");
    predicates[i] = [];
    textPredicates[i] = [];
    const steps = new Array();
    let stepAddress = predicatesAddress;
    for (let j = 0; j < stepCount; j++) {
      const stepType = C.getValue(stepAddress, "i32");
      stepAddress += SIZE_OF_INT;
      const stepValueId = C.getValue(stepAddress, "i32");
      stepAddress += SIZE_OF_INT;
      parsePattern(
        i,
        stepType,
        stepValueId,
        captureNames,
        stringValues,
        steps,
        textPredicates,
        predicates,
        setProperties,
        assertedProperties,
        refutedProperties
      );
    }
    Object.freeze(textPredicates[i]);
    Object.freeze(predicates[i]);
    Object.freeze(setProperties[i]);
    Object.freeze(assertedProperties[i]);
    Object.freeze(refutedProperties[i]);
  }
  return { captureNames, captureQuantifiers, textPredicates, predicates, setProperties, assertedProperties, refutedProperties };
}
__name(readQuery, "readQuery");
function createQuery(language, source) {
  const sourceLength = C.lengthBytesUTF8(source);
  const sourceAddress = C._malloc(sourceLength + 1);
  let address = 0;
  try {
    C.stringToUTF8(source, sourceAddress, sourceLength + 1);
    address = C._ts_query_new(language[0], sourceAddress, sourceLength, TRANSFER_BUFFER, TRANSFER_BUFFER + SIZE_OF_INT);
    if (!address) throwQueryError(source, sourceAddress);
    return { address, ...readQuery(address) };
  } catch (error) {
    if (address) C._ts_query_delete(address);
    throw error;
  } finally {
    C._free(sourceAddress);
  }
}
__name(createQuery, "createQuery");
var Query = class {
  static {
    __name(this, "Query");
  }
  /** @internal */
  [0] = 0;
  // Internal handle for Wasm
  /** @internal */
  exceededMatchLimit;
  /** @internal */
  textPredicates;
  /** @internal */
  finalizerToken;
  /** @internal */
  predicateMaskWords = 0;
  /** @internal */
  hasTextPredicates;
  /** @internal */
  source;
  /** The names of the captures used in the query. */
  captureNames;
  /** The quantifiers of the captures used in the query. */
  captureQuantifiers;
  /**
   * The other user-defined predicates associated with the given index.
   *
   * This includes predicates with operators other than:
   * - `match?`
   * - `eq?` and `not-eq?`
   * - `any-of?` and `not-any-of?`
   * - `is?` and `is-not?`
   * - `set!`
   */
  predicates;
  /** The properties for predicates with the operator `set!`. */
  setProperties;
  /** The properties for predicates with the operator `is?`. */
  assertedProperties;
  /** The properties for predicates with the operator `is-not?`. */
  refutedProperties;
  /** The maximum number of in-progress matches for this cursor. */
  matchLimit;
  /**
   * Create a new query from a string containing one or more S-expression
   * patterns.
   *
   * The query is associated with a particular language, and can only be run
   * on syntax nodes parsed with that language. References to Queries can be
   * shared between multiple threads.
   *
   * @link {@see https://tree-sitter.github.io/tree-sitter/using-parsers/queries}
   */
  constructor(language, source) {
    const data = createQuery(language, source);
    this[0] = data.address;
    this.captureNames = data.captureNames;
    this.captureQuantifiers = data.captureQuantifiers;
    this.textPredicates = data.textPredicates;
    this.predicates = data.predicates;
    this.setProperties = data.setProperties;
    this.assertedProperties = data.assertedProperties;
    this.refutedProperties = data.refutedProperties;
    this.source = source;
    this.exceededMatchLimit = false;
    this.hasTextPredicates = data.textPredicates.some((p) => p.length > 0);
    this.finalizerToken = { address: data.address, maskAddress: 0 };
    finalizer6?.register(this, this.finalizerToken, this);
  }
  /** @internal */
  ensurePredicateMask() {
    if (!this.hasTextPredicates) return [0, 0];
    if (this.finalizerToken.maskAddress !== 0) {
      return [this.finalizerToken.maskAddress, this.predicateMaskWords];
    }
    const patternCount = this.textPredicates.length;
    const words = patternCount + 31 >>> 5;
    const address = C._malloc(words * 4) >>> 0;
    if (address === 0) {
      throw new Error("Failed to allocate query predicate mask");
    }
    const heapU32 = C.HEAPU32;
    const baseWord = address >>> 2;
    for (let w = 0; w < words; w++) heapU32[baseWord + w] = 0;
    for (let p = 0; p < patternCount; p++) {
      if (this.textPredicates[p].length > 0) {
        heapU32[baseWord + (p >>> 5)] |= 1 << (p & 31);
      }
    }
    this.finalizerToken.maskAddress = address;
    this.predicateMaskWords = words;
    return [address, words];
  }
  /** Delete the query, freeing its resources. */
  delete() {
    C._ts_query_delete(this[0]);
    if (this.finalizerToken.maskAddress !== 0) {
      C._free(this.finalizerToken.maskAddress);
      this.finalizerToken.maskAddress = 0;
      this.predicateMaskWords = 0;
    }
    finalizer6?.unregister(this);
    this[0] = 0;
  }
  /**
   * Iterate over all of the matches in the order that they were found.
   *
   * Each match contains the index of the pattern that matched, and a list of
   * captures. Because multiple patterns can match the same set of nodes,
   * one match may contain captures that appear *before* some of the
   * captures from a previous match.
   *
   * @param {Node} node - The node to execute the query on.
   *
   * @param {QueryOptions} options - Options for query execution.
   */
  matches(node, options = {}) {
    return withQueryCursor(
      C,
      this[0],
      node.tree[0],
      options.progressCallback ?? null,
      () => this.matchesWithCursor(node, options)
    );
  }
  matchesWithCursor(node, options) {
    const [rawCount, startAddress] = this.execute(node, options);
    try {
      return this.readMatches(node, rawCount, startAddress);
    } finally {
      C._free(startAddress);
    }
  }
  readMatches(node, rawCount, startAddress) {
    const result = new Array(rawCount);
    const readText = createQueryTextReader();
    const singleSegment = [[]];
    const captureNames = this.captureNames;
    const tree = node.tree;
    let heap32 = C.HEAP32;
    let filteredCount = 0;
    let word = startAddress >>> 2;
    for (let i = 0; i < rawCount; i++) {
      const patternIndex = heap32[word];
      const captureCount = heap32[word + 1];
      word += 2;
      const captures = new Array(captureCount);
      for (let j = 0; j < captureCount; j++) {
        const captureIndex = heap32[word];
        const capturedNode = new Node(INTERNAL, {
          id: heap32[word + 1],
          tree,
          startIndex: heap32[word + 2],
          startPosition: { row: heap32[word + 3], column: heap32[word + 4] },
          other: heap32[word + 5]
        });
        word += 6;
        captures[j] = { patternIndex, name: captureNames[captureIndex], node: capturedNode };
      }
      const predicates = this.textPredicates[patternIndex];
      singleSegment[0] = captures;
      if (predicates.length === 0 || predicates.every((p) => p(singleSegment, readText))) {
        if (predicates.length > 0) heap32 = C.HEAP32;
        result[filteredCount++] = {
          patternIndex,
          captures,
          setProperties: this.setProperties[patternIndex],
          assertedProperties: this.assertedProperties[patternIndex],
          refutedProperties: this.refutedProperties[patternIndex]
        };
      } else {
        heap32 = C.HEAP32;
      }
    }
    result.length = filteredCount;
    return result;
  }
  /**
   * Return accepted captures in flattened `matches` order as UTF-16 ranges.
   * Text predicates see every capture in their match. Query properties and
   * execution options have the same meaning as in `matches`.
   */
  captureRanges(node, options = {}) {
    return withQueryCursor(
      C,
      this[0],
      node.tree[0],
      options.progressCallback ?? null,
      () => this.captureRangesWithCursor(node, options)
    );
  }
  captureRangesWithCursor(node, options) {
    const [rawCount, startAddress] = this.execute(node, options, "captureRanges");
    try {
      return this.readCaptureRanges(node, rawCount, startAddress);
    } finally {
      C._free(startAddress);
    }
  }
  readCaptureRanges(node, rawCount, startAddress) {
    const result = [];
    const scratch = [];
    const scratchPool = [];
    const singleSegment = [scratch];
    const captureNames = this.captureNames;
    const tree = node.tree;
    let texts = null;
    const readRangeText = /* @__PURE__ */ __name((n) => {
      const rangeNode = n;
      texts ??= /* @__PURE__ */ new Map();
      const cached = texts.get(rangeNode.id);
      if (cached !== void 0) return cached;
      const point = { row: rangeNode.startPosition.row, column: rangeNode.startPosition.column };
      const text = getText(tree, rangeNode.startIndex, rangeNode.endIndex, point);
      texts.set(rangeNode.id, text);
      return text;
    }, "readRangeText");
    let heapU32 = C.HEAPU32;
    let word = startAddress >>> 2;
    for (let i = 0; i < rawCount; i++) {
      const patternIndex = heapU32[word];
      const captureCount = heapU32[word + 1];
      word += 2;
      const capturesWord = word;
      word += captureCount * 6;
      const predicates = this.textPredicates[patternIndex];
      if (predicates.length > 0) {
        const accepted = acceptsRangeMatch(
          predicates,
          heapU32,
          capturesWord,
          captureCount,
          patternIndex,
          captureNames,
          scratchPool,
          scratch,
          singleSegment,
          readRangeText
        );
        heapU32 = C.HEAPU32;
        if (!accepted) continue;
      }
      const setProperties = this.setProperties[patternIndex];
      const assertedProperties = this.assertedProperties[patternIndex];
      const refutedProperties = this.refutedProperties[patternIndex];
      let cWord = capturesWord;
      for (let j = 0; j < captureCount; j++) {
        result.push({
          patternIndex,
          name: captureNames[heapU32[cWord]],
          startIndex: heapU32[cWord + 2],
          endIndex: heapU32[cWord + 3],
          setProperties,
          assertedProperties,
          refutedProperties
        });
        cWord += 6;
      }
    }
    return result;
  }
  execute(node, options, mode = "matches") {
    const startPosition = options.startPosition ?? ZERO_POINT;
    const endPosition = options.endPosition ?? ZERO_POINT;
    const startIndex = options.startIndex ?? 0;
    const endIndex = options.endIndex ?? 0;
    const startContainingPosition = options.startContainingPosition ?? ZERO_POINT;
    const endContainingPosition = options.endContainingPosition ?? ZERO_POINT;
    const startContainingIndex = options.startContainingIndex ?? 0;
    const endContainingIndex = options.endContainingIndex ?? 0;
    const matchLimit = options.matchLimit ?? 4294967295;
    const maxStartDepth = options.maxStartDepth ?? 4294967295;
    if (typeof matchLimit !== "number") {
      throw new Error("Arguments must be numbers");
    }
    this.matchLimit = matchLimit;
    if (endIndex !== 0 && startIndex > endIndex) {
      throw new Error("`startIndex` cannot be greater than `endIndex`");
    }
    if (endPosition !== ZERO_POINT && (startPosition.row > endPosition.row || startPosition.row === endPosition.row && startPosition.column > endPosition.column)) {
      throw new Error("`startPosition` cannot be greater than `endPosition`");
    }
    if (endContainingIndex !== 0 && startContainingIndex > endContainingIndex) {
      throw new Error("`startContainingIndex` cannot be greater than `endContainingIndex`");
    }
    if (endContainingPosition !== ZERO_POINT && (startContainingPosition.row > endContainingPosition.row || startContainingPosition.row === endContainingPosition.row && startContainingPosition.column > endContainingPosition.column)) {
      throw new Error("`startContainingPosition` cannot be greater than `endContainingPosition`");
    }
    const mask = mode === "captures" ? this.ensurePredicateMask() : null;
    marshalNode(node);
    const transferWord = TRANSFER_BUFFER >>> 2;
    C.HEAP32[transferWord + 5] = C.currentQueryProgressCallback ? 1 : 0;
    if (mask !== null) {
      C.HEAPU32[transferWord + 6] = mask[0];
      C.HEAPU32[transferWord + 7] = mask[1];
    } else {
      C.HEAPU32[transferWord + 6] = mode === "captureRanges" ? 1 : 0;
    }
    C[mode === "captures" ? "_ts_query_captures_wasm" : "_ts_query_matches_wasm"](
      this[0],
      node.tree[0],
      startPosition.row,
      startPosition.column,
      endPosition.row,
      endPosition.column,
      startIndex,
      endIndex,
      startContainingPosition.row,
      startContainingPosition.column,
      endContainingPosition.row,
      endContainingPosition.column,
      startContainingIndex,
      endContainingIndex,
      matchLimit,
      maxStartDepth
    );
    const heapU32 = C.HEAPU32;
    const rawCount = heapU32[transferWord];
    const startAddress = heapU32[transferWord + 1];
    const didExceedMatchLimit = heapU32[transferWord + 2];
    this.exceededMatchLimit = Boolean(didExceedMatchLimit);
    try {
      checkQueryProgress(C);
      return [rawCount, startAddress];
    } catch (error) {
      C._free(startAddress);
      throw error;
    }
  }
  /**
   * Iterate over all of the individual captures in the order that they
   * appear.
   *
   * This is useful if you don't care about which pattern matched, and just
   * want a single, ordered sequence of captures.
   *
   * @param {Node} node - The node to execute the query on.
   *
   * @param {QueryOptions} options - Options for query execution.
   */
  captures(node, options = {}) {
    return withQueryCursor(
      C,
      this[0],
      node.tree[0],
      options.progressCallback ?? null,
      () => this.capturesWithCursor(node, options)
    );
  }
  capturesWithCursor(node, options) {
    const [wordCount, startAddress] = this.execute(node, options, "captures");
    try {
      return this.readCaptures(node, wordCount, startAddress);
    } finally {
      C._free(startAddress);
    }
  }
  readCaptures(node, wordCount, address) {
    const result = new Array();
    const readText = createQueryTextReader();
    const captureNames = this.captureNames;
    const tree = node.tree;
    const chunks = [];
    const chunkStack = [];
    const segments = [];
    let heap32 = C.HEAP32;
    let word = address >>> 2;
    const endWord = word + wordCount;
    while (word < endWord) {
      const tag = heap32[word];
      if (tag === CAPTURE_PACKET_TAG_SINGLE) {
        const patternIndex = heap32[word + 1];
        const captureNameId = heap32[word + 2];
        const capturedNode = readNodeFromHeap(heap32, word + 3, tree);
        word += 8;
        result.push({
          patternIndex,
          name: captureNames[captureNameId],
          node: capturedNode,
          setProperties: this.setProperties[patternIndex],
          assertedProperties: this.assertedProperties[patternIndex],
          refutedProperties: this.refutedProperties[patternIndex]
        });
        continue;
      }
      if (tag === CAPTURE_PACKET_TAG_CHUNK) {
        const chunkId = heap32[word + 1];
        const parentId = heap32[word + 2];
        const deltaCount = heap32[word + 3];
        const items = decodeCaptureChunk(heap32, word + 4, deltaCount, captureNames, tree);
        word += 4 + deltaCount * 6;
        const parent = parentId === 0 ? null : chunks[parentId];
        chunks[chunkId] = createCaptureChunk(parent, items);
        continue;
      }
      if (tag === CAPTURE_PACKET_TAG_EMIT) {
        const chunkId = heap32[word + 1];
        const patternIndex = heap32[word + 2];
        const captureIndex = heap32[word + 3];
        word += 4;
        const chunk = chunks[chunkId];
        const predicates = this.textPredicates[patternIndex];
        const accepted = evaluateChunkPredicates(
          chunk,
          predicates,
          readText,
          chunkStack,
          segments
        );
        heap32 = C.HEAP32;
        if (!accepted) continue;
        const item = getCaptureAt(chunk, captureIndex);
        result.push({
          patternIndex,
          name: item.name,
          node: materializeCaptureNode(item),
          setProperties: this.setProperties[patternIndex],
          assertedProperties: this.assertedProperties[patternIndex],
          refutedProperties: this.refutedProperties[patternIndex]
        });
        continue;
      }
      throw new Error(`Unknown compact capture packet tag: ${tag}`);
    }
    return result;
  }
  /** Get the predicates for a given pattern. */
  predicatesForPattern(patternIndex) {
    return this.predicates[patternIndex];
  }
  /**
   * Disable a certain capture within a query.
   *
   * This prevents the capture from being returned in matches, and also
   * avoids any resource usage associated with recording the capture.
   */
  disableCapture(captureName) {
    const captureNameLength = C.lengthBytesUTF8(captureName);
    const captureNameAddress = C._malloc(captureNameLength + 1);
    C.stringToUTF8(captureName, captureNameAddress, captureNameLength + 1);
    C._ts_query_disable_capture(this[0], captureNameAddress, captureNameLength);
    C._free(captureNameAddress);
  }
  /**
   * Disable a certain pattern within a query.
   *
   * This prevents the pattern from matching, and also avoids any resource
   * usage associated with the pattern. This throws an error if the pattern
   * index is out of bounds.
   */
  disablePattern(patternIndex) {
    if (patternIndex >= this.predicates.length) {
      throw new Error(
        `Pattern index is ${patternIndex} but the pattern count is ${this.predicates.length}`
      );
    }
    C._ts_query_disable_pattern(this[0], patternIndex);
  }
  /**
   * Check if, on its last execution, this cursor exceeded its maximum number
   * of in-progress matches.
   */
  didExceedMatchLimit() {
    return this.exceededMatchLimit;
  }
  /** Get the index where the given pattern starts in the query's source. */
  startIndexForPattern(patternIndex) {
    if (patternIndex >= this.predicates.length) {
      throw new Error(
        `Pattern index is ${patternIndex} but the pattern count is ${this.predicates.length}`
      );
    }
    const byteOffset = C._ts_query_start_byte_for_pattern(this[0], patternIndex);
    return indexForByteOffset(this.source, byteOffset);
  }
  /** Get the index where the given pattern ends in the query's source. */
  endIndexForPattern(patternIndex) {
    if (patternIndex >= this.predicates.length) {
      throw new Error(
        `Pattern index is ${patternIndex} but the pattern count is ${this.predicates.length}`
      );
    }
    const byteOffset = C._ts_query_end_byte_for_pattern(this[0], patternIndex);
    return indexForByteOffset(this.source, byteOffset);
  }
  /** Get the number of patterns in the query. */
  patternCount() {
    return C._ts_query_pattern_count(this[0]);
  }
  /** Get the index for a given capture name. */
  captureIndexForName(captureName) {
    return this.captureNames.indexOf(captureName);
  }
  /** Check if a given pattern within a query has a single root node. */
  isPatternRooted(patternIndex) {
    return C._ts_query_is_pattern_rooted(this[0], patternIndex) === 1;
  }
  /** Check if a given pattern within a query has a single root node. */
  isPatternNonLocal(patternIndex) {
    return C._ts_query_is_pattern_non_local(this[0], patternIndex) === 1;
  }
  /**
   * Check if the step at the given index in the query's source is 'definite'.
   *
   * A query step is 'definite' if its parent pattern will be guaranteed to
   * match successfully once it reaches the step.
   */
  isPatternGuaranteedAtStep(index) {
    const byteOffset = C.lengthBytesUTF8(this.source.slice(0, index));
    return C._ts_query_is_pattern_guaranteed_at_step(this[0], byteOffset) === 1;
  }
};
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  CaptureQuantifier,
  Edit,
  LANGUAGE_VERSION,
  Language,
  LookaheadIterator,
  MIN_COMPATIBLE_VERSION,
  Node,
  Parser,
  Query,
  TextBuffer,
  Tree,
  TreeCursor,
  heap,
  loadExtension
});
module.exports.default = module.exports;
//# sourceMappingURL=web-tree-sitter.cjs.map
