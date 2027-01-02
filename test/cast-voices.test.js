import assert from 'node:assert/strict';
import test from 'node:test';
import { castVoiceGroup, inheritedCastNarrator, normalizeCastVoices, planCastSpeech, resolveCastConnection, updateCardCastPreferences, updateChatCastPreferences } from '../src/cast-voices.js';

const characters = [
  { id: 'char:rowan', name: 'Rowan Vale', role: 'main' },
  { id: 'npc:mara', name: 'Mara Venn', role: 'npc' },
];
const routing = {
  characters,
  profile: { narrator: 'Heart', main: 'Michael', assignments: { 'char:rowan': 'Adam', 'npc:mara': 'Bella' } },
  voices: ['Heart', 'Michael', 'Adam', 'Bella'].map(id => ({ id })),
};

test('a single reply routes narration, card characters, tracked NPCs and unknown dialogue in order', () => {
  const content = 'The latch clicked. “Stay close,” Rowan Vale said. “I’ll look,” Mara replied.\nMara Venn: “Clear.”\n“Wait,” Ellis said.';
  const plan = planCastSpeech(content, routing);
  assert.deepEqual(plan.map(item => item.voice), ['Heart', 'Adam', 'Heart', 'Bella', 'Heart', 'Bella', 'Michael', 'Heart']);
  assert(plan.some(item => item.text === 'Clear.'));
  assert(!plan.some(item => item.text.includes('Mara Venn:')));
});

test('merged dialogue uses the final confident expression while preserving original voices, text and timing groups', () => {
  const segments = ['Shy', 'Big Laugh', 'Hold', '../arbitrary', undefined].map((expression, index) =>
    ({ action: 'speech', speaker: characters[0], text: String(index), expression }));
  segments.push({ action: 'speech', speaker: characters[1], text: 'Ready?', expression: 'Neutral' });
  const options = { ...routing, identifySpeakers: true, segments };
  const result = planCastSpeech('', options);
  assert.deepEqual(result.map(item => item.expression), ['Big Laugh', 'Neutral']);
  assert.deepEqual(result.map(({ expression, ...item }) => item), planCastSpeech('', {
    ...options, segments: segments.map(({ expression, ...item }) => item),
  }));
  assert(!planCastSpeech('', { ...options, identifySpeakers: false }).some(item => item.expression));
});

test('hidden assignments are used while ambiguous names and host speech detection use defaults', () => {
  const content = '<p>The door opened. <internal><internal>Private tracker</internal>More private text</internal></p> *She hesitates.* “Now,” Mara said.';
  const plan = planCastSpeech(content, { ...routing, voices: routing.voices.slice(0, 2), speechRules: { asterisked: 'thought' } });
  assert.deepEqual(plan, [{ voice: 'Heart', text: 'The door opened.' }, { voice: 'Michael', text: 'She hesitates.' },
    { voice: 'Bella', fallbackVoice: 'Michael', text: 'Now,' }, { voice: 'Heart', text: 'Mara said.' }]);
  const ambiguous = planCastSpeech('“Now,” Mara said.', { ...routing, characters: [...characters, { id: 'npc:other', role: 'npc', name: 'Mara Smith' }] });
  assert.equal(ambiguous[0].voice, 'Michael');
  assert.deepEqual(planCastSpeech('“Now,” Mara said.', { ...routing, voices: [] }), [
    { voice: 'Bella', fallbackVoice: '', text: 'Now,' }, { voice: '', text: 'Mara said.' },
  ]);
});

test('normalizing settings retains disabled assignments and rejects malformed provider entries', () => {
  const settings = normalizeCastVoices({ enabled: true, connectionId: 'local', profiles: [null, {
    connectionId: 'local', model: 'kokoro', enabled: ['heart', 'heart', 4], custom: ['voice.wav'],
    main: 'heart', assignments: { 'imported-character-id': 'unavailable', 'npc:b': null },
  }] });
  assert.deepEqual(settings.profiles, [{ connectionId: 'local', model: 'kokoro', enabled: ['heart'], custom: ['voice.wav'],
    narrator: '', main: 'heart', npc: '', assignments: { 'imported-character-id': 'unavailable' } }]);
  assert.equal(normalizeCastVoices(null).enabled, false);
  assert.equal(settings.modelOverride, '');
  assert.equal(normalizeCastVoices({ connectionId: 'cast', modelOverride: 10 }).modelOverride, '');
});

test('a pinned model stays separate from a followed narrator on the same connection and voice', () => {
  const settings = normalizeCastVoices({ connectionId: 'cast', modelOverride: ' pinned ' });
  const host = { id: 'cast', model: 'other', voice: 'other-voice' };
  const connection = resolveCastConnection(settings, [host]);
  assert.equal(connection.voice, '');
  assert.equal(host.model, 'other');
  const profile = { ...routing.profile, narrator: '', assignments: {} };
  const narrator = { connectionId: 'cast', voice: profile.main };
  const plan = planCastSpeech('The door opened. “Wait.”', { ...routing, profile, connection, narrator });
  assert.deepEqual(plan, [
    { text: 'The door opened.', connectionId: 'cast', voice: 'Michael' },
    { text: 'Wait.', connectionId: 'cast', model: 'pinned', voice: 'Michael' },
  ]);
});

test('inherited dialogue follows the connection while library voices and matches keep the card model', () => {
  const connection = resolveCastConnection({ connectionId: 'cast', modelOverride: 'pinned' },
    [{ id: 'cast', voice: 'Bella', model: 'other' }]);
  const options = { connection, characters: [...characters, { id: 'npc:jo', name: 'Jo', role: 'npc', gender: 'female' }],
    voices: [{ id: 'Bella', gender: 'female' }, { id: 'Adam', gender: 'male' }] };
  const profile = { main: '', npcAutoMatch: true, assignments: { 'char:rowan': 'Adam' } };
  const plan = planCastSpeech('“Hello.”\nMara: “Hi.”\nJo: “Wait.”\nRowan: “Go.”', { ...options, profile });
  assert.deepEqual(plan, [
    { connectionId: 'cast', voice: '', text: 'Hello. Hi.' },
    { connectionId: 'cast', model: 'pinned', voice: 'Bella', fallbackVoice: '', text: 'Wait.' },
    { connectionId: 'cast', model: 'pinned', voice: 'Adam', fallbackVoice: '', text: 'Go.' },
  ]);
  assert.deepEqual(planCastSpeech('“Hello.”\nMara: “Hi.”', { ...options, profile: { main: 'Bella', assignments: {} } }),
    [{ connectionId: 'cast', model: 'pinned', voice: 'Bella', text: 'Hello. Hi.' }]);
});

test('model edits keep their connection across concurrent card changes and protect a full assignment store', () => {
  const before = normalizeCastVoices({ connectionId: 'a' });
  const current = normalizeCastVoices({ connectionId: 'b', modelOverride: 'model-b' });
  assert.equal(updateCardCastPreferences(current, before, { ...before, modelOverride: 'model-a' }).connectionId, 'a');
  assert.equal(updateCardCastPreferences(current, before, { ...before, connectionId: 'c' }).modelOverride, '');
  const chat = normalizeCastVoices({ profiles: Array.from({ length: 16 }, (_, i) => ({
    connectionId: 'a', model: String(i), assignments: { someone: 'v' },
  })) });
  assert.throws(() => updateChatCastPreferences(chat, { profiles: [
    { connectionId: 'b', model: 'new', assignments: { someone: 'v2' } },
  ] }), /16 Cast Voices profiles/);
});

test('a followed narrator keeps its connection and parameters, and NPC and unattributed dialogue have separate fallbacks', () => {
  const profile = { ...routing.profile, narrator: '', npc: 'Bella', assignments: {} };
  const connection = { id: 'cast', voice: 'Michael' };
  const connections = [connection, { id: 'separate' }];
  const global = { connectionId: 'cast', voice: 'Heart' };
  const override = { connectionId: 'separate', voice: '', parameters: { speed: 0.9 } };
  const narrator = inheritedCastNarrator(profile, connections, override, global);
  assert.deepEqual(narrator, override);
  assert.deepEqual(inheritedCastNarrator(profile, [connection], override, global), global);
  assert.equal(inheritedCastNarrator(routing.profile, connections, override, global), null);
  assert.deepEqual(planCastSpeech('The door opened. “Go,” said Ellis. “Wait.”\nRowan: “I’ll stay.”\nMara: “I’m ready.”', {
    ...routing, profile, connection, narrator,
  }), [
    { connectionId: 'separate', voice: '', text: 'The door opened.', parameters: { speed: 0.9 } },
    { connectionId: 'cast', voice: 'Bella', text: 'Go,' },
    { connectionId: 'separate', voice: '', text: 'said Ellis.', parameters: { speed: 0.9 } },
    { connectionId: 'cast', voice: 'Michael', text: 'Wait. I’ll stay.' },
    { connectionId: 'cast', voice: 'Bella', text: 'I’m ready.' },
  ]);
});

test('Voice Library Match prefers unused voices and keeps the earlier NPC matches as the cast grows', () => {
  const profile = { narrator: 'amber', main: 'michael', npcAutoMatch: true, assignments: { 'npc:mara': 'bella' } };
  const voices = [{ id: 'amber', gender: 'female' }, { id: 'bella', gender: 'female' },
    { id: 'dina', gender: 'female' }, { id: 'clara', name: 'Clara (Female)' },
    { id: 'michael', gender: 'male' }, { id: 'studio' }, { id: 'river', gender: 'Non-binary' }];
  const roster = [{ ...characters[1], gender: 'Woman' }, { id: 'npc:nia', role: 'npc', name: 'Nia', gender: 'Woman' }];
  const line = (name, cast = roster) => planCastSpeech(`${name}: “Ready.”`, { characters: cast, profile, voices })[0];
  assert.equal(line('Mara').voice, 'bella');
  assert.deepEqual(line('Nia'), { voice: 'clara', fallbackVoice: 'michael', text: 'Ready.' });

  roster.push({ id: 'npc:eve', role: 'npc', name: 'Eve', gender: 'Female' },
    { id: 'npc:jo', role: 'npc', name: 'Jo', gender: 'Nonbinary' },
    { id: 'npc:ell', role: 'npc', name: 'Ell', gender: 'Unknown' });
  assert.deepEqual(['Nia', 'Eve', 'Jo', 'Ell', 'Ellis'].map(name => line(name).voice), ['clara', 'dina', 'river', 'michael', 'michael']);
  roster.push({ id: 'npc:may', role: 'npc', name: 'May', gender: 'Female' });
  assert(['amber', 'bella', 'clara', 'dina'].includes(line('May').voice));
});

test('catalog grouping uses provider metadata, explicit labels and model-specific IDs without guessing names', () => {
  assert.equal(castVoiceGroup({ id: 'af_bella', name: 'Bella', gender: ' MALE ' }, { model: 'kokoro' }), 'male');
  assert.equal(castVoiceGroup({ id: 'af_bella', name: 'Bella' }, { model: 'kokoro' }), 'female');
  assert.equal(castVoiceGroup({ id: 'af_bella', name: 'Bella' }, { model: 'omni' }), 'other');
  assert.equal(castVoiceGroup({ id: 'custom', name: 'Studio (Female)' }, {}), 'female');
  assert.equal(castVoiceGroup({ id: 'custom', name: 'Studio (Female)', gender: 'non-binary' }, {}), 'other');
});
