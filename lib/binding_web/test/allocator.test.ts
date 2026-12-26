import { expect, it } from 'vitest';
import createModule from '../src/wasi-module';

type Runtime = Awaited<ReturnType<typeof createModule>>;
interface Block { address: number; size: number; tag: number }

function check(module: Runtime, block: Block) {
  const { address, size, tag } = block;
  const heap = module.HEAPU8;
  if (!address || (address & 15) || address + size > heap.length) {
    throw new Error(`Invalid allocation at ${address} of size ${size}`);
  }
  for (let i = 0; i < size; i++) {
    if (heap[address + i] !== tag) throw new Error(`Block at ${address} changed at byte ${i}`);
  }
}

function replace(module: Runtime, previous: Block | undefined, size: number, tag: number): Block {
  const address = previous
    ? module._realloc(previous.address, size) >>> 0
    : module._calloc(size, 1) >>> 0;
  const retained = previous ? Math.min(previous.size, size) : size;
  check(module, { address, size: retained, tag: previous?.tag ?? 0 });
  module.HEAPU8.fill(tag, address, address + size);
  return { address, size, tag };
}

it('preserves live blocks while splitting, coalescing, moving and reusing storage', async () => {
  const module = await createModule();
  let seed = 187;
  const random = () => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return seed >>> 8;
  };
  const blocks = new Map<number, Block>();
  for (let i = 0; i < 16000; i++) {
    const slot = random() % 137;
    const old = blocks.get(slot);
    if (old) check(module, old);
    if (old && random() % 3 === 0) {
      module._free(old.address);
      blocks.delete(slot);
      continue;
    }
    const size = 1 + random() % (1 << (random() % 17));
    blocks.set(slot, replace(module, old, size, i % 255 + 1));
  }
  for (const block of blocks.values()) {
    check(module, block);
    module._free(block.address);
  }
  const before = module.HEAPU8.length;
  const bytes = module._malloc(256 * 1024);
  expect(bytes).not.toBe(0);
  expect(module.HEAPU8.length).toBe(before);
  module._free(bytes);
});

it.each([true, false])('handles a fragmented large bin with a larger bin available = %s', async larger => {
  const module = await createModule();
  const guards: number[] = [];
  const separate = (size: number) => {
    const ptr = module._malloc(size);
    guards.push(module._malloc(16));
    return ptr;
  };
  // Guards prevent coalescing. The 96 KiB fit sits behind many smaller
  // blocks in the same bin, and a fresh page alone cannot satisfy it.
  const fit = separate(96 * 1024);
  const fragments = Array.from({ length: 32 }, () => separate(70 * 1024));
  const big = larger ? separate(160 * 1024) : 0;
  module._free(fit);
  for (const ptr of fragments) module._free(ptr);
  module._free(big);
  const before = module.HEAPU8.length;
  const ptr = module._malloc(96 * 1024);
  expect(ptr).toBe(larger ? big : fit);
  expect(module.HEAPU8.length).toBe(before);
  module._free(ptr);
  for (const guard of guards) module._free(guard);
});

it('rejects overflowing sizes without losing the original allocation', async () => {
  const module = await createModule();
  const block = replace(module, undefined, 1024, 0xaf);
  expect(module._calloc(65536, 65536)).toBe(0);
  expect(module._malloc(0xfffffff8)).toBe(0);
  expect(module._realloc(block.address, 0xffffffff)).toBe(0);
  check(module, block);
  expect(module._realloc(block.address, 0)).toBe(0);
  module._free(0);
});
