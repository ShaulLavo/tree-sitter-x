import { expect, it } from 'vitest';
import { NativeTheme } from '../src/native/theme.ts';
import { normalizeTheme, normalizedPacket, snapshotInput } from '../src/native/theme-input.ts';
import { COMPILE_DEFAULTS, INPUT_DEFAULTS, RESOLVE_DEFAULTS } from '../src/native/theme-contract.ts';
import type { AcquiredInput, BudgetCode, InputLimits, OperationalFailure, Outcome } from '../src/native/theme-contract.ts';
import { encodePathPacket } from '../src/native/theme-packet.ts';

function value<T>(result: Outcome<T> | OperationalFailure): T {
  if (result.kind !== 'ok') throw new Error(JSON.stringify(result));
  return result.value;
}
function input(bytes: Uint8Array = new TextEncoder().encode('{}')): AcquiredInput {
  return { root: 't', resources: [{ id: 't', format: 'json', bytes }], edges: [] };
}
function normalizedTheme() {
  return value(normalizeTheme(value(snapshotInput(input())), 'raw', 'review-target'));
}

it('copies acquired bytes without calling a caller-controlled slice method', () => {
  const original = Buffer.from('{"tokenColors":[{"settings":{"foreground":"#112233"}}]}');
  const expected = value(snapshotInput(input(Buffer.from(original))));
  Object.defineProperty(original, 'slice', { value: () => Buffer.from('{}') });
  const snapshot = value(snapshotInput(input(original)));
  expect(snapshot.acquisitionRevision).toBe(expected.acquisitionRevision);
  expect(normalizedPacket(value(normalizeTheme(snapshot, 'raw', 'review-target'))))
    .toEqual(normalizedPacket(value(normalizeTheme(expected, 'raw', 'review-target'))));
});

it.each(['toString', 'constructor', '__proto__'])('rejects inherited option name %s during acquisition', key => {
  expect(snapshotInput(input(), { ...INPUT_DEFAULTS, [key]: 0 })).toMatchObject({ kind: 'invalid', code: 'schema' });
});
it.each(['toString', 'constructor', '__proto__'])('rejects inherited option name %s during compilation', async key => {
  const result = await NativeTheme.compile(normalizedTheme(), { ...COMPILE_DEFAULTS, [key]: 0 });
  try { expect(result).toMatchObject({ kind: 'invalid', code: 'schema' }); }
  finally { if (result.kind === 'ok') result.value.dispose(); }
});
it.each(['toString', 'constructor', '__proto__'])('rejects inherited option name %s during resolution', async key => {
  const theme = value(await NativeTheme.compile(normalizedTheme()));
  try { expect(theme.resolve(value(encodePathPacket([[]])), { ...RESOLVE_DEFAULTS, [key]: 0 })).toMatchObject({ kind: 'invalid', code: 'schema' }); }
  finally { theme.dispose(); }
});

const narrower: readonly { options: Partial<InputLimits>; code: BudgetCode }[] = [
  { options: { inputBytes: 0 }, code: 'input-bytes' },
  { options: { resources: 0 }, code: 'resources' },
  { options: { resourceIdBytes: 0 }, code: 'resource-id-bytes' },
];
it.each(narrower)('checks narrower $code caps against an existing snapshot', ({ options, code }) => {
  expect(normalizeTheme(value(snapshotInput(input())), 'raw', 'review-target', options)).toMatchObject({ kind: 'budget', code, limit: 0 });
});
it('accepts exact acquired-input caps and checks narrowed include depth', () => {
  const snapshot = value(snapshotInput(input()));
  expect(normalizeTheme(snapshot, 'raw', 'review-target', { inputBytes: 2, resources: 1, resourceIdBytes: 1, includeDepth: 0 })).toMatchObject({ kind: 'ok' });
  const acquired: AcquiredInput = { root: 'a', resources: [
    { id: 'a', format: 'json', bytes: new TextEncoder().encode('{"include":"b"}') },
    { id: 'b', format: 'json', bytes: new TextEncoder().encode('{}') },
  ], edges: [{ from: 'a', to: 'b', ordinal: 0 }] };
  const included = value(snapshotInput(acquired));
  expect(normalizeTheme(included, 'raw', 'review-target', { includeDepth: 1 })).toMatchObject({ kind: 'ok' });
  expect(normalizeTheme(included, 'raw', 'review-target', { includeDepth: 0 })).toMatchObject({ kind: 'budget', code: 'include-depth', limit: 0 });
});
