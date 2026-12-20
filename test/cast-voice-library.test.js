import assert from 'node:assert/strict';
import test from 'node:test';
import { exportVoiceLibrary, readVoiceLibrary, matchVoiceLibrary, planVoiceImport, MAX_LIBRARY_BYTES } from '../src/cast-voice-library.js';
import { castVoiceDefaults, updateCardCastPreferences, normalizeCastVoices } from '../src/cast-voices.js';

const bytes = value => new TextEncoder().encode(JSON.stringify(value));
const base = { format: 'sce_voice_library', version: 1, provider: 'source', model: 'source-model' };
const profile = { enabled: ['first', 'second', 'manual'], custom: ['manual', 'unused'], main: 'first', npc: 'second', narrator: 'manual',
  assignments: { private: 'second' } };

test('a portable library contains only enabled IDs, public labels, custom markers and the source provider and model', () => {
  const catalog = new Map([['first', { name: 'A', gender: 'female', previewUrl: 'private audio' }]]);
  const saved = exportVoiceLibrary({ id: 'private', apiKey: 'secret', provider: 'source', model: 'source-model' }, profile, catalog);
  assert.deepEqual(saved, { ...base, voices: [
    { id: 'first', name: 'A', gender: 'female' }, { id: 'second', name: 'second' }, { id: 'manual', name: 'manual', custom: true },
  ] });
  const parsed = readVoiceLibrary(bytes(saved));
  assert.deepEqual(matchVoiceLibrary(parsed, new Map([['manual', {}]])).matched, ['manual']);
});

test('IDs are exact, duplicates are ignored, and unverified custom entries require opt-in', () => {
  const input = readVoiceLibrary(bytes({ ...base, voices: [
    { id: 'second' }, { id: 'new' }, { id: 'new' }, { id: 'FIRST', name: 'First' }, { id: 'manual2', custom: true },
  ] }));
  const matches = matchVoiceLibrary(input, new Map([['first', { name: 'First' }], ['second', {}], ['new', {}]]));
  assert.equal(input.duplicates, 1);
  assert.deepEqual(matches.matched, ['second', 'new']);
  assert.equal(matches.missing[0].id, 'FIRST');
  const merge = planVoiceImport(profile, matches);
  assert.deepEqual(merge.enabled, [...profile.enabled, 'new']);
  assert.deepEqual([merge.added, merge.existing, merge.skipped, merge.removed], [1, 1, 2, 0]);
  const replace = planVoiceImport(profile, matches, { replace: true, includeCustom: true });
  assert.deepEqual(replace.enabled, ['second', 'new', 'manual2']);
  assert.deepEqual(replace.custom, ['manual', 'unused', 'manual2']);
  assert.deepEqual([replace.added, replace.existing, replace.skipped, replace.removed], [2, 1, 1, 2]);
  const defaults = castVoiceDefaults({ ...profile, enabled: replace.enabled }, replace.enabled.map(id => ({ id })));
  assert.deepEqual([defaults.main, defaults.npc, defaults.narrator], ['first', 'second', 'manual']);
});

test('empty and unmatched imports leave the destination intact even in Replace mode', () => {
  for (const voices of [[], [{ id: 'unknown' }], [{ id: 'manual', custom: true }]]) {
    const matches = matchVoiceLibrary(readVoiceLibrary(bytes({ ...base, voices })), new Map());
    const plan = planVoiceImport(profile, matches, { replace: true });
    assert.match(plan.error, /No matching voices/);
    assert.deepEqual(plan.enabled, profile.enabled);
  }
});

test('invalid and oversized files fail before changing selections', () => {
  for (const value of [null, {}, { ...base, voices: [], version: 2 }, { ...base, voices: [{ id: 'one' }, { id: 4 }] },
    { ...base, voices: [{ id: ' ' }] }, { ...base, voices: [{ id: 'x'.repeat(513) }] },
    { ...base, voices: Array.from({ length: 513 }, (_, i) => ({ id: String(i) })) }]) {
    assert.throws(() => readVoiceLibrary(bytes(value)));
  }
  assert.throws(() => readVoiceLibrary(new Uint8Array([0xff])), /valid JSON/);
  assert.throws(() => readVoiceLibrary(new Uint8Array(MAX_LIBRARY_BYTES + 1)), /4 MB/);
});

test('capacity checks avoid truncating enabled or custom voices, including simultaneous card edits', () => {
  const full = Array.from({ length: 512 }, (_, i) => String(i));
  const matches = { matched: ['new'], unverified: [{ id: 'custom' }], missing: [] };
  assert.match(planVoiceImport({ ...profile, enabled: full }, matches).error, /512 enabled/);
  assert.equal(planVoiceImport({ ...profile, enabled: full }, matches, { replace: true }).error, '');
  assert.match(planVoiceImport({ ...profile, custom: full }, matches, { includeCustom: true }).error, /512 custom/);
  const settings = enabled => normalizeCastVoices({ profiles: [{ connectionId: 'c', enabled }] });
  assert.throws(() => updateCardCastPreferences(settings(full), settings([]), settings(['new'])), /512 enabled/);
});
