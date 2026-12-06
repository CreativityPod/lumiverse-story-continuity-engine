import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeCastVoices, planCastSpeech } from '../src/cast-voices.js';

const characters = [
  { id: 'char:rowan', name: 'Rowan Vale', role: 'main' },
  { id: 'npc:mara', name: 'Mara Venn', role: 'npc' },
];
const routing = {
  characters,
  profile: { narrator: 'Heart', main: 'Michael', assignments: { 'char:rowan': 'Adam', 'npc:mara': 'Bella' } },
  usable: ['Heart', 'Michael', 'Adam', 'Bella'],
};

test('a single reply routes narration, card characters, tracked NPCs and unknown dialogue in order', () => {
  const content = 'The latch clicked. “Stay close,” Rowan Vale said. “I’ll look,” Mara replied.\nMara Venn: “Clear.”\n“Wait,” Ellis said.';
  const plan = planCastSpeech(content, routing);
  assert.deepEqual(plan.map(item => item.voice), ['Heart', 'Adam', 'Heart', 'Bella', 'Heart', 'Bella', 'Michael', 'Heart']);
  assert(plan.some(item => item.text === 'Clear.'));
  assert(!plan.some(item => item.text.includes('Mara Venn:')));
});

test('disabled voices, ambiguous names and host speech detection use predictable fallbacks', () => {
  const content = '<p>The door opened. <internal><internal>Private tracker</internal>More private text</internal></p> *She hesitates.* “Now,” Mara said.';
  const plan = planCastSpeech(content, { ...routing, usable: ['Heart', 'Michael'], speechRules: { asterisked: 'thought' } });
  assert.deepEqual(plan, [{ voice: 'Heart', text: 'The door opened.' }, { voice: 'Michael', text: 'She hesitates. Now,' }, { voice: 'Heart', text: 'Mara said.' }]);
  const ambiguous = planCastSpeech('“Now,” Mara said.', { ...routing, characters: [...characters, { id: 'npc:other', role: 'npc', name: 'Mara Smith' }] });
  assert.equal(ambiguous[0].voice, 'Michael');
  assert.deepEqual(planCastSpeech(content, { ...routing, usable: [] }), []);
});

test('normalizing settings retains disabled assignments and rejects malformed provider entries', () => {
  const settings = normalizeCastVoices({ enabled: true, connectionId: 'local', profiles: [null, {
    connectionId: 'local', model: 'kokoro', enabled: ['heart', 'heart', 4], custom: ['voice.wav'],
    main: 'heart', assignments: { 'imported-character-id': 'unavailable', 'npc:b': null },
  }] });
  assert.deepEqual(settings.profiles, [{ connectionId: 'local', model: 'kokoro', enabled: ['heart'], custom: ['voice.wav'],
    narrator: '', main: 'heart', assignments: { 'imported-character-id': 'unavailable' } }]);
  assert.equal(normalizeCastVoices(null).enabled, false);
});
