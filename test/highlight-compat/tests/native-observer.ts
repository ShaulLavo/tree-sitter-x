import { readFile } from 'node:fs/promises';
import { address } from '../src/native/decode.ts';
import { invoke } from '../src/native/runtime.ts';
import type { Foreign, Runtime } from '../src/native/runtime.ts';

const SCOPE_TEST_OBSERVER = new URL('../../../lib/scope-compat/build/scope-test-observer.wasm', import.meta.url);

/** Loads the scope-compat allocator observer into `runtime` and arms it; pair with `invoke(observer, 'scope_test_reset')`. */
export async function installScopeTestObserver(runtime: Runtime): Promise<Foreign> {
  const observer = await runtime.extension(new WebAssembly.Module(await readFile(SCOPE_TEST_OBSERVER)));
  invoke(observer, 'scope_test_install');
  return observer;
}

type AllocatorWrapper = (
  exports: Record<string, unknown>,
  observed: (name: string, fn: CallableFunction) => (...args: unknown[]) => unknown,
) => boolean;

const ALLOCATORS = ['malloc', 'calloc', 'realloc', 'free'] as const;

function directWrapper(
  exports: Record<string, unknown>,
  observed: (name: string, fn: CallableFunction) => (...args: unknown[]) => unknown,
): boolean {
  for (const name of ALLOCATORS) {
    const fn = exports[name];
    if (typeof fn === 'function') exports[name] = observed(name, fn);
  }
  return true;
}

export function observeRuntimeAllocations(wrapExports: AllocatorWrapper = directWrapper) {
  const original = WebAssembly.instantiate;
  const live = new Set<number>();
  const calls = new Map<string, number>();
  let memory: WebAssembly.Memory | undefined;
  let grow = false;

  function record(name: string, args: unknown[], result: unknown): void {
    calls.set(name, (calls.get(name) ?? 0) + 1);
    if (name === 'free') { live.delete(address(args[0])); return; }
    const pointer = address(result);
    if (name === 'realloc' && (pointer || args[1] === 0)) live.delete(address(args[0]));
    if (pointer) live.add(pointer);
  }

  function observed(name: string, fn: CallableFunction) {
    return (...args: unknown[]) => {
      if (grow && name !== 'free' && memory) { grow = false; memory.grow(1); }
      const result: unknown = Reflect.apply(fn, undefined, args);
      record(name, args, result);
      return result;
    };
  }

  function wrap(instance: WebAssembly.Instance): WebAssembly.Instance {
    const exports: Record<string, unknown> = { ...instance.exports };
    if (exports.memory instanceof WebAssembly.Memory) memory = exports.memory;
    if (!wrapExports(exports, observed)) return instance;
    return new Proxy(instance, { get(target, key) { return key === 'exports' ? exports : Reflect.get(target, key, target); } });
  }

  async function instantiate(source: BufferSource | WebAssembly.Module, imports?: WebAssembly.Imports) {
    if (source instanceof WebAssembly.Module) return wrap(await original(source, imports));
    const result = await original(source, imports);
    return { module: result.module, instance: wrap(result.instance) };
  }

  Object.defineProperty(WebAssembly, 'instantiate', { configurable: true, writable: true, value: instantiate });
  return {
    live: () => live.size,
    calls,
    growOnNextAllocation: () => { grow = true; },
    restore: () => Object.defineProperty(WebAssembly, 'instantiate', { configurable: true, writable: true, value: original }),
  };
}
