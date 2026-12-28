// Single-threaded wasm32 heap. Small tree nodes use exact size classes.
// Adjacent free blocks coalesce in constant time using the two boundary
// lengths in each header. Links occupy payload bytes only while free.
#include <stddef.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

typedef struct {
  uint32_t previous;
  uint32_t size;
} Header;

typedef struct {
  Header *previous;
  Header *next;
} Links;

enum { ALIGN = 16, USED = 1, PAGE = 65536, SMALL_LIMIT = 512, BIN_PROBES = 8 };
_Static_assert(sizeof(Header) + sizeof(Links) <= ALIGN, "block must fit the free-list links");
_Static_assert(ALIGN >= _Alignof(max_align_t), "allocator alignment");

extern unsigned char __heap_base;
extern unsigned char __heap_end;

static Header *bins[54];
static uint64_t nonempty;
static Header *top;
static uintptr_t limit;

static uint32_t block_size(size_t size) {
  if (size > SIZE_MAX - sizeof(Header) - (ALIGN - 1)) return 0;
  return (size + sizeof(Header) + ALIGN - 1) & ~(ALIGN - 1u);
}

static Header *offset(Header *block, uint32_t size) {
  return (Header *)((uintptr_t)block + size);
}

static Links *links(Header *block) {
  return (Links *)(block + 1);
}

static unsigned bin_for(uint32_t size) {
  if (size < SMALL_LIMIT) return size / ALIGN - 1;
  return 53u - (unsigned)__builtin_clz(size);
}

static void unlink_free(Header *block) {
  unsigned bin = bin_for(block->size);
  Header *prev = links(block)->previous;
  Header *next = links(block)->next;
  if (next) links(next)->previous = prev;
  if (prev) links(prev)->next = next;
  else bins[bin] = next;
  if (!bins[bin]) nonempty &= ~(UINT64_C(1) << bin);
}

static void link_free(Header *block, uint32_t size) {
  unsigned bin = bin_for(size);
  block->size = size;
  offset(block, size)->previous = size;
  *links(block) = (Links) {NULL, bins[bin]};
  if (bins[bin]) links(bins[bin])->previous = block;
  bins[bin] = block;
  nonempty |= UINT64_C(1) << bin;
}

static Header *find_free(uint32_t size) {
  unsigned bin = bin_for(size);
  Header *block = bins[bin];
  for (unsigned i = 0; block && i < BIN_PROBES; i++) {
    if (block->size >= size) return block;
    block = links(block)->next;
  }
  // Every block in a larger bin fits. Prefer one of those or the unused
  // tail over searching a fragmented size class.
  uint64_t larger = nonempty & (UINT64_MAX << (bin + 1));
  if (larger) return bins[__builtin_ctzll(larger)];
  if (top && limit - (uintptr_t)top >= size) return NULL;
  // Before growing linear memory, check for a fit beyond the probe limit.
  while (block && block->size < size) block = links(block)->next;
  return block;
}

static void start_region(uintptr_t start, uintptr_t end) {
  limit = end - sizeof(Header);
  top = (Header *)(((start + sizeof(Header) + ALIGN - 1) & ~(ALIGN - 1u)) - sizeof(Header));
  if ((uintptr_t)top > limit) {
    top = NULL;
    return;
  }
  *top = (Header) {0, USED};
}

// Keep a terminal header in the final eight bytes, including at 4 GiB.
// Extensions may grow memory independently. Never allocate their pages.
static int grow(uint32_t extra, int in_place) {
  size_t pages = __builtin_wasm_memory_size(0);
  int adjacent = top && pages == (limit / PAGE) + 1;
  if (!adjacent && in_place) return 0;
  uint64_t required = extra;
  if (adjacent) required -= limit - (uintptr_t)top;
  else required += ALIGN;
  size_t increase = (size_t)((required + PAGE - 1) / PAGE);
  if (__builtin_wasm_memory_grow(0, increase) == SIZE_MAX) return 0;
  uintptr_t end = (pages + increase) * PAGE;
  if (adjacent) {
    limit = end - sizeof(Header);
    return 1;
  }
  if (top && (uintptr_t)top < limit) {
    ((Header *)limit)->size = USED;
    link_free(top, limit - (uintptr_t)top);
  }
  start_region(pages * PAGE, end);
  return 1;
}

static void take_top(Header *block, uint32_t size) {
  block->size = size | USED;
  top = offset(block, size);
  *top = (Header) {size, USED};
}

static void take_free(Header *block, uint32_t size, uint32_t available) {
  block->size = size | USED;
  Header *next = offset(block, size);
  next->previous = size;
  if (available > size) link_free(next, available - size);
}

void *malloc(size_t size) {
  uint32_t needed = block_size(size);
  if (!needed) return NULL;
  Header *block = find_free(needed);
  if (block) {
    unlink_free(block);
    take_free(block, needed, block->size);
    return block + 1;
  }
  if (!top) start_region((uintptr_t)&__heap_base, (uintptr_t)&__heap_end);
  if ((!top || limit - (uintptr_t)top < needed) && !grow(needed, 0)) return NULL;
  block = top;
  take_top(block, needed);
  return block + 1;
}

void free(void *ptr) {
  if (!ptr) return;
  Header *block = (Header *)ptr - 1;
  uint32_t size = block->size & ~USED;
  Header *next = offset(block, size);
  Header *prev = (Header *)((uintptr_t)block - block->previous);
  if (!(prev->size & USED)) {
    unlink_free(prev);
    size += prev->size;
    block = prev;
  }
  if (next == top) {
    block->size = USED;
    top = block;
    return;
  }
  if (!(next->size & USED)) {
    unlink_free(next);
    size += next->size;
  }
  link_free(block, size);
}

void *calloc(size_t count, size_t size) {
  size_t n;
  if (__builtin_mul_overflow(count, size, &n)) return NULL;
  void *ptr = malloc(n);
  if (ptr) __builtin_memset(ptr, 0, n);
  return ptr;
}

static int resize(Header *block, uint32_t size, uint32_t old) {
  Header *next = offset(block, old);
  if (next == top) {
    if (size > old && limit - (uintptr_t)top < size - old && !grow(size - old, 1)) return 0;
    take_top(block, size);
    return 1;
  }
  if (!(next->size & USED)) {
    old += next->size;
    if (old < size) return 0;
    unlink_free(next);
  }
  if (old < size) return 0;
  take_free(block, size, old);
  return 1;
}

void *realloc(void *ptr, size_t size) {
  if (!ptr) return malloc(size);
  if (!size) {
    free(ptr);
    return NULL;
  }
  uint32_t needed = block_size(size);
  if (!needed) return NULL;
  Header *block = (Header *)ptr - 1;
  uint32_t old = block->size & ~USED;
  if (needed == old || resize(block, needed, old)) return ptr;
  void *result = malloc(size);
  if (!result) return NULL;
  __builtin_memcpy(result, ptr, old - sizeof(Header));
  free(ptr);
  return result;
}

#if defined(__wasm_bulk_memory__)
void *memcpy(void *restrict dst, const void *restrict src, size_t n) {
  return __builtin_memcpy(dst, src, n);
}

void *memmove(void *dst, const void *src, size_t n) {
  return __builtin_memmove(dst, src, n);
}

void *memset(void *dst, int value, size_t n) {
  return __builtin_memset(dst, value, n);
}
#endif
