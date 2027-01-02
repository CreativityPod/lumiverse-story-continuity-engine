import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { createStoryEngine } from "../src/backend.js";
import { DEFAULT_CONFIG } from "../src/tracker.js";
import { formatStoryClockValue } from "../src/clock.js";
import { CHAT_KEYS, RETIRED_CHAT_KEYS, SETUP_FORMAT, IMPORT_LOADED_TEXT, INITIALIZATION_NOTICE_TEXT, isInitializationNotice, listEligibleTurns, fingerprint } from "../src/state.js";
import { remapStateSources } from "../src/schemas.js";
import { CARD, SOURCES, fixtureState, modelOutput, character } from "./fixtures.js";

function harness() {
  const files = new Map(), variables = new Map(), events = new Map(), sent = [], requests = [], noticeDeletes = [];
  const messages = new Map([["chat", [{ id: "a0", role: "assistant", content: CARD.first_mes, swipe_id: 0 }]]]);
  const cards = new Map([["ada", structuredClone(CARD)]]), chats = new Map([["chat", { id: "chat", character_id: "ada", metadata: {} }]]);
  let response = null, messageSequence = 0;
  const permissions = new Set(["generation", "interceptor", "chat_mutation", "characters", "chats", "ui_panels"]);
  const api = {
    permissions: { has: permission => permissions.has(permission), onChanged: () => {} },
    storage: { getJson: async (path, options) => structuredClone(files.get(path) ?? options?.fallback), setJson: async (path, value) => files.set(path, structuredClone(value)),
      list: async prefix => [...files.keys()].filter(path => path.startsWith(`${prefix}/`)).map(path => path.slice(prefix.length + 1)),
      read: async path => JSON.stringify(files.get(path)), delete: async path => files.delete(path) },
    variables: { chat: {
      set: async (id, key, value) => variables.set(`${id}:${key}`, value),
      list: async id => Object.fromEntries([...variables].filter(([key]) => key.startsWith(`${id}:`)).map(([key, value]) => [key.slice(id.length + 1), value])),
      delete: async (id, key) => variables.delete(`${id}:${key}`),
    } },
    chats: { get: async id => structuredClone(chats.get(id) ?? null) }, characters: { get: async id => structuredClone(cards.get(id) ?? null) },
    chat: { getMessages: async id => { if (!messages.has(id)) throw new Error("Chat not found"); return structuredClone(messages.get(id)); },
      appendMessage: async (id, message, options) => { const entry = { ...message, id: `appended-${++messageSequence}`, swipe_id: 0 }; messages.get(id).push(entry);
        if (options?.triggerGeneration) messages.get(id).push({ id: "begin-response", role: "assistant", content: "Ada waits at the station." }); return { id: entry.id }; },
      deleteMessage: async (chatId, messageId) => {
        const entry = messages.get(chatId)?.find(message => message.id === messageId); if (!entry) throw new Error("Message not found");
        messages.set(chatId, messages.get(chatId).filter(message => message.id !== messageId));
        if (isInitializationNotice(entry)) noticeDeletes.push(structuredClone(entry));
        if (isInitializationNotice(entry)) await events.get("MESSAGE_DELETED")?.({ chatId, messageId,
          message: { id: entry.id, is_user: false, content: entry.content, extra: { spindle_metadata: entry.metadata } } }, "owner");
      } },
    connections: { list: async () => [{ id: "default", provider: "openai", is_default: true }], get: async () => null },
    generate: { quiet: async input => { requests.push(input); if (response) return response(input); const state = modelOutput(undefined, { initialize: input.messages[1].content.startsWith("INITIALIZE") });
      if (input.messages[1].content.includes("Coat removed")) state.characters[0].visible.dressAndLayers = "White shirt; blue coat on bench";
      if (input.messages[1].content.includes("Door opened")) state.places[0].currentState = "Side door open";
      return { content: JSON.stringify(state) }; } },
    sendToFrontend: (payload, userId) => sent.push({ payload, userId }), registerInterceptor: handler => { api.interceptor = handler; },
    onFrontendMessage: handler => { api.frontend = handler; }, on: (name, handler) => events.set(name, handler), log: { info() {}, warn() {} },
  };
  const engine = createStoryEngine(api);
  const open = async (chatId = "chat") => engine.handleFrontend({ type: "story_get_status", chatId }, "owner");
  const create = async (chatId = "chat") => engine.handleFrontend({ type: "story_create_setup", chatId, requestId: "create" }, "owner");
  const select = async (chatId = "chat") => { await open(chatId); if ((await engine.loadStore(chatId)).awaitingSetup) await create(chatId); };
  const addTurn = (text, id = "a1") => messages.get("chat").push({ id: `u-${id}`, role: "user", content: "Continue" }, { id, role: "assistant", content: text, swipe_id: 0 });
  return { api, engine, files, variables, messages, cards, chats, events, sent, requests, noticeDeletes, permissions, select, open, create, addTurn, setResponse: handler => { response = handler; } };
}

function addLegacyNotice(h, phase = "ready", id = "legacy-notice") {
  const notice = { id, role: "system", content: INITIALIZATION_NOTICE_TEXT[phase], metadata: { story_continuity_notice: { version: 1, status: phase } } };
  h.messages.get("chat").push(notice); return notice;
}

test("only play-time entities can be deleted at the latest checkpoint, with history and references intact", async () => {
  const h = harness();
  h.cards.get("ada").description += " Orin runs Sandlight Hall.";
  const initial = fixtureState();
  initial.characters.push({ ...character("npc:fenn", "npc"), name: "Fenn" });
  h.setResponse(async () => ({ content: JSON.stringify(modelOutput(initial, { initialize: true })) }));
  await h.select();
  const baseline = (await h.engine.loadStore("chat")).baseline;
  const added = structuredClone(baseline);
  added.characters.push({ ...character("npc:mara", "npc"), name: "Mara" }, { ...character("npc:orin", "npc"), name: "Orin" });
  added.places.push({ ...initial.places[0], id: "place:ember", name: "Ember Point" }, { ...initial.places[0], id: "place:sandlight", name: "Sandlight Hall" });
  added.relationships.push({ id: "rel:mara", fromId: "npc:mara", toId: "char:ada", publicStatus: "Friends", privateState: "Unknown", boundaryOrConcern: "Unknown", sourceMessageId: "a1" });
  added.objectives.push({ id: "objective:mara", ownerId: "npc:mara", objective: "Meet Ada", status: "active", timing: "Unknown", sourceMessageId: "a1" });
  h.setResponse(async () => ({ content: JSON.stringify(modelOutput(added, { previousState: baseline })) }));
  h.addTurn("Mara explored Ember Point. Orin returned to Sandlight Hall.");
  await h.engine.schedule("chat", {}, "owner");

  const earlier = (await h.engine.loadStore("chat")).checkpoints["a1::0"];
  const { characters, places } = earlier.state;
  const mara = characters.find(char => char.name === "Mara"), orin = characters.find(char => char.name === "Orin");
  const ember = places.find(place => place.name === "Ember Point"), sandlight = places.find(place => place.name === "Sandlight Hall");
  const fenn = characters.find(char => char.name === "Fenn");
  const next = structuredClone(earlier.state);
  next.characters.find(char => char.id === orin.id).name = "Orry";
  next.characters.find(char => char.id === fenn.id).visible.activity = "Waiting for a train";
  h.setResponse(async () => ({ content: JSON.stringify(modelOutput(next, { previousState: earlier.state })) }));
  h.addTurn("Orin now goes by Orry. Fenn waits at the Station.", "a2");
  await h.engine.schedule("chat", {}, "owner");

  const status = await h.engine.status("chat", "owner");
  assert.deepEqual(status.removableEntities, { characters: [mara.id], places: [ember.id] });
  const remove = async (kind, entityId, revision = status.revision) => {
    await h.engine.handleFrontend({ type: "story_remove_snapshot_entity", requestId: "remove", chatId: "chat", kind, entityId, revision }, "owner");
    return h.sent.at(-1).payload;
  };
  for (const id of [fenn.id, orin.id, "char:ada"]) assert.equal((await remove("characters", id)).ok, false);
  for (const id of [sandlight.id, "place:station"]) assert.equal((await remove("places", id)).ok, false);
  assert.equal((await remove("characters", mara.id, status.revision - 1)).ok, false);
  const reply = h.messages.get("chat").at(-1);
  reply.swipe_id = 1;
  assert.equal((await remove("characters", mara.id)).ok, false);
  reply.swipe_id = 0;

  assert.equal((await remove("characters", mara.id)).ok, true);
  assert.equal((await remove("places", ember.id, status.revision + 1)).ok, true);
  const store = await h.engine.loadStore("chat");
  assert.deepEqual(store.checkpoints["a1::0"], earlier);
  assert.deepEqual(store.checkpoints["a2::0"].state, store.current);
  assert.deepEqual(store.current.characters.map(char => char.name), ["Ada", "Fenn", "Orry"]);
  assert.deepEqual(store.current.places.map(place => place.name), ["Station", "Sandlight Hall"]);
  assert.deepEqual(store.current.relationships, []);
  assert.deepEqual(store.current.objectives, []);
  assert.deepEqual(JSON.parse(h.variables.get(`chat:${CHAT_KEYS.state}`)), store.current);

  const prompt = [{ role: "user", content: "Look for Mara at Ember Point." }];
  const assembled = await h.engine.intercept(prompt, { chatId: "chat", userId: "owner" });
  assert.doesNotMatch(assembled.messages.find(message => message.storyContinuityOwned).content, /Mara|Ember Point/);
  assert.deepEqual((await h.engine.loadStore("chat")).current, store.current);
});

test('group chats keep their Cast Voices settings when the story profile is rebuilt', async () => {
  const h = harness();
  h.chats.get('chat').metadata = { group: true, character_ids: ['ada'] };
  await h.select();
  const save = { type: 'story_save_cast_voices', chatId: 'chat', scope: 'card', requestId: 'cast', settings: {
    enabled: true, connectionId: 'local', modelOverride: 'kokoro', showPlaybackSummaryInChat: false,
    profiles: [{ connectionId: 'local', model: 'kokoro', main: 'm', enabled: ['m'], assignments: { 'char:ada': 'm' } }],
  } };
  await h.engine.handleFrontend(save, 'owner');
  assert.match(h.sent.at(-1).payload.error, /Media permission/);
  assert.equal((await h.engine.loadStore('chat')).castVoices.enabled, false);
  assert.equal((await h.engine.loadStore('chat')).castVoices.showPlaybackSummaryInChat, true);
  h.permissions.add('media');
  await h.engine.handleFrontend(save, 'owner');
  const saved = h.sent.at(-1).payload.settings;
  assert.equal(h.sent.at(-1).payload.castVoiceSettingsSource, 'chat');
  assert.equal(saved.connectionId, 'local');
  assert.equal(saved.modelOverride, 'kokoro');
  assert.equal(saved.speakerMode, 'local');
  assert.equal(saved.showPlaybackSummaryInChat, false);
  h.messages.get('chat')[0].content = 'The station is dark.';
  await h.engine.schedule('chat', {}, 'owner');
  assert.deepEqual((await h.engine.loadStore('chat')).castVoices, saved);
  assert.deepEqual((await h.engine.status('chat', 'owner')).castVoices, saved);
  const assembled = await h.engine.intercept([{ role: 'user', content: 'Continue' }], { chatId: 'chat', userId: 'owner' });
  assert.match(assembled.messages.find(message => message.storyContinuityOwned).content, /identify who speaks each stretch of dialogue/);
  await h.engine.handleFrontend({ type: 'story_export_setup', chatId: 'chat', requestId: 'export' }, 'owner');
  assert(!JSON.stringify(h.sent.at(-1).payload).includes('castVoices'));
  h.chats.get('chat').metadata.voiceOverrides = { narrator: { connectionId: 'alternate', voice: '', parameters: { speed: 0.9 } } };
  await h.engine.handleFrontend({ type: 'story_cast_voice_message', chatId: 'chat', messageId: 'a0', requestId: 'read' }, 'owner');
  assert.deepEqual(h.sent.at(-1).payload.message, { id: 'a0', content: 'The station is dark.', swipe_id: 0, hasAudio: false, audioId: null,
    chatNarrator: { connectionId: 'alternate', voice: '', parameters: { speed: 0.9 } } });
});

test('chats on the same card share TTS settings and keep separate assignments and switches', async () => {
  const h = harness();
  h.permissions.add('media');
  await h.select();
  const open = async chatId => h.events.get('CHAT_SWITCHED')({ chatId }, 'owner');
  const save = async (chatId, settings, scope) => {
    const { castVoices: previousSettings } = await h.engine.status(chatId, 'owner');
    await h.engine.handleFrontend({ type: 'story_save_cast_voices', chatId, settings, scope, previousSettings }, 'owner');
    const reply = h.sent.at(-1).payload;
    assert.equal(reply.error, undefined);
  };
  const localProfile = { connectionId: 'cast', model: 'kokoro', enabled: ['narrator', 'main', 'bella'], narrator: 'narrator', main: 'main',
    assignments: { 'char:ada': 'bella' } };
  const first = { enabled: true, autoPlay: true, connectionId: 'cast', modelOverride: 'kokoro', speakerMode: 'decision', speakerConnectionId: 'jev',
    profiles: [localProfile] };
  await save('chat', first, 'card');
  await save('chat', first, 'chat');
  const sharedFile = [...h.files].find(([path]) => path.startsWith('cast-voices/'))?.[1];
  assert.equal(sharedFile.cardId, 'ada');
  assert.equal(Object.hasOwn(sharedFile.preferences, 'enabled'), false);
  assert.equal(Object.hasOwn(sharedFile.preferences.profiles[0], 'assignments'), false);

  h.chats.set('second', { id: 'second', character_id: 'ada', metadata: {} });
  h.messages.set('second', [{ id: 'b0', role: 'assistant', content: CARD.first_mes }]);
  await open('second');
  const inherited = (await h.engine.status('second', 'owner')).castVoices;
  assert.equal(inherited.connectionId, 'cast');
  assert.equal(inherited.modelOverride, 'kokoro');
  assert.equal(inherited.speakerConnectionId, 'jev');
  assert.equal(inherited.enabled, false);
  assert.equal(inherited.autoPlay, false);
  assert.deepEqual(inherited.profiles[0].assignments, {});
  const updated = structuredClone(inherited);
  updated.enabled = true;
  updated.profiles[0].assignments['char:ada'] = 'main';
  await save('second', updated, 'chat');
  assert.equal((await h.engine.loadStore('second')).castVoices.connectionId, '');

  const cardEdit = structuredClone(updated);
  cardEdit.profiles[0].enabled = ['narrator', 'main'];
  cardEdit.profiles[0].npcAutoMatch = true;
  cardEdit.showPlaybackSummaryInChat = false;
  await save('second', cardEdit, 'card');
  const restarted = createStoryEngine(h.api);
  const firstAfter = (await restarted.status('chat', 'owner')).castVoices;
  assert.equal(firstAfter.modelOverride, 'kokoro');
  const secondAfter = (await restarted.status('second', 'owner')).castVoices;
  assert.deepEqual(firstAfter.profiles[0].enabled, ['narrator', 'main']);
  assert.equal(firstAfter.profiles[0].npcAutoMatch, true);
  assert.equal(secondAfter.profiles[0].npcAutoMatch, true);
  assert.equal(firstAfter.showPlaybackSummaryInChat, false);
  assert.equal(firstAfter.profiles[0].assignments['char:ada'], 'bella');
  assert.equal(secondAfter.profiles[0].assignments['char:ada'], 'main');
  assert.equal((await restarted.status('second', 'other-user')).castVoices.connectionId, '');
  await save('second', { ...secondAfter, modelOverride: '' }, 'card');
  assert.equal((await h.engine.status('chat', 'owner')).castVoices.modelOverride, '');
});

for (const group of [false, true]) test(`a full ${group ? 'group chat' : 'card'} rejects oversized and stale profile additions without eviction`, async () => {
  const h = harness();
  h.permissions.add('media');
  h.chats.get('chat').metadata.group = group;
  await h.select();
  const save = async (settings, previousSettings) => {
    await h.engine.handleFrontend({ type: 'story_save_cast_voices', chatId: 'chat', settings, previousSettings, scope: 'card' }, 'owner');
    return h.sent.at(-1).payload;
  };
  const profiles = Array.from({ length: 16 }, (_, i) => ({ connectionId: 'cast', model: 'm' + i, enabled: ['v' + i] }));
  const initial = { connectionId: 'cast', modelOverride: 'm0', profiles };
  const saved = (await save(initial, {})).settings;
  assert.equal(saved.profiles.length, 16);
  const extra = { connectionId: 'cast', model: 'extra' };
  for (const incoming of [[extra, ...profiles], [extra, ...profiles.slice(1)]]) {
    const reply = await save({ ...initial, modelOverride: 'extra', profiles: incoming }, { profiles: profiles.slice(1) });
    assert.match(reply.error, /16 Cast Voices profiles/);
    assert.deepEqual((await h.engine.status('chat', 'owner')).castVoices, saved);
  }
  const switched = await save({ ...saved, modelOverride: 'm15' }, saved);
  assert.equal(switched.settings.modelOverride, 'm15');
  assert.deepEqual(switched.settings.profiles, saved.profiles);
});

async function castDecisionChat() {
  const h = harness();
  h.permissions.add('media'); h.permissions.add('decisions');
  h.api.host = { capabilities: { 'decisions-v1': 1 } };
  await h.select();
  const path = h.engine.pathFor('chat');
  h.files.get(path).current.characters.push({ ...character('npc:mara', 'npc'), name: 'Mara' });
  const content = '“Stay,” Ada said. Mara opens the window. “We can leave.” “Which way?” “Now?” <tracker>Hidden direction</tracker>';
  h.addTurn(content, 'cast-reply');
  const decision = { type: 'story_cast_voice_decide', chatId: 'chat', messageId: 'cast-reply',
    content, swipeId: 0, connectionId: 'speaker-provider', requestId: 'cast-decision' };
  const read = async (overrides = {}, engine = h.engine) => {
    await engine.handleFrontend({ ...decision, ...overrides }, 'owner');
    const { outcome, attributions } = h.sent.at(-1).payload;
    return { outcome, attributions };
  };
  const settings = { enabled: true, connectionId: 'tts-provider', speakerMode: 'decision', speakerConnectionId: 'speaker-provider' };
  const configure = async (overrides, scope = 'card') => {
    const previousSettings = (await h.engine.status('chat', 'owner')).castVoices;
    await h.engine.handleFrontend({ type: 'story_save_cast_voices', chatId: 'chat', scope, settings: { ...settings, ...overrides }, previousSettings }, 'owner');
  };
  await configure({}, 'chat');
  return { ...h, configure, read, path, content };
}

test('Cast Voices batches every spoken quote, accepts confident matches, and caches the exact swipe', async () => {
  const h = await castDecisionChat(), requests = [];
  h.api.decisions = { evaluate: async request => {
    requests.push(request);
    const keys = Object.keys(request.questions);
    const answer = (choice, confidence, probability) => ({ type: 'choice', choice, confidence, probabilities: { [choice]: probability } });
    return { answers: { [keys[0]]: answer('cast_2', .9, .8), [keys[1]]: answer('cast_1', .7, .99), [keys[2]]: answer('cast_2', .9, .4),
      [keys[3]]: answer('unknown', 1, 1) } };
  } };
  await h.configure({ speakerMode: 'local' });
  assert.deepEqual(await h.read(), { outcome: 'unavailable', attributions: {} });
  assert.equal(requests.length, 0);
  await h.configure();
  assert.deepEqual(await h.read({ swipeId: 9 }), { outcome: 'stale', attributions: {} });
  assert.deepEqual(await h.read({ content: 'stale or supplied text' }), { outcome: 'stale', attributions: {} });
  assert.equal(requests.length, 0);

  const roster = h.files.get(h.path).current.characters.map(({ id, name, role }) => ({ id, name, role })).sort((a, b) => a.id.localeCompare(b.id));
  const previousKey = createHash('sha256').update(JSON.stringify([1, 'owner', 'cast-reply', 0, h.content, 'speaker-provider', roster])).digest('hex');
  h.files.get(h.path).castSpeakerCache = [{ key: previousKey, attributions: { [h.content.indexOf('“We can leave.')]: 'char:ada' } }];
  const first = await h.read();
  assert.deepEqual(first, { outcome: 'evaluated', attributions: { [h.content.indexOf('“Stay,')]: 'npc:mara' } });
  assert.equal(requests.length, 1);
  const request = requests[0];
  assert.equal(request.connection_id, 'speaker-provider');
  assert.equal(request.userId, 'owner');
  assert.deepEqual(Object.keys(request.questions), ['quote_1', 'quote_2', 'quote_3', 'quote_4']);
  assert.equal(Object.hasOwn(request.state, 'knownSpeakers'), false);
  assert.deepEqual(Object.values(request.state.spoken), ['Stay,', 'We can leave.', 'Which way?', 'Now?']);
  assert.match(Object.values(request.questions)[0].criteria.cast_2, /Mara/);
  assert.doesNotMatch(JSON.stringify(request), /Lantern Guild|Hidden direction|npc:mara/);

  // A subsequent settings save shares the chat queue with the cache write.
  await h.configure({ autoPlay: true }, 'chat');
  assert.notEqual(h.files.get(h.path).castSpeakerCache[0].key, previousKey);
  const restarted = createStoryEngine(h.api);
  await restarted.handleFrontend({ type: 'story_get_status', chatId: 'chat' }, 'owner');
  assert.deepEqual(await h.read({}, restarted), { ...first, outcome: 'cached' });
  assert.equal(requests.length, 1);
  const reply = h.messages.get('chat').at(-1);
  reply.swipe_id = 1;
  assert.deepEqual(await h.read({ swipeId: 1 }, restarted), first);
  reply.content = h.content.replace('window', 'shutter');
  assert.equal((await h.read({ swipeId: 1, content: reply.content }, restarted)).outcome, 'evaluated');
  assert.equal(requests.length, 3);
  reply.content = 'Ada checked the window.';
  assert.deepEqual(await h.read({ swipeId: 1, content: reply.content }, restarted), { outcome: 'no_quotes', attributions: {} });
  reply.content = '“Ready.” '.repeat(257);
  assert.deepEqual(await h.read({ swipeId: 1, content: reply.content }, restarted), { outcome: 'oversize', attributions: {} });
  assert.equal(requests.length, 3);
});

test('dialogue expressions share speaker evaluation, accept independent confident answers and use a distinct cache', async () => {
  const h = await castDecisionChat(), calls = [];
  const choice = (choice, confidence = .9, probability = .9) => ({ type: 'choice', choice, confidence, probabilities: { [choice]: probability } });
  h.api.decisions = { evaluate: async request => {
    calls.push(request);
    return { answers: {
      quote_1: choice('cast_1'), quote_2: choice('cast_2'), quote_3: choice('cast_2'), quote_4: choice('unknown'),
      expression_1: choice('Big Laugh', .75, .6), expression_2: choice('Hold'),
      expression_3: choice('Shy', .74), expression_4: choice('Playful'),
    } };
  } };
  await h.configure();
  const regular = await h.read();
  await h.configure();
  assert.equal(h.sent.find(entry => entry.payload.type === 'story_cast_voice_decision_result').payload.expressions, undefined);
  const request = { includeExpressions: true };
  assert.deepEqual(await h.read(request), regular);
  const expected = { [h.content.indexOf('“Stay,')]: 'Big Laugh', [h.content.indexOf('“We can leave.')]: 'Hold' };
  assert.deepEqual(h.sent.at(-1).payload.expressions, expected);
  assert.equal(calls.length, 2);
  const combined = calls[1];
  assert.equal(Object.keys(combined.questions).length, 8);
  assert.deepEqual(combined.questions.quote_1, calls[0].questions.quote_1);
  assert.deepEqual(combined.state, calls[0].state);
  assert.equal(Object.keys(combined.questions.expression_1.criteria).length, 18);
  assert.match(combined.questions.expression_1.instructions, /visible.*quote_1/);
  assert.doesNotMatch(JSON.stringify(combined), /Hidden direction|Lantern Guild|char:ada|npc:mara|portraits/);
  await h.configure();
  const saved = h.files.get(h.path).castSpeakerCache[0];
  assert.deepEqual(saved.expressions, expected);
  saved.expressions[h.content.indexOf('“Which way?')] = '../../bad';
  saved.expressions[9999] = 'Happy';
  const restarted = createStoryEngine(h.api);
  await restarted.handleFrontend({ type: 'story_get_status', chatId: 'chat' }, 'owner');
  assert.equal((await h.read(request, restarted)).outcome, 'cached');
  assert.deepEqual(h.sent.at(-1).payload.expressions, expected);
  assert.equal((await h.read({}, restarted)).outcome, 'cached');
  assert.equal(h.sent.at(-1).payload.expressions, undefined);
  assert.equal(calls.length, 2);
  h.api.decisions.evaluate = async () => ({ answers: {
    quote_1: choice('cast_1'), quote_2: choice('cast_2'), quote_3: choice('cast_1'), quote_4: choice('cast_1', .7),
    expression_1: choice('unsupported'), expression_2: choice('Afraid', .98, .59), expression_4: choice('Shy'),
  } });
  h.messages.get('chat').at(-1).swipe_id = 1;
  const next = await h.read({ ...request, swipeId: 1 }, restarted);
  assert.equal(Object.keys(next.attributions).length, 3);
  assert.deepEqual(h.sent.at(-1).payload.expressions, {});
});

test('long replies retain all speaker questions within the host Decision limit', async () => {
  const h = await castDecisionChat(), requests = [];
  h.api.decisions = { evaluate: async request => { requests.push(request); return { answers: {} }; } };
  await h.configure();
  for (const count of [128, 129, 256]) {
    const content = '“Ready.” '.repeat(count);
    h.messages.get('chat').at(-1).content = content;
    assert.equal((await h.read({ content, includeExpressions: true })).outcome, 'evaluated');
    const { questions } = requests.at(-1);
    assert.equal(Object.keys(questions).length, count === 128 ? 256 : count);
    assert(questions['quote_' + count]);
    assert.equal(Boolean(h.sent.at(-1).payload.expressionsLimited), count > 128);
  }
  assert.equal(requests.length, 3);
});

test('a failed or timed-out Cast Voices Decision request resolves locally and leaves the swipe eligible to retry', async t => {
  const h = await castDecisionChat();
  await h.configure();
  h.api.decisions = { evaluate: async () => { throw new Error('PROVIDER_ERROR'); } };
  assert.deepEqual(await h.read(), { outcome: 'failed', attributions: {} });
  assert.equal(h.files.get(h.path).castSpeakerCache?.length ?? 0, 0);

  t.mock.timers.enable({ apis: ['setTimeout'] });
  const started = Promise.withResolvers();
  h.api.decisions.evaluate = async (request, { signal }) => {
    started.resolve(signal);
    return new Promise(() => {});
  };
  const pending = h.read();
  const signal = await started.promise;
  t.mock.timers.tick(2999);
  assert.equal(signal.aborted, false);
  t.mock.timers.tick(1);
  assert.deepEqual(await pending, { outcome: 'timeout', attributions: {} });
  assert.equal(signal.aborted, true);
  assert.equal(h.files.get(h.path).castSpeakerCache?.length ?? 0, 0);
  h.permissions.delete('decisions');
  assert.deepEqual(await h.read(), { outcome: 'unavailable', attributions: {} });
});

test('preview text is saved once per user across chats and restored after a restart', async () => {
  const h = harness(), files = new Map();
  h.api.userStorage = {
    getJson: async (path, { fallback, userId }) => files.get(`${userId}/${path}`) ?? fallback,
    setJson: async (path, data, { userId }) => { files.set(`${userId}/${path}`, structuredClone(data)); },
  };
  await h.engine.handleFrontend({ type: 'story_cast_voice_preview_save', chatId: 'first', requestId: 'save', text: '  A custom line.  ' }, 'owner');
  const restarted = createStoryEngine(h.api);
  await restarted.handleFrontend({ type: 'story_cast_voice_preview_get', chatId: 'second', requestId: 'load' }, 'owner');
  assert.deepEqual(h.sent.at(-1), { userId: 'owner', payload: { type: 'story_cast_voice_preview_text', requestId: 'load', text: 'A custom line.' } });
  await restarted.handleFrontend({ type: 'story_cast_voice_preview_get', requestId: 'other' }, 'other-user');
  assert.equal(h.sent.at(-1).payload.text, '');
  await restarted.handleFrontend({ type: 'story_cast_voice_preview_save', requestId: 'clear', text: '   ' }, 'owner');
  assert.equal(files.get('owner/cast-voice-preview.json').text, '');
  assert.equal(files.size, 1);
});

test("tracker defaults reach generation and catch-up shares the 300-second reconciliation budget", async t => {
  let now = Date.now();
  const budgets = [];
  t.mock.method(Date, "now", () => now);
  t.mock.method(AbortSignal, "timeout", ms => { budgets.push(ms); return new AbortController().signal; });
  const h = harness(); await h.select();
  assert.equal(h.requests[0].parameters.max_tokens, 16384);
  assert.deepEqual(budgets, [300000]);
  h.addTurn("Ada nods.", "a1"); h.addTurn("Ada looks at the clock.", "a2");
  h.setResponse(async () => { now += 80000; return { content: JSON.stringify(modelOutput()) }; });
  await h.engine.schedule("chat", {}, "owner");
  assert.deepEqual(budgets, [300000, 300000, 220000]);
  assert.equal((await h.engine.loadStore("chat")).lastTrackedMessageId, "a2");
});

test("named deadlines persist across turns and replay with a countdown driven by the fictional clock", async () => {
  const h = harness(), baseline = fixtureState();
  Object.assign(baseline.world, { date: "2031-12-31", time: "23:50" });
  const patch = fields => ({ action: "update", changes: Object.entries(fields).map(([field, value]) => ({ field, value })) });
  const deadline = (id, fields) => ({ id, ...patch(fields) });
  const turn = (world, deadlines = []) => ({ schemaVersion: 3, world: patch(world), characters: [], relationships: [], places: [], objectives: [], deadlines });
  h.setResponse(async () => ({ content: JSON.stringify(modelOutput(baseline, { initialize: true })) }));
  await h.select();
  const responses = [
    turn({ elapsed: "5m" }, [
      deadline("new_d1", { name: "Deliver the notice", dueAt: "start+30m", visibility: "public" }),
      deadline("new_d2", { name: "Silent alarm", dueAt: "end+15m" }),
    ]),
    turn({ elapsed: "15m" }, [deadline("d1", { dueAt: "end+30m" })]),
    turn({ elapsed: "10m" }),
    turn({}, [deadline("d1", { scheduleChange: "reschedule", dueAt: "due+15m" })]),
  ];
  h.setResponse(async () => ({ content: JSON.stringify(responses.shift()) }));
  h.addTurn("A thirty-minute deadline begins. Five minutes pass. A silent alarm starts a fifteen-minute timer.", "a1");
  await h.engine.schedule("chat", {}, "owner");
  const first = (await h.engine.loadStore("chat")).current;
  assert.equal(first.world.time, "23:55");
  assert.equal(first.deadlines[0].dueAt, "2032-01-01T00:20");
  assert.equal(first.deadlines[1].dueAt, "2032-01-01T00:10");
  assert.equal(first.deadlines[0].sourceMessageId, "a1");

  h.addTurn("Fifteen minutes pass. Ada reminds us that we were given thirty minutes.", "a2");
  await h.engine.schedule("chat", {}, "owner");
  const restarted = createStoryEngine(h.api);
  const status = await restarted.status("chat", "owner", true);
  assert.equal(status.snapshot.world.date, "2032-01-01");
  assert.equal(status.snapshot.world.time, "00:10");
  assert.equal(status.snapshot.deadlines.length, 1);
  assert.equal(status.snapshot.deadlines[0].remainingSeconds, 600);
  assert.deepEqual(status.privateState.deadlines, first.deadlines);
  const injected = await restarted.intercept([{ role: "user", content: "We cut to a different location." }], { chatId: "chat", userId: "owner" });
  assert.match(injected.messages[0].content, /Deliver the notice \| due 2032-01-01 00:20 \| 10 minutes remaining/);
  assert.match(injected.messages[0].content, /Silent alarm \| due 2032-01-01 00:10 \| Expired \| private/);

  h.addTurn("Another ten minutes pass.", "a3");
  await restarted.schedule("chat", {}, "owner");
  assert.equal((await restarted.status("chat", "owner")).snapshot.deadlines[0].remainingSeconds, 0);
  h.messages.set("chat", h.messages.get("chat").filter(message => !["a3", "u-a3"].includes(message.id)));
  await restarted.schedule("chat", {}, "owner");
  assert.equal((await restarted.status("chat", "owner")).snapshot.deadlines[0].remainingSeconds, 600);

  h.addTurn("They explicitly add fifteen minutes to the delivery deadline.", "extension");
  await restarted.schedule("chat", {}, "owner");
  const revised = (await restarted.loadStore("chat")).current.deadlines[0];
  assert.equal(revised.id, first.deadlines[0].id);
  assert.equal(revised.dueAt, "2032-01-01T00:35");
  assert.equal(revised.sourceMessageId, "extension");
  responses.push(turn({}, [deadline("d1", { scheduleChange: "reschedule", dueAt: "due+15m" })]));
  await restarted.handleFrontend({ type: "story_reprocess", chatId: "chat", requestId: "redo-extension" }, "owner");
  const result = h.sent.findLast(({ payload }) => payload.type === "story_action_result")?.payload;
  assert.equal(result.requestId, "redo-extension");
  assert.equal(result.ok, true);
  assert.deepEqual((await restarted.loadStore("chat")).current.deadlines[0], revised);
  assert.equal(responses.length, 0);
});

test("reprocessing an older 48-hour alarm saves its 47-hour reading and resolves the due time when the clock is exact", async () => {
  const h = harness(), baseline = fixtureState(), label = "Alarm";
  Object.assign(baseline.world, { date: "December 31", time: "Late at night" });
  const opening = modelOutput(baseline, { initialize: true });
  opening.deadlines = [{ id: "new_d1", name: label, dueAt: "Unknown", timing: "48 hours from when the alarm clock starts at 48:00",
    status: "active", visibility: "public", action: "update" }];
  const turn = (reading, fields = {}) => ({
    schemaVersion: 3, world: { action: Object.keys(fields).length ? "update" : "preserve",
      changes: Object.entries(fields).map(([field, value]) => ({ field, value })) },
    characters: [], relationships: [], places: [], objectives: [],
    deadlines: reading ? [{ id: "d1", action: "update", changes: [{ field: "remaining", value: reading }] }] : [],
  });
  h.setResponse(async () => ({ content: JSON.stringify(opening) }));
  await h.select();
  const initial = (await h.engine.loadStore("chat")).current.deadlines[0];
  assert.equal(initial.remaining, "Unknown");
  assert.equal(initial.dueAt, "Unknown");

  h.addTurn("The alarm display is now down to 47 hours.", "alarm-reading");
  h.setResponse(async () => ({ content: JSON.stringify(turn(null)) }));
  await h.engine.schedule("chat", {}, "owner");
  assert.equal((await h.engine.status("chat", "owner")).snapshot.deadlines[0].remainingSeconds, null);
  h.setResponse(async request => {
    assert.match(request.messages[0].content, /remaining 47h/);
    assert.match(request.messages[1].content, /47 hours/);
    return { content: JSON.stringify(turn("47h")) };
  });
  await h.engine.handleFrontend({ type: "story_reprocess", chatId: "chat", requestId: "retry-reading" }, "owner");
  const reported = await h.engine.status("chat", "owner");
  assert.deepEqual(reported.snapshot.deadlines[0], {
    id: initial.id, name: label, timing: initial.timing, dueAt: "Unknown", remainingSeconds: 47 * 3600, remainingIsReading: true,
  });
  assert.equal(reported.snapshot.world.time, "Late at night");
  const prompt = await h.engine.intercept([{ role: "user", content: "Keep going." }], { chatId: "chat", userId: "owner" });
  assert.match(prompt.messages[0].content, /47 hours remaining \(last reported\)/);

  h.addTurn("It is December 31, 2031 at 11:50 p.m. The alarm still shows exactly 47 hours.", "absolute-clock");
  h.setResponse(async () => ({ content: JSON.stringify(turn("47h", { date: "2031-12-31", time: "23:50" })) }));
  await h.engine.schedule("chat", {}, "owner");
  const anchored = (await h.engine.status("chat", "owner")).snapshot.deadlines[0];
  assert.equal(anchored.id, initial.id);
  assert.equal(anchored.dueAt, "2032-01-02T22:50");
  assert.equal(anchored.remainingIsReading, false);

  h.addTurn("The alarm now reads 46 hours.", "later-reading");
  h.setResponse(async () => ({ content: JSON.stringify(turn("46h", { time: "23:55" })) }));
  await h.engine.schedule("chat", {}, "owner");
  const later = (await h.engine.status("chat", "owner")).snapshot;
  assert.equal(later.world.date, "2032-01-01");
  assert.equal(later.world.time, "00:50");
  assert.equal(later.deadlines[0].dueAt, anchored.dueAt);
  assert.equal(later.deadlines[0].remainingSeconds, 46 * 3600);

  h.addTurn("Ada remembers that they originally had 48 hours.", "old-allowance");
  h.setResponse(async () => ({ content: JSON.stringify(turn("48h")) }));
  await h.engine.schedule("chat", {}, "owner");
  assert.deepEqual((await h.engine.status("chat", "owner")).snapshot.deadlines[0], later.deadlines[0]);

  h.addTurn("The station clock reads 1:20 a.m. The alarm says 42 hours.", "conflicting-clocks");
  h.setResponse(async () => ({ content: JSON.stringify(turn("42h", { time: "01:20", clockSource: "explicit" })) }));
  await h.engine.schedule("chat", {}, "owner");
  const explicit = (await h.engine.status("chat", "owner")).snapshot;
  assert.equal(explicit.world.time, "01:20");
  assert.equal(explicit.deadlines[0].dueAt, anchored.dueAt);
  assert.equal(explicit.deadlines[0].remainingSeconds, 45.5 * 3600);

  h.addTurn("Ada resets the alarm, and the display goes back to 48 hours.", "reset");
  const reset = turn("48h");
  reset.deadlines[0].changes.push({ field: "scheduleChange", value: "reschedule" });
  h.setResponse(async () => ({ content: JSON.stringify(reset) }));
  await h.engine.schedule("chat", {}, "owner");
  const restarted = (await h.engine.status("chat", "owner")).snapshot.deadlines[0];
  assert.equal(restarted.dueAt, "2032-01-03T01:20");
  assert.equal(restarted.remainingSeconds, 48 * 3600);
});

test("failed response evidence stays private, persists across restart, and exposes pending/last tracked turns", async () => {
  const h = harness(); await h.select(); const previous = (await h.engine.loadStore("chat")).current;
  h.addTurn("Ada nods."); h.setResponse(async () => ({ content: "PRIVATE_RESPONSE_EXCERPT", finish_reason: "length", usage: { completion_tokens: 30 } }));
  await h.engine.schedule("chat", {}, "owner");
  const failed = await h.engine.loadStore("chat");
  assert.deepEqual(failed.current, previous); assert.equal(failed.trackerMetrics.firstPass, 1); assert.equal(failed.trackerMetrics.failed, 1);
  assert.equal(failed.trackerMetrics.completionTokens, 60);
  assert.equal(failed.trackerDiagnostics.attempts[1].excerpt, "PRIVATE_RESPONSE_EXCERPT");
  const publicStatus = await h.engine.status("chat", "owner", false);
  assert.equal(publicStatus.trackerInfo.retryPaused, true); assert.equal(publicStatus.trackerInfo.pendingMessageId, "a1");
  assert.equal(publicStatus.trackerInfo.lastTrackedMessageId, "a0");
  assert.ok(!JSON.stringify(publicStatus).includes("PRIVATE_RESPONSE_EXCERPT"));
  assert.ok(![...h.variables.values()].join(" ").includes("PRIVATE_RESPONSE_EXCERPT"));
  const restarted = createStoryEngine(h.api);
  await restarted.schedule("chat", {}, "owner"); assert.equal(h.requests.length, 3);
  const privateStatus = await restarted.status("chat", "owner", true);
  assert.equal(privateStatus.trackerDiagnostics.attempts.length, 2);
  assert.ok(JSON.stringify(privateStatus).includes("PRIVATE_RESPONSE_EXCERPT"));
  h.setResponse(null); await restarted.schedule("chat", { reprocess: true }, "owner");
  const recovered = await restarted.status("chat", "owner", true);
  assert.equal(recovered.trackerInfo.pendingMessageId, ""); assert.equal(recovered.trackerInfo.lastTrackedMessageId, "a1");
  assert.equal(recovered.trackerMetrics.firstPass, 2);
});

test("initial world failure displays validated profiles across restart without committing or exposing private facts", async () => {
  const h = harness(), response = modelOutput(undefined, { initialize: true }); response.world.sceneStatus = "in_progress";
  h.setResponse(async () => ({ content: JSON.stringify(response), finish_reason: "stop" }));
  await h.select(); assert.equal(h.requests.length, 2);
  const saved = await h.engine.loadStore("chat");
  assert.equal(saved.baseline, null); assert.equal(saved.current, null); assert.equal(saved.initialSetup, null);
  assert.equal(saved.setupDraft.state.characters[0].profile.identity, "Mechanic");
  const status = await h.engine.status("chat", "owner");
  assert.equal(status.snapshot, null); assert.equal(status.setupPreview.snapshot.characters[0].visible.dressAndLayers, "Blue coat");
  assert.equal(status.setupPreview.snapshot.world.weather, "Rain");
  assert.equal(status.setupPreview.snapshot.world.sceneStatus, "Unavailable — needs repair");
  assert.equal(status.canExport, false); assert.ok(!JSON.stringify(status).includes("Lantern Guild"));
  assert.ok(![...h.variables.values()].join(" ").includes("Blue coat"));
  const prompt = await h.engine.intercept([{ role: "user", content: "Continue" }], { chatId: "chat", userId: "owner" });
  assert.ok(!JSON.stringify(prompt).includes("Blue coat")); assert.equal(h.requests.length, 2);
  const restarted = createStoryEngine(h.api); await restarted.schedule("chat", {}, "owner");
  assert.equal(h.requests.length, 2);
  const privateStatus = await restarted.status("chat", "owner", true);
  assert.equal(privateStatus.setupPreviewState.characters[0].profile.identity, "Mechanic");
  assert.equal(privateStatus.setupPreviewState.world.sceneStatus, "Unavailable — needs repair");
  h.setResponse(null); await restarted.handleFrontend({ type: "story_get_status", chatId: "chat" }, "owner");
  await restarted.handleFrontend({ type: "story_create_setup", chatId: "chat", requestId: "retry-preview" }, "owner");
  const complete = await restarted.status("chat", "owner", true);
  assert.equal(complete.code, "active"); assert.equal(complete.setupPreview, null); assert.equal(complete.setupPreviewState, null);
  assert.equal((await restarted.loadStore("chat")).setupDraft, null);
});

test("reference-only setup repair cannot commit a missing outfit and Retry reuses saved world defaults", async () => {
  const h = harness(), initial = modelOutput(undefined, { initialize: true }), original = structuredClone(h.messages.get("chat"));
  for (const field of ["date", "time", "weather"]) initial.world[field] = "Unknown";
  initial.characters[0].visible.dressAndLayers = "Unknown";
  initial.relationships.push({ id: "new_r1", action: "update", changes: [{ field: "fromId", value: "c1" }, { field: "toId", value: "new_u1" }] });
  const referenceOnlyRepair = { schemaVersion: 3, world: { action: "preserve", changes: [] },
    characters: [{ id: "new_u1", action: "update", changes: [{ field: "name", value: "User" }] }],
    relationships: [{ id: "new_r1", action: "update", changes: [{ field: "toId", value: "new_u1" }] }], places: [], objectives: [] };
  h.setResponse(async () => ({ content: JSON.stringify(h.requests.length === 1 ? initial : referenceOnlyRepair), finish_reason: "stop" }));
  await h.select(); assert.equal(h.requests.length, 2);
  const failed = await h.engine.loadStore("chat");
  assert.equal(failed.baseline, null); assert.equal(failed.current, null); assert.deepEqual(failed.checkpoints, {});
  assert.equal(failed.setupDraft.state.characters[0].profile.identity, "Mechanic");
  assert.equal(failed.trackerDiagnostics.attempts[0].issues.length, 2);
  const defaults = failed.initialWorldDefaults;
  for (const field of ["date", "time", "weather"]) assert.equal(failed.setupDraft.state.world[field], defaults.values[field]);
  assert.deepEqual(failed.setupDraft.unavailableFields, []);
  assert.equal(h.variables.get(`chat:${CHAT_KEYS.visual}`), ""); assert.deepEqual(h.messages.get("chat"), original);
  const restarted = createStoryEngine(h.api), retry = modelOutput(undefined, { initialize: true });
  for (const field of ["date", "time", "weather"]) retry.world[field] = "Unknown";
  h.setResponse(async () => ({ content: JSON.stringify(retry) }));
  await restarted.schedule("chat", {}, "owner"); assert.equal(h.requests.length, 2);
  await restarted.handleFrontend({ type: "story_create_setup", chatId: "chat", requestId: "retry-incomplete" }, "owner");
  assert.equal(h.requests.length, 3); assert.equal((await restarted.loadStore("chat")).current.characters[0].name, "Ada");
  assert.deepEqual((await restarted.loadStore("chat")).initialWorldDefaults, defaults);
  for (const field of ["date", "time", "weather"]) assert.equal((await restarted.loadStore("chat")).current.world[field], defaults.values[field]);
  assert.match(h.variables.get(`chat:${CHAT_KEYS.visual}`), /DRESS & LAYERS: Blue coat/);
  assert.deepEqual(h.messages.get("chat"), original);
});

test("programmatic world defaults survive restart, reprocess and portable setup import without extra calls", async () => {
  const h = harness(), proposed = modelOutput(undefined, { initialize: true });
  for (const field of ["date", "time", "weather"]) proposed.world[field] = "Unknown";
  h.setResponse(async () => ({ content: JSON.stringify(proposed) }));
  await h.select(); assert.equal(h.requests.length, 1);
  const store = await h.engine.loadStore("chat"), values = store.initialWorldDefaults.values;
  for (const field of ["date", "time", "weather"]) assert.equal(store.current.world[field], values[field]);
  assert.ok(h.variables.get(`chat:${CHAT_KEYS.visual}`).includes(formatStoryClockValue("date", values.date)));
  const restarted = createStoryEngine(h.api);
  await restarted.schedule("chat", { reprocess: true }, "owner"); assert.equal(h.requests.length, 1);
  for (const field of ["date", "time", "weather"]) assert.equal((await restarted.loadStore("chat")).current.world[field], values[field]);
  await restarted.handleFrontend({ type: "story_export_setup", chatId: "chat", requestId: "random-export" }, "owner");
  const exported = h.sent.at(-1).payload; assert.equal(exported.ok, true);
  assert.ok(!exported.fileText.includes("initialWorldDefaults"));
  await restarted.handleFrontend({ type: "story_import_setup", chatId: "chat", fileText: exported.fileText, requestId: "random-import" }, "owner");
  assert.equal(h.sent.at(-1).payload.ok, true); assert.equal(h.requests.length, 1);
  for (const field of ["date", "time", "weather"]) assert.equal((await restarted.loadStore("chat")).current.world[field], values[field]);
});

test("filling missing age/gender preserves scenes and known values across checkpoints, macros and restart", async () => {
  const h = harness(), initial = fixtureState();
  h.cards.get("ada").description += " Age: early thirties. Gender: woman.";
  initial.characters[0].profile.gender = "Woman";
  h.setResponse(async () => ({ content: JSON.stringify(modelOutput(initial, { initialize: true })) }));
  await h.select(); h.addTurn("Coat removed");
  h.setResponse(async () => ({ content: JSON.stringify({ schemaVersion: 3, world: { action: "preserve", changes: [] },
    characters: [{ id: "c1", action: "update", changes: [{ field: "visible.dressAndLayers", value: "White shirt; coat on bench" }] }],
    relationships: [], places: [], objectives: [] }) }));
  await h.engine.schedule("chat", {}, "owner");
  const before = await h.engine.loadStore("chat"), extracted = structuredClone(before.current);
  Object.assign(extracted.characters[0].profile, { age: "Early thirties", gender: "Man", identity: "Wrong replacement identity" });
  extracted.world.weather = "Snow"; extracted.characters[0].visible.dressAndLayers = "Wrong outfit";
  h.setResponse(async request => {
    assert.match(request.messages[1].content, /FILL MISSING AGE AND GENDER ONLY/);
    assert.ok(!request.messages[0].content.includes("INITIAL SCENE DEFAULTS —"));
    return { content: JSON.stringify(modelOutput(extracted, { sources: before.sources })) };
  });
  await h.engine.handleFrontend({ type: "story_fill_identity", chatId: "chat" }, "owner");
  assert.equal(h.sent.at(-1).payload.ok, true); assert.equal(h.requests.length, 3);
  const after = await h.engine.loadStore("chat");
  for (const [oldState, next] of [[before.baseline, after.baseline], [before.current, after.current], [before.initialSetup.state, after.initialSetup.state],
    ...Object.keys(before.checkpoints).map(key => [before.checkpoints[key].state, after.checkpoints[key].state])]) {
    const expected = structuredClone(oldState); expected.characters[0].profile.age = "Early thirties";
    assert.deepEqual(next, expected);
  }
  assert.equal(after.revision, before.revision + 1);
  const full = JSON.parse(h.variables.get(`chat:${CHAT_KEYS.state}`));
  assert.equal(full.schemaVersion, 3); assert.equal(full.characters[0].profile.age, "Early thirties");
  const publicNow = JSON.parse(h.variables.get(`chat:${CHAT_KEYS.public}`));
  assert.equal(publicNow.characters[0].age, "Early thirties"); assert.equal(publicNow.characters[0].gender, "Woman");
  assert.equal(publicNow.characters[0].profile, undefined);
  assert.match(h.variables.get(`chat:${CHAT_KEYS.visual}`), /AGE: Early thirties; GENDER: Woman/);
  assert.ok(!h.variables.get(`chat:${CHAT_KEYS.visual}`).includes("Lantern Guild"));
  const restarted = createStoryEngine(h.api); await restarted.schedule("chat", {}, "owner");
  assert.equal(h.requests.length, 3); assert.deepEqual((await restarted.loadStore("chat")).current, after.current);
  await restarted.handleFrontend({ type: "story_fill_identity", chatId: "chat" }, "owner");
  assert.equal(h.requests.length, 3); assert.equal(h.sent.at(-1).payload.ok, true);
});

test("v3 state resumes locally and explicit identity filling survives portable setup import and forks", async () => {
  const h = harness(); await h.select();
  const path = h.engine.pathFor("chat"), saved = h.files.get(path), revision = saved.revision;
  const restarted = createStoryEngine(h.api); await restarted.handleFrontend({ type: "story_get_status", chatId: "chat" }, "owner");
  assert.equal(h.requests.length, 1); assert.equal((await restarted.loadStore("chat")).revision, revision);
  assert.equal((await restarted.loadStore("chat")).current.characters[0].profile.age, "Unknown");
  h.setResponse(async () => ({ content: JSON.stringify({ schemaVersion: 3, world: { action: "preserve", changes: [] },
    characters: [{ id: "c1", action: "update", changes: [{ field: "profile.age", value: "Ageless" }, { field: "profile.gender", value: "Genderless" }] }],
    relationships: [], places: [], objectives: [] }) }));
  await restarted.handleFrontend({ type: "story_fill_identity", chatId: "chat" }, "owner");
  assert.equal(h.sent.at(-1).payload.ok, true); assert.equal(h.requests.length, 2);
  await restarted.handleFrontend({ type: "story_export_setup", chatId: "chat" }, "owner");
  const exported = h.sent.at(-1).payload; assert.equal(exported.ok, true);
  const portable = JSON.parse(exported.fileText); assert.equal(portable.initialState.schemaVersion, 3);
  assert.equal(portable.initialState.characters[0].profile.age, "Ageless");
  await restarted.handleFrontend({ type: "story_import_setup", chatId: "chat", fileText: exported.fileText }, "owner");
  assert.equal(h.sent.at(-1).payload.ok, true); assert.equal(h.requests.length, 2);
  const original = h.messages.get("chat"), map = Object.fromEntries(original.map((message, index) => [message.id, `fork-${index}`]));
  h.messages.set("fork", original.map(message => ({ ...structuredClone(message), id: map[message.id] })));
  h.chats.set("fork", { id: "fork", character_id: "ada" });
  await restarted.inheritFork({ sourceChatId: "chat", forkedChatId: "fork", forkedAtMessageId: original.at(-1).id, messageIdMap: map }, "owner");
  const fork = await restarted.loadStore("fork");
  assert.equal(fork.current.characters[0].profile.age, "Ageless"); assert.equal(fork.current.characters[0].profile.gender, "Genderless");
  assert.equal(h.requests.length, 2);
});

test("identity fill keeps unsupported values Unknown and discards a response when the chat changes", async () => {
  const h = harness(); await h.select(); const before = await h.engine.loadStore("chat");
  h.setResponse(async () => ({ content: JSON.stringify({ schemaVersion: 3, world: { action: "preserve", changes: [] },
    characters: [], relationships: [], places: [], objectives: [] }) }));
  await h.engine.handleFrontend({ type: "story_fill_identity", chatId: "chat" }, "owner");
  assert.equal(h.sent.at(-1).payload.ok, true); assert.match(h.sent.at(-1).payload.message, /Unknown values were preserved/);
  assert.deepEqual((await h.engine.loadStore("chat")).current, before.current); assert.equal((await h.engine.loadStore("chat")).revision, before.revision);
  h.setResponse(async () => {
    h.messages.get("chat").push({ id: "racing-user", role: "user", content: "Wait." });
    return { content: JSON.stringify({ schemaVersion: 3, world: { action: "preserve", changes: [] }, characters: [{ id: "c1", action: "update", changes: [{ field: "profile.age", value: "30" }] }], relationships: [], places: [], objectives: [] }) };
  });
  await h.engine.handleFrontend({ type: "story_fill_identity", chatId: "chat" }, "owner");
  assert.equal(h.sent.at(-1).payload.ok, false); assert.match(h.sent.at(-1).payload.message, /changed during extraction/);
  assert.deepEqual((await h.engine.loadStore("chat")).current, before.current);
});

test("identity extraction cannot commit after a source edit or navigation away", async () => {
  for (const mutation of ["source", "navigation"]) {
    const h = harness(); await h.select(); const before = await h.engine.loadStore("chat");
    h.setResponse(async () => {
      if (mutation === "source") h.cards.get("ada").description += " A newly edited fact.";
      else await h.engine.handleFrontend({ type: "story_get_status", chatId: null }, "owner");
      return { content: JSON.stringify({ schemaVersion: 3, world: { action: "preserve", changes: [] },
        characters: [{ id: "c1", action: "update", changes: [{ field: "profile.age", value: "30" }] }], relationships: [], places: [], objectives: [] }) };
    });
    await h.engine.handleFrontend({ type: "story_fill_identity", chatId: "chat" }, "owner");
    assert.equal(h.sent.at(-1).payload.ok, false); assert.match(h.sent.at(-1).payload.message, /changed during extraction/);
    assert.deepEqual((await h.engine.loadStore("chat")).current, before.current);
    assert.equal((await h.engine.status("chat", "owner")).processing, false);
  }
});

test("contextual starting conditions persist in mirrors, restart and portable setups without rerolling", async () => {
  const h = harness();
  h.cards.get("ada").scenario = "A contemporary café patio in San Diego, California; no date, time or weather is established.";
  h.cards.get("ada").first_mes = h.messages.get("chat")[0].content = "Ada waits on the café patio, wearing a blue coat.";
  const original = structuredClone(h.messages.get("chat"));
  const chosen = fixtureState();
  Object.assign(chosen.world, { location: "Café patio, San Diego",
    weather: "Partly cloudy; dry conditions and a light coastal breeze. The patio is sheltered from the wind." });
  h.setResponse(async () => {
    const { values } = [...h.files.values()].find(store => store?.initialWorldDefaults).initialWorldDefaults;
    // An unconstrained opening reuses the saved clock anchors while enriching missing weather.
    Object.assign(chosen.world, { date: values.date, time: values.time });
    return { content: JSON.stringify(modelOutput(chosen, { initialize: true })) };
  });
  await h.select();
  const initial = await h.engine.loadStore("chat");
  assert.equal(h.requests.length, 1); assert.equal(initial.fillMissingSceneDetails, false);
  for (const field of ["date", "time", "weather"]) assert.equal(initial.current.world[field], chosen.world[field]);
  const visual = h.variables.get(`chat:${CHAT_KEYS.visual}`);
  assert.ok(visual.includes(`WHEN: ${formatStoryClockValue("date", chosen.world.date)}; ${formatStoryClockValue("time", chosen.world.time)}`));
  assert.ok(visual.includes(chosen.world.weather));
  assert.equal(JSON.parse(h.variables.get(`chat:${CHAT_KEYS.public}`)).world.weather, chosen.world.weather);
  const restarted = createStoryEngine(h.api);
  await restarted.schedule("chat", { reprocess: true }, "owner");
  assert.equal(h.requests.length, 1);
  await restarted.handleFrontend({ type: "story_export_setup", chatId: "chat", requestId: "context-export" }, "owner");
  const exported = h.sent.at(-1).payload; assert.equal(exported.ok, true);
  await restarted.handleFrontend({ type: "story_import_setup", chatId: "chat", fileText: exported.fileText, requestId: "context-import" }, "owner");
  assert.equal(h.sent.at(-1).payload.ok, true); assert.equal(h.requests.length, 1);
  for (const field of ["date", "time", "weather"]) assert.equal((await restarted.loadStore("chat")).current.world[field], chosen.world[field]);
  const prompt = await restarted.intercept([{ role: "user", content: "I nod." }], { chatId: "chat", userId: "owner" });
  assert.match(prompt.messages[0].content, /brief gestures may leave the displayed minute unchanged/i);
  assert.match(prompt.messages[0].content, /Do not use a fixed advance per reply/);
  assert.ok(prompt.messages[0].content.includes(chosen.world.weather));
  // Import adds its confirmation; the original selected opening is preserved.
  assert.deepEqual(h.messages.get("chat").slice(0, original.length), original);
});

test("v1.5.3 failed setup evidence can restore a preview locally without running generation", async () => {
  const h = harness(), response = modelOutput(undefined, { initialize: true }); response.world.sceneStatus = "in_progress";
  h.setResponse(async () => ({ content: JSON.stringify(response), finish_reason: "stop" })); await h.select();
  const path = [...h.files.keys()].find(key => key.startsWith("chats/"));
  h.files.get(path).setupDraft = null;
  const restarted = createStoryEngine(h.api), status = await restarted.status("chat", "owner");
  assert.equal(h.requests.length, 2); assert.equal(status.setupPreview.snapshot.characters[0].name, "Ada");
  assert.equal(status.setupPreview.snapshot.world.sceneStatus, "Unavailable — needs repair");
  h.files.get(path).trackerDiagnostics.attempts.forEach(attempt => { attempt.excerpt = '{"schemaVersion":2,"world":'; });
  assert.equal((await restarted.status("chat", "owner")).setupPreview, null);
});

test("upgrading the tracker contract releases an old rejection pause without replaying valid checkpoints", async () => {
  const h = harness(); await h.select(); h.addTurn("Ada nods."); h.setResponse(async () => ({ content: "invalid" }));
  await h.engine.schedule("chat", {}, "owner");
  const path = [...h.files.keys()].find(key => key.startsWith("chats/")), store = h.files.get(path);
  const turns = listEligibleTurns(h.messages.get("chat")), turn = turns.at(-1);
  store.rejectedTurn.signature = fingerprint({ contract: 1, userId: "owner", epoch: store.epoch, sources: store.sourceFingerprint,
    previousState: store.baseline, turn: turn.fingerprint, focusCharacterId: turn.assistant.character_id,
    connectionId: "", outputMode: "auto", maxTokens: DEFAULT_CONFIG.maxTokens, timeoutMs: DEFAULT_CONFIG.timeoutMs });
  h.setResponse(null); const restarted = createStoryEngine(h.api);
  await restarted.schedule("chat", {}, "owner");
  assert.equal(h.requests.length, 4); assert.equal((await restarted.loadStore("chat")).lastError, "");
});

test("automatic starting outfits persist on reopen and export while turns update clothing and place state", async () => {
  const h = harness();
  h.cards.get("ada").first_mes = h.messages.get("chat")[0].content = "Ada waits beneath the platform clock.";
  await h.select();
  assert.match(h.requests[0].messages[0].content, /Fill missing scene details is OFF/);
  assert.match(h.requests[0].messages[0].content, /Independently of the checkbox/);
  assert.equal((await h.engine.loadStore("chat")).current.characters[0].visible.dressAndLayers, "Blue coat");
  await h.open(); assert.equal(h.requests.length, 1);
  h.addTurn("Coat removed. Door opened."); await h.engine.schedule("chat", {}, "owner");
  assert.equal(h.requests.length, 2); assert.ok(!h.requests[1].messages[0].content.includes("INITIAL SCENE DEFAULTS"));
  const store = await h.engine.loadStore("chat"); assert.equal(store.current.characters[0].visible.dressAndLayers, "White shirt; blue coat on bench"); assert.equal(store.current.places[0].currentState, "Side door open");
  await h.engine.handleFrontend({ type: "story_export_setup", chatId: "chat", requestId: "export" }, "owner");
  const result = h.sent.at(-1).payload; assert.equal(result.ok, true);
  const portable = JSON.parse(result.fileText); assert.equal(portable.initialState.characters[0].visible.dressAndLayers, "Blue coat"); assert.ok(!result.fileText.includes('"a1"'));
});
test("scene filling choice survives interrupted setup and saved defaults are reused on reopen, reprocess and import", async () => {
  const h = harness(); await h.open();
  assert.equal((await h.engine.status("chat", "owner")).fillMissingSceneDetails, false);
  h.setResponse(async () => ({ content: "invalid" }));
  await h.engine.handleFrontend({ type: "story_create_setup", chatId: "chat", requestId: "create-details", fillMissingSceneDetails: true }, "owner");
  assert.equal(h.requests.length, 2); assert.equal((await h.engine.loadStore("chat")).fillMissingSceneDetails, true);
  h.setResponse(async request => {
    assert.match(request.messages[0].content, /Fill missing scene details is ON/);
    const output = modelOutput(undefined, { initialize: true }); output.world.date = "Day 1, late autumn";
    output.world.immediateContext = "Quiet light beneath the awning";
    return { content: JSON.stringify(output) };
  });
  const restarted = createStoryEngine(h.api); await restarted.schedule("chat", {}, "owner");
  assert.equal(h.requests.length, 2); assert.equal((await restarted.loadStore("chat")).setupProgress.status, "failed");
  await restarted.handleFrontend({ type: "story_get_status", chatId: "chat" }, "owner");
  await restarted.handleFrontend({ type: "story_create_setup", chatId: "chat", requestId: "retry", fillMissingSceneDetails: true }, "owner");
  const saved = await restarted.loadStore("chat"); assert.equal(h.requests.length, 3); assert.equal(saved.lastError, "");
  assert.equal(saved.current.world.date, "Day 1, late autumn");
  await restarted.handleFrontend({ type: "story_get_status", chatId: "chat" }, "owner");
  await restarted.schedule("chat", { reprocess: true }, "owner");
  assert.equal(h.requests.length, 3); assert.deepEqual((await restarted.loadStore("chat")).current, saved.current);
  await restarted.handleFrontend({ type: "story_export_setup", chatId: "chat", requestId: "export-defaults" }, "owner");
  const fileText = h.sent.at(-1).payload.fileText;
  assert.equal(JSON.parse(fileText).initialState.world.date, "Day 1, late autumn");
  await restarted.handleFrontend({ type: "story_import_setup", chatId: "chat", fileText, requestId: "import-defaults" }, "owner");
  assert.equal(h.sent.at(-1).payload.ok, true); assert.equal(h.requests.length, 3);
  assert.equal((await restarted.loadStore("chat")).current.world.immediateContext, "Quiet light beneath the awning");
});
test("editing and swiping a turn rebuild only the changed tail", async () => {
  const h = harness(); await h.select(); h.addTurn("Coat removed."); await h.engine.schedule("chat", {}, "owner");
  assert.equal(h.requests.length, 2);
  h.messages.get("chat").at(-1).content = "Door opened."; h.messages.get("chat").at(-1).swipe_id = 1;
  await h.engine.schedule("chat", {}, "owner");
  assert.equal(h.requests.length, 3); const store = await h.engine.loadStore("chat");
  assert.equal(store.current.characters[0].visible.dressAndLayers, "Blue coat"); assert.ok(!store.checkpoints["a1::0"]); assert.ok(store.checkpoints["a1::1"]);
});
test("failed tracker retains only the last valid branch prefix and injection remains available", async () => {
  const h = harness(); await h.select(); h.addTurn("Coat removed."); await h.engine.schedule("chat", {}, "owner");
  h.messages.get("chat").at(-1).content = "Changed event."; h.setResponse(async () => ({ content: "invalid" }));
  await h.engine.schedule("chat", {}, "owner"); const store = await h.engine.loadStore("chat");
  assert.equal(store.current.characters[0].visible.dressAndLayers, "Blue coat"); assert.ok(store.lastError); assert.ok(!store.checkpoints["a1::0"]);
  const result = await h.engine.intercept([{ role: "user", content: "Next" }], { chatId: "chat", userId: "owner" });
  assert.ok(result.messages[0].content.includes("using last valid checkpoint"));
});

test("partial turns persist, allow later tracking, and retry only unresolved fields before replay", async () => {
  const h = harness(), initial = fixtureState();
  const mira = structuredClone(initial.characters[0]); mira.id = "npc:mira"; mira.role = "npc"; mira.name = "Mira";
  initial.characters.push(mira); initial.relationships.push({ id: "rel:mira", fromId: "char:ada", toId: mira.id,
    publicStatus: "Colleagues", privateState: "Cautious trust", boundaryOrConcern: "Unknown", sourceMessageId: "card-baseline" });
  h.setResponse(async () => ({ content: JSON.stringify(modelOutput(initial, { initialize: true })) })); await h.select();
  h.addTurn("Ada and Mira talk while Ada removes her coat.");
  const bad = { schemaVersion: 3, world: { action: "update", changes: [{ field: "time", value: "21:05" }] },
    characters: [{ id: "c1", action: "update", changes: [{ field: "profile.age", value: "Early thirties" }, { field: "visible.dressAndLayers", value: "White shirt; coat on bench" }] }],
    relationships: [{ id: "r1", action: "update", changes: [{ field: "privateState", value: "" }] }], places: [], objectives: [] };
  h.setResponse(async () => ({ content: JSON.stringify(bad) })); await h.engine.schedule("chat", {}, "owner");
  const partial = await h.engine.loadStore("chat"); assert.equal(partial.lastError, ""); assert.equal(partial.rejectedTurn, null);
  assert.equal(partial.current.characters[0].profile.age, "Early thirties"); assert.equal(partial.current.characters[0].visible.dressAndLayers, "White shirt; coat on bench");
  assert.equal(partial.current.relationships[0].privateState, "Cautious trust"); assert.ok(partial.checkpoints["a1::0"].partial);
  const status = await h.engine.status("chat", "owner"); assert.equal(status.code, "partial"); assert.equal(status.trackerInfo.retryPaused, false);
  assert.match(status.partialUpdates[0].fields[0], /privateState/); assert.equal(partial.trackerMetrics.partial, 1);
  h.addTurn("A later conversation between Ada and Mira.", "a2");
  const later = { schemaVersion: 3, world: { action: "update", changes: [{ field: "time", value: "22:00" }] }, characters: [], relationships: [], places: [], objectives: [] };
  h.setResponse(async () => ({ content: JSON.stringify(later) })); await h.engine.schedule("chat", {}, "owner");
  assert.equal((await h.engine.loadStore("chat")).lastTrackedMessageId, "a2");
  const restarted = createStoryEngine(h.api); await restarted.handleFrontend({ type: "story_get_status", chatId: "chat" }, "owner");
  assert.equal(h.requests.length, 4); assert.equal((await restarted.status("chat", "owner")).code, "partial");
  const copied = h.messages.get("chat").slice(0, h.messages.get("chat").findIndex(message => message.id === "a1") + 1);
  const map = Object.fromEntries(copied.map(message => [message.id, `fork-${message.id}`]));
  h.messages.set("fork", copied.map(message => ({ ...structuredClone(message), id: map[message.id] }))); h.chats.set("fork", { id: "fork", character_id: "ada" });
  await restarted.inheritFork({ sourceChatId: "chat", forkedChatId: "fork", forkedAtMessageId: "a1", messageIdMap: map }, "owner");
  const fork = await restarted.loadStore("fork"); assert.equal(fork.checkpoints["fork-a1::0"].partial.sourceMessageId, "fork-a1");
  assert.equal((await restarted.status("fork", "owner")).code, "partial"); assert.equal(h.requests.length, 4);
  h.setResponse(async request => {
    if (request.messages[1].content.startsWith("RETRY INCOMPLETE")) return { content: JSON.stringify({ ...bad,
      relationships: [{ id: "r1", action: "update", changes: [{ field: "privateState", value: "Relaxed trust" }] }],
      characters: [{ id: "c1", action: "update", changes: [{ field: "profile.age", value: "99" }, { field: "visible.dressAndLayers", value: "Wrong coat" }] }] }) };
    return { content: JSON.stringify(later) };
  });
  await restarted.handleFrontend({ type: "story_retry_partial", chatId: "chat" }, "owner");
  assert.equal(h.sent.at(-1).payload.ok, true); assert.equal(h.requests.length, 6);
  const fixed = await restarted.loadStore("chat"); assert.equal(fixed.current.relationships[0].privateState, "Relaxed trust");
  assert.equal(fixed.current.characters[0].profile.age, "Early thirties"); assert.equal(fixed.current.characters[0].visible.dressAndLayers, "White shirt; coat on bench");
  assert.equal(fixed.current.world.time, "22:00"); assert.equal((await restarted.status("chat", "owner")).code, "active");
  assert.equal(fixed.checkpoints["a1::0"].partial, null);
});

test("optional setup failures save profiles while malformed retry cannot remove an accepted partial checkpoint", async () => {
  const h = harness(), initial = fixtureState();
  const mira = structuredClone(initial.characters[0]); mira.id = "npc:mira"; mira.role = "npc"; mira.name = "Mira";
  initial.characters.push(mira); initial.relationships.push({ id: "rel:mira", fromId: "char:ada", toId: mira.id,
    publicStatus: "Colleagues", privateState: "", boundaryOrConcern: "Unknown", sourceMessageId: "card-baseline" });
  h.setResponse(async () => ({ content: JSON.stringify(modelOutput(initial, { initialize: true })) })); await h.select();
  const saved = await h.engine.loadStore("chat"); assert.ok(saved.baseline); assert.ok(saved.baselinePartial); assert.equal(saved.current.relationships[0].privateState, "Unknown");
  assert.equal((await h.engine.status("chat", "owner")).code, "partial");
  h.setResponse(async () => ({ content: "unreadable" })); await h.engine.handleFrontend({ type: "story_retry_partial", chatId: "chat" }, "owner");
  assert.equal(h.sent.at(-1).payload.ok, false); const failed = await h.engine.loadStore("chat");
  assert.deepEqual(failed.current, saved.current); assert.deepEqual(failed.baselinePartial, saved.baselinePartial); assert.equal(failed.rejectedTurn, null);
  h.setResponse(async () => ({ content: JSON.stringify({ schemaVersion: 3, world: { action: "preserve", changes: [] }, characters: [],
    relationships: [{ id: "r1", action: "update", changes: [{ field: "privateState", value: "Cautious trust" }] }], places: [], objectives: [] }) }));
  await h.engine.handleFrontend({ type: "story_retry_partial", chatId: "chat" }, "owner");
  const fixed = await h.engine.loadStore("chat"); assert.equal(fixed.current.relationships[0].privateState, "Cautious trust");
  assert.equal(fixed.baselinePartial, null); assert.equal((await h.engine.status("chat", "owner")).code, "active");
  assert.equal(fixed.initialSetup.state.relationships[0].privateState, "Cautious trust");
});

test("later valid relationship replacements clear deduplicated warnings across restarts while rewinds and forks retain their own history", async () => {
  const h = harness(), initial = fixtureState(), mira = structuredClone(initial.characters[0]);
  Object.assign(mira, { id: "npc:mira", role: "npc", name: "Mira" }); initial.characters.push(mira);
  initial.relationships.push({ id: "rel:mira", fromId: "char:ada", toId: mira.id, publicStatus: "Colleagues", privateState: "Cautious trust", boundaryOrConcern: "Unknown", sourceMessageId: "card-baseline" });
  h.setResponse(async () => ({ content: JSON.stringify(modelOutput(initial, { initialize: true })) })); await h.select();
  const response = (field, value) => ({ schemaVersion: 3, world: { action: "preserve", changes: [] }, characters: [],
    relationships: [{ id: "r1", action: "update", changes: [{ field, value }] }], places: [], objectives: [] });
  h.setResponse(async () => ({ content: JSON.stringify(response("privateState", "")) }));
  for (const id of ["a1", "a2"]) { h.addTurn(`Ada and Mira discuss the signal, ${id}.`, id); await h.engine.schedule("chat", {}, "owner"); }
  let status = await h.engine.status("chat", "owner"); assert.equal(status.partialUpdateCount, 1); assert.equal(status.partialUpdates[0].sourceMessageId, "a2");
  h.setResponse(async () => ({ content: JSON.stringify(response("publicStatus", "Friends")) }));
  h.addTurn("Ada and Mira are publicly recognized as friends.", "a3"); await h.engine.schedule("chat", {}, "owner");
  assert.equal((await h.engine.status("chat", "owner")).code, "partial");
  h.setResponse(async request => {
    assert.match(request.messages[1].content, /PENDING TRACKING FIELDS/);
    return { content: JSON.stringify(response("privateState", "Cautious trust")) };
  });
  h.addTurn("Ada confirms her cautious trust in Mira.", "a4"); await h.engine.schedule("chat", {}, "owner");
  const saved = await h.engine.loadStore("chat"); assert.equal(saved.current.relationships[0].privateState, "Cautious trust");
  assert.ok(saved.checkpoints["a1::0"].partial); assert.ok(saved.checkpoints["a2::0"].partial);
  assert.equal((await h.engine.status("chat", "owner")).partialUpdateCount, 0);
  const count = h.requests.length, restarted = createStoryEngine(h.api);
  await restarted.handleFrontend({ type: "story_get_status", chatId: "chat" }, "owner");
  assert.equal((await restarted.status("chat", "owner")).code, "active"); assert.equal(h.requests.length, count);
  const prefix = h.messages.get("chat").slice(0, h.messages.get("chat").findIndex(message => message.id === "a2") + 1);
  const map = Object.fromEntries(prefix.map(message => [message.id, `fork-${message.id}`]));
  h.messages.set("fork", prefix.map(message => ({ ...structuredClone(message), id: map[message.id] }))); h.chats.set("fork", { id: "fork", character_id: "ada" });
  await restarted.inheritFork({ sourceChatId: "chat", forkedChatId: "fork", forkedAtMessageId: "a2", messageIdMap: map }, "owner");
  assert.equal((await restarted.status("fork", "owner")).partialUpdateCount, 1);
  h.messages.set("chat", prefix); await restarted.schedule("chat", {}, "owner");
  assert.equal((await restarted.status("chat", "owner")).partialUpdateCount, 1); assert.equal(h.requests.length, count);
  h.setResponse(async request => {
    assert.match(request.messages[1].content, /RETRY INCOMPLETE/); assert.match(request.messages[1].content, /signal, a2/);
    return { content: JSON.stringify(response("privateState", "Cautious trust")) };
  });
  await restarted.handleFrontend({ type: "story_retry_partial", chatId: "chat" }, "owner");
  assert.equal(h.requests.length, count + 1); assert.equal((await restarted.status("chat", "owner")).code, "active");
});

test("shortened summaries show a warning until a later complete replacement and preserve accepted facts", async () => {
  const h = harness(), initial = fixtureState(), mira = structuredClone(initial.characters[0]);
  Object.assign(mira, { id: "npc:mira", role: "npc", name: "Mira" }); initial.characters.push(mira);
  initial.relationships.push({ id: "rel:mira", fromId: "char:ada", toId: mira.id, publicStatus: "Colleagues", privateState: "Cautious trust", boundaryOrConcern: "Keep guild matters private", sourceMessageId: "card-baseline" });
  h.setResponse(async () => ({ content: JSON.stringify(modelOutput(initial, { initialize: true })) })); await h.select();
  const recap = "Earlier tasks and every completed step were discussed. ".repeat(50).slice(0, 2190);
  const proposed = { schemaVersion: 3, world: { action: "update", changes: [{ field: "immediateContext", value: recap }] },
    characters: [{ id: "c1", action: "update", changes: [{ field: "profile.age", value: "Early thirties" }] }],
    relationships: [{ id: "r1", action: "update", changes: [{ field: "privateState", value: recap }] }], places: [], objectives: [] };
  h.setResponse(async () => ({ content: JSON.stringify(proposed) })); h.addTurn("Ada and Mira discuss their collaboration."); await h.engine.schedule("chat", {}, "owner");
  const saved = await h.engine.loadStore("chat"), status = await h.engine.status("chat", "owner");
  assert.equal(saved.current.characters[0].profile.age, "Early thirties"); assert.equal(saved.current.relationships[0].boundaryOrConcern, "Keep guild matters private");
  assert.ok(saved.current.relationships[0].privateState.length <= 1600); assert.ok(saved.current.world.immediateContext.length <= 1600);
  assert.equal(status.code, "partial"); assert.equal(status.partialUpdates[0].components.length, 2);
  assert.ok(status.partialUpdates[0].components.every(component => component.shortened && component.originalLength === 2190));
  assert.ok(!JSON.stringify(status.partialUpdates).includes("Earlier tasks"));
  const count = h.requests.length, restarted = createStoryEngine(h.api); await restarted.schedule("chat", {}, "owner");
  assert.equal(h.requests.length, count); assert.equal((await restarted.status("chat", "owner")).code, "partial");
  const corrected = structuredClone(proposed); corrected.characters = [];
  corrected.world.changes[0].value = "Ada and Mira are discussing the signal repair on the platform.";
  corrected.relationships[0].changes[0].value = "Ada trusts Mira's practical judgment while remaining guarded about guild matters.";
  h.setResponse(async () => ({ content: JSON.stringify(corrected) })); h.addTurn("Ada and Mira agree to cooperate on the signal.", "a2");
  await restarted.schedule("chat", {}, "owner"); assert.equal(h.requests.length, count + 1);
  assert.equal((await restarted.status("chat", "owner")).code, "active");
  assert.equal((await restarted.loadStore("chat")).current.characters[0].profile.age, "Early thirties");
});

test("rejected turns pause automatic calls across events and restart until explicitly reprocessed", async () => {
  const h = harness(); await h.select(); const initial = await h.engine.loadStore("chat");
  h.addTurn("Ada nods."); h.setResponse(async () => ({ content: "invalid" }));
  await h.engine.schedule("chat", {}, "owner");
  const failed = await h.engine.loadStore("chat");
  assert.equal(h.requests.length, 3); assert.ok(failed.rejectedTurn);
  assert.match(failed.lastError, /Automatic retries are paused/);
  assert.deepEqual(failed.current, initial.current); assert.equal(failed.revision, initial.revision);
  await h.events.get("MESSAGE_SENT")({ chatId: "chat" }, "owner");
  await h.events.get("CHAT_SWITCHED")({ chatId: "chat" }, "owner");
  h.addTurn("Ada waits.", "a2");
  const prompt = await h.engine.intercept([{ role: "user", content: "Next" }], { chatId: "chat", userId: "owner" });
  assert.ok(prompt.messages[0].content.includes("using last valid checkpoint"));
  const restarted = createStoryEngine(h.api);
  await restarted.schedule("chat", {}, "owner");
  assert.equal(h.requests.length, 3); assert.equal((await restarted.loadStore("chat")).revision, initial.revision);
  h.setResponse(null);
  await restarted.schedule("chat", { reprocess: true }, "owner");
  const recovered = await restarted.loadStore("chat");
  assert.equal(h.requests.length, 5); assert.equal(recovered.lastError, ""); assert.equal(recovered.rejectedTurn, null);
  assert.ok(recovered.checkpoints["a1::0"] && recovered.checkpoints["a2::0"]);
});

test("edits and tracker setting changes release rejection pauses while widget changes do not", async () => {
  for (const change of ["edit", "config"]) {
    const h = harness(); await h.select(); h.addTurn("Ada nods.");
    h.setResponse(async () => ({ content: "invalid" })); await h.engine.schedule("chat", {}, "owner");
    assert.equal(h.requests.length, 3);
    await h.engine.handleFrontend({ type: "story_set_widget_visibility", chatId: "chat", showStatusWidget: false }, "owner");
    assert.equal(h.requests.length, 3);
    h.setResponse(null);
    if (change === "edit") {
      h.messages.get("chat").find(message => message.id === "a1").content = "Ada opens the door.";
      await h.engine.schedule("chat", {}, "owner");
    } else await h.engine.handleFrontend({ type: "story_save_config", chatId: "chat", config: { maxTokens: 8192 } }, "owner");
    const store = await h.engine.loadStore("chat");
    assert.equal(h.requests.length, 4); assert.equal(store.lastError, ""); assert.equal(store.rejectedTurn, null);
  }
});

test("transient provider failures remain eligible for automatic retry", async () => {
  const h = harness(); await h.select(); h.addTurn("Ada nods.");
  h.setResponse(async () => { throw new Error("Provider unavailable"); });
  await h.engine.schedule("chat", {}, "owner"); await h.engine.schedule("chat", {}, "owner");
  assert.equal(h.requests.length, 3); assert.equal((await h.engine.loadStore("chat")).rejectedTurn, null);
  h.setResponse(null); await h.engine.schedule("chat", {}, "owner");
  assert.equal(h.requests.length, 4); assert.equal((await h.engine.loadStore("chat")).lastError, "");
});
test("stale tracker output is discarded when the selected turn changes during generation", async () => {
  const h = harness(); await h.select(); h.addTurn("Coat removed.");
  h.setResponse(async () => { h.messages.get("chat").at(-1).content = "New swipe during tracking"; return { content: JSON.stringify(modelOutput()) }; });
  await h.engine.schedule("chat", {}, "owner"); const store = await h.engine.loadStore("chat");
  assert.match(store.lastError, /branch changed/); assert.ok(!store.checkpoints["a1::0"]);
});
test("opening edits rebuild the baseline and card edits require an explicit profile refresh", async () => {
  const h = harness(); await h.select(); h.cards.get("ada").description = "Ada now has a corrected background.";
  await h.engine.schedule("chat", {}, "owner"); assert.equal(h.requests.length, 1); assert.ok((await h.engine.loadStore("chat")).pendingCardFingerprint);
  await h.engine.schedule("chat", { refreshCards: true }, "owner"); assert.equal(h.requests.length, 2); assert.equal((await h.engine.loadStore("chat")).sources.cards[0].description, h.cards.get("ada").description);
  h.messages.get("chat")[0].content = "A new selected opening.";
  await h.engine.schedule("chat", {}, "owner"); assert.equal(h.requests.length, 3); assert.equal((await h.engine.loadStore("chat")).sources.selectedOpening, "A new selected opening.");
});
test("Home remains idle and background message events cannot resurrect old chat UI", async () => {
  const h = harness(); await h.select(); await h.engine.handleFrontend({ type: "story_get_status", chatId: null }, "owner");
  const count = h.sent.length; await h.events.get("MESSAGE_SENT")({ chatId: "chat" }, "owner"); assert.equal(h.sent.length, count);
  const publicStatus = await h.engine.status("chat", "owner", false); assert.ok(!Object.hasOwn(publicStatus, "privateState"));
  assert.ok((await h.engine.status("chat", "owner", true)).privateState);
});
test("specialized cards never initialize, mirror or inject competing generic state", async () => {
  const h = harness(); h.cards.get("ada").description = "Storyteller v1.6.0"; await h.select();
  assert.equal(h.requests.length, 0); assert.ok((await h.engine.loadStore("chat")).blocked);
  const prompt = [{ role: "user", content: "Next" }]; assert.deepEqual(await h.engine.intercept(prompt, { chatId: "chat", userId: "owner" }), prompt);
});
test("fork inherits exactly the copied prefix and remaps source ids without replay", async () => {
  const h = harness(); await h.select(); h.addTurn("Coat removed."); await h.engine.schedule("chat", {}, "owner");
  h.addTurn("Door opened.", "a2"); await h.engine.schedule("chat", {}, "owner");
  const copied = h.messages.get("chat").slice(0, h.messages.get("chat").findIndex(message => message.id === "a1") + 1), map = Object.fromEntries(copied.map(message => [message.id, `fork-${message.id}`]));
  h.messages.set("fork", copied.map(message => ({ ...message, id: map[message.id] }))); h.chats.set("fork", { id: "fork", character_id: "ada" });
  const requests = h.requests.length;
  await h.events.get("CHAT_FORKED")({ sourceChatId: "chat", forkedChatId: "fork", forkedAtMessageId: "a1", messageIdMap: map }, "owner");
  assert.equal(h.requests.length, requests); const store = await h.engine.loadStore("fork");
  assert.equal(store.current.characters[0].sourceMessageId, "fork-a1"); assert.equal(store.current.places[0].currentState, "Side door locked"); assert.ok(!store.checkpoints["fork-a2::0"]);
});
test("portable import validates before writing and recovers from its metadata anchor", async () => {
  const h = harness(); await h.select();
  const messageCount = h.messages.get("chat").length;
  await h.engine.handleFrontend({ type: "story_import_setup", chatId: "chat", fileText: "{}", requestId: "bad" }, "owner"); assert.equal(h.messages.get("chat").length, messageCount); assert.equal(h.sent.at(-1).payload.ok, false);
  const setup = { format: SETUP_FORMAT, version: 1, sources: SOURCES, initialState: remapStateSources(fixtureState(), new Map(), "initial-setup") };
  const count = h.requests.length;
  await h.engine.handleFrontend({ type: "story_import_setup", chatId: "chat", fileText: JSON.stringify(setup), requestId: "import" }, "owner");
  assert.equal(h.sent.at(-1).payload.ok, true); assert.equal(h.requests.length, count);
  const anchor = h.messages.get("chat").at(-1); assert.equal(anchor.content, IMPORT_LOADED_TEXT);
  h.files.delete(h.engine.pathFor("chat")); await h.engine.schedule("chat", {}, "owner");
  assert.equal(h.requests.length, count); assert.equal((await h.engine.loadStore("chat")).current.characters[0].sourceMessageId, anchor.id);
  assert.equal((await h.engine.status("chat", "owner")).canBegin, true);
});
test("cleanup rechecks chat existence and deleted chats cannot recreate tracking files", async () => {
  const h = harness(); await h.select(); h.chats.delete("chat");
  await h.engine.handleFrontend({ type: "story_scan_cleanup" }, "owner"); const scan = h.sent.at(-1).payload; assert.equal(scan.count, 1);
  h.chats.set("chat", { id: "chat", character_id: "ada" });
  await h.engine.handleFrontend({ type: "story_cleanup_unused", token: scan.token }, "owner"); assert.ok(h.files.has(h.engine.pathFor("chat")));
  await h.events.get("CHAT_DELETED")({ id: "chat" }); assert.ok(!h.files.has(h.engine.pathFor("chat")));
  await h.engine.schedule("chat", {}, "owner"); assert.ok(!h.files.has(h.engine.pathFor("chat")));
});

test("chat deletion clears the selected profile and preserves other chats and settings", async () => {
  const h = harness(); await h.select();
  const path = h.engine.pathFor("chat"), forkPath = h.engine.pathFor("fork");
  const fork = { ...structuredClone(h.files.get(path)), chatId: "fork" };
  h.files.set(forkPath, fork); h.files.set("config.json", { ...DEFAULT_CONFIG, maxTokens: 12288 });
  h.chats.delete("chat"); h.messages.delete("chat");
  await h.events.get("CHAT_DELETED")({ id: "chat" }, "owner");
  assert.ok(!h.files.has(path)); assert.deepEqual(h.files.get(forkPath), fork);
  assert.equal(h.files.get("config.json").maxTokens, 12288);
  assert.ok(h.sent.some(entry => entry.userId === "owner" && entry.payload.type === "story_chat_deleted" && entry.payload.chatId === "chat"));
  await h.engine.handleFrontend({ type: "story_get_status", chatId: "chat", includePrivate: true }, "owner");
  assert.equal(h.sent.at(-1).payload.chatId, null); assert.equal(h.sent.at(-1).payload.snapshot, null);
  await h.events.get("CHAT_SWITCHED")({ chatId: "chat" }, "owner");
  assert.equal(h.sent.at(-1).payload.chatId, null); assert.ok(!h.files.has(path));
  await h.events.get("CHAT_DELETED")({ chatId: "chat" }, "owner");
  assert.ok(!h.files.has(path)); assert.deepEqual(h.files.get(forkPath), fork);
});

test("deletion removes the profile before in-flight tracking finishes and late results cannot restore it", async () => {
  const h = harness(); await h.select(); h.addTurn("Ada nods.");
  let release, started;
  const gate = new Promise(resolve => { release = resolve; }), generating = new Promise(resolve => { started = resolve; });
  h.setResponse(async () => { started(); await gate; return { content: JSON.stringify(modelOutput()) }; });
  const tracking = h.engine.schedule("chat", {}, "owner"); await generating;
  h.chats.delete("chat"); h.messages.delete("chat");
  const deletion = h.events.get("CHAT_DELETED")({ id: "chat" }, "owner");
  try {
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(!h.files.has(h.engine.pathFor("chat")), "The profile must disappear while generation is still pending");
    assert.equal(h.sent.at(-1).payload.type, "story_chat_deleted");
  } finally { release(); await Promise.all([tracking, deletion]); }
  assert.ok(!h.files.has(h.engine.pathFor("chat")));
  const count = h.requests.length;
  await h.events.get("MESSAGE_SENT")({ chatId: "chat" }, "owner");
  assert.equal(h.requests.length, count); assert.ok(!h.files.has(h.engine.pathFor("chat")));
  assert.equal((await h.engine.status("chat", "owner", true)).snapshot, null);
  const restarted = createStoryEngine(h.api);
  assert.equal((await restarted.loadStore("chat")).current, null);
});

test("chat deletion cleans up a storage write that was already in progress", async () => {
  const h = harness(); await h.select(); h.addTurn("Ada nods.");
  const path = h.engine.pathFor("chat"), write = h.api.storage.setJson;
  let release, started, delayed = false, completedLateWrite = false;
  const gate = new Promise(resolve => { release = resolve; }), writing = new Promise(resolve => { started = resolve; });
  h.api.storage.setJson = async (target, value) => {
    if (target === path && !delayed) { delayed = true; started(); await gate; }
    await write(target, value);
    if (target === path) completedLateWrite = true;
  };
  const tracking = h.engine.schedule("chat", {}, "owner"); await writing;
  h.chats.delete("chat"); h.messages.delete("chat");
  const deletion = h.events.get("CHAT_DELETED")({ id: "chat" }, "owner");
  try {
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(!h.files.has(path)); assert.equal(completedLateWrite, false);
  } finally { release(); await Promise.all([tracking, deletion]); }
  assert.equal(completedLateWrite, true); assert.ok(!h.files.has(path));
});

test("damaged saved state rebuilds and an edited import anchor cannot export stale imported state", async () => {
  const h = harness(); await h.select();
  h.files.get(h.engine.pathFor("chat")).current.world.time = 5;
  await h.engine.schedule("chat", {}, "owner"); assert.equal(h.requests.length, 2); assert.equal((await h.engine.loadStore("chat")).current.world.time, "00:00");
  const setup = { format: SETUP_FORMAT, version: 1, sources: SOURCES, initialState: remapStateSources(fixtureState(), new Map(), "initial-setup") };
  await h.engine.handleFrontend({ type: "story_import_setup", chatId: "chat", fileText: JSON.stringify(setup), requestId: "import" }, "owner");
  h.messages.get("chat").at(-1).content = "Edited confirmation";
  await h.engine.handleFrontend({ type: "story_export_setup", chatId: "chat", requestId: "export" }, "owner");
  assert.equal(h.sent.at(-1).payload.ok, false); assert.match(h.sent.at(-1).payload.message, /anchor/);
});

test("retired mirrors are removed from existing chats on older hosts without replay or rewriting v3", async () => {
  const h = harness(); await h.select();
  const before = await h.engine.loadStore("chat"), count = h.requests.length;
  assert.deepEqual(RETIRED_CHAT_KEYS, ["story_continuity.state_v1", "story_continuity.state_v2", "story_continuity.public_v1"]);
  const expected = new Map(h.variables);
  expected.set("chat:another_variable", "keep");
  h.variables.set("chat:another_variable", "keep");
  for (const key of RETIRED_CHAT_KEYS) h.variables.set(`chat:${key}`, "");
  const restarted = createStoryEngine(h.api);
  await restarted.schedule("chat", {}, "owner");
  assert.equal(h.requests.length, count);
  assert.deepEqual(await restarted.loadStore("chat"), before);
  assert.deepEqual(h.variables, expected);
});

test("historical mirror cleanup retries when busy and preserves current mirrors", async () => {
  const h = harness(), calls = [];
  h.api.host = { capabilities: { "chat-variable-history-purge-v1": 1 } };
  h.api.variables.chat.purgeHistory = async (id, keys) => {
    calls.push([id, keys]);
    if (calls.length === 1) return false;
    for (const key of keys) h.variables.delete(`${id}:${key}`);
    return true;
  };
  for (const key of RETIRED_CHAT_KEYS) h.variables.set(`chat:${key}`, "old");
  await h.select();
  await h.engine.schedule("chat", {}, "owner");
  assert.deepEqual(calls, [["chat", RETIRED_CHAT_KEYS], ["chat", RETIRED_CHAT_KEYS]]);
  assert.deepEqual([...h.variables.keys()].sort(), Object.values(CHAT_KEYS).map(key => `chat:${key}`).sort());
  assert.equal(h.requests.length, 1);
});

test("explicit imported-profile refresh fills missing stable fields without altering recorded starting conditions", async () => {
  const h = harness(); await h.select();
  const initial = remapStateSources(fixtureState(), new Map(), "initial-setup");
  Object.assign(initial.characters[0].profile, { relationshipContext: "Unknown", boundaries: "Unknown" });
  const setup = { format: SETUP_FORMAT, version: 1, sources: SOURCES, initialState: initial };
  await h.engine.handleFrontend({ type: "story_import_setup", chatId: "chat", fileText: JSON.stringify(setup), requestId: "import" }, "owner");
  h.setResponse(async () => {
    const proposed = modelOutput(); proposed.characters[0].profile.boundaries = "Keep the private locker closed"; proposed.characters[0].profile.relationshipContext = "Former colleague of the stationmaster";
    proposed.characters[0].visible.dressAndLayers = "Invented replacement outfit"; proposed.world.time = "Changed time";
    return { content: JSON.stringify(proposed) };
  });
  const calls = h.requests.length; await h.engine.schedule("chat", { refreshCards: true }, "owner");
  const store = await h.engine.loadStore("chat"); assert.equal(h.requests.length, calls + 1);
  assert.equal(store.current.characters[0].profile.boundaries, "Keep the private locker closed"); assert.equal(store.current.characters[0].profile.relationshipContext, "Former colleague of the stationmaster");
  assert.equal(store.current.characters[0].visible.dressAndLayers, "Blue coat"); assert.equal(store.current.world.time, "Midnight");
  assert.ok(h.requests.at(-1).messages[1].content.includes("ORIGINAL CARD SOURCES"));
});

test("GUID-backed saves inject only aliases and rejected alias typos cannot commit duplicate characters", async () => {
  const h = harness(), guid = "12345678-1234-4321-8765-123456789abc";
  const sources = structuredClone(SOURCES); sources.cards[0].id = guid;
  h.cards.delete("ada"); h.cards.set(guid, sources.cards[0]); h.chats.get("chat").character_id = guid;
  const proposed = fixtureState(); proposed.characters[0].id = `char:${guid}`;
  h.setResponse(async () => ({ content: JSON.stringify(modelOutput(proposed, { sources, initialize: true })) }));
  await h.select();
  const initial = await h.engine.loadStore("chat"); assert.equal(initial.current.characters[0].id, `char:${guid}`);
  const injection = await h.engine.intercept([{ role: "user", content: "Continue" }], { chatId: "chat", userId: "owner" });
  assert.ok(injection.messages[0].content.includes('CHARACTER c1: Ada')); assert.ok(!injection.messages[0].content.includes(guid));
  assert.ok(!h.requests[0].messages.map(message => message.content).join("\n").includes(guid));
  h.addTurn("Ada removes the coat.");
  h.setResponse(async () => {
    const invalid = modelOutput(proposed, { sources }); invalid.characters[0].id = "c99"; invalid.characters[0].visible.dressAndLayers = "Coat removed";
    return { content: JSON.stringify(invalid) };
  });
  await h.engine.schedule("chat", {}, "owner");
  const failed = await h.engine.loadStore("chat");
  assert.equal(h.requests.length, 3); assert.equal(failed.lastError, ""); assert.ok(failed.checkpoints["a1::0"].partial);
  assert.deepEqual(failed.current, initial.current); assert.equal(failed.current.characters.length, 1);
  assert.equal(failed.revision, initial.revision + 1);
  assert.ok(h.variables.get(`chat:${CHAT_KEYS.state}`).includes(guid));
});

test("card setup preserves the opening, saves private/public mirrors and rechecks without generation", async () => {
  const h = harness(); let release, started;
  const original = structuredClone(h.messages.get("chat")); await h.open();
  assert.equal((await h.engine.status("chat", "owner")).setupTargetMessageId, "a0");
  const gate = new Promise(resolve => { release = resolve; }), observed = new Promise(resolve => { started = resolve; });
  h.setResponse(async () => { started(); await gate; return { content: JSON.stringify(modelOutput(undefined, { initialize: true })) }; });
  const pending = h.select(); await observed;
  assert.deepEqual(h.messages.get("chat"), original);
  assert.equal((await h.engine.loadStore("chat")).current, null);
  release(); await pending;
  assert.deepEqual(h.noticeDeletes, []); assert.deepEqual(h.messages.get("chat"), original);
  assert.equal((await h.engine.status("chat", "owner")).setupTargetMessageId, null); assert.equal(h.requests.length, 1);
  assert.deepEqual(Object.keys((await h.engine.loadStore("chat")).checkpoints), ["a0::0"]);
  const store = await h.engine.loadStore("chat"); assert.ok(store.initialSetup);
  assert.equal(store.current.characters[0].visible.dressAndLayers, "Blue coat");
  assert.ok(h.variables.get(`chat:${CHAT_KEYS.state}`).includes("Lantern Guild"));
  assert.ok(!h.variables.get(`chat:${CHAT_KEYS.public}`).includes("Lantern Guild"));
  const visual = h.variables.get(`chat:${CHAT_KEYS.visual}`);
  assert.match(visual, /CURRENT SCENE\nWHEN: October 13; 12:00 AM \(Midnight\)/);
  assert.match(visual, /STABLE APPEARANCE: FACE: Angular; EYES: Brown/);
  assert.match(visual, /DRESS & LAYERS: Blue coat/);
  for (const secret of ["Lantern Guild", "Hidden tunnel", "Knows the signal is faulty", "Repair the signal", "sourceMessageId"]) assert.ok(!visual.includes(secret));
  assert.equal((await h.engine.status("chat", "owner")).canImport, true);
  await h.engine.schedule("chat", {}, "owner");
  const rechecked = await h.engine.loadStore("chat");
  assert.equal(h.requests.length, 1); assert.equal(rechecked.revision, store.revision); assert.equal(rechecked.lastRevisionAt, store.lastRevisionAt);
  h.setResponse(null); h.addTurn("Ada nods."); await h.engine.schedule("chat", {}, "owner");
  assert.equal(h.requests.length, 2);
  assert.equal(listEligibleTurns(h.messages.get("chat")).length, 2);
});

test("story clock updates and visual macros follow committed turns without extra generation", async () => {
  const h = harness();
  h.setResponse(async request => {
    assert.match(request.messages[0].content, /YYYY-MM-DD/);
    assert.match(request.messages[0].content, /24-hour HH:mm/);
    assert.match(request.messages[0].content, /midnight, month and year rollovers/);
    assert.match(request.messages[0].content, /Observation, analysis and real waiting do not advance time/);
    const proposed = modelOutput(undefined, { initialize: true });
    Object.assign(proposed.world, { date: "2031-12-31 (Winter)", time: "11:50 pm (Late night)" });
    return { content: JSON.stringify(proposed) };
  });
  await h.select(); assert.equal(h.requests.length, 1);
  assert.match(h.variables.get(`chat:${CHAT_KEYS.visual}`), /WHEN: December 31 \(Winter\); 11:50 PM \(Late night\)/);
  h.addTurn("Twenty minutes later, Ada removes her coat.");
  h.setResponse(async request => {
    assert.ok(request.messages[1].content.includes('"date":"2031-12-31 (Winter)"'));
    assert.ok(request.messages[1].content.includes('"time":"23:50 (Late night)"'));
    return { content: JSON.stringify({ schemaVersion: 3, world: { action: "update", changes: [{ field: "date", value: "2032-1-1 (Winter)" }, { field: "time", value: "12:10 am" }] },
      characters: [{ id: "c1", action: "update", changes: [{ field: "visible.dressAndLayers", value: "White shirt; coat on bench" }] }], relationships: [], places: [], objectives: [] }) };
  });
  await h.engine.schedule("chat", {}, "owner");
  const current = (await h.engine.loadStore("chat")).current;
  assert.equal(current.world.date, "2032-01-01 (Winter)"); assert.equal(current.world.time, "00:10");
  assert.match(h.variables.get(`chat:${CHAT_KEYS.visual}`), /WHEN: January 1 \(Winter\); 12:10 AM \(Late night\)/);
  assert.match(h.variables.get(`chat:${CHAT_KEYS.visual}`), /DRESS & LAYERS: White shirt; coat on bench/);
  const prompt = await h.engine.intercept([{ role: "user", content: "Continue" }], { chatId: "chat", userId: "owner" });
  assert.match(prompt.messages[0].content, /WHEN: January 1 \(Winter\); 12:10 AM \(Late night\)/);
  assert.equal(h.requests.length, 2);
});

test("failed initialization keeps the opening target available for retry without posting diagnostics", async () => {
  const h = harness(); h.setResponse(async () => { throw new Error("PRIVATE_DIAGNOSTIC_WITH_SECRET"); });
  const original = structuredClone(h.messages.get("chat")); await h.select();
  assert.deepEqual(h.messages.get("chat"), original);
  assert.equal((await h.engine.status("chat", "owner")).setupTargetMessageId, "a0");
  assert.equal((await h.engine.loadStore("chat")).current, null);
  const failure = (await h.engine.status("chat", "owner")).setupProgress;
  assert.equal(failure.stage, "generating"); assert.equal(failure.status, "failed"); assert.match(failure.error, /Tracker generation failed \(transport\): PRIVATE_DIAGNOSTIC_WITH_SECRET/);
  h.setResponse(null); await h.engine.schedule("chat", {}, "owner");
  await h.open(); await h.events.get("MESSAGE_SENT")({ chatId: "chat" }, "owner");
  await h.engine.handleFrontend({ type: "story_set_widget_visibility", chatId: "chat", showStatusWidget: false }, "owner");
  assert.equal(h.requests.length, 1); assert.deepEqual((await h.engine.status("chat", "owner")).setupProgress, failure);
  await h.create();
  assert.deepEqual(h.messages.get("chat"), original);
  assert.equal((await h.engine.status("chat", "owner")).setupTargetMessageId, null);
  assert.equal(h.requests.length, 2); assert.equal((await h.engine.status("chat", "owner")).setupProgress.status, "ready");
});

test("initial setup publishes real reading, generation, validation, repair and saving stages", async () => {
  const h = harness(); await h.open();
  h.setResponse(async () => {
    const progress = (await h.engine.status("chat", "owner")).setupProgress;
    assert.equal(progress.stage, h.requests.length === 1 ? "generating" : "repairing");
    assert.equal(progress.attempt, h.requests.length);
    return { content: h.requests.length === 1 ? "invalid" : JSON.stringify(modelOutput(undefined, { initialize: true })) };
  });
  await h.create();
  const progress = h.sent.map(entry => entry.payload.setupProgress).filter(Boolean);
  const stages = progress.map(entry => entry.stage).filter((stage, index, entries) => index === 0 || stage !== entries[index - 1]);
  assert.deepEqual(stages, ["reading", "generating", "validating", "repairing", "validating", "saving", "ready"]);
  assert.equal(new Set(progress.map(entry => entry.startedAt)).size, 1);
  const final = (await h.engine.status("chat", "owner")).setupProgress;
  assert.equal(final.status, "ready"); assert.equal(final.attempt, 2); assert.equal(final.elapsedMs, final.finishedAt - final.startedAt);
  assert.equal(h.requests.length, 2); assert.equal(h.messages.get("chat").length, 1);
});

test("a background reconciliation queued during Create cannot start a second failed setup attempt", async () => {
  const h = harness(); await h.open(); const set = h.api.storage.setJson; let queued;
  h.api.storage.setJson = async (path, value, options) => {
    await set(path, value, options);
    if (!queued && value.chatId === "chat" && value.initializationMode === "create" && !value.baseline && !value.setupProgress) {
      queued = h.engine.schedule("chat", {}, "owner");
    }
  };
  h.setResponse(async () => { throw new Error("Provider unavailable"); });
  await h.create(); await queued;
  assert.equal(h.requests.length, 1); assert.equal((await h.engine.loadStore("chat")).setupProgress.status, "failed");
});

test("source reading failures report the reading stage and wait for explicit retry", async () => {
  const h = harness(); await h.open(); const get = h.api.characters.get;
  const store = await h.engine.loadStore("chat"); store.sources = null; h.files.set(h.engine.pathFor("chat"), store);
  h.api.characters.get = async () => { throw new Error("Card source unavailable"); };
  await h.create();
  const failed = await h.engine.status("chat", "owner");
  assert.equal(failed.setupProgress.stage, "reading"); assert.equal(failed.setupProgress.error, "Card source unavailable");
  assert.equal(failed.canCreate, true);
  assert.equal(h.requests.length, 0);
  h.api.characters.get = get; await h.open(); assert.equal(h.requests.length, 0);
  await h.create(); assert.equal(h.requests.length, 1); assert.equal((await h.engine.loadStore("chat")).setupProgress.status, "ready");
});

test("saving failures retain the valid baseline and retry saving without generating profiles again", async () => {
  const h = harness(); await h.open(); const set = h.api.variables.chat.set; let fail = true;
  h.api.variables.chat.set = async (chatId, key, value) => {
    if (fail && key === CHAT_KEYS.state && value) { fail = false; throw new Error("Mirror write failed"); }
    return set(chatId, key, value);
  };
  await h.create(); const saved = await h.engine.loadStore("chat");
  assert.ok(saved.baseline); assert.equal(saved.setupProgress.status, "failed"); assert.equal(saved.setupProgress.stage, "saving");
  await h.open(); assert.equal(h.requests.length, 1); assert.equal((await h.engine.status("chat", "owner")).canCreate, true);
  await h.create(); const retried = await h.engine.loadStore("chat");
  assert.equal(h.requests.length, 1); assert.deepEqual(retried.baseline, saved.baseline); assert.equal(retried.setupProgress.status, "ready");
  assert.ok(h.variables.get(`chat:${CHAT_KEYS.state}`));
});

test("worker interruption and older setup failures remain inspectable until retry", async () => {
  for (const interrupted of [true, false]) {
    const h = harness(); await h.open(); const store = await h.engine.loadStore("chat");
    store.initializationMode = "create";
    store.lastError = interrupted ? "" : "Older setup validation failed";
    store.setupProgress = interrupted ? { stage: "generating", status: "running", startedAt: 1000, updatedAt: 2500, finishedAt: null, attempt: 1, error: "" } : null;
    h.files.set(h.engine.pathFor("chat"), store);
    const restarted = createStoryEngine(h.api);
    await restarted.handleFrontend({ type: "story_get_status", chatId: "chat" }, "owner");
    const failed = (await restarted.status("chat", "owner")).setupProgress;
    assert.equal(failed.status, "failed"); assert.equal(h.requests.length, 0);
    assert.equal(failed.interrupted, interrupted);
    if (interrupted) { assert.equal(failed.stage, "generating"); assert.equal(failed.elapsedMs, 1500); assert.match(failed.error, /interrupted/); }
    else { assert.equal(failed.startedAt, 0); assert.equal(failed.error, store.lastError); }
    await restarted.handleFrontend({ type: "story_create_setup", chatId: "chat", requestId: "retry" }, "owner");
    assert.equal(h.requests.length, 1); assert.equal((await restarted.loadStore("chat")).setupProgress.status, "ready");
  }
});

test("a failed native setup can be replaced by an import without another model request", async () => {
  const h = harness(); h.setResponse(async () => { throw new Error("Provider unavailable"); }); await h.select();
  const setup = { format: SETUP_FORMAT, version: 1, sources: SOURCES, initialState: remapStateSources(fixtureState(), new Map(), "initial-setup") };
  await h.engine.handleFrontend({ type: "story_import_setup", chatId: "chat", requestId: "import", fileText: JSON.stringify(setup) }, "owner");
  assert.equal(h.requests.length, 1); assert.equal(h.sent.at(-1).payload.ok, true);
  assert.equal((await h.engine.loadStore("chat")).setupProgress, null);
});

test("a committed profile retires setup controls even when later history tracking fails", async () => {
  const h = harness(); await h.open(); h.addTurn("Ada nods.");
  h.setResponse(async request => ({ content: request.messages[1].content.startsWith("INITIALIZE")
    ? JSON.stringify(modelOutput(undefined, { initialize: true })) : "invalid" }));
  await h.create(); const store = await h.engine.loadStore("chat");
  assert.ok(store.baseline); assert.ok(store.current); assert.ok(store.lastError);
  assert.equal(h.messages.get("chat").filter(isInitializationNotice).length, 0);
  assert.equal(store.setupTargetMessageId, null);
});

test("deleting a legacy notice during tracking does not invalidate the story result", async () => {
  const h = harness(); await h.select(); addLegacyNotice(h, "generating"); h.addTurn("Coat removed.");
  h.setResponse(async () => {
    const notice = h.messages.get("chat").find(isInitializationNotice);
    h.messages.set("chat", h.messages.get("chat").filter(message => message.id !== notice.id));
    return { content: JSON.stringify(modelOutput()) };
  });
  await h.engine.schedule("chat", {}, "owner");
  const store = await h.engine.loadStore("chat");
  assert.equal(store.lastError, ""); assert.ok(store.checkpoints["a1::0"]); assert.equal(h.requests.length, 2);
  assert.equal(h.messages.get("chat").filter(isInitializationNotice).length, 0);
});

test("legacy notices stay out of prompts when initialization failed or tracking is disabled", async () => {
  const h = harness(); await h.select();
  const notice = addLegacyNotice(h); await h.engine.schedule("chat", {}, "owner");
  const prompt = [{ role: "system", content: "Character voice" },
    { role: "assistant", content: "Older notice text", sourceMessageId: notice.id, __isChatHistory: true },
    { role: "user", content: "Continue" }];
  const active = await h.engine.intercept(prompt, { chatId: "chat", userId: "owner" });
  assert.equal(active.messages.length, 3); assert.equal(active.messages[0].content, "Character voice");
  assert.ok(!active.messages.some(message => message.sourceMessageId === notice.id));
  h.files.set("config.json", { enabled: false });
  assert.deepEqual(await h.engine.intercept(prompt, { chatId: "chat", userId: "owner" }), [prompt[0], prompt[2]]);
  const failed = harness(); failed.setResponse(async () => ({ content: "invalid" })); await failed.select();
  const failedNotice = addLegacyNotice(failed, "failed");
  const result = await failed.engine.intercept([{ role: "assistant", content: failedNotice.content, sourceMessageId: failedNotice.id }, prompt[2]], { chatId: "chat", userId: "owner" });
  assert.deepEqual(result, [prompt[2]]); assert.equal((await failed.engine.loadStore("chat")).current, null);
});

test("a restarted worker removes legacy ready/interrupted notices without changing saved state", async () => {
  const h = harness(); await h.select();
  const notice = addLegacyNotice(h); addLegacyNotice(h, "generating", "interrupted-notice");
  h.messages.get("chat").push({ id: "user-copy", role: "user", content: INITIALIZATION_NOTICE_TEXT.ready });
  const count = h.requests.length, before = await h.engine.loadStore("chat");
  const restarted = createStoryEngine(h.api);
  notice.content = "Storyteller v1.6.0 — edited administrative status"; notice.swipe_id = 2;
  await h.events.get("MESSAGE_EDITED")({ chatId: "chat", message: notice }, "owner");
  await restarted.schedule("chat", {}, "owner");
  // Some host events contain only the deleted ID, without notice metadata.
  await h.events.get("MESSAGE_DELETED")({ chatId: "chat", messageId: notice.id }, "owner");
  assert.equal(h.requests.length, count); assert.equal(h.messages.get("chat").filter(isInitializationNotice).length, 0);
  assert.ok(h.messages.get("chat").some(message => message.id === "user-copy"));
  const after = await restarted.loadStore("chat");
  assert.equal(after.blocked, "");
  assert.deepEqual(after.current, before.current); assert.deepEqual(after.initialSetup, before.initialSetup);
  assert.deepEqual(after.checkpoints, before.checkpoints); assert.equal(after.revision, before.revision);
});

test("disabled tracking or missing permissions prevent setup extraction", async () => {
  for (const reason of ["disabled", "permissions"]) {
    const h = harness();
    if (reason === "disabled") h.files.set("config.json", { enabled: false }); else h.permissions.delete("generation");
    await h.select();
    const status = await h.engine.status("chat", "owner");
    assert.equal(status.code, reason); assert.equal(status.canCreate, false); assert.equal(status.canImport, false);
    assert.equal(h.requests.length, 0); assert.equal((await h.engine.loadStore("chat")).current, null);
  }
});

test("legacy removal failures retry without regenerating saved profiles", async () => {
  const retry = harness(); await retry.select(); addLegacyNotice(retry); const remove = retry.api.chat.deleteMessage;
  retry.api.chat.deleteMessage = async () => { throw new Error("Notice deletion unavailable"); };
  await retry.open(); const before = await retry.engine.loadStore("chat");
  assert.ok(before.current); assert.equal(retry.messages.get("chat").filter(isInitializationNotice).length, 1);
  retry.api.chat.deleteMessage = remove; await retry.engine.schedule("chat", {}, "owner");
  assert.equal(retry.messages.get("chat").filter(isInitializationNotice).length, 0); assert.equal(retry.requests.length, 1);
  assert.equal((await retry.engine.loadStore("chat")).revision, before.revision);
});

test("fresh chats wait for an explicit setup choice across events, prompt interception and restarts", async () => {
  const h = harness(); await h.open();
  let store = await h.engine.loadStore("chat"), status = await h.engine.status("chat", "owner");
  assert.equal(store.awaitingSetup, true); assert.equal(store.current, null); assert.equal(h.requests.length, 0);
  assert.equal(status.code, "setup"); assert.equal(status.canCreate, true); assert.equal(status.canImport, true);
  assert.equal(status.setupTargetMessageId, "a0");
  assert.equal(h.messages.get("chat").filter(isInitializationNotice).length, 0);
  await h.events.get("MESSAGE_SENT")({ chatId: "chat" }, "owner");
  await h.open(); await h.engine.schedule("chat", { reprocess: true }, "owner");
  const prompt = [{ role: "assistant", content: CARD.first_mes, sourceMessageId: "a0" }, { role: "user", content: "Continue" }];
  assert.deepEqual(await h.engine.intercept(prompt, { chatId: "chat", userId: "owner" }), prompt);
  const restarted = createStoryEngine(h.api); await restarted.schedule("chat", {}, "owner");
  assert.equal(h.requests.length, 0); assert.equal(h.messages.get("chat").filter(isInitializationNotice).length, 0);
  assert.equal((await restarted.status("chat", "owner")).setupTargetMessageId, "a0");
  await restarted.handleFrontend({ type: "story_create_setup", chatId: "chat", requestId: "choose" }, "owner");
  store = await restarted.loadStore("chat"); assert.ok(store.current); assert.equal(store.awaitingSetup, false); assert.equal(h.requests.length, 1);
  assert.equal(h.messages.get("chat").filter(isInitializationNotice).length, 0); assert.equal(store.setupTargetMessageId, null);
  await restarted.handleFrontend({ type: "story_create_setup", chatId: "chat", requestId: "repeat" }, "owner");
  assert.equal(h.requests.length, 1);
});

test("pending legacy choice messages are removed and their controls move to the real opening", async () => {
  const h = harness(); await h.open(); addLegacyNotice(h, "choice");
  const restarted = createStoryEngine(h.api); await restarted.schedule("chat", {}, "owner");
  const status = await restarted.status("chat", "owner");
  assert.equal(status.awaitingSetup, true); assert.equal(status.setupTargetMessageId, "a0");
  assert.equal(h.requests.length, 0);
  assert.deepEqual(h.messages.get("chat").map(message => message.id), ["a0"]);
});

test("importing from the startup choice restores locally without an unused extraction call", async () => {
  const h = harness(); await h.open();
  const setup = { format: SETUP_FORMAT, version: 1, sources: SOURCES, initialState: remapStateSources(fixtureState(), new Map(), "initial-setup") };
  setup.initialState.world.weather = "Clear skies";
  setup.initialState.world.date = setup.initialState.world.time = "Unknown";
  setup.initialState.characters[0].visible.dressAndLayers = "Unknown";
  await h.engine.handleFrontend({ type: "story_import_setup", chatId: "chat", fileText: JSON.stringify(setup), requestId: "import" }, "owner");
  assert.equal(h.sent.at(-1).payload.ok, true); assert.equal(h.requests.length, 0);
  const store = await h.engine.loadStore("chat"), status = await h.engine.status("chat", "owner");
  assert.equal(store.current.world.weather, "Clear skies"); assert.equal(store.awaitingSetup, false);
  assert.equal(store.current.world.date, "Unknown"); assert.equal(store.current.world.time, "Unknown");
  assert.equal(store.current.characters[0].visible.dressAndLayers, "Unknown");
  assert.equal(status.canCreate, false); assert.equal(status.canBegin, true);
  assert.equal(h.messages.get("chat").filter(isInitializationNotice).length, 0);
  const anchor = h.messages.get("chat").find(message => message.metadata?.story_continuity_setup);
  assert.ok(anchor); assert.ok(!h.noticeDeletes.some(message => message.id === anchor.id));
  await h.engine.handleFrontend({ type: "story_begin", chatId: "chat" }, "owner");
  assert.ok(h.messages.get("chat").some(message => message.id === "begin-response"));
  await h.engine.schedule("chat", {}, "owner");
  assert.equal(h.requests.length, 0); assert.equal((await h.engine.status("chat", "owner")).canBegin, false);
});

test("invalid imports leave the startup choices usable without generating a profile", async () => {
  const h = harness(); await h.open();
  await h.engine.handleFrontend({ type: "story_import_setup", chatId: "chat", fileText: "{}", requestId: "invalid" }, "owner");
  assert.equal(h.sent.at(-1).payload.ok, false); await h.open();
  const status = await h.engine.status("chat", "owner");
  assert.equal(status.canCreate, true); assert.equal(status.canImport, true); assert.equal(h.requests.length, 0);
  assert.equal(status.setupTargetMessageId, "a0");
});

test("user turns do not silently choose creation and import is limited to a fresh chat", async () => {
  const h = harness(); await h.open(); h.addTurn("Ada nods."); await h.engine.schedule("chat", {}, "owner");
  const status = await h.engine.status("chat", "owner");
  assert.equal(status.canCreate, true); assert.equal(status.canImport, false); assert.equal(h.requests.length, 0);
  await h.create(); assert.equal(h.requests.length, 2); assert.ok((await h.engine.loadStore("chat")).checkpoints["a1::0"]);
});

test("chats without an opening use drawer setup without creating a placeholder message", async () => {
  const h = harness(); await h.open();
  h.messages.set("chat", []);
  await h.open(); assert.equal(h.messages.get("chat").filter(isInitializationNotice).length, 0);
  assert.equal((await h.engine.status("chat", "owner")).canCreate, true);
  assert.equal((await h.engine.status("chat", "owner")).setupTargetMessageId, null);
  await h.create(); assert.ok((await h.engine.loadStore("chat")).current);
  assert.equal(h.messages.get("chat").filter(isInitializationNotice).length, 0);
});

test("already initialized older saves resume without a new setup decision", async () => {
  const h = harness(); await h.select(); const calls = h.requests.length;
  const stored = h.files.get(h.engine.pathFor("chat"));
  for (const key of ["initializationMode", "awaitingSetup", "setupNoticeId", "setupNoticeShown"]) delete stored[key];
  await h.open();
  assert.equal((await h.engine.status("chat", "owner")).code, "active");
  assert.equal(h.requests.length, calls); assert.equal((await h.engine.loadStore("chat")).initializationMode, "create");
});

async function jevHarness() {
  const h = harness(), decisions = [];
  h.permissions.add("decisions"); h.api.host = { capabilities: { "decisions-v1": 1 } };
  const answers = request => ({ model: "jev-test", answers: Object.fromEntries(Object.entries(request.questions).map(([key, question]) => {
    const relevant = question.instructions.includes("alias n1.");
    return [key, { type: "score", score: relevant ? 2 : 0, confidence: 1, probabilities: { "0": relevant ? 0 : 1, "1": 0, "2": relevant ? 1 : 0 } }];
  })) });
  h.api.decisions = { listConnections: async options => { assert.equal(options.userId, "owner"); return [{ id: "decision", name: "Jev" }]; },
    evaluate: async request => { decisions.push(request); return answers(request); } };
  h.files.set("config.json", { ...DEFAULT_CONFIG, retrievalMode: "jev", retrievalConnectionId: "decision" });
  const state = fixtureState(), npc = character("npc:mira", "npc");
  Object.assign(npc, { name: "Mira" }); npc.visible.position = "Northern observatory";
  npc.profile.relationshipContext = "Ada's sister"; npc.internal.beliefs = "Suspects sabotage; unconfirmed";
  state.characters.push(npc);
  h.setResponse(async request => ({ content: JSON.stringify(modelOutput(state, { initialize: request.messages[1].content.startsWith("INITIALIZE") })) }));
  await h.select(); assert.equal(decisions.length, 0);
  h.setResponse(async () => ({ content: JSON.stringify(modelOutput((await h.engine.loadStore("chat")).current)) }));
  return { ...h, decisions, answers };
}

test("Jev-assisted chat and tracking use separate exchanges and do not alter stored knowledge or image mirrors", async () => {
  const h = await jevHarness(), before = (await h.engine.loadStore("chat")).current;
  const outgoing = [{ role: "assistant", content: CARD.first_mes }, { role: "user", content: "What did your sister promise?" }];
  const prompt = await h.engine.intercept(outgoing, { chatId: "chat", userId: "owner" });
  assert.equal(h.decisions.length, 1);
  assert.equal(h.decisions[0].state.latestUserMessage, "What did your sister promise?");
  assert.equal(h.decisions[0].state.previousAssistantResponse, CARD.first_mes);
  assert.match(prompt.messages.find(message => message.storyContinuityOwned).content, /Mira/);
  assert.match(prompt.messages.find(message => message.storyContinuityOwned).content, /BELIEFS \/ SUSPICIONS: Suspects sabotage/);
  assert.deepEqual((await h.engine.loadStore("chat")).current, before);
  assert.ok(!h.variables.get(`chat:${CHAT_KEYS.visual}`).includes("Mira"));
  assert.equal((await h.engine.status("chat", "owner")).retrievalInfo.roleplay.added.characters, 1);
  h.addTurn("Ada considers her sister's promise.");
  await h.engine.schedule("chat", {}, "owner");
  assert.equal(h.decisions.length, 2);
  assert.equal(h.decisions[1].state.completedUserTurn, "Continue");
  assert.equal(h.decisions[1].state.completedAssistantTurn, "Ada considers her sister's promise.");
  assert.equal((await h.engine.status("chat", "owner")).retrievalInfo.tracking.outcome, "selected");
  assert.equal((await h.engine.loadStore("chat")).current.characters[0].internal.beliefs, "Unknown");
});

test("unavailable Decision connection fails locally without changing or blocking roleplay", async () => {
  const h = await jevHarness();
  h.api.decisions.evaluate = async () => { throw new Error("PRIVATE_DECISION_ERROR"); };
  const prompt = await h.engine.intercept([{ role: "user", content: "What did your sister promise?" }], { chatId: "chat", userId: "owner" });
  const content = prompt.messages.find(message => message.storyContinuityOwned).content;
  assert.ok(!content.includes("Mira")); assert.ok(!content.includes("PRIVATE_DECISION_ERROR"));
  const status = await h.engine.status("chat", "owner");
  assert.equal(status.code, "active"); assert.equal(status.retrievalInfo.roleplay.outcome, "fallback");
  assert.ok(!JSON.stringify(status).includes("PRIVATE_DECISION_ERROR"));
});

test("chat edits, swipes, revision/config changes and deletion during a Decision call discard the pending snapshot", async () => {
  for (const mutate of [
    h => { h.messages.get("chat")[0].content = "A different opening."; },
    h => { h.messages.get("chat")[0].swipe_id = 1; },
    h => { h.files.get(h.engine.pathFor("chat")).revision++; },
    h => { h.files.set("config.json", { ...DEFAULT_CONFIG, retrievalMode: "local" }); },
    h => h.events.get("CHAT_DELETED")({ id: "chat" }, "owner"),
  ]) {
    const h = await jevHarness();
    h.api.decisions.evaluate = async request => { await mutate(h); return h.answers(request); };
    const outgoing = [{ role: "user", content: "Ask about your sister." }];
    const prompt = await h.engine.intercept(outgoing, { chatId: "chat", userId: "owner" });
    assert.deepEqual(prompt, outgoing);
  }
});

test("Decision connection listing is permission scoped and optional settings persist with widget preferences", async () => {
  const h = await jevHarness();
  await h.engine.handleFrontend({ type: "story_get_retrieval_connections" }, "owner");
  assert.deepEqual(h.sent.at(-1).payload.connections, [{ id: "decision", name: "Jev" }]);
  h.permissions.delete("decisions");
  await h.engine.handleFrontend({ type: "story_get_retrieval_connections" }, "owner");
  assert.deepEqual(h.sent.at(-1).payload.connections, []); assert.match(h.sent.at(-1).payload.error, /Decisions permission/);
  await Promise.all([
    h.engine.handleFrontend({ type: "story_save_config", chatId: "chat", config: { showStatusWidget: false } }, "owner"),
    h.engine.handleFrontend({ type: "story_save_config", chatId: "chat", config: { maxTokens: 8192 } }, "owner"),
  ]);
  const config = h.files.get("config.json");
  assert.equal(config.showStatusWidget, false); assert.equal(config.maxTokens, 8192);
  assert.equal(config.retrievalMode, "jev"); assert.equal(config.retrievalConnectionId, "decision");
  assert.equal((await h.engine.status("chat", "owner")).code, "active");
});

test("failed native refresh leaves the published setup and replayed history intact", async () => {
  const h = harness();
  await h.select();
  h.addTurn("Coat removed."); await h.engine.schedule("chat", {}, "owner");
  const original = await h.engine.loadStore("chat");
  const mirrors = new Map(h.variables);
  let stage;
  h.setResponse(async request => {
    if (request.messages[1].content.startsWith("INITIALIZE") && stage === "replay") {
      const candidate = modelOutput(undefined, { initialize: true });
      candidate.characters[0].profile.identity = "Candidate profile";
      return { content: JSON.stringify(candidate) };
    }
    assert.equal((await h.engine.status("chat", "owner")).snapshot.characters[0].visible.dressAndLayers,
      original.current.characters[0].visible.dressAndLayers);
    throw new Error("Provider offline");
  });
  for (stage of ["extraction", "replay"]) {
    await h.engine.handleFrontend({ type: "story_refresh_cards", chatId: "chat", requestId: stage }, "owner");
    const next = await createStoryEngine(h.api).loadStore("chat");
    assert.match(next.lastError, /Previous setup retained/);
    for (const field of ["current", "baseline", "initialSetup", "checkpoints", "revision"]) assert.deepEqual(next[field], original[field]);
    assert.deepEqual(h.variables, mirrors);
    assert.equal(h.sent.findLast(item => item.payload.requestId === stage).payload.ok, false);
  }
});

test("a profile refresh keeps established starting conditions and accepts a changed sourced condition", async () => {
  const h = harness(); await h.select();
  const before = (await h.engine.loadStore("chat")).baseline;
  h.cards.get("ada").description += " Ada now works at the depot.";
  h.cards.get("ada").scenario = "The platform is covered in snow.";
  h.setResponse(async () => {
    const state = modelOutput(undefined, { initialize: true });
    state.world = { action: "update", changes: [
      { field: "date", value: "2039-10-10" }, { field: "time", value: "12:45" },
      { field: "weather", value: "Snow" }, { field: "weatherEvidence", value: "The platform is covered in snow." },
    ] };
    return { content: JSON.stringify(state) };
  });
  await h.engine.schedule("chat", { refreshCards: true }, "owner");
  const after = await h.engine.loadStore("chat");
  assert.equal(after.lastError, "");
  assert.equal(after.baseline.world.date, before.world.date);
  assert.equal(after.baseline.world.time, before.world.time);
  assert.equal(after.baseline.world.weather, "Snow");
  assert.deepEqual(after.initialSetup.state.world, after.baseline.world);
});

test("cleanup keeps other owners and legacy files, checking ownership again at deletion", async () => {
  const h = harness(); await h.select(); h.chats.delete("chat");
  const path = h.engine.pathFor("chat");
  assert.deepEqual(await h.engine.scanUnusedStores("visitor"), []);
  const owned = h.files.get(path);
  await h.engine.handleFrontend({ type: "story_scan_cleanup" }, "owner");
  const scan = h.sent.at(-1).payload; assert.equal(scan.count, 1);
  h.files.set(path, { ...owned, ownerId: "different-owner" });
  await h.engine.handleFrontend({ type: "story_cleanup_unused", token: scan.token }, "owner");
  assert.ok(h.files.has(path));
  delete h.files.get(path).ownerId;
  assert.deepEqual(await h.engine.scanUnusedStores("owner"), []);
  h.chats.set("chat", { character_id: "ada" }); await h.engine.schedule("chat", {}, "owner");
  assert.equal(h.files.get(path).ownerId, "owner");
});

test("a user-first opening, consecutive player messages, and hidden drafts use the host's narrative history", async () => {
  const h = harness(), firstReply = "An hour passes and the alarm sounds.";
  h.messages.set("chat", [
    { id: "draft", role: "assistant", extra: { hidden: true }, content: "Secret rejected opening" },
    { id: "u1", role: "user", content: "I take the key." }, { id: "u2", role: "user", content: "I sit down." },
    { id: "a1", role: "assistant", content: firstReply },
  ]);
  await h.select(); assert.equal(h.requests.length, 2);
  const [setup, update] = h.requests.map(request => request.messages[1].content);
  assert.ok(!setup.includes(firstReply)); assert.ok(!setup.includes("Secret rejected opening"));
  assert.ok(!setup.includes(CARD.first_mes)); assert.match(update, /I take the key\.\n\nI sit down\./);
  assert.ok(update.includes(firstReply));
  h.messages.get("chat")[0].content = "Edited hidden draft"; await h.engine.schedule("chat", {}, "owner");
  assert.equal(h.requests.length, 2);
});

test("a background swipe sees the checkpoint before the replaced reply and keeps the selected state", async () => {
  const h = harness(); await h.select();
  h.addTurn("Door opened."); await h.engine.schedule("chat", {}, "owner");
  const context = { chatId: "chat", userId: "owner", generationType: "swipe", frontendSessionId: "session" };
  await h.events.get("GENERATION_STARTED")({ ...context, generationId: "gen", targetMessageId: "a1", backgroundSwipe: true });
  const before = await h.engine.loadStore("chat");
  const prompt = await h.engine.intercept([{ role: "user", content: "Try the door" }], context);
  assert.match(prompt.messages[0].content, /Side door locked/);
  assert.doesNotMatch(prompt.messages[0].content, /Side door open/);
  assert.deepEqual((await h.engine.loadStore("chat")).checkpoints, before.checkpoints);
  await h.events.get("GENERATION_ENDED")({ chatId: "chat", generationId: "gen" });
  const projected = [{ role: "user", content: "Continue", __isChatHistory: true, sourceMessageId: "u-a1" }];
  const fallback = await h.engine.intercept(projected, context);
  assert.match(fallback.messages[0].content, /Side door locked/);
  assert.doesNotMatch(fallback.messages[0].content, /Side door open/);
  assert.ok(Array.isArray(await h.engine.intercept([], context)));
});

test("Day 2 alarm advances from elapsed time and preserves its original reading through replay and retry", async () => {
  const h = harness();
  const opening = modelOutput(undefined, { initialize: true });
  Object.assign(opening.world, { date: "Day 2", time: "12:00" });
  opening.deadlines = [{ id: "new_d1", name: "Alarm", remaining: "47h", timing: "Original 48-hour allowance",
    dueAt: "Unknown", status: "active", visibility: "public", action: "update" }];
  const turn = (fields, deadlines = []) => ({ schemaVersion: 3, world: { action: "update", changes: Object.entries(fields).map(([field, value]) => ({ field, value })) },
    characters: [], places: [], objectives: [], relationships: [], deadlines });
  h.setResponse(async () => ({ content: JSON.stringify(opening) })); await h.select();
  h.addTurn("Exactly one hour passes.");
  h.setResponse(async () => ({ content: JSON.stringify(turn({ elapsed: "1h" })) }));
  await h.engine.schedule("chat", {}, "owner");
  const replay = createStoryEngine(h.api);
  await replay.schedule("chat", { reprocess: true }, "owner");
  const status = await replay.status("chat", "owner", true);
  assert.equal(status.snapshot.world.time, "13:00");
  assert.equal(status.snapshot.deadlines[0].remainingSeconds, 46 * 3600);
  assert.equal(status.snapshot.deadlines[0].remainingIsReading, false);
  assert.equal(status.snapshot.deadlines[0].dueAt, "Unknown");
  assert.equal(status.countdownDiagnostics[0].lastReported, "47h");
  assert.equal(status.countdownDiagnostics[0].readingTurn, "card-baseline");
  assert.equal(status.countdownDiagnostics[0].clockEvidence.elapsedSinceReading, "3600s");
  const prompt = await replay.intercept([{ role: "user", content: "Check the clock" }], { chatId: "chat", userId: "owner" });
  assert.match(prompt.messages[0].content, /46 hours remaining/);
  assert.doesNotMatch(prompt.messages[0].content, /47 hours remaining/);
  const deadline = remaining => [{ id: "d1", action: "update", changes: [{ field: "remaining", value: remaining }] }];
  h.addTurn("The date is now known. The alarm has three hours left.", "anchor");
  h.setResponse(async () => ({ content: JSON.stringify(turn({ date: "2032-01-01", time: "14:00", clockSource: "explicit" }, deadline("3h"))) }));
  await replay.schedule("chat", {}, "owner");
  h.addTurn("The clock still reads 2 PM and the alarm says two hours.", "conflict");
  h.setResponse(async () => ({ content: JSON.stringify(turn({ time: "14:00", clockSource: "explicit" }, deadline("bad"))) }));
  await replay.schedule("chat", {}, "owner");
  assert.equal((await replay.status("chat", "owner")).code, "partial");
  h.setResponse(async () => ({ content: JSON.stringify(turn({}, deadline("2h"))) }));
  await replay.schedule("chat", { retryPartial: true }, "owner");
  const repaired = await replay.status("chat", "owner", true);
  assert.equal(repaired.snapshot.world.time, "14:00");
  assert.equal(repaired.snapshot.deadlines[0].remainingSeconds, 3 * 3600);
  assert.equal(repaired.countdownDiagnostics[0].lastReported, "2h");
  assert.equal(repaired.countdownDiagnostics[0].readingTurn, "conflict");
  assert.equal(repaired.countdownDiagnostics[0].clockEvidence.source, "Explicit scene clock");
  assert.equal(repaired.countdownDiagnostics[0].clockEvidence.turn, "conflict");
});

test("group turns use the host speaker, selected card variants and group scenario", async () => {
  const h = harness(), ada = h.cards.get("ada");
  ada.extensions = { alternate_fields: { description: [{ id: "pilot", content: "Ada is a pilot." }] } };
  const bea = { ...structuredClone(CARD), id: "bea", name: "Bea", description: "Courier.", extensions: { alternate_fields: { personality: [{ id: "quiet", content: "Reserved." }] } } };
  h.cards.set("bea", bea);
  h.chats.get("chat").metadata = { group: true, character_ids: ["ada", "bea"],
    alternate_field_selections: { description: "pilot" }, group_alternate_field_selections: { bea: { personality: "quiet" } },
    group_scenario_override: { mode: "custom", content: "A dockside exchange." } };
  const patched = (id, field, value) => ({ id, action: "update", changes: [{ field, value }] });
  h.setResponse(async request => {
    if (request.messages[1].content.startsWith("INITIALIZE")) {
      const opening = modelOutput(undefined, { initialize: true });
      const second = structuredClone(opening.characters[0]);
      Object.assign(second, { name: "Bea", id: "c2" }); second.visible.position = "Unknown";
      opening.characters.push(second); return { content: JSON.stringify(opening) };
    }
    return { content: JSON.stringify({ schemaVersion: 3, world: { action: "preserve", changes: [] }, characters: [patched("c2", "visible.activity", "Puts coat away")],
      objectives: [], deadlines: [], relationships: [], places: [] }) };
  });
  await h.select(); const initial = await h.engine.loadStore("chat");
  assert.equal(initial.sources.cards[0].description, "Ada is a pilot.");
  assert.equal(initial.sources.cards[1].personality, "Reserved.");
  assert.ok(initial.sources.cards.every(card => card.scenario === "A dockside exchange."));
  h.addTurn("I put my coat away.");
  const reply = h.messages.get("chat").at(-1); reply.extra = { character_id: "bea" };
  await h.engine.schedule("chat", {}, "owner");
  assert.match(h.requests.at(-1).messages[1].content, /Speaker of the completed assistant turn: c2/);
  assert.equal((await h.engine.loadStore("chat")).current.characters[1].visible.activity, "Puts coat away");
  const fingerprint = listEligibleTurns(h.messages.get("chat")).at(-1).fingerprint;
  reply.extra.character_id = "ada";
  assert.notEqual(listEligibleTurns(h.messages.get("chat")).at(-1).fingerprint, fingerprint);
});

test("setup flags missing source-backed profile sections and a private deadline warning hides its label", async () => {
  const h = harness(), opening = modelOutput(undefined, { initialize: true });
  opening.characters = [{ id: "c1", action: "update", changes: [{ field: "visible.dressAndLayers", value: "Blue coat" }] }];
  opening.deadlines = [{ id: "new_d1", action: "update", name: "Hidden rendezvous", timing: "At dawn", dueAt: "Unknown",
    status: "active", visibility: "private", remaining: "Unknown" }];
  h.setResponse(async () => ({ content: JSON.stringify(opening) })); await h.select();
  const status = await h.engine.status("chat", "owner");
  assert.equal(status.code, "partial");
  assert.deepEqual(status.partialUpdates[0].components.map(item => item.field).sort(), ["profile.identity", "profile.personality"]);
  h.addTurn("The clock changes.");
  h.setResponse(async () => ({ content: JSON.stringify({ schemaVersion: 3, world: { action: "preserve", changes: [] }, characters: [], places: [], objectives: [], relationships: [],
    deadlines: [{ id: "d1", action: "update", changes: [{ field: "remaining", value: "broken" }] }] }) }));
  await h.engine.schedule("chat", {}, "owner");
  const drawer = await h.engine.status("chat", "owner");
  assert.ok(!JSON.stringify(drawer).includes("Hidden rendezvous"));
  assert.ok(drawer.partialUpdates.some(item => item.components.some(row => row.label === "Deadline")));
  assert.equal((await h.engine.status("chat", "owner", true)).countdownDiagnostics[0].name, "Hidden rendezvous");
});

test("Scene reads the selected checkpoint, resolves the Main Preset locally and never rewinds tracking", async () => {
  const h = harness();
  await h.select();
  const tracked = fixtureState();
  tracked.world.location = "{{user}}'s railway station";
  h.setResponse(async () => ({ content: JSON.stringify(modelOutput(tracked)) }));
  h.addTurn("Ada looks up at the clock.");
  const reply = h.messages.get("chat").at(-1);
  reply.swipes = [reply.content, "An unselected variation", "Another variation"];
  await h.engine.schedule("chat", {}, "owner");
  h.setResponse(null);
  h.addTurn("Coat removed. Door opened.", "a2");
  await h.engine.schedule("chat", {}, "owner");
  const before = structuredClone([h.files, h.variables, h.messages]);
  const call = async (input = {}) => {
    await h.engine.handleFrontend({ chatId: "chat", type: "story_scene_read", requestId: "scene", messageId: "a1", ...input }, "owner");
    return h.sent.at(-1).payload;
  };
  const { data: scene } = await call();
  assert.equal(scene.tracked, true);
  assert.equal(scene.label, "Turn 2");
  assert.equal(scene.swipeCount, 3);
  assert.equal(scene.availableContext, 3);
  assert.equal((await call({ messageId: "a0" })).data.availableContext, 1);
  assert.doesNotMatch(JSON.stringify(scene), /unselected variation/);
  assert.match(scene.visual, /Blue coat/);
  assert.doesNotMatch(scene.visual, /White shirt|Lantern Guild|Hidden tunnel|Knows the signal/);
  h.setResponse(async () => ({ content: JSON.stringify({ prompt: "Film still", negative_prompt: "text" }) }));
  const input = { type: "story_scene_prompt", mode: "parsed_custom", limit: 2, token: scene.token, swipeId: scene.swipeId,
    instructions: "Photograph. {{getchatvar::story_continuity.visual_text_v1}}", extra: "Soft lighting", hasReference: true,
    referenceCharacterId: "char:ada", characterIds: ["char:ada"] };
  assert.deepEqual((await call(input)).data, { prompt: "Film still", negativePrompt: "text" });
  const rows = h.requests.at(-1).messages;
  assert.deepEqual(rows.slice(1, -1).map(m => m.content), ["Continue", scene.text]);
  assert.match(rows[0].content, /reference for Ada/);
  assert.match(rows.at(-1).content, /Photograph.*\{\{user\}\}'s railway station.*Blue coat.*Soft lighting/s);
  assert.doesNotMatch(JSON.stringify(rows), /Coat removed|White shirt|Lantern Guild|\{\{getchatvar/);
  const count = h.requests.length;
  assert.equal((await call({ ...input, mode: "custom" })).data.prompt, "Photograph. " + scene.visual);
  assert.equal(h.requests.length, count);
  h.setResponse(async () => ({ content: "{{user}} watches the scene." }));
  const withMacro = await call({ ...input, negativePrompt: "<bot>", instructions: "Photograph {{getchatvar::future}}." });
  assert.deepEqual(withMacro.data, { prompt: "{{user}} watches the scene.", negativePrompt: "<bot>" });
  assert.match(h.requests.at(-1).messages.at(-1).content, /Photograph .*future/);
  h.setResponse(async () => ({ content: JSON.stringify({ prompt: "Film still", negative_prompt: "text" }) }));
  assert.deepEqual([h.files, h.variables, h.messages], before);
  h.messages.get("chat")[2].swipe_id = 1;
  assert.match((await call(input)).error, /changed/);
  const fallback = (await call()).data;
  assert.equal(fallback.tracked, false);
  assert.equal(fallback.availableContext, 1);
  assert.equal(fallback.swipeCount, 3);
  assert.equal(fallback.swipeId, 1);
  assert.equal(fallback.visual, "");
  const missing = { ...input, token: fallback.token, swipeId: 1 };
  assert.match((await call(missing)).error, /message-only/);
  await call({ ...missing, messageOnly: true });
  assert.deepEqual(h.requests.at(-1).messages.slice(1, -1).map(m => m.content), [scene.text]);
  h.messages.get("chat")[2].extra = { hidden: true };
  assert.match((await call()).error, /unavailable/);
});

test("Scene rejects an edited transcript during prompt generation and cancels quiet requests", async () => {
  const h = harness();
  await h.select();
  const base = { chatId: "chat", messageId: "a0", requestId: "test", type: "story_scene_read" };
  const call = payload => h.engine.handleFrontend({ ...base, ...payload }, "owner");
  await call({});
  const input = { type: "story_scene_prompt", mode: "parsed_custom", instructions: "Generate", token: h.sent.at(-1).payload.data.token };
  h.setResponse(async req => {
    await call({ type: "story_scene_cancel" });
    assert.ok(req.signal.aborted);
    return { content: "discard" };
  });
  const count = h.sent.length;
  await call(input);
  assert.equal(h.sent.length, count);
  h.setResponse(async () => {
    h.messages.get("chat")[0].content = "New opening";
    return { content: "outdated" };
  });
  await call(input);
  assert.match(h.sent.at(-1).payload.error, /changed/);
});
