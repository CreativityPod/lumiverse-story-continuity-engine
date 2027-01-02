import { castVoiceWav } from '../src/cast-voice-audio.js';
import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import { setup } from "../src/frontend.js";
import { publicTrackerSnapshot } from "../src/schemas.js";
import { DEFAULT_CAST_PREVIEW_TEXT } from "../src/cast-voices.js";
import { character, fixtureState } from "./fixtures.js";

function mountHarness(native = false, extensions = {}, initialize) {
  const dom = new JSDOM("<!doctype html><html><body><main></main></body></html>", { url: "http://localhost" });
  const before = { window: globalThis.window, document: globalThis.document };
  globalThis.window = dom.window; globalThis.document = dom.window.document;
  const events = new Map(), sent = [], destroyed = [], mounts = [], widgets = [], injections = [], bubbles = new Map();
  let activated = 0;
  let backend;
  const tab = { root: document.querySelector("main"), destroy() {}, setBadge() {}, activate() { activated++; }, onActivate: () => () => {} };
  const components = {};
  if (native) for (const method of ["mountSelect", "mountSwitch", "mountCheckbox", "mountNumericInput", "mountBadge"]) {
    components[method] = (slot, options) => {
      const input = document.createElement(method === "mountSelect" ? "select" : method === "mountBadge" ? "span" : "input");
      input.dataset.native = method;
      if (method === "mountSwitch" || method === "mountCheckbox") input.type = "checkbox";
      if (method === "mountNumericInput") input.type = "number";
      input.setAttribute("aria-label", options.ariaLabel ?? options.label ?? "");
      // Lumiverse drops provisional component handles unless their target
      // joins a registered placement before the first microtask.
      let expired = false;
      queueMicrotask(() => { expired = !tab.root.contains(slot) && !slot.isConnected; });
      const update = props => {
        if (expired) throw new Error('COMPONENT_DESTROYED: ' + options.ariaLabel);
        if (Object.hasOwn(props, "disabled")) input.disabled = props.disabled;
        if (props.options) { input.replaceChildren(); for (const option of props.options) { const item = document.createElement("option"); item.value = option.value; item.textContent = option.label; input.append(item); } }
        if (Object.hasOwn(props, "checked")) input.checked = props.checked;
        if (Object.hasOwn(props, "value")) input.value = props.value;
        if (Object.hasOwn(props, "text")) input.textContent = props.text;
      };
      update(options); input.addEventListener("change", () => options.onChange?.(input.type === "checkbox" ? input.checked : input.value)); slot.append(input);
      const handle = { getValue: () => input.type === "checkbox" ? input.checked : input.value, update, destroy: () => destroyed.push(method) };
      mounts.push(handle); return handle;
    };
  }
  const ctx = { components, ui: { registerDrawerTab: options => { assert.equal(options.shortName, "Story Continuity"); return tab; },
    createFloatWidget() { const root = document.createElement("div"); document.body.append(root); const widget = { root, destroy() { root.remove(); }, onDragEnd() { return () => {}; } }; widgets.push(widget); return widget; } },
    dom: { addStyle: css => { const style = document.createElement("style"); style.textContent = css; document.head.append(style); return () => style.remove(); },
      getMessageId: target => target.closest('[data-message-id]')?.dataset.messageId ?? null,
      findMessageElement: id => bubbles.get(id) ?? null,
      inject(target, html) { const wrapper = document.createElement("div"); wrapper.innerHTML = html; target.append(wrapper); injections.push(wrapper); return wrapper; },
      uninject: wrapper => wrapper.remove(), cleanup() {} },
    sendToBackend: payload => sent.push(payload), onBackendMessage: handler => { backend = handler; return () => {}; },
    events: { on: (name, handler) => { events.set(name, handler); return () => {}; } }, getActiveChat: () => ({ chatId: "chat" }), ready() {}, uploads: { pickFile: async () => [] }, ...extensions };
  initialize?.();
  const destroy = setup(ctx);
  const status = overrides => backend({ type: "story_status", chatId: "chat",
    code: "active", level: "green", text: "Story continuity is current.", revision: 2, lastRevisionAt: "2026-10-13T16:00:00Z", snapshot: publicTrackerSnapshot(fixtureState()), canImport: true, canExport: true, canBegin: false, ...overrides,
    config: { enabled: true, showStatusWidget: false, connectionId: "", outputMode: "auto", maxTokens: 16384, timeoutMs: 300000, ...overrides?.config } });
  const button = label => [...document.querySelectorAll("button")].find(button => button.textContent === label);
  const message = id => { const bubble = document.createElement("article"); document.body.prepend(bubble); bubbles.set(id, bubble); return bubble; };
  return { dom, ctx, sent, status, backend: payload => backend(payload), events, button, mounts, destroyed, widgets, injections, message, activated: () => activated,
    restore: () => { destroy(); dom.window.close(); globalThis.window = before.window; globalThis.document = before.document; } };
}

async function waitForCast(predicate) {
  for (let i = 0; i < 40 && !predicate(); i++) await new Promise(resolve => setImmediate(resolve));
  assert(predicate(), 'timed out waiting for Cast Voices');
}

function mockCastAudio(t, start = source => queueMicrotask(() => source.onended())) {
  const before = globalThis.AudioContext;
  globalThis.AudioContext = class {
    state = 'running';
    destination = {};
    resume() { return Promise.resolve(); }
    close() { return Promise.resolve(); }
    sampleRate = 48000;
    async decodeAudioData() {
      return { sampleRate: this.sampleRate, length: 4, duration: 4 / this.sampleRate,
        numberOfChannels: 1, getChannelData: () => new Float32Array(4) };
    }
    createGain() { return { gain: {}, connect() {}, disconnect() {} }; }
    createBufferSource() {
      return { connect(gain) { return gain; }, disconnect() {}, start() { start(this); }, stop() { queueMicrotask(() => this.onended()); } };
    }
  };
  t.after(() => { globalThis.AudioContext = before; });
}

function castSpeaker(h, messageId, iconClass = 'lucide-volume2') {
  const speaker = document.createElement('button');
  speaker.innerHTML = `<svg class="lucide ${iconClass}"></svg>`;
  speaker.title = 'Play with TTS'; speaker.setAttribute('aria-label', 'Play with TTS'); speaker.setAttribute('aria-pressed', 'false');
  const bubble = h.message(messageId); bubble.dataset.messageId = messageId; bubble.append(speaker);
  return speaker;
}

test('Cast Voices uses the existing speaker click, and saves ordered clips to the verified swipe', async t => {
  let started = 0, nativeClicks = 0, nativeAutoPlay = false, rejectBella = false;
  mockCastAudio(t, source => { started++; queueMicrotask(() => source.onended()); });
  const text = 'The door clicked. “I’ll watch,” Mara said. “Keep going,” Ellis said.';
  const message = { id: 'reply', content: text, is_user: false, swipe_id: 2 };
  const calls = [], voices = [{ id: 'heart', name: 'Heart' }, { id: 'michael', name: 'Michael' }, { id: 'bella', name: 'Bella' }];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push({ url, body: options?.body });
    if (url.endsWith('/models')) return Response.json({ models: [{ id: 'kokoro' }] });
    if (url.endsWith('/voices')) return Response.json({ voices });
    if (url.endsWith('/voiceSettings')) return Response.json({ value: { ttsEnabled: true, ttsAutoPlay: nativeAutoPlay, ttsVolume: 0.8 } });
    if (url.endsWith('/synthesize')) {
      if (rejectBella && JSON.parse(options.body).voice === 'bella') return Response.json({ error: 'Voice bella not found' }, { status: 400 });
      return new Response(new Blob(['fake audio'], { type: 'audio/mpeg' }));
    }
    if (url.endsWith('/save-message-audio')) return Response.json({ swipe_id: 2 });
    throw new Error(`Unexpected request ${url}`);
  });
  const h = mountHarness(false, {
    connections: { list: async () => [{ id: 'local', name: 'OpenVox', provider: 'openvox_tts', model: 'kokoro', voice: 'michael' }] },
    messages: { getContent: id => id === message.id ? message.content : null, getRecent: () => [message] },
    tts: { stop() {} },
  });
  const waitFor = waitForCast;
  try {
    const snapshot = publicTrackerSnapshot(fixtureState());
    snapshot.characters.push({ ...snapshot.characters[0], id: 'npc:mara', name: 'Mara', role: 'npc' });
    const castVoices = { enabled: true, connectionId: 'local', profiles: [{ connectionId: 'local', model: 'kokoro', enabled: voices.map(voice => voice.id),
      main: 'michael', narrator: 'heart', assignments: { 'npc:mara': 'bella' } }] };
    h.status({ snapshot, castVoices, canUseCastVoices: true, castVoiceSettingsSource: 'card' });
    await waitFor(() => !document.querySelector('button[aria-label="Voice library"]').disabled);
    document.querySelector('button[aria-label="Voice library"]').click();
    await waitFor(() => document.querySelector('[aria-label="Enable Bella"]'));
    const profile = document.querySelector('[aria-label="Voice for Mara"]');
    assert.equal(profile.value, 'bella');
    const speaker = castSpeaker(h, 'reply', 'lucide-volume-2');
    speaker.addEventListener('click', () => { nativeClicks++; });
    speaker.click();
    assert.equal(nativeClicks, 0);
    assert.equal(speaker.getAttribute('aria-label'), 'Stop Cast Voices');
    await waitFor(() => h.sent.some(entry => entry.type === 'story_cast_voice_message'));
    const request = h.sent.find(entry => entry.type === 'story_cast_voice_message');
    h.backend({ type: 'story_cast_voice_message_result', chatId: 'chat', requestId: request.requestId, message: { ...message, hasAudio: false, audioId: null } });
    await waitFor(() => speaker.getAttribute('aria-label') === 'Play with TTS');
    assert.equal(started, 5);
    assert(!h.sent.some(entry => entry.type === 'story_cast_voice_decide'));
    assert.deepEqual(calls.filter(call => call.url.endsWith('/synthesize')).map(call => JSON.parse(call.body).voice), ['heart', 'bella', 'heart', 'michael', 'heart']);
    const save = calls.find(call => call.url.endsWith('/save-message-audio')).body;
    assert.equal(save.get('swipeId'), '2');
    assert.equal(save.get('messageId'), 'reply');
    assert.equal(save.getAll('segment').length, 5);
    const audio = document.createElement('audio');
    speaker.parentElement.append(audio);
    audio.src = '/api/v1/audio/cast';
    audio.dispatchEvent(new window.Event('loadstart'));
    assert.equal(audio.volume, .8);
    assert.equal(calls.filter(call => call.url.endsWith('/voiceSettings')).length, 1);

    const synthesisCount = () => calls.filter(call => call.url.endsWith('/synthesize')).length;
    const savedCount = () => calls.filter(call => call.url.endsWith('/save-message-audio')).length;
    message.extra = { attachments: [{ type: 'audio', image_id: 'original', swipe_id: 2 }] };
    window.confirm = () => false;
    speaker.click();
    await waitFor(() => speaker.getAttribute('aria-label') === 'Play with TTS');
    assert.equal(synthesisCount(), 5);
    window.confirm = () => true;
    speaker.click();
    await waitFor(() => h.sent.filter(entry => entry.type === 'story_cast_voice_message').length === 2);
    const regenerate = h.sent.filter(entry => entry.type === 'story_cast_voice_message').at(-1);
    h.backend({ type: 'story_cast_voice_message_result', chatId: 'chat', requestId: regenerate.requestId, message: { ...message, hasAudio: true, audioId: 'replaced-by-another-session' } });
    await waitFor(() => speaker.getAttribute('aria-label') === 'Play with TTS');
    assert.equal(synthesisCount(), 10);
    assert.equal(savedCount(), 1, 'a regeneration must not overwrite audio that changed while playing');

    nativeAutoPlay = true;
    h.status({ snapshot, castVoices: { ...castVoices, autoPlay: true }, canUseCastVoices: true });
    h.events.get('GENERATION_ENDED')({ chatId: 'chat', messageId: 'reply', content: text });
    await waitFor(() => h.sent.filter(entry => entry.type === 'story_cast_voice_message').length === 3);
    const automatic = h.sent.filter(entry => entry.type === 'story_cast_voice_message').at(-1);
    h.backend({ type: 'story_cast_voice_message_result', chatId: 'chat', requestId: automatic.requestId, message: { ...message, hasAudio: false, audioId: null } });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(synthesisCount(), 10, 'Lumiverse autoplay takes priority');

    document.querySelector('[aria-label="Enable Bella"]').click();
    const currentProfile = document.querySelector('[aria-label="Voice for Mara"]');
    assert.equal(currentProfile.value, 'bella');
    assert.equal(currentProfile.selectedOptions[0].textContent, 'Bella · hidden from library');
    assert.equal(h.sent.at(-1).scope, 'card');
    assert.equal(h.sent.at(-1).settings.profiles[0].assignments['npc:mara'], 'bella');
    voices.splice(voices.findIndex(voice => voice.id === 'bella'), 1);
    h.button('Refresh voices').click();
    await waitFor(() => currentProfile.selectedOptions[0].textContent === 'bella · hidden from library');
    window.confirm = () => true;
    const synthesizeVoices = () => calls.filter(call => call.url.endsWith('/synthesize')).map(call => JSON.parse(call.body).voice);
    for (const rejected of [false, true]) {
      rejectBella = rejected;
      const from = synthesisCount(), previousReads = h.sent.filter(entry => entry.type === 'story_cast_voice_message').length;
      speaker.click();
      await waitFor(() => h.sent.filter(entry => entry.type === 'story_cast_voice_message').length === previousReads + 1);
      const request = h.sent.filter(entry => entry.type === 'story_cast_voice_message').at(-1);
      h.backend({ type: 'story_cast_voice_message_result', chatId: 'chat', requestId: request.requestId,
        message: { ...message, hasAudio: true, audioId: 'original' } });
      await waitFor(() => speaker.getAttribute('aria-label') === 'Play with TTS');
      assert.deepEqual(synthesizeVoices().slice(from), rejected ? ['heart', 'bella', 'michael', 'heart', 'michael', 'heart']
        : ['heart', 'bella', 'heart', 'michael', 'heart']);
      assert.equal(currentProfile.value, 'bella');
    }
    document.querySelector('[aria-label="Use Cast Voices in this chat"]').click();
    speaker.click();
    assert.equal(nativeClicks, 1);
  } finally {
    h.restore();
  }
});

for (const scenario of ['mixed', 'no ffmpeg', 'changed swipe', 'other error', 'single']) {
  test('Cast Voices saves playback samples with inherited narration · ' + scenario, async t => {
    const single = scenario === 'single';
    const message = { id: 'reply', swipe_id: 2, hasAudio: false, audioId: null,
      content: single ? '“Ready.”' : 'A bell rang. “Ready.” The door opened.',
      chatNarrator: { connectionId: 'narration', voice: 'reader' } };
    const played = [], saves = [], originals = [];
    mockCastAudio(t, source => { played.push(source.buffer); queueMicrotask(() => source.onended()); });
    // Model Web Audio resampling 10 ms clips to a common device rate.
    globalThis.AudioContext.prototype.decodeAudioData = async function (bytes) {
      const view = new DataView(bytes);
      const length = view.getUint32(40, true) / 2 * this.sampleRate / view.getUint32(24, true);
      const level = view.getInt16(44, true) / 32768;
      return { sampleRate: this.sampleRate, length, duration: length / this.sampleRate,
        numberOfChannels: 1, getChannelData: () => new Float32Array(length).fill(level) };
    };
    t.mock.method(globalThis, 'fetch', async (url, options) => {
      if (url.endsWith('/models')) return Response.json({ models: [] });
      if (url.endsWith('/voices')) return Response.json({ voices: [{ id: 'actor' }] });
      if (url.endsWith('/voiceSettings')) return Response.json({ value: { ttsEnabled: true } });
      if (url.endsWith('/synthesize')) {
        const sampleRate = JSON.parse(options.body).connectionId === 'narration' ? 24000 : 48000;
        const length = sampleRate / 100, level = (originals.length + 1) / 8;
        const clip = castVoiceWav({ sampleRate, length, numberOfChannels: 1,
          getChannelData: () => new Float32Array(length).fill(level) });
        originals.push(clip);
        return new Response(clip);
      }
      if (url.endsWith('/save-message-audio')) {
        saves.push(options.body);
        if (saves.length === 1 && ['no ffmpeg', 'changed swipe', 'other error'].includes(scenario)) {
          const error = scenario === 'other error' ? 'Store unavailable' : 'naive concat fallback only supports audio/mpeg segments; got audio/wav.';
          return Response.json({ error }, { status: 500 });
        }
        return Response.json({ swipe_id: 2 });
      }
      throw new Error('Unexpected request ' + url);
    });
    const h = mountHarness(false, {
      connections: { list: async () => [{ id: 'cast', model: 'one', voice: 'actor' }, { id: 'narration', model: 'two', voice: 'reader' }] },
      messages: { getContent: () => message.content, getRecent: () => [message] }, tts: { stop() {} },
    });
    try {
      h.status({ canUseCastVoices: true, castVoices: { enabled: true, connectionId: 'cast', profiles: [
        { connectionId: 'cast', model: 'one', enabled: ['actor'], main: 'actor' },
      ] } });
      await waitForCast(() => !document.querySelector('[aria-label="Voice library"]').disabled);
      const speaker = castSpeaker(h, message.id);
      speaker.click();
      const reads = () => h.sent.filter(entry => entry.type === 'story_cast_voice_message');
      const retry = ['no ffmpeg', 'changed swipe'].includes(scenario);
      for (let i = 0; i < (retry ? 3 : 2); i++) {
        await waitForCast(() => reads()[i]);
        const changed = i === 2 && scenario === 'changed swipe';
        h.backend({ type: 'story_cast_voice_message_result', chatId: 'chat', requestId: reads()[i].requestId,
          message: changed ? { ...message, swipe_id: 3 } : message });
      }
      await waitForCast(() => speaker.getAttribute('aria-label') === 'Play with TTS');
      assert.equal(saves.length, scenario === 'no ffmpeg' ? 2 : 1);
      const segments = saves[0].getAll('segment');
      assert.equal(segments.length, single ? 1 : 3);
      if (single) {
        assert.deepEqual(await segments[0].arrayBuffer(), await originals[0].arrayBuffer());
        return;
      }
      const bytes = await Promise.all(segments.map(async part => Buffer.from(await part.arrayBuffer())));
      const rates = await Promise.all(originals.map(async part => new DataView(await part.arrayBuffer()).getUint32(24, true)));
      assert.deepEqual(rates, [24000, 48000, 24000]);
      assert.deepEqual(bytes.map(b => b.readUInt32LE(24)), [48000, 48000, 48000]);
      assert.deepEqual(bytes.map(b => b.readInt16LE(44)), [4096, 8192, 12288]);
      assert.deepEqual(bytes.map(b => b.readUInt32LE(40) / 2 / b.readUInt32LE(24)), played.map(b => b.duration));
      if (scenario === 'no ffmpeg') {
        assert.equal(saves[1].get('filename'), 'tts-reply-swipe-2.wav');
        assert.equal(saves[1].getAll('segment').length, 1);
        const joined = Buffer.from(await saves[1].get('segment').arrayBuffer());
        assert.equal(joined.readUInt32LE(24), 48000);
        assert.equal(joined.readUInt32LE(40), 3 * 480 * 2);
        assert.deepEqual(joined.subarray(44), Buffer.concat(bytes.map(b => b.subarray(44))));
      }
    } finally { h.restore(); }
  });
}

test('Decision can correct local speakers and playback reports partial matches and deadline fallback', async t => {
  mockCastAudio(t);
  const content = 'Ada looks at Mara. “Do we go now?” Mara answered, “Wait here.”';
  const message = { id: 'reply', content, swipe_id: 2, hasAudio: false, audioId: null };
  const synthesis = [];
  let speechDetectionRules;
  const decisionDeadlines = [], realTimeout = AbortSignal.timeout.bind(AbortSignal);
  t.mock.method(AbortSignal, 'timeout', ms => {
    if (ms !== 3000) return realTimeout(ms);
    const controller = new AbortController();
    decisionDeadlines.push(controller);
    return controller.signal;
  });
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url.endsWith('/models')) return Response.json({ models: [{ id: 'kokoro' }] });
    if (url.endsWith('/voices')) return Response.json({ voices: [
      { id: 'narrator', name: 'narrator' }, { id: 'main', name: 'main' }, { id: 'npc', name: 'npc', gender: 'female' },
      { id: 'disabled', name: 'Disabled', gender: 'female' },
    ] });
    if (url.endsWith('/voiceSettings')) return Response.json({ value: { speechDetectionRules } });
    if (url.endsWith('/synthesize')) {
      synthesis.push(JSON.parse(options.body));
      return new Response(new Blob(['audio'], { type: 'audio/mpeg' }));
    }
    if (url.endsWith('/save-message-audio')) return Response.json({ swipe_id: 2 });
    throw new Error(`Unexpected request ${url}`);
  });
  const h = mountHarness(false, {
    connections: { list: async () => [{ id: 'cast', model: 'kokoro', voice: 'main' }] },
    messages: { getContent: () => message.content, getRecent: () => [message] }, tts: { stop() {} },
  });
  try {
    const snapshot = publicTrackerSnapshot(fixtureState());
    snapshot.characters.push({ ...snapshot.characters[0], id: 'npc:mara', name: 'Mara', role: 'npc', gender: 'Woman' });
    const castVoices = { enabled: true, connectionId: 'cast', profiles: [
      { connectionId: 'cast', model: 'kokoro', enabled: ['narrator', 'main', 'npc'], narrator: 'narrator', main: 'main', npc: 'npc' },
    ] };
    h.status({ canUseCastVoices: true, snapshot, castVoices, retrievalInfo: { available: true } });
    h.backend({ type: 'story_retrieval_connections', connections: [{ id: 'speaker-profile', name: 'Jev for playback' }] });
    const npcDefault = document.querySelector('[aria-label="Default NPC voice"]');
    await waitForCast(() => npcDefault.value === 'npc' && [...npcDefault.options].some(option => option.textContent === 'npc'));
    npcDefault.value = [...npcDefault.options].find(option => option.textContent === 'Voice Library Match').value;
    npcDefault.dispatchEvent(new window.Event('change'));
    const npcSave = h.sent.at(-1);
    assert.equal(npcSave.scope, 'card');
    assert.equal(npcSave.settings.profiles[0].npcAutoMatch, true);
    assert.equal(npcSave.settings.profiles[0].npc, '');
    h.backend({ type: 'story_cast_voices_saved', chatId: 'chat', requestId: npcSave.requestId, settings: npcSave.settings });
    assert.equal(document.querySelector('[aria-label="Voice for Mara"]').parentElement.nextElementSibling.textContent, 'Auto-matched · npc');
    const mode = document.querySelector('[aria-label="Speaker detection"]');
    const connection = document.querySelector('[aria-label="Speaker Decision connection"]');
    assert.equal(mode.value, 'local');
    assert(connection.closest('[hidden]'));
    mode.value = 'decision';
    mode.dispatchEvent(new window.Event('change'));
    assert.equal(connection.closest('[hidden]'), null);
    connection.value = 'speaker-profile';
    connection.dispatchEvent(new window.Event('change'));
    const save = h.sent.filter(entry => entry.type === 'story_save_cast_voices').at(-1);
    assert.equal(save.settings.speakerMode, 'decision');
    assert.equal(save.settings.speakerConnectionId, 'speaker-profile');
    h.backend({ type: 'story_cast_voices_saved', chatId: 'chat', requestId: save.requestId, settings: save.settings });

    const requests = type => h.sent.filter(entry => entry.type === type);
    const speaker = castSpeaker(h, 'reply');
    speaker.click();
    assert.equal(speaker.getAttribute('aria-label'), 'Stop Cast Voices');
    await waitForCast(() => requests('story_cast_voice_decide').length === 1);
    const request = requests('story_cast_voice_decide')[0];
    assert.equal(request.connectionId, 'speaker-profile');
    assert.equal(request.swipeId, 2);
    assert.equal(synthesis.length, 0);
    const answer = { type: 'story_cast_voice_decision_result', chatId: 'chat', outcome: 'evaluated', attributions: { [content.indexOf('“Do we go now?')]: 'char:ada' } };
    h.backend({ ...answer, requestId: request.requestId });
    await waitForCast(() => requests('story_cast_voice_message').length === 1);
    const read = requests('story_cast_voice_message')[0];
    h.backend({ type: 'story_cast_voice_message_result', chatId: 'chat', requestId: read.requestId, message });
    await waitForCast(() => speaker.getAttribute('aria-label') === 'Play with TTS');
    assert.deepEqual(synthesis.map(entry => entry.voice), ['narrator', 'main', 'narrator', 'npc']);
    const summary = () => speaker.parentElement.querySelector('[data-sce-decision-summary]')?.textContent;
    assert.match(summary(), /Decision matches 1\/2 quotes · Local fallback 1 · [\d.]+ s/);
    const showSummary = document.querySelector('[aria-label="Show playback summary in chat"]');
    assert.equal(showSummary.closest('details').querySelector('summary').textContent, 'TTS settings');
    assert.equal(showSummary.checked, true);
    const drawerSummary = () => showSummary.closest('section').querySelector('[role="status"]').textContent;
    const firstSummary = summary();
    assert.equal(drawerSummary(), firstSummary);
    showSummary.click();
    assert.equal(summary(), undefined);
    assert.equal(drawerSummary(), firstSummary);
    const hidden = requests('story_save_cast_voices').at(-1);
    assert.equal(hidden.settings.showPlaybackSummaryInChat, false);
    h.backend({ type: 'story_cast_voices_saved', chatId: 'chat', requestId: hidden.requestId, settings: hidden.settings });
    h.status({ canUseCastVoices: true, snapshot, castVoices: hidden.settings, retrievalInfo: { available: true } });
    assert.equal(showSummary.checked, false);

    speaker.click();
    await waitForCast(() => requests('story_cast_voice_decide').length === 2);
    assert.equal(synthesis.length, 4);
    decisionDeadlines[1].abort();
    const timedOut = requests('story_cast_voice_decide')[1];
    assert.equal(requests('story_cast_voice_decision_cancel').at(-1).requestId, timedOut.requestId);
    h.backend({ ...answer, requestId: timedOut.requestId });
    await waitForCast(() => requests('story_cast_voice_message').length === 2);
    h.backend({ type: 'story_cast_voice_message_result', chatId: 'chat', requestId: requests('story_cast_voice_message')[1].requestId, message });
    await waitForCast(() => speaker.getAttribute('aria-label') === 'Play with TTS');
    assert.deepEqual(synthesis.slice(4).map(entry => entry.voice), ['narrator', 'npc', 'narrator', 'npc']);
    assert.equal(summary(), undefined);
    assert.match(drawerSummary(), /Decision matches 0\/2 quotes · Local fallback 2 · Decision timed out/);
    showSummary.click();
    assert.equal(summary(), drawerSummary());
    assert.equal(requests('story_save_cast_voices').at(-1).settings.showPlaybackSummaryInChat, true);

    speaker.click();
    await waitForCast(() => requests('story_cast_voice_decide').length === 3);
    speaker.click();
    h.backend({ ...answer, requestId: requests('story_cast_voice_decide')[2].requestId });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(requests('story_cast_voice_decision_cancel').length, 2);
    assert.equal(synthesis.length, 8);
    assert.equal(summary(), undefined);

    speechDetectionRules = { quoted: 'narration' };
    speaker.click();
    await waitForCast(() => requests('story_cast_voice_message').length === 3);
    h.backend({ type: 'story_cast_voice_message_result', chatId: 'chat', requestId: requests('story_cast_voice_message')[2].requestId, message });
    await waitForCast(() => speaker.getAttribute('aria-label') === 'Play with TTS');
    assert.equal(requests('story_cast_voice_decide').length, 3);
    assert.equal(synthesis.at(-1).voice, 'narrator');
    assert.match(summary(), /No spoken quotes/);
  } finally {
    h.restore();
  }
});

test('followed narration synthesizes on its Lumiverse connection while dialogue uses the Cast Voices connection', async t => {
  mockCastAudio(t);
  const content = 'The door clicked. “I’ll watch,” Ada said. “Wait,” Ellis said.';
  const message = { id: 'reply', content, is_user: false, swipe_id: 0, hasAudio: false, audioId: null,
    chatNarrator: { connectionId: 'cloud', voice: '', parameters: { speed: 0.9 } } };
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url.endsWith('/models')) return Response.json({ models: [{ id: 'kokoro' }] });
    if (url.endsWith('/voices')) return Response.json({ voices: [{ id: 'main', name: 'Michael' }, { id: 'npc', name: 'Heart' }] });
    if (url.endsWith('/voiceSettings')) return Response.json({ value: { ttsSpeed: 1.1, narrationVoice: { connectionId: 'cast', voice: 'main' } } });
    if (url.endsWith('/synthesize')) { calls.push(JSON.parse(options.body)); return new Response(new Blob(['audio'], { type: 'audio/mpeg' })); }
    if (url.endsWith('/save-message-audio')) return Response.json({ swipe_id: 0 });
    throw new Error(`Unexpected request ${url}`);
  });
  const h = mountHarness(false, {
    connections: { list: async () => [{ id: 'cast', model: 'kokoro', voice: 'main' }, { id: 'cloud', voice: 'narrator' }] },
    messages: { getContent: () => content, getRecent: () => [message] }, tts: { stop() {} },
  });
  try {
    h.status({ canUseCastVoices: true, castVoices: { enabled: true, connectionId: 'cast', profiles: [
      { connectionId: 'cast', model: 'kokoro', narrator: '', main: 'main', npc: 'npc', enabled: ['main', 'npc'] },
    ] } });
    await waitForCast(() => document.querySelector('[aria-label="Default NPC voice"]').value === 'npc');
    const speaker = castSpeaker(h, 'reply');
    speaker.click();
    const requests = () => h.sent.filter(payload => payload.type === 'story_cast_voice_message');
    function respond(request) { h.backend({ type: 'story_cast_voice_message_result', chatId: 'chat', requestId: request.requestId, message }); }
    await waitForCast(() => requests().length === 1);
    respond(requests()[0]);
    await waitForCast(() => requests().length === 2);
    respond(requests()[1]);
    await waitForCast(() => speaker.getAttribute('aria-label') === 'Play with TTS');
    assert.deepEqual(calls.map(({ connectionId, voice, parameters }) => [connectionId, voice, parameters.speed]), [
      ['cloud', '', 0.9], ['cast', 'main', 1.1], ['cloud', '', 0.9], ['cast', 'npc', 1.1], ['cloud', '', 0.9],
    ]);
  } finally { h.restore(); }
});

test('the grouped library uses a Lumiverse modal and allows only one preview through synthesis, playback and dismissal', async t => {
  const activeClips = [], pending = [];
  mockCastAudio(t, source => activeClips.push(source));
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url.endsWith('/models')) return Response.json({ models: [{ id: 'kokoro' }] });
    if (url.endsWith('/voices')) return Response.json({ voices: [
      { id: 'bella', name: 'Bella', gender: 'female' }, { id: 'george', name: 'George', gender: 'male' }, { id: 'studio', name: 'Studio' },
    ] });
    if (url.endsWith('/voiceSettings')) return Response.json({ value: {} });
    if (!url.endsWith('/synthesize')) throw new Error(`Unexpected request ${url}`);
    return new Promise((resolve, reject) => {
      options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true });
      pending.push({ signal: options.signal, body: JSON.parse(options.body), resolve: () => resolve(new Response(new Blob(['audio'], { type: 'audio/mpeg' }))) });
    });
  });
  const h = mountHarness(false, {
    connections: { list: async () => [{ id: 'cast', model: 'kokoro', voice: 'bella' }] },
    messages: { getContent() {}, getRecent: () => [] }, tts: { stop() {} },
  });
  const get = label => document.querySelector(`[aria-label="${label}"]`);
  let modal;
  h.ctx.ui.showModal = options => {
    const root = document.createElement('div'); document.body.append(root);
    let onDismiss;
    modal = { root, onDismiss(fn) { onDismiss = fn; }, dismiss() { root.remove(); onDismiss(); } };
    assert.equal(options.title, 'Voice library');
    return modal;
  };
  try {
    h.status({ canUseCastVoices: true, castVoices: { enabled: true, connectionId: 'cast' } });
    await waitForCast(() => !get('Voice library').disabled);
    assert.equal(get('Default NPC voice').closest('details').querySelector('summary').textContent, 'TTS settings');
    assert(get('TTS connection').closest('details').contains(get('Default narrator voice')));
    get('Voice library').click();
    await waitForCast(() => get('Preview George'));
    assert(modal.root.contains(get('Female voices')));
    assert(get('Female voices').contains(get('Preview Bella')));
    assert(get('Male voices').contains(get('Preview George')));
    assert(get('Other / Unspecified voices').contains(get('Preview Studio')));
    const sample = get('Preview text');
    assert.equal(sample.value, DEFAULT_CAST_PREVIEW_TEXT);
    const load = h.sent.find(entry => entry.type === 'story_cast_voice_preview_get');
    h.backend({ type: 'story_cast_voice_preview_text', requestId: load.requestId, text: 'A quiet morning at the station.' });
    assert.equal(sample.value, 'A quiet morning at the station.');
    sample.value = 'The train leaves soon.';
    sample.dispatchEvent(new window.Event('input'));
    sample.dispatchEvent(new window.Event('change'));
    const save = h.sent.at(-1);
    assert.equal(save.type, 'story_cast_voice_preview_save');
    assert.equal(save.chatId, undefined);
    assert.equal(save.text, 'The train leaves soon.');
    h.backend({ type: 'story_cast_voice_preview_text', requestId: save.requestId, text: save.text });
    const enableBella = get('Enable Bella');
    assert.equal(enableBella.type, 'checkbox');
    assert.equal(enableBella.getAttribute('role'), null);
    const bella = get('Preview Bella'), feedback = modal.root.querySelector('.sce-cast-preview-feedback');
    const geometry = node => { const css = window.getComputedStyle(node); return [css.inlineSize, css.blockSize, css.display]; };
    const idleButton = geometry(bella), idleFeedback = geometry(feedback);
    assert.deepEqual(idleButton, ['30px', '30px', 'grid']);
    assert.equal(idleFeedback[1], '30px');
    assert.equal(bella.querySelectorAll('svg').length, 2);
    bella.click();
    assert(bella.hasAttribute('data-sce-preview-playing'));
    assert.equal(get('Stop preview for Bella'), bella);
    assert.deepEqual(geometry(bella), idleButton);
    assert.deepEqual(geometry(feedback), idleFeedback);
    assert(get('Preview George').disabled);
    assert(get('Preview Studio').disabled);
    get('Preview George').click();
    await waitForCast(() => pending.length === 1);
    assert.equal(pending[0].body.text, 'The train leaves soon.');
    pending[0].resolve();
    await waitForCast(() => activeClips.length === 1);
    assert(get('Preview George').disabled);
    activeClips[0].onended();
    await waitForCast(() => !get('Preview George').disabled);
    assert.deepEqual(geometry(get('Preview Bella')), idleButton);
    sample.value = '';
    sample.dispatchEvent(new window.Event('input'));
    get('Preview George').click();
    await waitForCast(() => pending.length === 2);
    assert.equal(pending[1].body.text, DEFAULT_CAST_PREVIEW_TEXT);
    get('Stop preview for George').click();
    assert(pending[1].signal.aborted);
    assert.deepEqual(geometry(feedback), idleFeedback);
    assert.equal(get('Preview Bella').disabled, false);
    h.button('Reset to default').click();
    assert.equal(sample.value, DEFAULT_CAST_PREVIEW_TEXT);
    assert.equal(h.sent.at(-1).text, DEFAULT_CAST_PREVIEW_TEXT);
    get('Preview Studio').click();
    await waitForCast(() => pending.length === 3);
    modal.dismiss();
    assert(pending[2].signal.aborted);
    assert.equal(get('Preview Studio'), null);
  } finally { h.restore(); }
});

for (const native of [false, true]) test(`a card pin routes the library, preview and reply independently of the default (${native ? 'native' : 'fallback'})`, async t => {
  mockCastAudio(t);
  const connection = { id: 'local', name: 'OpenVox', provider: 'openvox_tts', model: 'a', voice: 'voice-a' };
  const message = { id: 'reply', content: 'Ada: “Ready?”', swipe_id: 0, hasAudio: false, audioId: null };
  const catalogs = [], spoken = [];
  let models = ['a', 'b', 'c'], online = true;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url.endsWith('/models')) return Response.json(online ? { models: models.map(id => ({ id, label: 'Model ' + id })) } : { error: 'Offline' });
    if (url.endsWith('/voices/preview')) {
      catalogs.push([options.method, JSON.parse(options.body)]);
      return Response.json({ voices: [{ id: 'voice-b', name: 'Bravo' }, { id: 'custom-b', name: 'Custom B' }] });
    }
    if (url.endsWith('/voices')) return Response.json({ voices: [{ id: connection.voice, name: 'Default voice' }] });
    if (url.endsWith('/voiceSettings')) return Response.json({ value: {} });
    if (url.endsWith('/synthesize')) {
      spoken.push(JSON.parse(options.body));
      return new Response(new Blob(['audio'], { type: 'audio/mpeg' }));
    }
    if (url.endsWith('/save-message-audio')) return Response.json({});
    throw new Error(url);
  });
  const h = mountHarness(native, {
    connections: { list: async () => [{ ...connection }] },
    messages: { getContent: () => message.content, getRecent: () => [message] }, tts: { stop() {} },
  });
  const get = label => document.querySelector(`[aria-label="${label}"]`);
  const choose = (label, value) => {
    const input = get(label);
    input.value = value;
    input.dispatchEvent(new window.Event('change'));
  };
  const saves = () => h.sent.filter(p => p.type === 'story_save_cast_voices');
  try {
    h.status({ canUseCastVoices: true, castVoiceSettingsSource: 'card', castVoices: {
      enabled: true, connectionId: 'local', profiles: [
        { connectionId: 'local', model: 'a', main: 'voice-a', enabled: ['voice-a'], assignments: { 'char:ada': 'voice-a' } },
        { connectionId: 'local', model: 'b', main: 'voice-b', narrator: 'voice-b', enabled: ['voice-b', 'custom-b'], assignments: { 'char:ada': 'custom-b' } },
      ],
    } });
    await waitForCast(() => get('TTS model').options.length === 4);
    assert.equal(get('TTS model').selectedOptions[0].textContent, 'Default model');
    assert.match(document.body.textContent, /Currently using a from/);
    choose('TTS model', 'b');
    await waitForCast(() => get('Voice for Ada').selectedOptions[0].textContent === 'Custom B');
    assert.equal(saves().at(-1).scope, 'card');
    assert.equal(saves().at(-1).settings.modelOverride, 'b');
    assert.equal(saves().at(-1).settings.profiles.length, 2);
    assert.deepEqual(catalogs[0], ['POST', { connection_id: 'local', provider: 'openvox_tts', model: 'b' }]);
    connection.model = 'c'; connection.voice = 'voice-c';
    h.button('Refresh models').click();
    await waitForCast(() => catalogs.length === 2 && !h.button('Refresh models').disabled);
    assert.equal(get('TTS model').value, 'b');
    assert.equal(get('Default main character voice').value, 'voice-b');
    get('Voice library').click();
    await waitForCast(() => get('Preview Bravo'));
    assert(!get('Enable voice-c'));
    get('Preview Bravo').click();
    await waitForCast(() => spoken.length === 1 && get('Preview Bravo'));
    h.button('Close voice library').click();
    const speaker = castSpeaker(h, 'reply');
    speaker.click();
    const read = () => h.sent.find(p => p.type === 'story_cast_voice_message');
    await waitForCast(read);
    h.backend({ type: 'story_cast_voice_message_result', chatId: 'chat', requestId: read().requestId, message });
    await waitForCast(() => speaker.title === 'Play with TTS');
    assert.deepEqual(spoken.map(x => [x.model, x.voice]), [['b', 'voice-b'], ['b', 'custom-b']]);

    online = false;
    h.button('Refresh models').click();
    await waitForCast(() => document.body.textContent.includes('Offline'));
    assert.equal(get('TTS model').value, 'b');
    online = true; models = ['a', 'c'];
    h.button('Refresh models').click();
    await waitForCast(() => document.body.textContent.includes('Saved TTS model “b” is unavailable'));
    assert.equal(get('TTS model').value, 'b');
    let forwarded = false;
    speaker.addEventListener('click', () => { forwarded = true; });
    speaker.click();
    assert(!forwarded);
    assert.equal(spoken.length, 2);
    assert.equal(saves().length, 1);
    choose('TTS model', '');
    await waitForCast(() => get('Default main character voice').querySelector('option[value="voice-c"]'));
    assert.equal(get('Default main character voice').selectedOptions[0].textContent, 'Use connection default');
    assert.equal(saves().at(-1).settings.modelOverride, '');
    assert.match(document.body.textContent, /Currently using c from/);
    choose('TTS model', 'a');
    assert.equal(get('Voice for Ada').value, 'voice-a');
    assert.equal(saves().at(-1).settings.profiles.find(p => p.model === 'b').assignments['char:ada'], 'custom-b');
  } finally { h.restore(); }
});

test('Use connection default follows the live voice and model with an empty library and after a rejected assignment', async t => {
  mockCastAudio(t);
  const connection = { id: 'local', provider: 'openvox_tts', model: 'kokoro', voice: 'bella' };
  const message = { id: 'reply', content: 'Ada: “Ready?”\nMara: “Yes.”', swipe_id: 0, hasAudio: false, audioId: null };
  const spoken = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url.endsWith('/models')) return Response.json({ models: [{ id: 'pinned' }, { id: connection.model }] });
    if (url.endsWith('/voices/preview')) return Response.json({ voices: [{ id: 'alt', name: 'Alternate' }] });
    if (url.endsWith('/voiceSettings')) return Response.json({ value: {} });
    if (url.endsWith('/synthesize')) {
      const body = JSON.parse(options.body);
      // Lumiverse resolves both values from the saved connection at synthesis time.
      spoken.push([body.connectionId, body.model || connection.model, body.voice || connection.voice, body.text]);
      if (body.voice === 'missing') return Response.json({ error: 'Voice missing not found' }, { status: 400 });
      return new Response(new Blob(['clip'], { type: 'audio/mpeg' }));
    }
    if (url.endsWith('/save-message-audio')) return Response.json({});
    throw new Error(url);
  });
  const h = mountHarness(false, {
    connections: { list: async () => [{ ...connection }] },
    messages: { getContent: () => message.content, getRecent: () => [message] }, tts: { stop() {} },
  });
  const snapshot = publicTrackerSnapshot(fixtureState());
  snapshot.characters.push({ ...snapshot.characters[0], id: 'npc:mara', name: 'Mara', role: 'npc' });
  const show = profile => h.status({ snapshot, canUseCastVoices: true, castVoices: {
    enabled: true, connectionId: 'local', modelOverride: 'pinned',
    profiles: [{ connectionId: 'local', model: 'pinned', ...profile }],
  } });
  const speaker = castSpeaker(h, 'reply');
  const reads = () => h.sent.filter(p => p.type === 'story_cast_voice_message');
  const play = async () => {
    const count = reads().length;
    speaker.click();
    for (let i = 1; i <= 2; i++) {
      await waitForCast(() => reads().length === count + i);
      h.backend({ type: 'story_cast_voice_message_result', chatId: 'chat', requestId: reads().at(-1).requestId, message });
    }
    await waitForCast(() => speaker.title === 'Play with TTS');
  };
  try {
    show({ enabled: [] });
    const main = document.querySelector('[aria-label="Default main character voice"]');
    await waitForCast(() => !main.disabled && !h.button('Refresh models').disabled);
    assert.deepEqual([...main.options].map(o => o.textContent), ['Use connection default']);
    await play();
    assert.deepEqual(spoken.splice(0), [['local', 'kokoro', 'bella', 'Ready? Yes.']]);
    connection.model = 'ming'; connection.voice = 'sophia';
    show({ main: 'alt', enabled: ['alt'], assignments: { 'npc:mara': 'missing' } });
    assert.equal(main.value, 'alt');
    main.value = ''; main.dispatchEvent(new window.Event('change'));
    const save = h.sent.at(-1);
    assert.equal(save.settings.profiles[0].main, '');
    assert.equal(save.settings.modelOverride, 'pinned');
    await play();
    assert.deepEqual(spoken, [
      ['local', 'ming', 'sophia', 'Ready?'],
      ['local', 'pinned', 'missing', 'Yes.'],
      ['local', 'ming', 'sophia', 'Yes.'],
    ]);
  } finally { h.restore(); }
});

test('switching models discards stale voices, keeps new profiles separate and clears a pin on connection change', async t => {
  const slow = Promise.withResolvers();
  let signal;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url.endsWith('/models')) return Response.json({ models: ['original', 'slow', 'fast'].map(id => ({ id })) });
    if (url.endsWith('/voices/preview')) {
      if (JSON.parse(options.body).model === 'slow') { signal = options.signal; return slow.promise; }
      return Response.json({ voices: [{ id: 'v2', name: 'Second' }] });
    }
    return Response.json({ voices: [{ id: 'v1', name: 'First' }] });
  });
  const h = mountHarness(false, {
    connections: { list: async () => ['one', 'two'].map(id => ({ id, name: id, provider: 'openvox_tts', model: 'original', voice: 'v1' })) },
    messages: { getContent() {}, getRecent: () => [] }, tts: { stop() {} },
  });
  const get = label => document.querySelector(`[aria-label="${label}"]`);
  const choose = (label, value) => { get(label).value = value; get(label).dispatchEvent(new window.Event('change')); };
  const lastSave = () => h.sent.filter(entry => entry.type === 'story_save_cast_voices').at(-1).settings;
  try {
    h.status({ canUseCastVoices: true, castVoices: { enabled: true, connectionId: 'one',
      profiles: [{ connectionId: 'one', model: 'original', main: 'v1', enabled: ['v1'] }] } });
    await waitForCast(() => get('TTS model').options.length === 4);
    choose('TTS model', 'slow');
    assert.deepEqual(lastSave().profiles[0].enabled, []);
    choose('TTS model', 'fast');
    assert(signal.aborted);
    get('Voice library').click();
    await waitForCast(() => get('Enable Second'));
    slow.resolve(Response.json({ voices: [{ id: 'late', name: 'Stale' }] }));
    await new Promise(resolve => setImmediate(resolve));
    assert(!get('Enable Stale'));
    assert(!get('Enable First'));
    get('Enable Second').click();
    assert.deepEqual(lastSave().profiles.find(p => p.model === 'fast').enabled, ['v2']);
    choose('TTS connection', 'two');
    assert.equal(lastSave().modelOverride, '');
    assert.equal(get('TTS model').value, '');
    assert.equal(get('Default main character voice').value, '');
    assert.match(get('Voice for Ada').closest('.sce-record').textContent, /Connection default · original · v1/);
    assert(!get('Enable Second'));
    assert.deepEqual(lastSave().profiles.find(p => p.model === 'original' && p.connectionId === 'one').enabled, ['v1']);
  } finally { h.restore(); }
});

test('a full card keeps all profiles and allows only saved model combinations', async t => {
  const profiles = Array.from({ length: 16 }, (_, i) => ({ connectionId: 'cast', model: 'm' + i, main: 'v' + i, enabled: ['v' + i] }));
  t.mock.method(globalThis, 'fetch', async url => url.endsWith('/models')
    ? Response.json({ models: [...profiles.map(p => ({ id: p.model })), { id: 'new' }] })
    : Response.json({ voices: [] }));
  const h = mountHarness(false, {
    connections: { list: async () => [{ id: 'cast', provider: 'openvox_tts', model: 'm0', voice: 'v0' }] },
    messages: { getContent() {}, getRecent: () => [] }, tts: { stop() {} },
  });
  try {
    h.status({ canUseCastVoices: true, castVoices: { enabled: true, connectionId: 'cast', profiles } });
    const dropdown = document.querySelector('[aria-label="TTS model"]');
    await waitForCast(() => dropdown.options.length === 18);
    dropdown.value = 'new'; dropdown.dispatchEvent(new window.Event('change'));
    assert.equal(dropdown.value, '');
    assert.match(document.body.textContent, /16 Cast Voices profiles/);
    assert(!h.sent.some(p => p.type === 'story_save_cast_voices'));
    dropdown.value = 'm15'; dropdown.dispatchEvent(new window.Event('change'));
    assert.equal(h.sent.at(-1).settings.modelOverride, 'm15');
    assert.deepEqual(h.sent.at(-1).settings.profiles.map(p => p.model), profiles.map(p => p.model));
  } finally { h.restore(); }
});

test('a voice catalog can populate and accept assignments before a connection has a saved default', async t => {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async url => {
    calls.push(url);
    if (url.endsWith('/models')) return Response.json({ models: [{ id: 'v2' }] });
    return Response.json({ voices: [{ id: 'custom-b', name: 'Voice B' }] });
  });
  const h = mountHarness(false, {
    connections: { list: async () => [{ id: 'cloud', name: 'Cloud', provider: 'elevenlabs', model: 'v2', voice: '' }] },
    messages: { getContent() {}, getRecent: () => [] }, tts: { stop() {} },
    uuid: { v4: () => 'host-cast-request-id' },
  });
  try {
    h.status({ castVoices: { enabled: true, connectionId: 'cloud' }, canUseCastVoices: true });
    await waitForCast(() => h.sent.some(entry => entry.type === 'story_save_cast_voices'));
    document.querySelector('button[aria-label="Voice library"]').click();
    for (let i = 0; i < 30 && !document.querySelector('[aria-label="Enable Voice B"]'); i++) await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(calls, ['/api/v1/tts-connections/cloud/models', '/api/v1/tts-connections/cloud/voices', '/api/v1/tts-connections/cloud/voices']);
    document.querySelector('[aria-label="Enable Voice B"]').click();
    assert.equal(h.sent.at(-1).requestId, 'host-cast-request-id');
    assert.equal(h.sent.at(-1).settings.profiles[0].connectionId, 'cloud');
    assert.deepEqual(h.sent.at(-1).settings.profiles[0].enabled, ['custom-b']);
    const main = document.querySelector('[aria-label="Default main character voice"]');
    assert.equal(main.selectedOptions[0].textContent, 'Use connection default');
    main.value = 'custom-b';
    main.dispatchEvent(new window.Event('change'));
    assert.match(document.querySelector('[aria-label="Voice for Ada"]').closest('.sce-record').textContent, /Inherited · Voice B/);
  } finally { h.restore(); }
});

test('Voice Library downloads enabled choices, previews imports, and applies one scoped change after confirmation', async t => {
  const connection = { id: 'local', provider: 'openvox_tts', model: 'default', voice: 'other' };
  const voices = [{ id: 'old', name: 'Original' }, { id: 'new', name: 'Native name' }];
  t.mock.method(globalThis, 'fetch', async url => {
    if (url.endsWith('/models')) return Response.json({ models: [{ id: 'chosen' }] });
    assert(url.endsWith('/voices/preview'));
    return Response.json({ voices });
  });
  const h = mountHarness(false, {
    connections: { list: async () => [connection] }, messages: { getContent() {}, getRecent: () => [] }, tts: { stop() {} },
  });
  const get = label => document.querySelector(`[aria-label="${label}"]`);
  const saves = () => h.sent.filter(p => p.type === 'story_save_cast_voices');
  const review = () => document.querySelector('.sce-library-review');
  const choose = text => [...review().querySelectorAll('label')].find(label => label.textContent.includes(text)).querySelector('input').click();
  let file, filename, blob;
  t.mock.method(URL, 'createObjectURL', value => { blob = value; return 'blob:library'; });
  t.mock.method(h.dom.window.HTMLAnchorElement.prototype, 'click', function () { filename = this.download; });
  h.ctx.uploads.pickFile = async options => {
    assert.equal(options.multiple, false);
    return [{ bytes: new TextEncoder().encode(JSON.stringify(file)) }];
  };
  const load = async () => { h.button('Load Library').click(); await waitForCast(review); };
  try {
    h.status({ canUseCastVoices: true, castVoiceSettingsSource: 'card', castVoices: { enabled: true, connectionId: 'local',
      modelOverride: 'chosen', profiles: [
        { connectionId: 'local', model: 'chosen', enabled: ['old', 'special'], custom: ['special'],
          main: 'old', npc: 'old', narrator: 'old', assignments: { 'char:ada': 'old' } },
        { connectionId: 'local', model: 'default', enabled: ['other'] },
      ] } });
    await waitForCast(() => !get('Voice library').disabled);
    get('Voice library').click();
    await waitForCast(() => !h.button('Load Library').disabled);
    h.button('Save Library').click();
    assert.equal(filename, 'SCE_Voice_Library_chosen.json');
    const saved = JSON.parse(await blob.text());
    assert.deepEqual(saved, { format: 'sce_voice_library', version: 1, model: 'chosen', provider: 'openvox_tts',
      voices: [{ id: 'old', name: 'Original' }, { id: 'special', name: 'special', custom: true }] });
    file = { ...saved, model: 'another', voices: [{ id: 'new', name: 'Imported name' }, { id: 'old' }, { id: 'new' },
      { id: 'wrong', name: '<img src=x>' }, { id: 'extra', custom: true }] };
    await load();
    assert.match(review().textContent, /Different model/);
    assert.match(review().textContent, /5 in file · 2 matched · 1 missing · 1 duplicate ignored/);
    assert.match(review().textContent, /1 to add · 1 already enabled · 0 to disable · 2 to skip/);
    assert(!review().querySelector('img'));
    assert(review().querySelector('input[type="radio"]').checked);
    h.button('Cancel').click();
    assert.equal(saves().length, 0);
    await load();
    h.button('Load Voices').click();
    assert.equal(saves().length, 1);
    const merge = saves()[0];
    assert.equal(merge.scope, 'card');
    assert.deepEqual(merge.settings.profiles[0].enabled, ['old', 'special', 'new']);
    assert(get('Enable Native name').checked);
    assert(!get('Enable Imported name'));
    assert.match(document.body.textContent, /1 added · 1 already enabled · 0 disabled · 2 skipped/);
    h.backend({ type: 'story_cast_voices_saved', chatId: 'chat', requestId: merge.requestId, settings: merge.settings });

    file = { ...file, provider: 'different', voices: [{ id: 'new' }, { id: 'extra', custom: true }] };
    await load();
    assert.match(review().textContent, /Different provider/);
    choose('Replace'); choose('Include unverified');
    assert(h.button('Load Voices').disabled);
    choose('different provider');
    h.button('Load Voices').click();
    const replace = saves().at(-1);
    assert.equal(saves().length, 2);
    assert.deepEqual(replace.settings, { ...merge.settings, profiles: [
      { ...merge.settings.profiles[0], enabled: ['new', 'extra'], custom: ['special', 'extra'] }, merge.settings.profiles[1],
    ] });
    assert.equal(get('Default main character voice').value, 'old');
    assert(get('Enable extra').checked);
    assert(!get('Enable Original').checked);
    h.backend({ type: 'story_cast_voices_saved', chatId: 'chat', requestId: replace.requestId, error: 'Storage full' });
    assert(get('Enable Original').checked);
    assert.match(document.querySelector('.sce-cast-library').textContent, /Storage full/);
  } finally { h.restore(); }
});

test('loading an empty library requires a live catalog and ignores stale pickers and invalid files', async t => {
  let online = false;
  t.mock.method(globalThis, 'fetch', async url => url.endsWith('/models')
    ? Response.json({ models: [{ id: 'v1' }] }) : Response.json(online ? { voices: [{ id: 'one', name: 'First' }] } : { error: 'offline' }));
  const h = mountHarness(false, {
    connections: { list: async () => [{ id: 'cloud', provider: 'p', model: 'v1' }] },
    messages: { getContent() {}, getRecent: () => [] }, tts: { stop() {} },
  });
  const file = id => [{ bytes: new TextEncoder().encode(JSON.stringify({ format: 'sce_voice_library', version: 1,
    provider: 'p', model: 'v1', voices: [{ id }] })) }];
  const open = () => document.querySelector('[aria-label="Voice library"]').click();
  const ready = () => !h.button('Load Library').disabled;
  try {
    h.status({ canUseCastVoices: true, castVoices: { enabled: true, connectionId: 'cloud', profiles: [{ connectionId: 'cloud', model: 'v1' }] } });
    await waitForCast(() => document.body.textContent.includes('offline'));
    open();
    await waitForCast(() => document.body.textContent.includes('Refresh voices before loading'));
    assert(h.button('Load Library').disabled);
    assert(h.button('Save Library').disabled);
    online = true;
    h.button('Refresh voices').click();
    await waitForCast(ready);
    h.ctx.uploads.pickFile = async () => [{ bytes: new TextEncoder().encode('{}') }];
    h.button('Load Library').click();
    await waitForCast(() => document.body.textContent.includes('Unsupported Voice Library'));
    h.ctx.uploads.pickFile = async () => file('missing');
    h.button('Load Library').click();
    await waitForCast(() => h.button('Load Voices'));
    assert(h.button('Load Voices').disabled);
    h.button('Cancel').click();
    const pending = Promise.withResolvers();
    h.ctx.uploads.pickFile = () => pending.promise;
    h.button('Load Library').click();
    h.button('Close voice library').click();
    open();
    pending.resolve(file('one'));
    await waitForCast(ready);
    assert(!h.button('Load Voices'));
    assert(!h.sent.some(p => p.type === 'story_save_cast_voices'));
    h.ctx.uploads.pickFile = async () => file('one');
    h.button('Load Library').click();
    await waitForCast(() => h.button('Load Voices'));
    h.button('Load Voices').click();
    assert.deepEqual(h.sent.at(-1).settings.profiles[0].enabled, ['one']);
  } finally { h.restore(); }
});

test('the voice library keeps saved selections and names across an outage and retries on open', async t => {
  const voices = [{ id: 'heart', name: 'Heart' }, { id: 'michael', name: 'Michael', gender: 'male' }, { id: 'bella', name: 'Bella', gender: 'female' }];
  const connection = { id: 'local', name: 'OpenVox', provider: 'openvox_tts', model: 'kokoro', voice: 'michael' };
  const castVoices = { enabled: true, connectionId: connection.id, profiles: [
    { connectionId: connection.id, model: connection.model, enabled: voices.map(voice => voice.id), main: 'bella' },
  ] };
  let online = false, attempts = 0;
  t.mock.method(globalThis, 'fetch', async url => {
    if (url.endsWith('/models')) return Response.json({ models: [{ id: 'kokoro' }] });
    assert(url.endsWith('/voices'));
    attempts++;
    return Response.json(online ? { voices } : { error: 'Service offline' });
  });
  const mount = () => mountHarness(false, {
    connections: { list: async () => [connection] }, messages: { getContent() {}, getRecent: () => [] }, tts: { stop() {} },
  });
  const get = label => document.querySelector(`[aria-label="${label}"]`);
  const ready = () => !get('Voice library').disabled && document.body.textContent.includes('Service offline');
  const libraryButton = () => get('Voice library');
  const showStatus = h => h.status({ castVoices, canUseCastVoices: true, castVoiceSettingsSource: 'card' });
  let browserCache;
  const first = mount();
  try {
    showStatus(first);
    await waitForCast(ready);
    assert.equal(libraryButton().textContent, 'Voice library · 3 enabled');
    assert(get('Use Cast Voices in this chat').checked);
    libraryButton().click();
    assert(get('Enable bella').checked);
    assert.match(document.body.textContent, /OpenVox is unavailable\. Showing saved voices\./);
    await waitForCast(() => attempts === 2);
    await new Promise(resolve => setImmediate(resolve));
    online = true;
    first.button('Refresh voices').click();
    await waitForCast(() => get('Enable Bella'));
    assert.equal(attempts, 3);
    assert(!first.sent.some(entry => entry.type === 'story_save_cast_voices'));
    browserCache = Object.entries(window.localStorage);
  } finally { first.restore(); }

  online = false;
  const reloaded = mount();
  try {
    for (const [key, value] of browserCache) window.localStorage.setItem(key, value);
    showStatus(reloaded);
    await waitForCast(ready);
    assert.equal(libraryButton().textContent, 'Voice library · 3 enabled');
    assert.equal(get('Default main character voice').selectedOptions[0].textContent, 'Bella');
    libraryButton().click();
    assert(get('Female voices').contains(get('Enable Bella')));
    await waitForCast(() => attempts === 5);
    await new Promise(resolve => setImmediate(resolve));
    reloaded.button('Close voice library').click();
    online = true;
    voices.push({ id: 'new', name: 'New voice' });
    libraryButton().click();
    await waitForCast(() => get('Enable New voice'));
    assert.equal(attempts, 6);
    assert.equal(libraryButton().textContent, 'Voice library · 3 enabled');
    assert(!document.body.textContent.includes('Showing saved voices.'));
    assert(!reloaded.sent.some(entry => entry.type === 'story_save_cast_voices'));

    online = false;
    const toggle = get('Use Cast Voices in this chat');
    toggle.click();
    assert(libraryButton().disabled);
    toggle.click();
    await waitForCast(() => attempts === 7 && ready());
    assert(toggle.checked);
    assert.equal(libraryButton().textContent, 'Voice library · 3 enabled');
    assert.deepEqual(reloaded.sent.filter(entry => entry.type === 'story_save_cast_voices').map(entry => entry.settings.enabled), [false, true]);
  } finally { reloaded.restore(); }
});

for (const native of [false, true]) test(`drawer ${native ? "native" : "fallback"} controls show observable facts and hide private state`, () => {
  const h = mountHarness(native);
  try {
    h.status(); assert.ok(document.body.textContent.includes("Blue coat")); assert.ok(document.body.textContent.includes("Side door locked"));
    assert.ok(!document.body.textContent.includes("Lantern Guild")); assert.ok(!document.body.textContent.includes("Hidden tunnel"));
    assert.equal(h.button("Import Setup — Choose File").disabled, false);
    const checkbox = document.querySelector('[aria-label="Show Private Tracker State"]'); checkbox.checked = true; checkbox.dispatchEvent(new window.Event("change"));
    assert.equal(h.sent.at(-1).includePrivate, true);
    h.status({ privateStateIncluded: true, privateState: fixtureState() }); assert.ok(document.body.textContent.includes("Lantern Guild"));
    checkbox.checked = false; checkbox.dispatchEvent(new window.Event("change")); assert.ok(!document.body.textContent.includes("Lantern Guild"));
    h.status({ chatId: "other", text: "WRONG CHAT", privateStateIncluded: true, privateState: fixtureState() }); assert.ok(!document.body.textContent.includes("WRONG CHAT"));
  } finally { h.restore(); }
  if (native) assert.equal(h.destroyed.length, h.mounts.length);
});

for (const native of [false, true]) test(`Jev settings and unavailable saved Decision choices survive ${native ? "native" : "fallback"} controls`, () => {
  const h = mountHarness(native);
  try {
    assert.ok(h.sent.some(message => message.type === "story_get_retrieval_connections"));
    h.status({ config: { retrievalMode: "jev", retrievalConnectionId: "saved-missing" },
      retrievalInfo: { available: false, reason: "Grant Decisions permission.", roleplay: { outcome: "fallback", reason: "Using local selection.", added: {} } } });
    const mode = document.querySelector('[aria-label="Context retrieval"]'), connection = document.querySelector('[aria-label="Retrieval Decision connection"]');
    assert.equal(mode.value, "jev"); assert.equal(connection.value, "saved-missing");
    h.backend({ type: "story_retrieval_connections", connections: [{ id: "decision", name: "Jev profile" }] });
    assert.equal(connection.value, "saved-missing");
    connection.value = "decision"; connection.dispatchEvent(new window.Event("change"));
    const saved = h.sent.at(-1);
    assert.equal(saved.type, "story_save_config");
    assert.deepEqual(saved.config, { retrievalConnectionId: "decision" });
    h.status({ config: { retrievalMode: "local", retrievalConnectionId: "" } });
    assert.equal(mode.value, "local"); assert.equal(connection.value, "decision");
    h.button("Refresh Connections").click();
    assert.deepEqual(h.sent.slice(-2).map(message => message.type), ["story_get_connections", "story_get_retrieval_connections"]);
  } finally { h.restore(); }
});
test("world, main and user details collapse independently with only the main voice outside the details", () => {
  const h = mountHarness(false, { connections: { list: async () => [] },
    messages: { getContent: () => null, getRecent: () => [] }, tts: { stop() {} } });
  try {
    const state = fixtureState();
    state.characters.push(character("user", "user"));
    const show = () => h.status({ snapshot: publicTrackerSnapshot(state), canUseCastVoices: true });
    const entry = key => document.querySelector(`details[data-snapshot-entry="${key}"]`);
    const world = () => entry("world"), main = () => entry("characters:char:ada"), user = () => entry("characters:user");
    show();
    assert.deepEqual([world(), main(), user()].map(group => group.querySelector("summary").textContent),
      ["World and current scene", "Ada · Main character", "Traveler · User character"]);
    assert.deepEqual([world().open, main().open, user().open], [false, false, false]);
    const voice = document.querySelector('[aria-label="Voice for Ada"]');
    assert.equal(voice.closest(".sce-record"), main().parentElement);
    assert.equal(voice.closest("details"), null);
    assert.equal(user().parentElement.querySelector("select"), null);
    world().querySelector("summary").click();
    user().querySelector("summary").click();
    assert.deepEqual([world().open, main().open, user().open], [true, false, true]);
    state.world.weather = "Snow";
    state.characters.reverse();
    show();
    assert.deepEqual([world().open, main().open, user().open], [true, false, true]);
    assert.match(world().textContent, /Snow/);
    main().querySelector("summary").click();
    world().querySelector("summary").click();
    show();
    assert.deepEqual([world().open, main().open, user().open], [false, true, true]);
    assert.equal(main().parentElement.querySelectorAll('[aria-label="Voice for Ada"]').length, 1);
    assert.equal(user().parentElement.querySelector("select"), null);
    assert.equal(document.querySelector("[data-snapshot-delete]"), null);
  } finally { h.restore(); }
});

test("NPC and place details collapse independently and keep NPC voice controls accessible", () => {
  const h = mountHarness(false, { connections: { list: async () => [] },
    messages: { getContent: () => null, getRecent: () => [] }, tts: { stop() {} } });
  try {
    const snapshot = publicTrackerSnapshot(fixtureState());
    snapshot.characters.push({ ...snapshot.characters[0], id: "npc:mara", name: "Mara", role: "npc" });
    snapshot.places.push({ ...snapshot.places[0], id: "place:ember", name: "Ember Point" });
    const removableEntities = { characters: ["npc:mara"], places: ["place:ember"] };
    const show = () => h.status({ snapshot, removableEntities, canUseCastVoices: true });
    const entry = title => [...document.querySelectorAll(".sce-record-details")].find(details => details.firstElementChild.textContent === title);
    show();
    const npc = entry("Mara · NPC"), place = entry("Ember Point"), station = entry("Station");
    const voice = document.querySelector('[aria-label="Voice for Mara"]');
    assert.equal(npc.open, false);
    assert.equal(place.open, false);
    assert.ok(voice);
    assert.equal(voice.closest("details"), null);
    assert.equal(voice.closest(".sce-record"), npc.parentElement);
    assert.equal(station.querySelector("button"), null);

    npc.firstElementChild.click();
    assert.equal(npc.open, true);
    assert.equal(place.open, false);
    show();
    assert.equal(entry("Mara · NPC").open, true);
    assert.equal(entry("Ember Point").open, false);

    const remove = entry("Mara · NPC").querySelector('button[aria-label="Delete Mara from the latest snapshot"]');
    remove.click();
    assert.equal(h.sent.some(payload => payload.type === "story_remove_snapshot_entity"), false);
    const confirmation = entry("Mara · NPC").querySelector(".sce-delete-confirmation");
    assert.equal(confirmation.hidden, false);
    assert.match(confirmation.textContent, /tracked relationships and objectives/);
    h.button("Cancel").click();
    assert.equal(confirmation.hidden, true);
    remove.click();
    h.button("Confirm Delete").click();
    const deletion = h.sent.at(-1);
    assert.equal(deletion.type, "story_remove_snapshot_entity");
    assert.equal(deletion.chatId, "chat");
    assert.equal(deletion.kind, "characters");
    assert.equal(deletion.entityId, "npc:mara");
    assert.equal(deletion.revision, 2);
    h.backend({ type: "story_action_result", chatId: "chat", requestId: deletion.requestId, ok: true, message: "Deleted Mara." });
    assert.equal(document.querySelector(".sce-snapshot-feedback").textContent, "Deleted Mara.");
    assert.equal(h.sent.at(-1).type, "story_get_status");

    h.status({ snapshot: null, setupPreview: { snapshot, unavailableFields: [] }, removableEntities });
    assert.equal(document.querySelectorAll("[data-snapshot-delete]").length, 0);
  } finally { h.restore(); }
});

test("drawer dates omit years and exact times show AM/PM with narrative descriptions", () => {
  const h = mountHarness();
  try {
    const snapshot = publicTrackerSnapshot(fixtureState());
    Object.assign(snapshot.world, { date: "2031-10-17 (Fall)", time: "14:54" });
    h.status({ snapshot });
    const world = document.querySelector('[data-snapshot-entry="world"]');
    assert.ok(world.textContent.includes("October 17 (Fall)")); assert.ok(world.textContent.includes("02:54 PM (Afternoon)"));
    assert.ok(!world.textContent.includes("2031")); assert.equal(snapshot.world.time, "14:54");
    Object.assign(snapshot.world, { date: "Fall", time: "Late afternoon" }); h.status({ snapshot });
    assert.ok(document.body.textContent.includes("Fall")); assert.ok(document.body.textContent.includes("Late afternoon"));
  } finally { h.restore(); }
});

test("the deadline drawer uses the scene's date and time format and shows the latest countdown reading", () => {
  const h = mountHarness();
  try {
    const state = fixtureState();
    state.deadlines = [{ id: "deadline:alarm", name: "Alarm", dueAt: "Unknown", timing: "48 hours from the start",
      remaining: "47h", status: "active", visibility: "public", sourceMessageId: "card-baseline" }];
    h.status({ snapshot: publicTrackerSnapshot(state) });
    const rows = () => [...document.querySelectorAll(".sce-record")].find(record => record.querySelector("h4")?.textContent === "Alarm").textContent;
    assert.match(rows(), /Due atUnresolved/);
    assert.match(rows(), /Countdown47 hours remaining \(last reported\)/);
    Object.assign(state.world, { date: "2031-12-31", time: "23:50" });
    state.deadlines[0].dueAt = "2032-01-02T22:50";
    const snapshot = publicTrackerSnapshot(state);
    h.status({ snapshot });
    assert.match(rows(), /Due atJanuary 2 at 10:50 PM \(Night\)/);
    assert.doesNotMatch(rows(), /2032|22:50/);
    assert.match(rows(), /Countdown47 hours remaining$/);
    assert.equal(snapshot.deadlines[0].dueAt, "2032-01-02T22:50");
  } finally { h.restore(); }
});

test("drawer displays age/gender and provides a scoped action for older chats", () => {
  const h = mountHarness();
  try {
    const state = fixtureState(); Object.assign(state.characters[0].profile, { age: "Early thirties", gender: "Woman" });
    h.status({ snapshot: publicTrackerSnapshot(state) });
    const record = document.querySelector('[data-snapshot-entry="characters:char:ada"]');
    assert.ok(record.textContent.includes("AgeEarly thirties")); assert.ok(record.textContent.includes("GenderWoman"));
    assert.ok(!record.textContent.includes("Lantern Guild"));
    const button = h.button("Fill Missing Age / Gender"); assert.equal(button.disabled, false); button.click();
    assert.equal(h.sent.at(-1).type, "story_fill_identity"); assert.equal(h.sent.at(-1).chatId, "chat");
    h.status({ processing: true }); assert.equal(button.disabled, true);
    h.status({ snapshot: publicTrackerSnapshot(fixtureState()) });
    const blank = document.querySelector('[data-snapshot-entry="characters:char:ada"]');
    assert.ok(![...blank.querySelectorAll("dt")].some(node => ["Age", "Gender"].includes(node.textContent)));
  } finally { h.restore(); }
});

test("partial tracking has a warning, retained snapshot and explicit retry without blocking later turns", () => {
  const h = mountHarness();
  try {
    h.status({ code: "partial", level: "amber", text: "Tracking partially updated.", partialUpdates: [{ sourceMessageId: "a1", fields: ["relationships[0].privateState"] }] });
    assert.ok(document.body.textContent.includes("Blue coat")); assert.ok(document.body.textContent.includes("Valid updates are saved"));
    assert.ok(document.body.textContent.includes("Later turns can continue")); assert.ok(document.body.textContent.includes("relationships[0].privateState"));
    const retry = h.button("Retry Incomplete Tracking"); assert.equal(retry.hidden, false); assert.equal(retry.disabled, false); retry.click();
    assert.equal(h.sent.at(-1).type, "story_retry_partial");
    h.status({ processing: true, partialUpdates: [{ sourceMessageId: "a1", fields: ["relationships[0].privateState"] }] }); assert.equal(retry.disabled, true);
    h.status({ partialUpdates: [] }); assert.equal(retry.hidden, true);
  } finally { h.restore(); }
});

test("shortened summary warnings use character names and disappear after a complete update", () => {
  for (const native of [false, true]) {
    const h = mountHarness(native);
    try {
      h.status({ code: "partial", partialUpdates: [{ sourceMessageId: "source-message-uuid", fields: ["relationships[0].privateState"],
        components: [{ label: "Ada → Traveler", field: "privateState", shortened: true, originalLength: 2190 }] }] });
      assert.match(document.body.textContent, /Ada → Traveler: privateState \(shortened from 2190 characters\)/);
      assert.ok(!document.body.textContent.includes("source-message-uuid")); assert.match(document.body.textContent, /later complete valid replacement clears its warning/);
      h.status({ code: "active", partialUpdates: [], text: "Story continuity is current." });
      assert.ok(!document.body.textContent.includes("shortened from")); assert.equal(h.button("Retry Incomplete Tracking").hidden, true);
    } finally { h.restore(); }
  }
});

test("tracker numeric edits autosave together and survive stale status updates", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const h = mountHarness();
  try {
    h.status({ configRevision: 1 });
    const tokens = document.querySelector('[aria-label="Maximum tracker output tokens"]');
    const timeout = document.querySelector('[aria-label="Tracker timeout in seconds"]');
    assert.equal(tokens.value, "16384"); assert.equal(tokens.max, "32768");
    tokens.value = "32768"; tokens.dispatchEvent(new window.Event("change"));
    timeout.value = "60"; timeout.dispatchEvent(new window.Event("change"));
    h.status({ configRevision: 1 });
    assert.equal(tokens.value, "32768");
    assert.equal(timeout.value, "60");
    assert.equal(h.button("Save Settings"), undefined);
    t.mock.timers.tick(350);
    const payload = h.sent.at(-1);
    assert.equal(payload.type, "story_save_config");
    assert.deepEqual(payload.config, { maxTokens: 32768, timeoutMs: 60000 });
    h.backend({ type: "story_config_saved", requestId: payload.requestId, configRevision: 2,
      config: { enabled: true, showStatusWidget: false, connectionId: "", outputMode: "auto", ...payload.config } });
    h.status({ configRevision: 1 });
    assert.equal(tokens.value, "32768");
    assert.equal(timeout.value, "60");

    const enabled = document.querySelector('[aria-label="Tracking enabled"]');
    enabled.click();
    const toggle = h.sent.at(-1);
    assert.deepEqual(toggle.config, { enabled: false });
    h.backend({ type: "story_action_result", requestId: toggle.requestId, ok: false, message: "Storage unavailable." });
    assert.equal(enabled.checked, true);
    assert.match(document.body.textContent, /Could not save tracker settings\. Storage unavailable/);
  } finally { h.restore(); }
});

test("tracker diagnostics require private inspection, render as text and clear on hide or navigation", () => {
  const h = mountHarness();
  try {
    const trackerInfo = { outputMode: "plain", provider: "test", model: "model", lastAttemptAt: 100, outcome: "failed", retryPaused: true, pendingMessageId: "a1", lastTrackedMessageId: "a0" };
    h.status({ code: "degraded", trackerInfo });
    assert.match(document.body.textContent, /prompt-only JSON/); assert.match(document.body.textContent, /Showing the saved failure for message a1/);
    const checkbox = document.querySelector('[aria-label="Show Private Tracker State"]'); checkbox.checked = true; checkbox.dispatchEvent(new window.Event("change"));
    h.status({ code: "degraded", trackerInfo, privateStateIncluded: true, trackerDiagnostics: { attempts: [{ excerpt: '<script>PRIVATE_EXCERPT</script>' }] } });
    assert.ok(document.body.textContent.includes("PRIVATE_EXCERPT")); assert.equal(document.querySelectorAll("script").length, 0);
    checkbox.checked = false; checkbox.dispatchEvent(new window.Event("change"));
    assert.ok(!document.body.textContent.includes("PRIVATE_EXCERPT"));
    checkbox.checked = true; checkbox.dispatchEvent(new window.Event("change"));
    h.status({ trackerInfo, privateStateIncluded: true, trackerDiagnostics: { attempts: [{ excerpt: "PRIVATE_EXCERPT" }] } });
    h.events.get("CHAT_SWITCHED")({ chatId: "other" }); assert.ok(!document.body.textContent.includes("PRIVATE_EXCERPT"));
  } finally { h.restore(); }
});

test("the drawer shows validated initial profiles when world fails and labels them as an incomplete preview", () => {
  const h = mountHarness();
  try {
    const snapshot = publicTrackerSnapshot(fixtureState()); snapshot.world.sceneStatus = "Unavailable — needs repair";
    const preview = { snapshot, unavailableFields: ["world.sceneStatus"] };
    h.status({ code: "degraded", text: "Initial setup stopped.", snapshot: null, setupPreview: preview, canExport: false });
    assert.match(document.body.textContent, /Setup incomplete — showing validated profiles/);
    for (const value of ["Ada", "Blue coat", "Rain", "Unavailable — needs repair", "world.sceneStatus"]) assert.ok(document.body.textContent.includes(value), value);
    assert.ok(!document.body.textContent.includes("No tracked scene is available yet"));
    assert.ok(!document.body.textContent.includes("Lantern Guild"));
    const checkbox = document.querySelector('[aria-label="Show Private Tracker State"]'); checkbox.checked = true; checkbox.dispatchEvent(new window.Event("change"));
    h.status({ code: "degraded", snapshot: null, setupPreview: preview, privateStateIncluded: true, privateState: null, setupPreviewState: fixtureState() });
    assert.ok(document.body.textContent.includes("Lantern Guild")); assert.ok(document.body.textContent.includes("Incomplete setup preview"));
    checkbox.checked = false; checkbox.dispatchEvent(new window.Event("change")); assert.ok(!document.body.textContent.includes("Lantern Guild"));
    h.events.get("CHAT_SWITCHED")({ chatId: "other" }); assert.ok(!document.body.textContent.includes("Blue coat"));
    assert.ok(!document.body.textContent.includes("Setup incomplete — showing validated profiles"));
  } finally { h.restore(); }
});

test("a routine world failure keeps the committed snapshot visible instead of replacing it with a setup preview", () => {
  const h = mountHarness();
  try {
    h.status({ code: "degraded", text: "world.sceneStatus contains an invalid choice", setupPreview: null });
    assert.ok(document.body.textContent.includes("Ada")); assert.ok(document.body.textContent.includes("Blue coat"));
    assert.ok(!document.body.textContent.includes("No tracked scene is available yet"));
  } finally { h.restore(); }
});
test("chat navigation clears private display and rejects delayed setup responses", () => {
  const h = mountHarness();
  try {
    h.status(); h.button("Export Initial Setup").click(); const request = h.sent.at(-1);
    h.events.get("CHAT_SWITCHED")({ chatId: null });
    h.backend({ type: "story_setup_result", chatId: "chat", requestId: request.requestId, ok: true, fileText: "PRIVATE FILE", message: "LATE EXPORT" });
    assert.ok(!document.body.textContent.includes("LATE EXPORT")); assert.equal(h.button("Download JSON File").hidden, true);
    h.status({ text: "Late chat status" }); assert.ok(!document.body.textContent.includes("Late chat status"));
  } finally { h.restore(); }
});

for (const source of ["event", "backend"]) test(`chat deletion via ${source} clears the profile, private state, widget and prepared export`, () => {
  const h = mountHarness();
  try {
    h.status({ config: { showStatusWidget: true } });
    const checkbox = document.querySelector('[aria-label="Show Private Tracker State"]');
    checkbox.checked = true; checkbox.dispatchEvent(new window.Event("change"));
    h.status({ privateStateIncluded: true, privateState: fixtureState(), config: { showStatusWidget: true } });
    h.button("Export Initial Setup").click(); const request = h.sent.at(-1);
    const remove = chatId => source === "event" ? h.events.get("CHAT_DELETED")({ id: chatId }) : h.backend({ type: "story_chat_deleted", chatId });
    remove("other"); assert.ok(document.body.textContent.includes("Blue coat"));
    remove("chat");
    assert.ok(!document.body.textContent.includes("Blue coat")); assert.ok(!document.body.textContent.includes("Lantern Guild"));
    assert.ok(h.widgets.every(widget => !widget.root.isConnected)); assert.equal(h.button("Download JSON File").hidden, true);
    assert.equal(h.button("Export Initial Setup").disabled, true);
    h.backend({ type: "story_setup_result", chatId: "chat", requestId: request.requestId, ok: true, fileText: "PRIVATE FILE", message: "LATE EXPORT" });
    h.status({ text: "LATE DELETED PROFILE", privateStateIncluded: true, privateState: fixtureState() });
    assert.ok(!document.body.textContent.includes("LATE EXPORT")); assert.ok(!document.body.textContent.includes("LATE DELETED PROFILE"));
    assert.equal(h.button("Download JSON File").hidden, true);
  } finally { h.restore(); }
});
test("cleanup sends the confirmation token returned by the scan", () => {
  const h = mountHarness();
  try {
    h.status(); h.button("Clean Unused Tracking Files").click(); assert.equal(h.sent.at(-1).type, "story_scan_cleanup");
    const requestId = h.sent.at(-1).requestId;
    assert.equal(h.button("Clean Unused Tracking Files").disabled, true);
    h.backend({ type: "story_cleanup_scan", requestId, count: 3, token: "confirm", message: "Found 3 unused files" }); h.button("Delete 3 Unused Files").click();
    assert.equal(h.sent.at(-1).token, "confirm"); assert.equal(h.sent.at(-1).type, "story_cleanup_unused");
  } finally { h.restore(); }
});

test("Actions wait for their matching replies and prevent duplicate clicks", () => {
  const h = mountHarness();
  try {
    h.status();
    const reprocess = h.button("Reprocess Latest Turn");
    reprocess.click(); const request = h.sent.at(-1);
    assert.equal(reprocess.disabled, true);
    assert.equal(reprocess.getAttribute("aria-busy"), "true");
    assert.equal(window.getComputedStyle(reprocess).opacity, "0.45");
    h.status({ processing: false });
    reprocess.click();
    assert.equal(h.sent.filter(payload => payload.type === "story_reprocess").length, 1);
    h.backend({ type: "story_action_result", requestId: "stale", chatId: "chat", ok: true, message: "Old result" });
    assert.equal(reprocess.disabled, true);
    h.backend({ type: "story_action_result", requestId: request.requestId, chatId: "chat", ok: true, message: "Latest turn reprocessed." });
    assert.equal(reprocess.disabled, false);
    assert.equal(reprocess.hasAttribute("aria-busy"), false);
    assert.notEqual(window.getComputedStyle(reprocess).opacity, "0.45");

    reprocess.click();
    h.backend({ type: "story_action_result", requestId: h.sent.at(-1).requestId, chatId: "chat", ok: false, message: "Tracker failed" });
    assert.equal(reprocess.disabled, false);
    assert.match(document.body.textContent, /Tracker failed/);

    const connections = h.button("Refresh Connections");
    connections.click();
    const refreshId = h.sent.at(-1).requestId;
    h.backend({ type: "story_connections", requestId: refreshId, connections: [] });
    assert.equal(connections.disabled, true);
    h.backend({ type: "story_retrieval_connections", requestId: refreshId, connections: [] });
    assert.equal(connections.disabled, false);
  } finally { h.restore(); }
});

function showStartup(h, overrides = {}) {
  h.status({ code: "setup", level: "amber", text: "Choose Import Saved Setup or Create From Character Card.", revision: 0,
    snapshot: null, canCreate: true, canImport: true, canExport: false, awaitingSetup: true, setupTargetMessageId: "opening", ...overrides });
}
test("startup controls attach to the opening and retire without removing its story content", () => {
  const h = mountHarness();
  try {
    const bubble = h.message("opening"); bubble.append("Ada waits beneath the platform clock."); showStartup(h); showStartup(h);
    assert.equal(h.injections.length, 1);
    const buttons = bubble.querySelectorAll("button"); assert.deepEqual([...buttons].map(button => button.textContent), ["Import Saved Setup", "Create From Character Card"]);
    assert.ok(bubble.textContent.includes("Load saved profiles and starting scene."));
    assert.ok(bubble.textContent.includes("Build profiles and scene from this card."));
    for (const button of buttons) {
      assert.ok(document.getElementById(button.getAttribute("aria-describedby")));
      assert.ok(button.classList.contains("sce-primary"));
    }
    h.ctx.uuid = { v4: () => "host-generated-request-id" };
    buttons[1].click(); buttons[1].click();
    const requests = h.sent.filter(payload => payload.type === "story_create_setup"); assert.equal(requests.length, 1);
    assert.equal(requests[0].requestId, "host-generated-request-id");
    assert.equal(requests[0].fillMissingSceneDetails, false);
    assert.equal(requests[0].chatId, "chat"); assert.equal(buttons[0].disabled, true); assert.equal(buttons[1].disabled, true);
    showStartup(h, { code: "processing", processing: true, canCreate: false, canImport: false });
    assert.equal(bubble.querySelectorAll("button").length, 2);
    h.backend({ type: "story_setup_result", chatId: "chat", requestId: requests[0].requestId, ok: true, message: "Ready." });
    h.status({ canCreate: false, setupTargetMessageId: null });
    assert.equal(bubble.querySelectorAll("button").length, 0); assert.equal(h.button("Create From Character Card").hidden, true);
    assert.equal(bubble.querySelector(".sce-inline-setup"), null);
    assert.equal(bubble.textContent, "Ada waits beneath the platform clock.");
    showStartup(h); assert.ok(!document.body.textContent.includes("Ready."));
    assert.ok(document.body.textContent.includes("Import a saved starting state or create one from the character card."));
  } finally { h.restore(); }
});

test("scene detail choices sync across setup controls, survive status updates and reset on navigation", () => {
  const h = mountHarness();
  try {
    const bubble = h.message("opening"); showStartup(h);
    const inline = bubble.querySelector('[aria-label="Fill missing scene details"]');
    const drawer = document.querySelector('.sce-panel [aria-label="Fill missing scene details"]');
    assert.equal(inline.checked, false); assert.equal(drawer.checked, false);
    assert.ok(bubble.textContent.includes("Auto-fill missing date, time, weather, and outfits."));
    assert.ok(bubble.textContent.includes("Minor grooming, atmosphere, and mild mood."));
    assert.ok(!bubble.textContent.includes("Outfit, minor grooming"));
    inline.checked = true; inline.dispatchEvent(new window.Event("change"));
    showStartup(h); assert.equal(inline.checked, true); assert.equal(drawer.checked, true);
    drawer.checked = false; drawer.dispatchEvent(new window.Event("change")); assert.equal(inline.checked, false);
    drawer.checked = true; drawer.dispatchEvent(new window.Event("change"));
    h.button("Create From Character Card").click();
    assert.equal(h.sent.at(-1).fillMissingSceneDetails, true); assert.equal(inline.disabled, true); assert.equal(drawer.disabled, true);
    h.status({ canCreate: false, setupTargetMessageId: null }); assert.equal(drawer.closest('.sce-scene-options').hidden, true);
    h.events.get("CHAT_SWITCHED")({ chatId: "other" });
    showStartup(h, { chatId: "other" }); assert.equal(drawer.checked, false);
    h.events.get("CHAT_SWITCHED")({ chatId: "chat" });
    showStartup(h, { fillMissingSceneDetails: true }); assert.equal(drawer.checked, true);
  } finally { h.restore(); }
});

test("inline and drawer import open the picker synchronously and cancel without a setup request", async () => {
  for (const entry of ["inline", "drawer"]) {
    const h = mountHarness();
    try {
      const bubble = h.message("opening");
      if (entry === "inline") showStartup(h); else h.status();
      const controls = entry === "inline" ? [...bubble.querySelectorAll("button")] : [h.button("Import Setup — Choose File")];
      let called = false; h.ctx.uploads.pickFile = async () => { called = true; return []; };
      controls[0].click(); assert.equal(called, true);
      assert.ok(controls.every(button => button.disabled));
      await Promise.resolve();
      assert.ok(controls.every(button => !button.disabled));
      assert.equal(h.sent.filter(payload => ["story_import_setup", "story_create_setup"].includes(payload.type)).length, 0);
    } finally { h.restore(); }
  }
});

test("backend setup status restores progress and retry controls", () => {
  const h = mountHarness();
  try {
    const bubble = h.message("opening");
    showStartup(h, { code: "processing", processing: true, canCreate: false, canImport: false });
    assert.ok(bubble.textContent.includes("Preparing profiles and starting state"));
    assert.ok([...bubble.querySelectorAll("button")].every(button => button.disabled));
    showStartup(h, { code: "degraded", text: "PRIVATE_DIAGNOSTIC", processing: false });
    assert.ok(bubble.textContent.includes("Setup paused. Open Story Continuity when ready."));
    assert.ok(!bubble.textContent.includes("profile created"));
    assert.ok(!bubble.textContent.includes("PRIVATE_DIAGNOSTIC"));
    assert.ok([...bubble.querySelectorAll("button")].every(button => !button.disabled));
  } finally { h.restore(); }
});

test("inline setup keeps failures quiet while drawer details, retry and progress timers remain available", t => {
  let now = 100000, sequence = 0; const intervals = new Map();
  t.mock.method(Date, "now", () => now);
  t.mock.method(globalThis, "setInterval", callback => { intervals.set(++sequence, callback); return sequence; });
  t.mock.method(globalThis, "clearInterval", id => intervals.delete(id));
  const h = mountHarness();
  try {
    const bubble = h.message("opening");
    const progress = { stage: "generating", status: "running", startedAt: 90000, updatedAt: now, attempt: 1, elapsedMs: 10000, error: "" };
    showStartup(h, { code: "processing", processing: true, canCreate: false, canImport: false, setupProgress: progress });
    const inline = bubble.querySelector('.sce-setup-progress'), drawer = document.querySelector('.sce-panel .sce-setup-progress');
    assert.ok(inline.textContent.includes("Generating profiles and starting state"));
    assert.equal(inline.querySelector('[aria-label="Elapsed setup time"]').textContent, "10s elapsed"); assert.equal(intervals.size, 1);
    const requests = h.sent.length; now += 2000; for (const tick of intervals.values()) tick();
    assert.equal(inline.querySelector('[aria-label="Elapsed setup time"]').textContent, "12s elapsed"); assert.equal(h.sent.length, requests);
    showStartup(h, { code: "processing", processing: true, canCreate: false, setupProgress: { ...progress, stage: "repairing", attempt: 2, elapsedMs: 12000 } });
    assert.ok(inline.textContent.includes("Repairing rejected output")); assert.equal(intervals.size, 1);
    const failure = { ...progress, status: "failed", stage: "validating", attempt: 2, elapsedMs: 12000, finishedAt: now, error: 'Invalid outfit <img src="x" onerror="alert(1)">' };
    showStartup(h, { code: "degraded", setupProgress: failure });
    const details = drawer.querySelector('details'), inlineDetails = inline.querySelector('details');
    assert.ok(inline.textContent.includes("Setup paused. Open Story Continuity when ready."));
    assert.equal(inline.dataset.status, "paused"); assert.equal(inlineDetails.hidden, true);
    assert.equal(inline.querySelector('[aria-label="Elapsed setup time"]').hidden, true);
    assert.equal(inline.querySelector('pre').textContent, "");
    assert.ok(!inline.textContent.includes("Failed while")); assert.ok(!inline.textContent.includes("Invalid outfit"));
    assert.ok(drawer.textContent.includes("Failed while validating repaired response")); assert.equal(details.open, false); assert.equal(details.hidden, false);
    assert.equal(drawer.querySelector('img'), null); assert.equal(intervals.size, 0);
    details.open = true; showStartup(h, { code: "degraded", setupProgress: failure }); assert.equal(details.open, true);
    showStartup(h, { code: "degraded", setupProgress: failure, config: { showStatusWidget: true }, setupPreview: { snapshot: publicTrackerSnapshot(fixtureState()), unavailableFields: ["world.sceneStatus"] } });
    assert.equal(inline.dataset.status, "profile");
    assert.ok(inline.textContent.includes("Character profile created. Complete setup in Story Continuity."));
    assert.ok(!bubble.textContent.includes("Failed while")); assert.ok(!bubble.textContent.includes("Invalid outfit"));
    assert.equal(inlineDetails.hidden, true); assert.equal(details.open, true);
    assert.equal(h.widgets.at(-1).root.querySelector('button').dataset.state, "attention");
    assert.equal(h.button("Retry Setup").disabled, false); h.button("Retry Setup").click();
    const retry = h.sent.at(-1); assert.equal(retry.type, "story_create_setup"); assert.equal(retry.chatId, "chat");
    h.backend({ type: "story_setup_result", chatId: "chat", requestId: retry.requestId, ok: false, message: failure.error });
    assert.ok(document.body.textContent.includes("Expand error details, then select Retry Setup"));
    now += 1000;
    showStartup(h, { code: "processing", processing: true, canCreate: false, setupProgress: { ...progress, stage: "reading", startedAt: now, elapsedMs: 0 } });
    assert.equal(details.open, false); assert.equal(details.hidden, true); assert.equal(inline.querySelector('pre').textContent, "");
    assert.equal(inline.dataset.status, "running"); assert.equal(inline.querySelector('[aria-label="Elapsed setup time"]').hidden, false);
    h.status({ canCreate: false, setupTargetMessageId: null, setupProgress: { ...progress, status: "ready", stage: "ready", elapsedMs: 20000, finishedAt: now } });
    assert.equal(bubble.querySelector('.sce-setup-progress'), null); assert.ok(drawer.textContent.includes("Initial setup ready"));
    assert.equal(drawer.querySelector('[aria-label="Elapsed setup time"]').textContent, "Completed in 20s"); assert.equal(intervals.size, 0);
    showStartup(h, { setupProgress: { ...progress, stage: "reading", startedAt: now, elapsedMs: 0 } }); assert.equal(intervals.size, 1);
    h.events.get("CHAT_SWITCHED")({ chatId: null }); assert.equal(intervals.size, 0); assert.equal(drawer.hidden, true); assert.equal(drawer.querySelector('pre').textContent, "");
    h.status({ setupProgress: failure }); assert.equal(drawer.hidden, true);
  } finally { h.restore(); }
  assert.equal(intervals.size, 0);
});

test("inline import shares the drawer picker and ignores files selected after navigation", async () => {
  const h = mountHarness();
  try {
    const bubble = h.message("opening"); showStartup(h);
    h.ctx.uploads.pickFile = async () => [{ bytes: new TextEncoder().encode('{"saved":"setup"}') }];
    bubble.querySelector("button").click(); await Promise.resolve();
    const request = h.sent.find(payload => payload.type === "story_import_setup"); assert.equal(request.fileText, '{"saved":"setup"}');
    h.backend({ type: "story_setup_result", chatId: "chat", requestId: request.requestId, ok: false, message: "PRIVATE_BACKEND_DIAGNOSTIC" });
    showStartup(h);
    assert.ok(!bubble.textContent.includes("PRIVATE_BACKEND_DIAGNOSTIC")); assert.ok(!bubble.querySelector("button").disabled);
    let choose; h.ctx.uploads.pickFile = () => new Promise(resolve => { choose = resolve; });
    bubble.querySelector("button").click(); h.events.get("CHAT_SWITCHED")({ chatId: "other" });
    choose([{ bytes: new TextEncoder().encode("STALE FILE") }]); await Promise.resolve();
    assert.equal(h.sent.filter(payload => payload.type === "story_import_setup").length, 1);
    assert.equal(bubble.querySelectorAll("button").length, 0);
  } finally { h.restore(); }
});

test("startup choices attach when their virtualized message becomes visible", () => {
  const h = mountHarness();
  try {
    showStartup(h); assert.equal(h.injections.length, 0);
    const bubble = h.message("opening"); h.events.get("CHARACTER_MESSAGE_RENDERED")({ chatId: "chat", messageId: "opening" });
    assert.equal(bubble.querySelectorAll("button").length, 2);
    h.events.get("CHARACTER_MESSAGE_RENDERED")({ chatId: "chat", messageId: "opening" });
    assert.equal(h.injections.length, 1);
    h.events.get("CHAT_SWITCHED")({ chatId: null }); assert.equal(bubble.querySelectorAll("button").length, 0);
  } finally { h.restore(); }
});

test("enabled floating widget is visible before a snapshot and updates through setup, generation and readiness", () => {
  const h = mountHarness();
  try {
    showStartup(h, { config: { showStatusWidget: true } });
    assert.equal(h.widgets.length, 1);
    const icon = h.widgets[0].root.querySelector("button");
    assert.equal(icon.dataset.state, "setup"); assert.ok(icon.title.includes("Choose Import"));
    icon.click(); assert.equal(h.activated(), 1);
    showStartup(h, { config: { showStatusWidget: true }, code: "processing", processing: true, canImport: false, canCreate: false, text: "Generating initial state…" });
    assert.equal(h.widgets.length, 1); assert.equal(icon.dataset.state, "processing");
    h.status({ config: { showStatusWidget: true } }); assert.equal(icon.dataset.state, "active");
    const preference = document.querySelector('[aria-label="Show Widget"]'); preference.checked = false; preference.dispatchEvent(new window.Event("change"));
    assert.equal(h.widgets[0].root.isConnected, false);
    assert.deepEqual(h.sent.at(-1).config, { showStatusWidget: false });
  } finally { h.restore(); }
});

test("widget follows the active chat immediately and respects Home, disabled preference and specialized routing", () => {
  const h = mountHarness();
  try {
    showStartup(h, { config: { showStatusWidget: true } }); h.events.get("CHAT_SWITCHED")({ chatId: "other" });
    const widget = h.widgets.at(-1); assert.equal(widget.root.isConnected, true);
    assert.equal(widget.root.querySelector("button").title, "Loading chat continuity…");
    h.status({ text: "WRONG CHAT", config: { showStatusWidget: true } }); assert.ok(!widget.root.querySelector("button").title.includes("WRONG"));
    h.events.get("CHAT_SWITCHED")({ chatId: null }); assert.equal(widget.root.isConnected, false);
    h.events.get("CHAT_SWITCHED")({ chatId: "chat" }); h.status({ code: "specialized", snapshot: null, config: { showStatusWidget: true } });
    assert.equal(h.widgets.at(-1).root.isConnected, false);
    h.status({ code: "setup", snapshot: null, config: { showStatusWidget: false } });
    const count = h.widgets.length; h.events.get("CHAT_SWITCHED")({ chatId: "third" }); assert.equal(h.widgets.length, count);
  } finally { h.restore(); }
});

test('Cast Voices initializes existing and new message players once without Living Cast', async t => {
  const h = mountHarness(false, {
    connections: { list: async () => [] },
    messages: { getContent() {}, getRecent: () => [] }, tts: { stop() {} },
  });
  const getSettings = t.mock.method(globalThis, 'fetch', async url => {
    assert.equal(url, '/api/v1/settings/voiceSettings');
    return Response.json({ value: { ttsVolume: 0.35 } });
  });
  try {
    const bubble = h.message('story');
    bubble.dataset.messageId = 'story';
    function player(url, parent = bubble) {
      const audio = document.createElement('audio');
      audio.src = url;
      parent.append(audio);
      audio.dispatchEvent(new window.Event('loadstart'));
      return audio;
    }
    const old = player('/api/v1/audio/old');
    const adjusted = player('/api/v1/audio/adjusted');
    const untouched = [player('/api/v1/audio/preview', document.body), player('https://example.org/api/v1/audio/old'),
      player('/api/v1/images/old')];
    h.status({ canUseCastVoices: true, castVoices: { enabled: true } });
    adjusted.volume = .2; // User changed the slider while the setting was loading.
    await waitForCast(() => old.volume === .35);
    assert.equal(adjusted.volume, .2);
    assert(untouched.every(audio => audio.volume === 1));
    const saved = player('/api/v1/audio/new');
    assert.equal(saved.volume, .35);
    saved.volume = 1;
    saved.muted = true;
    saved.dispatchEvent(new window.Event('play'));
    saved.src = '/api/v1/audio/replaced';
    saved.dispatchEvent(new window.Event('loadstart'));
    assert.equal(saved.volume, 1);
    assert(saved.muted);
    assert.equal(getSettings.mock.callCount(), 1);
    h.status({ canUseCastVoices: true, castVoices: { enabled: false } });
    assert.equal(player('/api/v1/audio/disabled').volume, 1);
  } finally { h.restore(); }
});

test('Cast Voices drops pending volume initialization when switching chats', async t => {
  const h = mountHarness(false, {
    connections: { list: async () => [] },
    messages: { getContent() {}, getRecent: () => [] }, tts: { stop() {} },
  });
  let resolve, signal;
  t.mock.method(globalThis, 'fetch', (_, options) => {
    signal = options.signal;
    return new Promise(done => { resolve = done; });
  });
  try {
    h.status({ canUseCastVoices: true, castVoices: { enabled: true } });
    const bubble = h.message('story');
    bubble.dataset.messageId = 'story';
    const audio = document.createElement('audio');
    audio.src = '/api/v1/audio/old';
    bubble.append(audio);
    audio.dispatchEvent(new window.Event('play'));
    h.events.get('CHAT_SWITCHED')({ chatId: 'other' });
    assert(signal.aborted);
    resolve(Response.json({ value: { ttsVolume: 0 } }));
    await new Promise(done => setImmediate(done));
    assert.equal(audio.volume, 1);
  } finally { h.restore(); }
});

test('Living Cast snapshots the immediate parent once per branch and leaves replay history separate', () => {
  const key = id => 'sce:living:settings:' + id;
  const audioKey = id => 'sce:living:audio:' + JSON.stringify([id, 'clip']);
  const parent = {
    enabled: true, origin: 'http://192.168.1.20:8188', size: 288, fps: 15, mode: 'audio', preloadPassages: 6,
    names: false, optionsCollapsed: true, disabledSpeakers: ['@narrator'],
    portraits: [{ id: 'char:ada', image: 'a'.repeat(64) + '.png', emotion: 'happy' },
      { id: 'npc:lee', image: 'b'.repeat(64) + '.png', emotion: 'sad' }],
    otherPortraits: { 'http://127.0.0.1:8188': [{ id: 'char:ada', image: 'c'.repeat(64) + '.png', emotion: 'none' }] },
  };
  const h = mountHarness(false, {
    connections: { list: async () => [] }, messages: { getContent() {}, getRecent: () => [] }, tts: { stop() {} },
  }, () => window.localStorage.setItem(key('chat'), JSON.stringify(parent)));
  const storage = window.localStorage;
  const read = id => JSON.parse(storage.getItem(key(id)));
  const fork = (sourceChatId, forkedChatId) => h.events.get('CHAT_FORKED')({ sourceChatId, forkedChatId });
  const get = name => document.querySelector('main [aria-label="' + name + '"]');
  const open = chatId => {
    h.events.get('CHAT_SWITCHED')({ chatId });
    const snapshot = publicTrackerSnapshot(fixtureState());
    snapshot.characters.push({ ...snapshot.characters[0], id: 'npc:lee', name: 'Lee', role: 'npc' });
    h.status({ chatId, snapshot, canUseCastVoices: true, castVoices: { enabled: true } });
  };
  try {
    storage.setItem(audioKey('chat'), 'parent timeline');
    open('chat');
    fork('chat', 'branch');
    assert.deepEqual(read('branch'), parent);
    assert.equal(storage.getItem(audioKey('branch')), null);
    get('Manage Living Cast').click();
    get('Show portrait for Ada').click();
    open('branch');
    assert.equal(get('ComfyUI URL').value, parent.origin);
    get('Manage Living Cast').click();
    assert.equal(get('Frame rate').value, '15');
    assert.equal(get('Playback mode').value, 'audio');
    assert.equal(get('Preload queue size').value, '6');
    assert(get('Show portrait for Ada').checked);
    assert(!get('Show portrait for Narrator').checked);
    assert.equal(get('Animation emotion for Lee').value, 'sad');
    get('Show portrait for Lee').click();
    fork('chat', 'branch');
    assert.deepEqual(read('branch').disabledSpeakers, ['@narrator', 'npc:lee']);
    assert.deepEqual(read('chat').disabledSpeakers, ['@narrator', 'char:ada']);
    fork('branch', 'nested');
    assert.deepEqual(read('nested'), read('branch'));
    open('unrelated');
    assert.equal(read('unrelated'), null);
    assert(get('Manage Living Cast').disabled);
  } finally { h.restore(); }
});

test('Living Cast refreshes an already open branch and respects saved disabled settings', () => {
  const h = mountHarness(false, {
    connections: { list: async () => [] }, messages: { getContent() {}, getRecent: () => [] }, tts: { stop() {} },
  });
  try {
    const fork = h.events.get('CHAT_FORKED');
    const settings = JSON.stringify({ enabled: true, origin: 'http://127.0.0.1:8188' });
    window.localStorage.setItem('sce:living:settings:parent', settings);
    h.status({ canUseCastVoices: true, castVoices: { enabled: true } });
    const manage = document.querySelector('main [aria-label="Manage Living Cast"]');
    assert(manage.disabled);
    fork({ sourceChatId: 'parent', forkedChatId: 'chat' });
    assert(!manage.disabled);
    const disabled = JSON.stringify({ enabled: false, origin: 'http://localhost:8188' });
    window.localStorage.setItem('sce:living:settings:existing', disabled);
    fork({ sourceChatId: 'parent', forkedChatId: 'existing' });
    assert.equal(window.localStorage.getItem('sce:living:settings:existing'), disabled);
    fork({ sourceChatId: 'existing', forkedChatId: 'nested' });
    assert.equal(window.localStorage.getItem('sce:living:settings:nested'), disabled);
    fork({ sourceChatId: 'missing', forkedChatId: 'empty' });
    assert.equal(window.localStorage.getItem('sce:living:settings:empty'), null);
  } finally { h.restore(); }
});

test('Living Cast collapses both option groups and keeps disabled portraits editable across chat changes', async () => {
  const key = 'sce:living:settings:chat';
  const portraits = [{ id: 'char:ada', image: 'a'.repeat(64) + '.png', emotion: 'happy' },
    { id: '@narrator', image: 'b'.repeat(64) + '.png', emotion: 'none' }];
  const h = mountHarness(false, {
    connections: { list: async () => [] }, messages: { getContent() {}, getRecent: () => [] }, tts: { stop() {} },
  }, () => window.localStorage.setItem(key, JSON.stringify({ enabled: true, origin: 'http://127.0.0.1:8188', portraits })));
  const get = name => document.querySelector('[aria-label="' + name + '"]');
  const show = () => {
    h.status({ canUseCastVoices: true, castVoices: { enabled: true } });
    get('Manage Living Cast').click();
  };
  try {
    show();
    const options = get('Frame rate').closest('details');
    assert(options.open && options.contains(get('Portrait size')));
    assert(!options.contains(get('Upload portrait for Ada')));
    const toggled = new Promise(done => options.addEventListener('toggle', done, { once: true }));
    options.querySelector('summary').click();
    await toggled;
    assert(!options.open);
    const ada = get('Show portrait for Ada');
    assert(ada.checked);
    ada.click();
    assert(!ada.checked && ada.isConnected);
    assert.deepEqual(JSON.parse(window.localStorage.getItem(key)).portraits, portraits);
    assert.equal(document.querySelector('.sce-living-gallery img').alt, 'Narrator');
    assert.equal(document.querySelectorAll('.sce-living-gallery img').length, 1);
    assert(!get('Upload portrait for Ada').disabled && !get('Saved Portraits for Ada').disabled);
    const emotion = get('Animation emotion for Ada');
    emotion.value = 'sad';
    emotion.dispatchEvent(new window.Event('change'));
    assert(!get('Show portrait for Ada').checked);
    get('Show portrait for Narrator').click();
    assert(!document.querySelector('.sce-living-stage'));
    assert.equal(get('Manage Living Cast').textContent, 'Manage Living Cast · 2 portraits');
    h.events.get('CHAT_SWITCHED')({ chatId: 'other' });
    h.events.get('CHAT_SWITCHED')({ chatId: 'chat' });
    show();
    assert(!get('Frame rate').closest('details').open);
    assert(!get('Show portrait for Ada').checked);
    assert(!get('Show portrait for Narrator').checked);
    get('Show portrait for Ada').click();
    const card = document.querySelector('.sce-living-gallery figure');
    assert.equal(card.dataset.image, portraits[0].image);
    assert.equal(card.dataset.emotion, 'sad');
    assert.equal(document.querySelectorAll('.sce-living-gallery img').length, 1);
  } finally { h.restore(); }
});

test('From dialogue opts in per portrait and prepares only eligible picks without blocking audio or changing the default', async t => {
  mockCastAudio(t);
  const origin = 'http://127.0.0.1:8188', key = 'sce:living:settings:chat';
  const file = 'livingcast.json', image = 'a'.repeat(64) + '.png', folder = 'LivingCast/expressions/' + image.slice(0, -4);
  const still = { source: image, name: 'Happy', file, intensity: 1, path: folder + '/happy-100.jpg', version: 'b'.repeat(64) };
  const portraits = ['char:ada', 'npc:mara', '@narrator'].map(id => ({ id, image, emotion: 'none', portraitMode: 'expression', still }));
  const content = '“Hello.” “I remembered.” “Thank you.”';
  const message = { id: 'reply', content, swipe_id: 0, hasAudio: false, audioId: null };
  const pending = Promise.withResolvers(), requests = [], speech = [], decoded = [];
  const job_id = 'a24e71c8-904a-4354-94fd-000000000001';
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url.endsWith('/models')) return Response.json({ models: [{ id: 'voice' }] });
    if (url.endsWith('/voices')) return Response.json({ voices: [{ id: 'v', name: 'v' }] });
    if (url.endsWith('/voiceSettings')) return Response.json({ value: {} });
    if (url.endsWith('/synthesize')) {
      speech.push(JSON.parse(init.body));
      return new Response(new Blob(['test'], { type: 'audio/mpeg' }));
    }
    if (url.endsWith('/save-message-audio')) return Response.json({ swipe_id: 0, audio: { id: 'saved' } });
    if (url.endsWith('/livingcast/info')) return Response.json({ version: 1, render: true, expression: true });
    if (url.endsWith('/livingcast/expressions')) return Response.json({ default_preset_file: file, presets: { [file]: ['Neutral', 'Happy', 'Shy', 'Sad'] } });
    if (url.endsWith('/livingcast/expression')) { requests.push(JSON.parse(init.body)); return Response.json({ job_id }); }
    if (url.endsWith('/jobs/' + job_id)) return pending.promise;
    throw new Error('Unexpected ' + url);
  });
  const h = mountHarness(false, {
    connections: { list: async () => [{ id: 'local', model: 'voice', voice: 'v' }] },
    messages: { getContent: () => content, getRecent: () => [message] }, tts: { stop() {} },
  }, () => window.localStorage.setItem(key, JSON.stringify({ origin, enabled: true, portraits })));
  const get = name => document.querySelector('[aria-label="' + name + '"]');
  const settings = () => JSON.parse(window.localStorage.getItem(key));
  const change = (name, value) => { const input = get(name); input.value = value; input.dispatchEvent(new window.Event('change')); };
  try {
    window.HTMLImageElement.prototype.decode = async function () { decoded.push(this.src); };
    window.requestAnimationFrame = () => 1;
    window.cancelAnimationFrame = () => {};
    const snapshot = publicTrackerSnapshot(fixtureState());
    snapshot.characters.push({ ...snapshot.characters[0], id: 'npc:mara', name: 'Mara', role: 'npc' });
    const show = (speakerMode, available) => h.status({ canUseCastVoices: true, snapshot, retrievalInfo: { available },
      castVoices: { enabled: true, connectionId: 'local', speakerMode, profiles: [
        { connectionId: 'local', model: 'voice', enabled: ['v'], main: 'v', narrator: 'v', npc: 'v' },
      ] } });
    show('local', true);
    await waitForCast(() => !get('Voice library').disabled);
    get('Manage Living Cast').click();
    assert.equal(get('Expression source for Ada').value, 'fixed');
    assert.equal(get('Expression source for Mara').value, 'fixed');
    assert.equal(get('Expression source for Narrator'), null);
    change('Expression source for Ada', 'dialogue');
    assert.equal(settings().portraits[0].expressionSource, 'dialogue');
    assert.equal(get('Speaker detection').value, 'local');
    assert.match(document.querySelector('.sce-dialogue-hint').textContent, /Local \+ Decision/);
    assert(!h.sent.some(item => item.type === 'story_save_cast_voices'));
    show('decision', false);
    assert.match(document.querySelector('.sce-dialogue-hint').textContent, /Decisions permission/);
    show('decision', true);
    await waitForCast(() => get('Default expression for Ada')?.value === 'Happy');
    h.button('Done').click();
    const button = castSpeaker(h, 'reply');
    button.click();
    const decision = () => h.sent.find(item => item.type === 'story_cast_voice_decide');
    await waitForCast(decision);
    assert.equal(decision().includeExpressions, true);
    assert.doesNotMatch(JSON.stringify(decision()), /LivingCast|Happy|\.png/);
    const offsets = [...content.matchAll(/“/g)].map(match => match.index);
    h.backend({ type: 'story_cast_voice_decision_result', outcome: 'evaluated', chatId: 'chat', requestId: decision().requestId,
      attributions: { [offsets[0]]: 'char:ada', [offsets[1]]: 'char:ada', [offsets[2]]: 'npc:mara' },
      expressions: { [offsets[0]]: 'Shy', [offsets[1]]: 'Hold', [offsets[2]]: 'Sad' } });
    const read = () => h.sent.find(item => item.type === 'story_cast_voice_message');
    await waitForCast(() => read() && requests.length);
    assert.deepEqual(requests, [{ portrait: 'LivingCast/portraits/' + image, expression: 'Shy', preset_file: file, intensity: 1, overwrite: false }]);
    assert.deepEqual(speech.map(item => item.text), ['Hello. I remembered.', 'Thank you.']);
    assert.doesNotMatch(JSON.stringify(speech), /Shy|Sad|expression/);
    const summary = button.parentElement.querySelector('[data-sce-decision-summary]').textContent;
    assert.match(summary, /Ada → Shy/);
    assert.doesNotMatch(summary, /Mara|Sad/);
    h.backend({ type: 'story_cast_voice_message_result', chatId: 'chat', requestId: read().requestId, message });
    await waitForCast(() => button.getAttribute('aria-label') === 'Play with TTS');
    assert.equal(decoded.length, 0);
    pending.resolve(Response.json({ status: 'completed', expression: 'Shy', preset_file: file, intensity: 1,
      output_png: false, image_path: folder + '/shy-100.jpg', image_url: '/api/view?' + new URLSearchParams({
        type: 'output', subfolder: folder, filename: 'shy-100.jpg', v: 'e'.repeat(64) }) }));
    await waitForCast(() => decoded.length === 1);
    assert.equal(settings().portraits[0].still.name, 'Happy');
    assert.match(document.querySelector('.sce-living-gallery img').src, /happy-100.jpg/);
    get('Manage Living Cast').click();
    change('Portrait mode for Ada', 'animation');
    assert(get('Expression source for Ada').parentElement.hidden);
    change('Portrait mode for Ada', 'combined');
    assert.equal(get('Expression source for Ada').value, 'dialogue');
    change('Expression source for Ada', 'fixed');
    assert.equal(settings().portraits[0].expressionSource, 'fixed');
    assert(get('Idle expression for Ada'));
  } finally { h.restore(); }
});

test('Living Cast applies a decoded expression in place, shares presets and restores the original safely', async t => {
  const key = 'sce:living:settings:chat', origin = 'http://127.0.0.1:8188';
  const original = { id: 'char:ada', image: 'a'.repeat(64) + '.png', emotion: 'happy' };
  const narrator = { id: '@narrator', image: 'b'.repeat(64) + '.png', emotion: 'none' };
  const file = 'livingcast.json', job_id = 'a24e71c8-904a-4354-94fd-000000000001';
  const folder = 'LivingCast/expressions/' + original.image.slice(0, -4);
  const version = 'c'.repeat(64);
  let catalogs = 0, expression, fail = false, queued = false, cancelled = 0;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url === origin + '/api/livingcast/info') return Response.json({ render: true, version: 1, expression: true });
    if (url === origin + '/api/livingcast/expressions') {
      catalogs++;
      return Response.json({ default_preset_file: file, presets: { [file]: ['Neutral', 'Shy', 'Sad'] } });
    }
    if (url === origin + '/api/livingcast/expression') {
      expression = JSON.parse(init.body).expression;
      return Response.json({ job_id }, { status: 202 });
    }
    assert.equal(url, origin + '/api/livingcast/jobs/' + job_id);
    if (init.method === 'DELETE') { cancelled++; return Response.json({}); }
    if (queued) return Response.json({ status: 'queued' });
    if (fail) return Response.json({ status: 'failed', error: 'Face unavailable' });
    const filename = expression.toLowerCase() + '-100.jpg';
    return Response.json({ status: 'completed', expression, intensity: 1, preset_file: file, output_png: false,
      image_path: folder + '/' + filename, image_url: '/api/view?' + new URLSearchParams({
        filename, subfolder: folder, type: 'output', v: version }) });
  });
  const h = mountHarness(false, {
    connections: { list: async () => [] }, messages: { getContent() {}, getRecent: () => [] }, tts: { stop() {} },
  }, () => window.localStorage.setItem(key, JSON.stringify({ origin, enabled: true, portraits: [original, narrator] })));
  const get = name => document.querySelector('[aria-label="' + name + '"]');
  const change = (name, value) => {
    const input = get(name + ' for Ada');
    input.value = value;
    input.dispatchEvent(new window.Event('change'));
  };
  const saved = () => JSON.parse(window.localStorage.getItem(key)).portraits[0];
  try {
    let decode;
    window.HTMLImageElement.prototype.decode = () => new Promise(resolve => { decode = resolve; });
    h.status({ canUseCastVoices: true, castVoices: { enabled: true } });
    const gallery = document.querySelector('.sce-living-gallery img');
    const originalUrl = gallery.src;
    get('Manage Living Cast').click();
    assert.equal(get('Portrait mode for Ada').value, 'animation');
    assert.equal(catalogs, 0);
    change('Portrait mode', 'combined');
    const narratorMode = get('Portrait mode for Narrator');
    narratorMode.value = 'expression';
    narratorMode.dispatchEvent(new window.Event('change'));
    const apply = get('Apply expression for Ada');
    await waitForCast(() => !apply.disabled);
    assert.equal(get('Expression for Narrator').options.length, 3);
    get('Cancel expression for Narrator').click();
    assert.equal(narratorMode.value, 'animation');
    change('Idle expression', 'Shy');
    apply.click();
    await waitForCast(() => decode);
    assert.deepEqual(saved(), original);
    assert.equal(gallery.src, originalUrl);
    decode();
    await waitForCast(() => saved().portraitMode === 'combined');
    assert.equal(saved().image, original.image);
    assert.equal(saved().still.name, 'Shy');
    assert.equal(gallery.closest('figure').dataset.image, original.image);
    assert.equal(new URL(gallery.src).searchParams.get('filename'), 'shy-100.jpg');
    assert.equal(document.querySelector('.sce-living-thumb img').src, gallery.src);
    change('Animation emotion', 'sad');
    change('Portrait mode', 'expression');
    assert(get('Animation emotion for Ada').parentElement.hidden);
    assert.equal(saved().emotion, 'sad');
    assert.equal(saved().portraitMode, 'expression');
    change('Expression', 'Sad');
    fail = true;
    apply.click();
    await waitForCast(() => apply.textContent === 'Retry');
    assert.equal(saved().still.name, 'Shy');
    assert.match(document.body.textContent, /Face unavailable/);
    fail = false;
    queued = true;
    apply.click();
    await waitForCast(() => document.body.textContent.includes('Expression queued'));
    get('Cancel expression for Ada').click();
    await waitForCast(() => cancelled === 1);
    assert.equal(get('Expression for Ada').value, 'Shy');
    assert(!get('Portrait mode for Ada').disabled);
    change('Portrait mode', 'animation');
    assert.equal(gallery.src, originalUrl);
    change('Portrait mode', 'combined');
    assert.equal(get('Idle expression for Ada').value, 'Shy');
    assert.equal(catalogs, 1);
    assert(gallery.isConnected);
    gallery.dispatchEvent(new window.Event('error'));
    assert.equal(gallery.src, originalUrl);
    assert.equal(saved().still.name, 'Shy');
    h.button('Done').click();
    h.events.get('CHAT_SWITCHED')({ chatId: 'other' });
    h.events.get('CHAT_SWITCHED')({ chatId: 'chat' });
    h.status({ canUseCastVoices: true, castVoices: { enabled: true } });
    assert.match(document.querySelector('.sce-living-gallery img').src, /shy-100.jpg/);
    get('Manage Living Cast').click();
    await waitForCast(() => get('Idle expression for Ada').value === 'Shy');
    change('Idle expression', 'Sad');
    get('Apply expression for Ada').click();
    await waitForCast(() => document.body.textContent.includes('Expression queued'));
    h.button('Done').click();
    await waitForCast(() => cancelled === 2);
    assert.equal(saved().still.name, 'Shy');
  } finally { h.restore(); }
});

test('replacing an expression portrait drops its old still without enabling speech uploads', async t => {
  const origin = 'http://127.0.0.1:8188', key = 'sce:living:settings:chat';
  const source = 'a'.repeat(64) + '.png', replacement = 'b'.repeat(64) + '.png';
  const still = { name: 'Shy', source, file: 'livingcast.json', version: 'd'.repeat(64),
    path: 'LivingCast/expressions/' + source.slice(0, -4) + '/shy-100.jpg' };
  const portrait = { id: 'char:ada', image: source, emotion: 'none', portraitMode: 'expression', still };
  t.mock.method(globalThis, 'fetch', async url => {
    if (url === origin + '/api/livingcast/portraits') return Response.json({ portraits: [replacement] });
    assert.equal(url, origin + '/api/livingcast/info');
    return Response.json({ version: 1, render: true, expression: false });
  });
  const h = mountHarness(false, {
    connections: { list: async () => [] }, messages: { getContent() {}, getRecent: () => [] }, tts: { stop() {} },
  }, () => window.localStorage.setItem(key, JSON.stringify({ origin, enabled: true, portraits: [portrait] })));
  try {
    h.status({ canUseCastVoices: true, castVoices: { enabled: true } });
    document.querySelector('[aria-label="Manage Living Cast"]').click();
    await waitForCast(() => document.body.textContent.includes('restart ComfyUI to use expressions'));
    document.querySelector('[aria-label="Saved Portraits for Ada"]').click();
    await waitForCast(() => document.querySelector('.sce-saved-grid img'));
    const img = document.querySelector('.sce-saved-grid img');
    img.dispatchEvent(new window.Event('load'));
    img.click();
    h.button('Use portrait').click();
    const [saved] = JSON.parse(window.localStorage.getItem(key)).portraits;
    assert.equal(saved.image, replacement);
    assert.equal(saved.portraitMode, 'expression');
    assert.equal(saved.still, undefined);
    const card = document.querySelector('.sce-living-gallery figure');
    assert.equal(card.dataset.portraitMode, 'expression');
    assert.equal(new URL(card.querySelector('img').src).searchParams.get('filename'), replacement);
  } finally { h.restore(); }
});

test('Living Cast switch reveals connection controls after Lumiverse releases detached components', async t => {
  mockCastAudio(t);
  const h = mountHarness(true, {
    connections: { list: async () => [] },
    messages: { getContent() {}, getRecent: () => [] }, tts: { stop() {} },
  });
  const get = name => document.querySelector('[aria-label="' + name + '"]');
  const failures = [];
  window.addEventListener('error', event => { failures.push(event.message); event.preventDefault(); });
  let modal;
  h.ctx.ui.showModal = () => {
    const root = document.createElement('div');
    document.body.append(root);
    let close;
    modal = { root, onDismiss(fn) { close = fn; }, dismiss() { root.remove(); close(); } };
    return modal;
  };
  try {
    h.status({ canUseCastVoices: true, castVoices: { enabled: true } });
    await Promise.resolve();
    const switcher = get('Enable Living Cast on this device');
    const living = switcher.closest('details');
    const manage = get('Manage Living Cast');
    assert.equal(living.nextElementSibling, manage);
    assert.equal(manage.nextElementSibling.querySelector('summary').textContent, 'TTS settings');
    assert.equal(manage.nextElementSibling.nextElementSibling, get('Voice library'));
    assert(manage.disabled);
    assert(!manage.closest('[hidden]'));
    living.open = true;
    const url = get('ComfyUI URL');
    assert.match(url.parentElement.textContent, /Supports localhost and private LAN IP addresses/);
    assert(url.closest('[hidden]'));
    switcher.click();
    assert(switcher.checked);
    assert.deepEqual(failures, []);
    for (const field of [url, h.button('Check connection'), get('Manage Living Cast')]) {
      assert(field && !field.closest('[hidden]'));
    }
    assert.equal(url.value, 'http://127.0.0.1:8188');
    living.open = false;
    assert(!manage.disabled);
    manage.click();
    assert(!living.open);
    const fps = get('Frame rate');
    fps.value = '15';
    fps.dispatchEvent(new window.Event('change'));
    modal.dismiss();
    await Promise.resolve();
    living.open = true;
    switcher.click();
    assert(url.closest('[hidden]'));
    assert(manage.disabled);
    switcher.click();
    get('Manage Living Cast').click();
    assert.equal(get('Frame rate').value, '15');
    assert.equal(get('Portrait size').value, '208');
    assert.equal(get('Playback mode').value, 'sync');
    assert.deepEqual(failures, []);
    h.status({ canUseCastVoices: true, castVoices: { enabled: false } });
    assert(manage.disabled);
    assert(!modal.root.isConnected);
  } finally { h.restore(); }
});

test('Living Cast restores separate local and LAN assignments across restarts and rejects invalid changes', async t => {
  const key = 'sce:living:settings:chat';
  const local = 'http://127.0.0.1:8188', lan = 'https://172.25.1.10:8188';
  const original = { id: 'char:ada', image: 'a'.repeat(64) + '.png', emotion: 'happy' };
  const remote = { ...original, image: 'b'.repeat(64) + '.jpg', emotion: 'none' };
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    requests.push(url);
    assert.equal(options.credentials, 'omit');
    assert.equal(options.redirect, 'error');
    if (url === lan + '/api/livingcast/info') return Response.json({ version: 1, render: true, video_path: true });
    if (url === lan + '/api/livingcast/portraits') return Response.json({ portraits: [remote.image] });
    assert.fail(url);
  });
  const get = name => document.querySelector('[aria-label="' + name + '"]');
  const start = saved => {
    const h = mountHarness(false, {
      connections: { list: async () => [] }, messages: { getContent() {}, getRecent: () => [] }, tts: { stop() {} },
    }, () => window.localStorage.setItem(key, JSON.stringify(saved)));
    h.status({ canUseCastVoices: true, castVoices: { enabled: true } });
    return h;
  };
  const prefs = () => JSON.parse(window.localStorage.getItem(key));
  const setServer = value => {
    const input = get('ComfyUI URL');
    input.value = value;
    input.dispatchEvent(new window.Event('change'));
  };
  const verify = (origin, portrait) => {
    assert.equal(prefs().origin, origin);
    assert.deepEqual(prefs().portraits, [portrait]);
    assert.equal(new URL(document.querySelector('.sce-living-gallery img').src).origin, origin);
  };
  let h = start({ origin: local, enabled: true, portraits: [original] });
  try {
    setServer('https://8.8.8.8:8188');
    h.button('Check connection').click();
    assert.match(document.querySelector('main').textContent, /Enter an HTTP or HTTPS URL/);
    assert.equal(get('ComfyUI URL').getAttribute('aria-invalid'), 'true');
    assert.deepEqual(requests, []);
    verify(local, original);
    setServer(lan + '/');
    assert(!get('ComfyUI URL').hasAttribute('aria-invalid'));
    assert.equal(get('ComfyUI URL').value, lan);
    assert(!document.querySelector('.sce-living-gallery'));
    h.button('Check connection').click();
    await waitForCast(() => document.body.textContent.includes('Living Cast is ready for saved replay.'));
    get('Manage Living Cast').click();
    get('Saved Portraits for Ada').click();
    await waitForCast(() => document.querySelector('.sce-saved-grid img'));
    const thumbnail = document.querySelector('.sce-saved-grid img');
    assert.equal(new URL(thumbnail.src).origin, lan);
    thumbnail.dispatchEvent(new window.Event('load'));
    thumbnail.click();
    h.button('Use portrait').click();
    h.button('Done').click();
    verify(lan, remote);
    const saved = prefs();
    h.restore();
    h = start(saved);
    verify(lan, remote);
    setServer(local);
    verify(local, original);
    setServer(lan);
    verify(lan, remote);
    get('Manage Living Cast').click();
    get('Remove portrait for Ada').click();
    h.button('Done').click();
    setServer(local);
    verify(local, original);
    setServer(lan);
    assert.deepEqual(prefs().portraits, []);
    assert.deepEqual(requests, [lan + '/api/livingcast/info', lan + '/api/livingcast/portraits']);
  } finally { h.restore(); }
});

test('Living Cast follows the chat in this window even when server switch events are late or missing', () => {
  let onChat;
  const h = mountHarness(false, {
    getActiveChat: () => ({ chatId: null }),
    state: {
      get(id) { assert.equal(id, 'chat.active'); return { chatId: 'chat' }; },
      subscribe(id, listener) {
        assert.equal(id, 'chat.active');
        onChat = listener;
        return () => { onChat = undefined; };
      },
    },
    connections: { list: async () => [] },
    messages: { getContent() {}, getRecent: () => [] }, tts: { stop() {} },
  }, () => window.localStorage.setItem('sce:living:settings:chat', JSON.stringify({
    enabled: true, origin: 'http://127.0.0.1:8188', portraits: [{ id: 'char:ada', image: 'a'.repeat(64) + '.png', emotion: 'none' }],
  })));
  const stage = () => document.querySelector('.sce-living-stage');
  const status = () => h.status({ canUseCastVoices: true, castVoices: { enabled: true } });
  const switchEvent = chatId => h.events.get('CHAT_SWITCHED')({ chatId });
  const statusRequests = () => h.sent.filter(payload => payload.type === 'story_get_status');
  try {
    assert.equal(statusRequests().at(-1)?.chatId, 'chat');
    status();
    const original = stage();
    assert(original);
    switchEvent(null);
    switchEvent('other');
    h.status({ chatId: null, code: 'idle', snapshot: null });
    assert.equal(stage(), original, 'another window cannot close the current chat widget');

    onChat({ chatId: null });
    assert(!original.isConnected, 'leaving the chat closes the widget immediately');
    switchEvent('chat');
    status();
    assert.equal(stage(), null, 'a server switch and status cannot restore the widget on Home');
    const onHome = statusRequests().length;
    h.events.get('CONNECTED')({});
    assert.equal(statusRequests().length, onHome);

    onChat({ chatId: 'chat' });
    assert.equal(statusRequests().at(-1)?.chatId, 'chat');
    assert.equal(statusRequests().length, onHome + 1);
    assert.equal(stage(), null, 'wait for the reopened chat’s status');
    h.events.get('CONNECTED')({});
    assert.equal(statusRequests().length, onHome + 2, 'reconnect retries the pending status request');
    switchEvent('chat');
    assert.equal(statusRequests().length, onHome + 3, 'a matching server switch can retry the pending status request');
    status();
    const restored = stage();
    assert(restored);
    assert.notEqual(restored, original);
    const count = statusRequests().length;
    onChat({ chatId: 'chat', avatarImageId: 'new-avatar' });
    switchEvent('chat');
    assert.equal(stage(), restored);
    assert.equal(statusRequests().length, count);
  } finally { h.restore(); }
  assert.equal(onChat, undefined);
});

test('Living Cast gear opens the same settings as the drawer and restores focus after a widget rebuild', async t => {
  mockCastAudio(t);
  const h = mountHarness(false, {
    connections: { list: async () => [] },
    messages: { getContent() {}, getRecent: () => [] }, tts: { stop() {} },
  }, () => window.localStorage.setItem('sce:living:settings:chat', JSON.stringify({
    enabled: true, origin: 'http://127.0.0.1:8188', size: 144, portraits: [{ id: 'char:ada', image: 'a'.repeat(64) + '.png', emotion: 'none' }],
  })));
  const gear = () => document.querySelector('.sce-living-stage header button[aria-label="Manage Living Cast"]');
  let modal, opened = 0;
  h.ctx.ui.showModal = ({ title }) => {
    assert.equal(title, 'Manage Living Cast');
    opened++;
    const root = document.createElement('div');
    document.body.append(root);
    let close;
    modal = { root, onDismiss(fn) { close = fn; }, dismiss() { root.remove(); close(); } };
    return modal;
  };
  try {
    h.status({ canUseCastVoices: true, castVoices: { enabled: true } });
    const drawer = document.querySelector('main [aria-label="Manage Living Cast"]');
    const original = gear();
    assert.equal(original.previousElementSibling.textContent, 'Living Cast');
    assert.equal(original.title, 'Manage Living Cast');
    assert.equal(original.getAttribute('aria-haspopup'), 'dialog');
    assert(original.querySelector('svg[aria-hidden=true]'));
    assert(document.querySelector('.sce-living-stage header .sce-button').hidden);
    original.click();
    assert.equal(h.activated(), 0);
    const settings = modal.root.querySelector('.sce-living-settings');
    assert(settings.contains(document.activeElement));
    drawer.click();
    assert.equal(opened, 1);
    const emotion = settings.querySelector('[aria-label="Animation emotion for Ada"]');
    emotion.value = 'happy';
    emotion.dispatchEvent(new window.Event('change'));
    assert.equal(gear(), original);
    settings.querySelector('[aria-label="Show portrait for Ada"]').click();
    settings.querySelector('[aria-label="Show portrait for Ada"]').click();
    assert(!original.isConnected);
    h.button('Done').click();
    assert.equal(document.activeElement, gear());
    drawer.click();
    assert(modal.root.contains(settings));
    modal.dismiss();
    assert.equal(document.activeElement, drawer);
  } finally { h.restore(); }
});

test('Living Cast connection checks leave the gallery and playback status alone', async t => {
  mockCastAudio(t);
  const h = mountHarness(false, {
    connections: { list: async () => [] },
    messages: { getContent() {}, getRecent: () => [] }, tts: { stop() {} },
  }, () => {
    window.localStorage.setItem('sce:living:settings:chat', JSON.stringify({
      enabled: true, origin: 'http://127.0.0.1:8188',
      portraits: [{ id: 'char:ada', image: 'a'.repeat(64) + '.png', emotion: 'none' }],
    }));
  });
  try {
    let reply;
    t.mock.method(globalThis, 'fetch', async url => {
      if (url.endsWith('/api/livingcast/info')) return reply;
      return Response.json({});
    });
    h.status({ canUseCastVoices: true, castVoices: { enabled: true } });
    const stage = document.querySelector('.sce-living-stage');
    stage.querySelector('img').dispatchEvent(new window.Event('error'));
    const original = stage.textContent;
    assert.match(original, /Portrait unavailable/);
    const check = h.button('Check connection');
    for (const [response, expected] of [
      [Response.json({ version: 1, render: true }), /after job links expire/],
      [Response.json({ version: 1, render: true, video_path: true }), /ready for saved replay/],
      [Response.json({}, { status: 503 }), /HTTP 503/],
    ]) {
      reply = response;
      check.click();
      assert.match(document.querySelector('main').textContent, /Checking Living Cast/);
      assert.equal(stage.textContent, original);
      await waitForCast(() => !check.disabled);
      assert.match(document.querySelector('main').textContent, expected);
      assert.equal(stage.textContent, original);
    }
  } finally { h.restore(); }
});

test('Living Cast protects the animation switch during saved replay and releases it on pause or end', async t => {
  mockCastAudio(t);
  t.mock.method(globalThis, 'fetch', async () => Response.json({ value: { ttsVolume: 0 } }));
  const h = mountHarness(false, {
    connections: { list: async () => [] },
    messages: { getContent() {}, getRecent: () => [{ id: 'story', swipe_id: 0 }] }, tts: { stop() {} },
  }, () => {
    window.localStorage.setItem('sce:living:settings:chat', JSON.stringify({
      enabled: true, origin: 'http://127.0.0.1:8188', hideIdle: true,
      portraits: [{ id: 'char:ada', image: 'a'.repeat(64) + '.png', emotion: 'none' }],
    }));
    window.localStorage.setItem('sce:living:audio:["chat","saved"]', JSON.stringify({
      messageId: 'story', swipeId: 0, turns: [{ speakerId: 'char:ada', start: 0, duration: 5 }],
    }));
  });
  try {
    let tick;
    window.requestAnimationFrame = callback => { tick = callback; return 1; };
    window.cancelAnimationFrame = () => { tick = null; };
    h.status({ canUseCastVoices: true, castVoices: { enabled: true } });
    const toggle = document.querySelector('[aria-label="Enable Living Cast on this device"]');
    const gallery = document.querySelector('.sce-living-stage').parentElement;
    document.querySelector('[aria-label="Manage Living Cast"]').click();
    const speakerToggle = document.querySelector('[aria-label="Show portrait for Ada"]');
    const audio = document.createElement('audio');
    const bubble = h.message('story');
    bubble.dataset.messageId = 'story';
    bubble.append(audio);
    Object.defineProperty(audio, 'paused', { value: false, writable: true });
    audio.src = '/api/v1/audio/other';
    audio.dispatchEvent(new window.Event('play'));
    assert(!toggle.disabled);
    audio.src = '/api/v1/audio/saved';
    audio.dispatchEvent(new window.Event('play'));
    await waitForCast(() => audio.volume === 0);
    assert(speakerToggle.disabled);
    assert(toggle.disabled);
    toggle.click();
    assert(toggle.checked);
    audio.paused = true;
    tick();
    assert(!speakerToggle.disabled);
    assert(!toggle.disabled);
    assert(!gallery.hidden, 'pausing keeps the current portrait visible');
    audio.paused = false;
    audio.volume = .45;
    audio.dispatchEvent(new window.Event('play'));
    assert.equal(audio.volume, .45);
    assert(toggle.disabled);
    Object.defineProperty(audio, 'ended', { value: true });
    tick();
    assert(!toggle.disabled);
    assert(gallery.hidden);
  } finally { h.restore(); }
});

function mockPortraitCanvas() {
  const images = { draws: [], closed: 0 };
  window.createImageBitmap = async () => ({ width: 1024, height: 1536, close() { images.closed++; } });
  window.HTMLCanvasElement.prototype.getContext = () => ({
    drawImage(_source, ...params) { images.draws.push(params); }, fillRect() {},
  });
  window.HTMLCanvasElement.prototype.toBlob = function (done, type) {
    assert.deepEqual([this.width, this.height, type], [512, 512, 'image/png']);
    done(new Blob(['cropped'], { type }));
  };
  return images;
}

test('Living Cast tracks Image Browser availability, cancels safely and replaces only the confirmed portrait', async t => {
  mockCastAudio(t);
  let uploads = 0, reads = 0;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url === '/api/v1/images/photo') {
      reads++;
      assert.equal(options.mode, 'same-origin');
      return new Response(new Blob(['original'], { type: 'image/webp' }));
    }
    if (url.endsWith('/api/upload/image')) {
      uploads++;
      const file = options.body.get('image');
      assert.equal(await file.text(), 'cropped');
      if (uploads === 1) return Response.json({}, { status: 503 });
      return Response.json({ name: file.name, type: 'input', subfolder: 'LivingCast/portraits' });
    }
    throw new Error('Unexpected request ' + url);
  });
  const original = { id: 'char:ada', image: 'a'.repeat(64) + '.png', emotion: 'happy' };
  const key = 'sce:living:settings:chat';
  const h = mountHarness(false, {
    connections: { list: async () => [] }, messages: { getContent() {}, getRecent: () => [] }, tts: { stop() {} },
  }, () => window.localStorage.setItem(key, JSON.stringify({ enabled: true, origin: 'http://127.0.0.1:8188', portraits: [original] })));
  const assignment = () => JSON.parse(window.localStorage.getItem(key)).portraits[0];
  const images = mockPortraitCanvas();
  h.ctx.ui.showModal = ({ title, persistent }) => {
    const root = document.createElement('aside');
    root.dataset.livingDialog = title;
    document.body.append(root);
    let onDismiss;
    const dismiss = () => { root.remove(); onDismiss(); };
    root.onclick = event => { if (!persistent && event.target === root) dismiss(); };
    return { root, dismiss, onDismiss(callback) { onDismiss = callback; } };
  };
  const visibleDialogs = () => [...document.querySelectorAll('[data-living-dialog]')].map(root => root.dataset.livingDialog);
  const requests = [];
  h.ctx.events.emit = (name, data) => requests.push({ name, data });
  const base = { provider: 'image_browser', version: 1, available: true };
  const ready = { ...base, requesters: ['story_continuity_engine'] };
  const browse = () => document.querySelector('[aria-label="Image Browser for Ada"]');
  const choose = async () => {
    browse().click();
    const { name, data } = requests.at(-1);
    assert.equal(name, 'image_browser:picker:request');
    const result = h.events.get('image_browser:picker:result');
    result({ ...base, ...data, status: 'opened' });
    result({ ...base, ...data, status: 'selected', imageId: 'photo', url: '/api/v1/images/photo' });
    await waitForCast(() => h.button('Use portrait'));
  };
  try {
    h.status({ canUseCastVoices: true, castVoices: { enabled: true } });
    await Promise.resolve();
    document.querySelector('[aria-label="Manage Living Cast"]').click();
    assert.equal(requests.at(-1).name, 'image_browser:picker:probe');
    assert.equal(browse().disabled, true);
    assert.match(browse().title, /Install or enable/);
    assert.equal(h.button('Upload').disabled, false);
    const announce = h.events.get('image_browser:picker:availability');
    announce(base);
    assert.match(browse().title, /Update/);
    announce({ ...ready, available: false, reason: 'permission' });
    assert.match(browse().title, /Images permission/);
    announce(ready);
    assert.equal(browse().disabled, false);
    await choose();
    assert.deepEqual(visibleDialogs(), ['Crop portrait — Ada']);
    const backdrop = document.querySelector('[data-living-dialog]');
    const slider = backdrop.querySelector('.sce-crop input');
    slider.value = '400';
    slider.dispatchEvent(new window.Event('input'));
    backdrop.click();
    const box = backdrop.querySelector('.sce-crop-box');
    box.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    assert.equal(slider.isConnected, true);
    assert.equal(slider.value, '400');
    assert.equal(images.closed, 0);
    h.button('Cancel').click();
    assert.deepEqual(visibleDialogs(), ['Manage Living Cast']);
    assert.equal(uploads, 0);
    assert.deepEqual(assignment(), original);
    assert.equal(images.closed, 1);
    await choose();
    document.querySelector('[aria-label="Close crop editor"]').click();
    assert.deepEqual(visibleDialogs(), ['Manage Living Cast']);
    assert.equal(images.closed, 2);
    assert.deepEqual(assignment(), original);
    await choose();
    h.button('Use portrait').click();
    await waitForCast(() => document.querySelector('.sce-crop')?.textContent.includes('503'));
    assert.deepEqual(assignment(), original);
    h.button('Use portrait').click();
    await waitForCast(() => browse());
    assert.equal(reads, 3);
    assert.equal(uploads, 2);
    assert.notEqual(assignment().image, original.image);
    assert.equal(assignment().emotion, 'happy');
    h.events.get('SPINDLE_EXTENSION_UNLOADED')({ identifier: 'image_browser' });
    assert.equal(browse().disabled, true);
    announce(ready);
    await choose();
    h.events.get('CHAT_SWITCHED')({ chatId: 'other' });
    assert.equal(images.closed, 4);
    assert.deepEqual(visibleDialogs(), []);
    assert.equal(document.querySelector('.sce-crop'), null);
    assert.equal(uploads, 2);
  } finally { h.restore(); }
});

test('Saved Portraits reuses the original file after removal without a crop, upload or Image Browser', async t => {
  mockCastAudio(t);
  const origin = 'http://127.0.0.1:8188';
  const original = { id: 'char:ada', image: 'a'.repeat(64) + '.png', emotion: 'happy' };
  const saved = 'b'.repeat(64) + ' (1).jpg';
  const key = 'sce:living:settings:chat';
  const requests = [];
  let reply = () => Response.json({ portraits: [saved, original.image] });
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    requests.push({ url, options });
    return reply();
  });
  const h = mountHarness(false, {
    connections: { list: async () => [] }, messages: { getContent() {}, getRecent: () => [] }, tts: { stop() {} },
  }, () => window.localStorage.setItem(key, JSON.stringify({ enabled: true, origin, portraits: [original] })));
  const assignments = () => JSON.parse(window.localStorage.getItem(key)).portraits;
  const get = label => document.querySelector('[aria-label="' + label + '"]');
  const open = () => get('Saved Portraits for Ada').click();
  const select = async () => {
    open();
    await waitForCast(() => document.querySelector('.sce-saved-grid img'));
    assert.equal(document.querySelector('.sce-crop'), null);
    const images = document.querySelectorAll('.sce-saved-grid img');
    assert.equal(images.length, 2);
    const url = new URL(images[0].src);
    assert.equal(url.origin + url.pathname, origin + '/api/view');
    assert.deepEqual(Object.fromEntries(url.searchParams), { filename: saved, subfolder: 'LivingCast/portraits', type: 'input' });
    assert(h.button('Use portrait').disabled);
    images[1].dispatchEvent(new window.Event('error'));
    images[0].dispatchEvent(new window.Event('load'));
    images[0].click();
    assert(!h.button('Use portrait').disabled);
  };
  try {
    h.status({ canUseCastVoices: true, castVoices: { enabled: true } });
    await Promise.resolve();
    get('Manage Living Cast').click();
    assert(get('Image Browser for Ada').disabled);
    await select();
    h.button('Cancel').click();
    assert.deepEqual(assignments(), [original]);
    await select();
    h.button('Use portrait').click();
    assert.deepEqual(assignments(), [{ ...original, image: saved }]);
    get('Remove portrait for Ada').click();
    assert.deepEqual(assignments(), []);
    await select();
    h.button('Use portrait').click();
    assert.deepEqual(assignments(), [{ ...original, image: saved, emotion: 'none' }]);
    assert.equal(requests.length, 3);
    for (const { url, options } of requests) {
      assert.equal(url, origin + '/api/livingcast/portraits');
      assert.equal(options.method ?? 'GET', 'GET');
      assert.equal(options.cache, 'no-store');
      assert.equal(options.credentials, 'omit');
    }
    reply = () => Response.json({ portraits: [] });
    open();
    await waitForCast(() => document.querySelector('.sce-saved-portraits').textContent.includes('No saved portraits'));
    assert(h.button('Use portrait').disabled);
    h.button('Cancel').click();
    reply = () => Response.json({ portraits: ['../' + saved] });
    open();
    await waitForCast(() => document.querySelector('.sce-saved-portraits').textContent.includes('Unexpected'));
    assert.equal(document.querySelector('.sce-saved-grid img'), null);
    h.button('Cancel').click();
    let finish;
    reply = () => new Promise(resolve => { finish = resolve; });
    open();
    h.events.get('CHAT_SWITCHED')({ chatId: 'other' });
    assert(requests.at(-1).options.signal.aborted);
    finish(Response.json({ portraits: [saved] }));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(document.querySelector('.sce-saved-portraits'), null);
    assert.deepEqual(assignments(), [{ ...original, image: saved, emotion: 'none' }]);
  } finally { h.restore(); }
});

test('Living Cast stays opt-in, preserves shared-voice turns on renderer failure, and cleans up across chats', async t => {
  const content = 'Ada: “Here.”\nMara: “Yes.”';
  const message = { id: 'story', content, swipe_id: 0, hasAudio: false, audioId: null };
  const speech = [];
  let uploads = 0, renders = 0, saved = 0;
  mockCastAudio(t);
  globalThis.AudioContext.prototype.decodeAudioData = async () => ({
    duration: 1, length: 4, sampleRate: 24000, numberOfChannels: 1, getChannelData: () => new Float32Array(4),
  });
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url.endsWith('/models')) return Response.json({ models: [] });
    if (url.endsWith('/voices')) return Response.json({ voices: [{ id: 'voice' }] });
    if (url.endsWith('/voiceSettings')) return Response.json({ value: { ttsEnabled: true } });
    if (url.endsWith('/synthesize')) {
      const item = JSON.parse(options.body);
      speech.push(item.text);
      assert.equal(item.speakerId, undefined);
      return new Response(new Blob(['test'], { type: 'audio/wav' }));
    }
    if (url.endsWith('/api/livingcast/info')) return Response.json({ version: 1, render: true, video_path: true });
    if (url.endsWith('/api/livingcast/render')) {
      renders++;
      assert.equal(options.body.get('audio').type, 'audio/wav');
      return Response.json({ error: 'Renderer unavailable' }, { status: 503 });
    }
    if (url.endsWith('/api/upload/image')) {
      uploads++;
      if (options.body.get('subfolder') === 'LivingCast/portraits') {
        return Response.json({ type: 'input', subfolder: 'LivingCast/portraits', name: options.body.get('image').name });
      }
      throw new Error('Offline');
    }
    if (url.endsWith('/save-message-audio')) {
      assert.equal(options.body.getAll('segment').length, 2);
      saved++;
      return Response.json({ swipe_id: 0, audio: { id: 'voice-track' } });
    }
    throw new Error('Unexpected request ' + url);
  });
  const h = mountHarness(false, {
    connections: { list: async () => [{ id: 'local', provider: 'openvox_tts', model: 'one', voice: 'voice' }] },
    messages: { getContent: () => content, getRecent: () => [message] }, tts: { stop() {} },
  });
  try {
    const snapshot = publicTrackerSnapshot(fixtureState());
    snapshot.characters.push({ ...snapshot.characters[0], id: 'npc:mara', name: 'Mara', role: 'npc' });
    h.status({ snapshot, canUseCastVoices: true, castVoices: { enabled: true, connectionId: 'local', profiles: [
      { connectionId: 'local', model: 'one', enabled: ['voice'], main: 'voice', npc: 'voice', narrator: 'voice' },
    ] } });
    await waitForCast(() => !document.querySelector('button[aria-label="Voice library"]').disabled);
    assert.equal(uploads, 0);
    const toggle = document.querySelector('[aria-label="Enable Living Cast on this device"]');
    assert(!toggle.checked);
    toggle.click();
    h.button('Check connection').click();
    await waitForCast(() => document.body.textContent.includes('Living Cast is ready for saved replay.'));
    assert(!document.querySelector('[aria-label="Portrait for Narrator"]'));
    h.button('Manage Living Cast').click();
    assert(document.querySelector('[aria-label="Portrait for Narrator"]'));
    const images = mockPortraitCanvas();
    const picker = document.querySelector('[aria-label="Portrait for Ada"]');
    Object.defineProperty(picker, 'files', { value: [new Blob(['portrait'], { type: 'image/png' })] });
    picker.dispatchEvent(new window.Event('change'));
    await waitForCast(() => h.button('Use portrait'));
    assert.equal(uploads, 0);
    assert.deepEqual(images.draws.at(-1), [0, 256, 1024, 1024, 0, 0, 512, 512]);
    const slider = document.querySelector('.sce-crop input');
    slider.value = '400';
    slider.dispatchEvent(new window.Event('input'));
    const box = document.querySelector('.sce-crop-box');
    box.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowLeft' }));
    assert.deepEqual(images.draws.at(-1), [311, 568, 400, 400, 0, 0, 512, 512]);
    assert.match(document.querySelector('.sce-crop').textContent, /soft/);
    h.button('Reset').click();
    assert.deepEqual(images.draws.at(-1), [0, 256, 1024, 1024, 0, 0, 512, 512]);
    h.button('Use portrait').click();
    await waitForCast(() => document.querySelector('.sce-living-gallery img'));
    assert.equal(images.closed, 1);
    assert.equal(document.querySelector('.sce-living-gallery img').alt, 'Ada');
    castSpeaker(h, 'story').click();
    const read = () => h.sent.find(entry => entry.type === 'story_cast_voice_message');
    await waitForCast(read);
    h.backend({ type: 'story_cast_voice_message_result', chatId: 'chat', requestId: read().requestId, message });
    await waitForCast(() => saved === 1);
    assert.deepEqual(speech, ['Here.', 'Yes.']);
    assert.equal(uploads, 1);
    assert.equal(renders, 1);
    assert.match(document.querySelector('.sce-living-stage').textContent, /Continuing with audio/);
    const timeline = JSON.parse(window.localStorage.getItem('sce:living:audio:["chat","voice-track"]'));
    assert.deepEqual(timeline.turns.map(turn => turn.speakerId), ['char:ada', 'npc:mara']);
    h.events.get('CHAT_SWITCHED')({ chatId: 'other' });
    assert.equal(document.querySelector('.sce-living-stage'), null);
    assert(!toggle.checked);
  } finally { h.restore(); }
});

for (const depth of [2, 4, 6]) test('Living Cast prepares ' + depth + ' future passages with one TTS request and two render slots', async t => {
  const lines = Array.from({ length: 10 }, (_, i) => i % 2 ? 'Step ' + i + '.' : 'Line ' + i + '.');
  const message = { id: 'story', content: lines.map((s, i) => i % 2 ? s : 'Ada: “' + s + '”').join('\n'),
    swipe_id: 0, hasAudio: false, audioId: null };
  const sources = [], speech = [], cancelled = [];
  let pending = 0, peak = 0, renders = 0;
  const tick = () => new Promise(resolve => setImmediate(resolve));
  mockCastAudio(t, source => sources.push(source));
  // Give each spoken line distinct samples so identical renders aren't shared.
  globalThis.AudioContext.prototype.decodeAudioData = async () => {
    const samples = new Float32Array(4).fill(speech.length / 10);
    return { sampleRate: 48000, length: 4, duration: 4 / 48000, numberOfChannels: 1, getChannelData: () => samples };
  };
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url.endsWith('/models')) return Response.json({ models: [] });
    if (url.endsWith('/voices')) return Response.json({ voices: [{ id: 'voice' }] });
    if (url.endsWith('/voiceSettings')) return Response.json({ value: { ttsEnabled: true } });
    if (url.endsWith('/synthesize')) {
      speech.push(JSON.parse(init.body).text);
      peak = Math.max(peak, ++pending);
      await tick();
      pending--;
      return new Response(new Blob(['test'], { type: 'audio/wav' }));
    }
    if (url.endsWith('/api/livingcast/info')) return Response.json({ version: 1, render: true });
    if (url.endsWith('/api/livingcast/render')) return Response.json({ job_id: 'a24e71c8-904a-4354-94fd-93399267025' + ++renders });
    if (init.method === 'DELETE') { cancelled.push(url); return Response.json({}); }
    if (url.includes('/api/livingcast/jobs/')) {
      return new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason)));
    }
    throw new Error('Unexpected request ' + url);
  });
  const key = 'sce:living:settings:chat';
  const h = mountHarness(false, {
    connections: { list: async () => [{ id: 'local', provider: 'openvox_tts', model: 'one', voice: 'voice' }] },
    messages: { getContent: () => message.content, getRecent: () => [message] }, tts: { stop() {} },
  }, () => window.localStorage.setItem(key, JSON.stringify({
    enabled: true, origin: 'http://127.0.0.1:8188', mode: 'audio', preloadPassages: depth === 4 ? 99 : depth,
    portraits: [{ id: 'char:ada', image: 'a'.repeat(64) + '.png', emotion: 'none' }],
  })));
  try {
    window.requestAnimationFrame = () => 1;
    window.cancelAnimationFrame = () => {};
    h.status({ canUseCastVoices: true, castVoices: { enabled: true, connectionId: 'local', profiles: [
      { connectionId: 'local', model: 'one', enabled: ['voice'], main: 'voice', narrator: 'voice' },
    ] } });
    await waitForCast(() => !document.querySelector('[aria-label="Voice library"]').disabled);
    const speaker = castSpeaker(h, message.id);
    speaker.click();
    for (let current = 0; current < 2; current++) {
      const count = current + 1 + depth;
      await waitForCast(() => speech.length >= count && !pending && sources.length === current + 1 && renders >= 2);
      await tick();
      assert.deepEqual(speech, lines.slice(0, count));
      assert.equal(peak, 1);
      assert.equal(renders, 2);
      if (!current) sources[0].onended();
    }
    const toggle = document.querySelector('[aria-label="Enable Living Cast on this device"]');
    assert(toggle.disabled);
    speaker.click();
    await waitForCast(() => cancelled.length === 2);
    assert(!toggle.disabled);
    assert.equal(renders, 2);
  } finally { h.restore(); }
});

for (const preload of [true, false]) test('Living Cast dialog saves settings and plays with preload ' + preload, async t => {
  const message = { id: 'line', content: 'Ada: “Here.”\nThe door clicked.\nMara: “Yes.”', swipe_id: 0, hasAudio: false, audioId: null };
  const sources = [], jobs = [], speech = [], rendered = [];
  let segments;
  let finishFirst;
  const firstRender = new Promise(resolve => { finishFirst = resolve; });
  mockCastAudio(t, source => sources.push(source));
  globalThis.AudioContext.prototype.currentTime = 0;
  globalThis.AudioContext.prototype.decodeAudioData = async () => {
    const samples = new Float32Array(48000).fill(speech.length / 8);
    return { duration: 1, length: samples.length, sampleRate: 48000, numberOfChannels: 1, getChannelData: () => samples };
  };
  const id = n => 'a24e71c8-904a-4354-94fd-93399267025' + n;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url.endsWith('/models')) return Response.json({ models: [] });
    if (url.endsWith('/voices')) return Response.json({ voices: [{ id: 'voice' }] });
    if (url.endsWith('/voiceSettings')) return Response.json({ value: { ttsEnabled: true } });
    if (url.endsWith('/synthesize')) {
      speech.push(JSON.parse(init.body).text);
      return new Response(new Blob(['test'], { type: 'audio/wav' }));
    }
    if (url.endsWith('/api/livingcast/info')) return Response.json({ version: 1, render: true });
    if (url.endsWith('/api/livingcast/render')) {
      rendered.push(init.body.get('audio'));
      jobs.push([init.body.get('fps'), init.body.get('emotion')]);
      return Response.json({ job_id: id(jobs.length) });
    }
    for (const n of [1, 2]) if (url.endsWith('/jobs/' + id(n))) {
      if (n === 1) await firstRender;
      return Response.json({ status: 'completed', video_url: '/api/livingcast/jobs/' + id(n) + '/video',
        video_path: 'LivingCast/dialogue/livingcast_0000' + n + '.mp4' });
    }
    if (url.endsWith('/save-message-audio')) {
      segments = init.body.getAll('segment');
      return Response.json({ swipe_id: 0, audio: { id: 'saved' } });
    }
    throw new Error('Unexpected request ' + url);
  });
  const h = mountHarness(preload, {
    connections: { list: async () => [{ id: 'local', provider: 'openvox_tts', model: 'one', voice: 'voice' }] },
    messages: { getContent: () => message.content, getRecent: () => [message] }, tts: { stop() {} },
  }, () => {
    window.localStorage.setItem('sce:living:settings:chat', JSON.stringify({
      enabled: true, origin: 'http://127.0.0.1:8188', portraits: [
        { id: 'char:ada', image: 'a'.repeat(64) + '.png', emotion: 'none' },
        { id: 'npc:mara', image: 'b'.repeat(64) + '.png', emotion: 'happy' },
        { id: '@narrator', image: 'c'.repeat(64) + '.png', emotion: 'none' },
      ],
    }));
  });
  const get = label => document.querySelector('[aria-label="' + label + '"]');
  const select = (label, value) => {
    get(label).value = value;
    get(label).dispatchEvent(new window.Event('change'));
  };
  let modal;
  h.ctx.ui.showModal = options => {
    assert.equal(options.title, 'Manage Living Cast');
    const root = document.createElement('div');
    document.body.append(root);
    let close;
    modal = { root, onDismiss(fn) { close = fn; }, dismiss() { root.remove(); close(); } };
    return modal;
  };
  const flag = name => [...modal.root.querySelectorAll('label')].find(label => label.textContent === name).querySelector('input');
  try {
    window.requestAnimationFrame = () => 1;
    window.cancelAnimationFrame = () => {};
    const proto = window.HTMLMediaElement.prototype;
    const src = Object.getOwnPropertyDescriptor(proto, 'src');
    Object.defineProperty(proto, 'src', { ...src, set(value) {
      src.set.call(this, value);
      queueMicrotask(() => this.dispatchEvent(new window.Event('canplay')));
    } });
    proto.load = proto.pause = () => {};
    proto.play = async () => {};
    const snapshot = publicTrackerSnapshot(fixtureState());
    snapshot.characters.push({ ...snapshot.characters[0], id: 'npc:mara', name: 'Mara', role: 'npc' });
    h.status({ snapshot, canUseCastVoices: true, castVoices: { enabled: true, connectionId: 'local', profiles: [
      { connectionId: 'local', model: 'one', enabled: ['voice'], main: 'voice', npc: 'voice', narrator: 'voice' },
    ] } });
    await waitForCast(() => !get('Voice library').disabled);
    assert(!get('Portrait size'));
    const manage = get('Manage Living Cast');
    assert.equal(manage.textContent, 'Manage Living Cast · 3 portraits');
    get('Enable Living Cast on this device').click();
    assert(manage.disabled);
    assert.equal(manage.textContent, 'Manage Living Cast · 3 portraits');
    get('Enable Living Cast on this device').click();
    manage.click();
    assert.equal(modal.root.querySelectorAll('.sce-living-options input[type=checkbox]').length, 7);
    assert.equal(modal.root.querySelectorAll('[role=switch]').length, 3);
    get('Show portrait for Narrator').click();
    assert.equal(document.querySelectorAll('.sce-living-gallery img').length, 2);
    assert(modal.root.contains(get('Portrait for Narrator')));
    assert(modal.root.contains(get('Portrait for Mara')));
    assert.equal(get('Animation emotion for Ada').selectedOptions[0].textContent, 'From speech');
    assert.equal(get('Frame rate').value, '25');
    assert.equal(get('Playback mode').value, 'sync');
    select('Playback mode', 'cached');
    assert(flag('Show rendering progress').disabled);
    select('Playback mode', 'sync');
    select('Frame rate', '15');
    select('Portrait size', '144');
    flag('Show active speaker only').click();
    assert(flag('Automatically scroll to speaker').disabled);
    flag('Hide gallery when idle').click();
    flag('Show rendering progress').click();
    const queue = get('Preload queue size');
    assert.equal(queue.value, '4');
    assert.deepEqual([...queue.options].map(option => option.value), ['2', '3', '4', '5', '6']);
    assert.deepEqual([...queue.options].map(option => option.textContent), ['2', '3', '4', '5', '6']);
    assert.equal(window.getComputedStyle(queue.parentElement).display, 'grid');
    assert.match(window.getComputedStyle(queue.parentElement).gridTemplateColumns, /1fr\) \S+/);
    select('Preload queue size', '6');
    if (!preload) flag('Preload next animation').click();
    assert.equal(queue.disabled, !preload);
    h.button('Done').click();
    assert(!modal.root.isConnected);
    const stage = document.querySelector('.sce-living-stage');
    assert(stage.parentElement.hidden);
    const widget = h.widgets.find(item => item.root === stage.parentElement);
    const sizes = [];
    widget.setSize = (width, height) => sizes.push([width, height]);
    castSpeaker(h, 'line').click();
    await waitForCast(() => jobs.length === (preload ? 2 : 1) && speech.length >= 2);
    assert.deepEqual(speech, preload ? ['Here.', 'The door clicked.', 'Yes.'] : ['Here.', 'The door clicked.']);
    assert.equal(sources.length, 0, 'synchronized playback still waits for Ada, even if Mara is ready');
    const toggle = get('Enable Living Cast on this device');
    assert(toggle.disabled, 'locked while rendering before speech');
    assert(!manage.disabled);
    const gear = stage.querySelector('.sce-living-gear');
    const renderButton = stage.querySelector('header .sce-button');
    assert.equal(renderButton.textContent, 'Audio now');
    assert(!renderButton.hidden);
    gear.click();
    assert(get('Show portrait for Ada').disabled);
    h.button('Done').click();
    assert.equal(document.activeElement, gear);
    assert(!renderButton.hidden);
    finishFirst();
    await waitForCast(() => sources.length === 1);
    assert(toggle.disabled, 'locked during playback');
    assert(!stage.parentElement.hidden);
    assert.equal(stage.querySelector('figure:not([hidden]) img').alt, 'Ada');
    assert.deepEqual(sizes, [], 'rendering and speaking keep the same widget size');
    assert.equal(stage.querySelectorAll('figure:not([hidden])').length, 1);
    assert.equal(jobs.length, preload ? 2 : 1);
    gear.click();
    assert.equal(get('Frame rate').value, '15');
    assert.equal(get('Preload queue size').value, '6');
    assert(get('Show portrait for Ada').disabled);
    assert.equal(get('Preload queue size').disabled, !preload);
    const video = stage.querySelector('video');
    assert(video);
    flag('Show character names').click();
    flag('Highlight active speaker').click();
    assert(stage.classList.contains('sce-living-no-names'));
    assert(stage.classList.contains('sce-living-no-highlight'));
    assert.equal(document.querySelector('.sce-living-gallery video'), video);
    assert.equal(stage.querySelector('header span:last-of-type').hidden, true);
    const settings = JSON.parse(window.localStorage.getItem('sce:living:settings:chat'));
    assert.equal(settings.preloadNext, preload);
    assert.equal(settings.preloadPassages, 6);
    assert.equal(settings.size, 144);
    sizes.length = 0;
    sources[0].onended();
    assert(toggle.disabled, 'stays locked between passages');
    await waitForCast(() => sources.length === 2 && speech.length === 3);
    assert.equal(stage.querySelector('figure:not([hidden])'), null, 'the disabled narrator remains audible without rendering');
    assert.equal(jobs.length, preload ? 2 : 1);
    sources[1].onended();
    await waitForCast(() => sources.length === 3);
    assert.deepEqual(jobs, [['15', 'none'], ['15', 'happy']]);
    assert.equal(stage.querySelector('figure:not([hidden]) img').alt, 'Mara');
    sources[2].onended();
    const read = () => h.sent.find(entry => entry.type === 'story_cast_voice_message');
    await waitForCast(read);
    assert(!toggle.disabled, 'unlocked once speech and rendering finish');
    assert(!get('Show portrait for Ada').disabled);
    h.backend({ type: 'story_cast_voice_message_result', chatId: 'chat', requestId: read().requestId, message });
    await waitForCast(() => window.localStorage.getItem('sce:living:audio:["chat","saved"]'));
    const timeline = JSON.parse(window.localStorage.getItem('sce:living:audio:["chat","saved"]'));
    const recordings = await Promise.all(segments.map(async part => Buffer.from(await part.arrayBuffer())));
    assert.deepEqual(recordings.map(wav => wav.readUInt32LE(40) / wav.readUInt32LE(28)), timeline.turns.map(turn => turn.duration));
    assert.deepEqual(recordings.map(wav => wav.readInt16LE(44)), [4096, 8192, 12288]);
    assert.deepEqual(recordings[0], Buffer.from(await rendered[0].arrayBuffer()));
    assert.deepEqual(recordings[2], Buffer.from(await rendered[1].arrayBuffer()));
    assert.deepEqual(timeline.turns.map(turn => [turn.speakerId, turn.start, turn.videoPath]), [
      ['char:ada', 0, 'LivingCast/dialogue/livingcast_00001.mp4'],
      ['@narrator', 1, undefined],
      ['npc:mara', 2, 'LivingCast/dialogue/livingcast_00002.mp4'],
    ]);
    assert(stage.parentElement.hidden);
    assert.deepEqual(sizes, [], 'speaker changes and idle do not resize the widget');
    h.events.get('CHAT_SWITCHED')({ chatId: 'other' });
    assert(!modal.root.isConnected);
    assert(!stage.isConnected);
  } finally { h.restore(); }
});

test('Living Cast reviews only the selected appearance and preserves the crop through cancelled regeneration', async t => {
  mockCastAudio(t);
  const key = 'sce:living:settings:chat';
  const h = mountHarness(false, {
    connections: { list: async () => [] }, messages: { getContent() {}, getRecent: () => [] }, tts: { stop() {} },
  }, () => window.localStorage.setItem(key, JSON.stringify({ enabled: true, origin: 'http://127.0.0.1:8188' })));
  const images = mockPortraitCanvas();
  let uploads = 0, reads = 0;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url === '/api/v1/images/portrait') {
      reads++;
      assert.equal(options.credentials, 'same-origin');
      return new Response(new Blob(['original'], { type: 'image/png' }));
    }
    assert.ok(url.endsWith('/api/upload/image'));
    uploads++;
    const file = options.body.get('image');
    assert.equal(await file.text(), 'cropped');
    return Response.json({ name: file.name, type: 'input', subfolder: 'LivingCast/portraits' });
  });
  const events = [];
  h.ctx.events.emit = (name, data) => events.push({ name, data });
  const snapshot = publicTrackerSnapshot(fixtureState());
  snapshot.characters.push({ ...snapshot.characters[0], id: 'npc:mira', name: 'Mira', role: 'npc',
    visible: { hairAndGrooming: 'Long hair', position: 'Secret location', activity: 'Waiting' } });
  const refresh = () => h.status({ canUseCastVoices: true, castVoices: { enabled: true }, snapshot });
  const generate = () => document.querySelector('[aria-label="Generate portrait for Mira"]');
  try {
    refresh();
    await Promise.resolve();
    document.querySelector('[aria-label="Manage Living Cast"]').click();
    assert.equal(generate().disabled, true);
    assert.equal(document.querySelector('[aria-label="Generate portrait for Narrator"]'), null);
    const base = { version: 1, provider: 'quick_gen', requesters: ['story_continuity_engine'] };
    const announce = h.events.get('quick_gen:portrait:availability');
    announce({ ...base, reason: 'permission' });
    assert.match(generate().title, /Image Generation/);
    announce({ ...base, available: true });
    snapshot.characters.at(-1).visible.hairAndGrooming = 'Short hair';
    refresh();
    generate().click();
    const { name, data } = events.at(-1);
    assert.equal(name, 'quick_gen:portrait:request');
    assert.equal(data.name, 'Mira');
    assert.equal(data.prompt, 'Face: Angular\nEyes: Brown\nHair and grooming: Short hair');
    assert.equal(data.chatId, 'chat');
    const result = h.events.get('quick_gen:portrait:result');
    result({ ...base, ...data, status: 'opened' });
    const reference = { imageId: 'chosen-ref', connectionId: 'comfy', workflowId: 'portrait', prompt: 'Preserve curls' };
    const selected = { ...base, ...data, status: 'selected', imageId: 'portrait', editedPrompt: 'Short curls', reference };
    result({ ...selected, chatId: 'other' });
    result({ ...selected, requestId: 'old' });
    result(selected);
    await waitForCast(() => h.button('Regenerate'));
    assert.equal(uploads, 0);
    h.button('Regenerate').click();
    const retry = events.at(-1).data;
    assert.equal(retry.editedPrompt, 'Short curls');
    assert.deepEqual(retry.reference, reference);
    assert.notEqual(retry.requestId, data.requestId);
    result({ ...base, ...retry, status: 'cancelled' });
    await waitForCast(() => !h.button('Use portrait').disabled);
    assert.equal(images.closed, 0);
    h.button('Use portrait').click();
    await waitForCast(() => generate());
    assert.equal(JSON.parse(window.localStorage.getItem(key)).portraits[0].id, 'npc:mira');
    assert.doesNotMatch(window.localStorage.getItem(key), /chosen-ref|Preserve curls/);
    assert.equal(uploads, 1);
    generate().click();
    const pending = events.at(-1).data;
    assert.equal(pending.reference, undefined);
    assert.equal(pending.editedPrompt, undefined);
    h.events.get('CHAT_SWITCHED')({ chatId: 'other' });
    assert.ok(events.some(e => e.name === 'quick_gen:portrait:cancel' && e.data.requestId === pending.requestId));
    result({ ...selected, ...pending });
    await Promise.resolve();
    assert.equal(reads, 1);
  } finally { h.restore(); }
});
