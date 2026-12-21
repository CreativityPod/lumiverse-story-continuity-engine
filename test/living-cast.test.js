import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { floatClient, floatOrigin, floatWorkflow, livingCastWav } from '../src/living-cast-comfy.js';
import { livingPerformance, livingTimelineKey, createLivingPlayer, observeLivingReplay } from '../src/living-cast-player.js';
import { planCastSpeech } from '../src/cast-voices.js';

const image = 'a'.repeat(64) + '.png', filename = 'b'.repeat(64) + '_00001.mp4';
const buffer = { length: 4, numberOfChannels: 2, sampleRate: 24000, duration: 1.25,
  getChannelData: index => index ? [-1, 1, 0, -1] : [-1, 1, .5, 1] };
const endpoint = 'http://127.0.0.1:8188';
const signal = () => new AbortController().signal;

function browser(t) {
  const dom = new JSDOM('<!doctype html><body></body>', { url: 'https://story.test' });
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  t.after(() => { dom.window.close(); delete globalThis.window; delete globalThis.document; });
}

test('Living Cast separates speakers sharing one voice, including narration and untracked speakers', () => {
  const characters = [{ id: 'ada', role: 'main' }, { id: 'lea', role: 'npc' }];
  const segments = [null, ...characters, { role: 'npc' }].map((speaker, i) => ({ speaker, text: String(i), action: 'speech' }));
  segments.unshift({ action: 'narration', text: 'Intro' });
  const settings = { segments, characters, profile: { main: 'v', narrator: 'v', npc: 'v', assignments: {} }, voices: [{ id: 'v' }] };
  assert.equal(planCastSpeech('', settings).length, 1);
  assert.deepEqual(planCastSpeech('', { ...settings, identifySpeakers: true }).map(item => item.speakerId), ['@narrator', 'ada', 'lea', null]);
});

test('mono PCM is derived from the same decoded samples that drive the player', async () => {
  const blob = livingCastWav(buffer), bytes = Buffer.from(await blob.arrayBuffer());
  assert.equal(blob.type, 'audio/wav');
  assert.equal(bytes.toString('ascii', 0, 4), 'RIFF');
  assert.equal(bytes.readUInt32LE(24), 24000);
  assert.equal(bytes.readUInt32LE(40), 8);
  assert.deepEqual([44, 46, 48, 50].map(pos => bytes.readInt16LE(pos)), [-32768, 32767, 8192, 0]);
});

test('only loopback endpoints and managed media paths are accepted', async () => {
  for (const url of ['https://other.test', 'http://127.0.0.1@other.test', 'http://localhost:81/path', 'ftp://localhost']) {
    assert.throws(() => floatOrigin(url));
  }
  const service = floatClient(endpoint);
  assert.throws(() => service.mediaUrl('../private.mp4'));
  assert.equal(new URL(service.mediaUrl(image, true)).searchParams.get('type'), 'input');
  await assert.rejects(service.portrait(new Blob(['hi'], { type: 'image/svg+xml' }), signal()));
});

test('FLOAT graph preserves crop, guidance and timing, emits silent H.264', () => {
  const graph = floatWorkflow('photo.png', 'speech.wav', 'happy', 'key');
  assert.equal(graph['12'].inputs.ratio_preset, '2:3');
  assert.deepEqual(graph['10'].inputs.ref_audio, ['4', 0]);
  assert.equal(graph['10'].inputs.e_cfg_scale, 5);
  assert.equal(graph['10'].inputs.fps, graph['6'].inputs.frame_rate);
  assert.equal(graph['6'].inputs.format, 'video/h264-mp4');
  assert.equal(graph['6'].inputs.audio, undefined);
  assert.equal(graph['6'].inputs.save_output, true);
});

test('ComfyUI uses returned filenames, reuses valid media, replaces missing clips and isolates emotions', async t => {
  browser(t);
  const client = floatClient(endpoint);
  let jobs = 0, missing = false, name;
  const uploads = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(init.credentials, 'omit');
    assert.equal(init.redirect, 'error');
    const { pathname } = new URL(url);
    if (pathname === '/upload/image') {
      const file = init.body.get('image');
      uploads.push(file);
      return Response.json({ subfolder: init.body.get('subfolder'), type: 'input', name: file.name.replace('.', ' (1).') });
    }
    if (pathname === '/prompt') {
      const { prompt } = JSON.parse(init.body);
      assert.match(prompt['4'].inputs.audio, /^LivingCast\/audio\/[a-f0-9]+ \(1\)\.wav$/);
      name = prompt['6'].inputs.filename_prefix.split('/').at(-1) + '_00042.mp4';
      return Response.json({ prompt_id: 'job' + ++jobs });
    }
    if (pathname === '/view' && init.method === 'HEAD') return new Response(null, { status: missing ? 404 : 200 });
    assert.equal(pathname, '/history/job' + jobs);
    return Response.json({ ['job' + jobs]: { outputs: { '6': { gifs: [{ filename: name, subfolder: 'LivingCast/dialogue', type: 'output' }] } } } });
  });
  assert.match(await client.portrait(new Blob(['test'], { type: 'image/png' }), signal()), / \(1\)\.png$/);
  const first = await client.render(image, 'none', buffer, signal());
  assert.equal(first, name);
  assert.equal(uploads[1].type, 'audio/wav');
  assert.equal(await client.render(image, 'none', buffer, signal()), first);
  assert.equal(jobs, 1);
  missing = true;
  await client.render(image, 'none', buffer, signal());
  assert.equal(jobs, 2);
  assert.notEqual(await client.render(image, 'happy', buffer, signal()), first);
  assert.equal(jobs, 3);
});

test('connection check reports missing custom nodes and cancellation never interrupts other jobs', async t => {
  browser(t);
  const client = floatClient(endpoint);
  const controller = new AbortController();
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const path = new URL(url).pathname;
    requests.push(path);
    if (path.startsWith('/object_info')) return Response.json(path.endsWith('/FloatProcess') ? {} : { [path.split('/').at(-1)]: {} });
    if (path === '/upload/image') return Response.json({ subfolder: 'LivingCast/audio', type: 'input', name: options.body.get('image').name });
    if (path === '/prompt') return Response.json({ prompt_id: 'unrelated-queue' });
    controller.abort();
    return Response.json({});
  });
  await assert.rejects(client.check(signal()), /FloatProcess/);
  await assert.rejects(client.render(image, 'none', buffer, controller.signal), { name: 'AbortError' });
  assert(!requests.includes('/interrupt') && !requests.includes('/queue'));
});

test('saved media follows playback, pause, seek, speed and end, with no new TTS or rendering', t => {
  browser(t);
  let tick;
  window.requestAnimationFrame = callback => { tick = callback; return 1; };
  window.cancelAnimationFrame = () => { tick = null; };
  const cards = new Map(['ada', 'leo'].map(id => {
    const card = document.createElement('figure');
    card.dataset.image = image; card.dataset.emotion = 'none';
    card.append(document.createElement('small')); document.body.append(card);
    return [id, card];
  }));
  const proto = window.HTMLMediaElement.prototype;
  const playing = new Set();
  Object.defineProperty(proto, 'paused', { get() { return !playing.has(this); } });
  Object.defineProperty(proto, 'readyState', { get: () => 4 });
  Object.defineProperty(proto, 'duration', { get: () => 10 });
  proto.load = () => {};
  proto.play = async function () { playing.add(this); this.dispatchEvent(new window.Event('playing')); };
  proto.pause = function () { playing.delete(this); };
  const player = createLivingPlayer({ cards }, floatClient(endpoint), assert.fail);
  const unsubscribe = observeLivingReplay('chat', player, { dom: { getMessageId: () => 'msg' }, messages: { getRecent: () => [{ id: 'msg', swipe_id: 1 }] } });
  const turns = ['ada', 'leo'].map((speakerId, i) => ({ speakerId, image, emotion: 'none', start: 2 * i, duration: 2, filename }));
  window.localStorage.setItem(livingTimelineKey('chat', 'saved'), JSON.stringify({ messageId: 'msg', swipeId: 1, turns }));
  const audio = document.createElement('audio'); document.body.append(audio);
  audio.src = '/api/v1/audio/other';
  playing.add(audio);
  audio.dispatchEvent(new window.Event('play'));
  assert.equal(tick, undefined);
  audio.src = '/api/v1/audio/saved';
  audio.dispatchEvent(new window.Event('play'));
  const video = cards.get('ada').querySelector('video');
  assert(video.muted && !video.hidden && !video.paused);
  audio.pause(); audio.currentTime = 1; tick();
  assert(video.paused);
  assert.equal(video.currentTime, 1);
  playing.add(audio); audio.currentTime = 3.5; audio.playbackRate = 1.5; tick();
  assert.equal(cards.get('ada').querySelector('video'), null);
  const next = cards.get('leo').querySelector('video');
  assert(next.muted && !next.paused);
  assert.equal(next.currentTime, 1.5);
  assert.equal(next.playbackRate, 1.5);
  Object.defineProperty(audio, 'ended', { value: true }); tick();
  assert.equal(document.querySelector('video'), null);
  assert.equal(tick, null);
  unsubscribe();
});

test('render failure leaves speech intact, skips further jobs and keeps timeline offsets', async t => {
  browser(t);
  let attempts = 0;
  const performance = livingPerformance({ chatId: 'chat', signal: signal(), player: { stop() {}, follow() {} },
    client: { async render() { attempts++; throw new Error('Server unavailable'); } }, portraits: new Map([['a', { image, emotion: 'happy' }]]),
    stage: { status: {} }, notice: message => assert.match(message, /Continuing with audio/) });
  for (const id of ['@narrator', 'a', 'a']) performance.start(await performance.prepare(id, buffer), {}, 0);
  performance.save({ id: 'msg', swipe_id: 2 }, { swipe_id: 2, audio: { id: 'a1' } });
  assert.equal(attempts, 1);
  const saved = JSON.parse(window.localStorage.getItem(livingTimelineKey('chat', 'a1')));
  assert.deepEqual(saved.turns.map(item => item.start), [0, 1.25, 2.5]);
});

test('Use audio now releases the waiting turn and cancels look-ahead without sending another job', async t => {
  browser(t);
  const skip = document.createElement('button');
  let count = 0;
  const performance = livingPerformance({ chatId: 'chat', signal: signal(), player: { stop() {} },
    client: { render(image, emotion, buffer, signal) {
      count++;
      return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
    } },
    portraits: new Map([['a', { image, emotion: 'happy' }]]), stage: { status: {}, skip }, notice: assert.fail });
  const first = performance.prepare('a', buffer), next = performance.prepare('a', buffer);
  await Promise.resolve();
  assert.equal(count, 1);
  skip.click();
  assert.equal((await first).filename, undefined);
  assert.equal((await next).filename, undefined);
  assert.equal(count, 1);
  assert(skip.hidden);
});
