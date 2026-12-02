import type { NativePack } from '../src/native/component.ts';
import type { PassResult } from '../src/native/decode.ts';

/** Returns the scope names covering `offset` in a successful native scope pass. */
export function scopesAt(pack: NativePack, result: PassResult, offset: number): string[] {
  if (result.status !== 0) throw new Error(`Native scope pass failed with status ${result.status}`);
  for (let i = 0; i < result.segments.length; i += 3) {
    if (offset < result.segments[i] || offset >= result.segments[i + 1]) continue;
    return result.paths[result.segments[i + 2]].map(id => pack.scopes[id]);
  }
  throw new Error(`No native segment at ${offset}`);
}
