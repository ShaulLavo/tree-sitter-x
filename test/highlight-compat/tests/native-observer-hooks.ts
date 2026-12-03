import { afterAll, beforeAll } from 'vitest';
import { Runtime, invoke } from '../src/native/runtime.ts';
import type { Foreign } from '../src/native/runtime.ts';
import { installScopeTestObserver } from './native-observer.ts';

/**
 * Arms the scope-compat allocator observer for the whole test file, then resets it and
 * restores `WebAssembly.instantiate` after the file's tests finish.
 */
export function useScopeTestObserver<Allocations extends { restore(): void }>(allocations: Allocations): Allocations {
  let observer: Foreign | undefined;
  beforeAll(async () => { observer = await installScopeTestObserver(await Runtime.load()); });
  afterAll(() => {
    try { if (observer) invoke(observer, 'scope_test_reset'); } finally { allocations.restore(); }
  });
  return allocations;
}
