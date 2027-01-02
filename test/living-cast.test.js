import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { floatClient, floatOrigin, livingCastWav } from '../src/living-cast-comfy.js';
import { livingExpressionQueue } from '../src/living-cast-expressions.js';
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

test('ComfyUI accepts loopback and all three private IPv4 ranges over HTTP and HTTPS', () => {
  for (const host of ['localhost', '127.0.0.1', '[::1]', '10.0.0.0', '10.255.255.255',
    '172.16.0.0', '172.20.5.10', '172.31.255.255', '192.168.0.0', '192.168.255.255']) {
    for (const protocol of ['http', 'https']) {
      const origin = protocol + '://' + host + ':8188';
      assert.equal(floatOrigin(origin + '/'), origin);
    }
  }
  assert.equal(floatOrigin('https://10.1.2.3:443/'), 'https://10.1.2.3');
  assert.equal(floatOrigin('http://LOCALHOST:8188/'), 'http://localhost:8188');
});

test('ComfyUI rejects public and ambiguous destinations before making a request', t => {
  const requests = t.mock.method(globalThis, 'fetch', assert.fail);
  for (const host of ['9.255.255.255', '11.0.0.0', '172.15.255.255', '172.32.0.0', '192.167.255.255',
    '192.169.0.0', '0.0.0.0', '169.254.0.1', '100.64.0.1', '8.8.8.8', '134744072', '0x08080808',
    '10.0.0.256', 'localhost.example.com', '192.168.1.10.example.com', 'comfy.local', 'comfy',
    '[2001:db8::1]', '[fd00::1]', '[::ffff:192.168.1.1]', '10.0.1.1@other.test', 'user:pass@10.0.1.1']) {
    assert.throws(() => floatClient('http://' + host + ':8188'), /private LAN/, host);
  }
  for (const url of ['https://other.test', 'http://127.0.0.1@other.test', 'http://localhost:81/path',
    'ftp://localhost', 'http://10.0.0.1?test=1', 'https://172.16.0.1/#a', '192.168.0.1:8188', '']) {
    assert.throws(() => floatOrigin(url), /private LAN/, url);
  }
  assert.equal(requests.mock.callCount(), 0);
});

test('only managed media paths are accepted', async () => {
  const service = floatClient(endpoint);
  assert.throws(() => service.mediaUrl('../private.mp4'));
  assert.equal(new URL(service.mediaUrl(image, true)).searchParams.get('type'), 'input');
  await assert.rejects(service.portrait(new Blob(['hi'], { type: 'image/svg+xml' }), signal()));
});

const jobId = n => 'a24e71c8-904a-4354-94fd-' + String(n).padStart(12, '0');
const jobPath = n => '/api/livingcast/jobs/' + jobId(n);
const storedPath = 'LivingCast/dialogue/livingcast_' + 'd'.repeat(32) + '_00001.mp4';
const info = () => Response.json({ version: 1, render: true, node: 'LivingCastApi' });

test('expressions use only the saved portrait and preset, validating the output and version before display', async t => {
  const client = floatClient(endpoint);
  const source = 'a'.repeat(64) + ' (2).webp';
  const subfolder = 'LivingCast/expressions/' + source.slice(0, -5);
  const filename = 'big-laugh-100.jpg', v = 'd'.repeat(64);
  const image_url = '/api/view?' + new URLSearchParams({ type: 'output', subfolder, filename, v });
  const result = { status: 'completed', image_path: subfolder + '/' + filename, image_url,
    output_png: false, expression: 'Big Laugh', preset_file: 'livingcast.json', intensity: 1, cached: true };
  let overrides = {}, supported = false;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(init.credentials, 'omit');
    assert.equal(init.redirect, 'error');
    if (url === endpoint + '/api/livingcast/info') return Response.json({ version: 1, render: true, expression: supported });
    if (url === endpoint + '/api/livingcast/expressions') return Response.json({
      default_preset_file: 'livingcast.json', presets: { 'livingcast.json': ['Big Laugh'], 'other.json': ['Other'] },
    });
    if (url === endpoint + '/api/livingcast/expression') {
      assert.equal(init.method, 'POST');
      assert.equal(init.headers['Content-Type'], 'application/json');
      assert.deepEqual(JSON.parse(init.body), { portrait: 'LivingCast/portraits/' + source, expression: 'Big Laugh',
        intensity: 1, preset_file: 'livingcast.json', overwrite: false });
      return Response.json({ job_id: jobId(1) }, { status: 202 });
    }
    assert.equal(url, endpoint + jobPath(1));
    return Response.json({ ...result, ...overrides });
  });
  await assert.rejects(client.expressionPresets(signal()), /Update ComfyUI-LivingCast/);
  supported = true;
  const presets = await client.expressionPresets(signal());
  assert.deepEqual(presets.names, ['Big Laugh']);
  await assert.rejects(client.expression(source, presets, 'Other', signal()), /Invalid expression/);
  const submit = () => client.expression(source, presets, 'Big Laugh', signal());
  const still = await submit();
  assert.equal(client.expressionUrl(source, still), endpoint + image_url);
  assert.throws(() => client.expressionUrl(image, still), /path/);
  for (overrides of [{ image_url: 'https://other.test' + image_url }, { image_url: image_url + '&type=input' },
    { image_path: subfolder + '/../' + filename }, { expression: 'Sad' }, { image_url: image_url.replace(v, 'bad') }]) {
    await assert.rejects(submit(), /Unexpected Living Cast expression/);
  }
});

test('automatic expressions reuse decoded stills across performances, limit submissions and respect Cached only', async t => {
  browser(t);
  const client = floatClient(endpoint);
  const file = 'livingcast.json', names = ['Shy', 'Sad', 'Happy'];
  const still = (name, version = 'c') => ({ source: image, name, intensity: 1, file, version: version.repeat(64),
    path: 'LivingCast/expressions/' + image.slice(0, -4) + '/' + name.toLowerCase() + '-100.jpg' });
  const ada = { image, name: 'Ada', expressionSource: 'dialogue', portraitMode: 'combined', still: still('Happy') };
  const portraits = new Map([['ada', ada], ['mara', { ...ada, portraitMode: 'expression' }],
    ['fixed', { ...ada, expressionSource: 'fixed' }], ['video', { ...ada, portraitMode: 'animation' }], ['@narrator', ada]]);
  const rendered = [], decoded = [];
  let catalogs = 0, missing = false, concurrent = 0;
  client.expressionPresets = async () => { catalogs++; return { file, names }; };
  client.expression = async (source, presets, name) => {
    assert.equal(source, image);
    assert.equal(++concurrent, 1);
    rendered.push(name);
    await new Promise(resolve => setImmediate(resolve));
    concurrent--;
    return still(name, missing ? 'd' : 'c');
  };
  window.HTMLImageElement.prototype.decode = async function () {
    decoded.push(this.src);
    if (missing && this.src.includes('v=ccc')) throw new Error('Deleted');
  };
  const cue = (expression, speakerId = 'ada') => ({ speakerId, expression });
  const submitted = Promise.withResolvers();
  function run(items, cachedOnly = false) {
    const done = Promise.withResolvers();
    const queue = livingExpressionQueue({ client, portraits, cachedOnly, signal: signal(), videoSubmitted: () => submitted.promise,
      notice: done.reject, progress(text) { if (!text) done.resolve(); } });
    assert.deepEqual([...queue.speakers], ['ada', 'mara']);
    queue.enqueue(items);
    return done.promise;
  }
  const first = run([cue('Shy'), cue('Shy', 'mara'), cue('Sad'), cue('Happy'),
    cue('Hold'), cue('Neutral'), cue('../invalid'), cue('Shy', 'fixed'), cue('Shy', '@narrator')]);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(rendered, []);
  submitted.resolve();
  await first;
  assert.deepEqual(rendered, ['Shy', 'Sad']);
  assert.equal(catalogs, 1);
  assert.equal(decoded.length, 3);
  assert.equal(ada.still.name, 'Happy');
  await run([cue('Shy')]);
  assert.equal(decoded.length, 4);
  missing = true;
  await run([cue('Sad')], true);
  assert.equal(catalogs, 1);
  assert.deepEqual(rendered, ['Shy', 'Sad']);
  await run([cue('Sad')]);
  assert.deepEqual(rendered, ['Shy', 'Sad', 'Sad']);
  assert.match(decoded.at(-1), /v=ddd/);
  client.origin = 'http://localhost:9000';
  await run([cue('Shy')], true);
  assert.equal(decoded.length, 7);
  assert.equal(catalogs, 2);
});

test('skipping a queued expression cancels the ComfyUI job and leaves speech and the default portrait intact', async t => {
  browser(t);
  const client = floatClient(endpoint), cancelled = [], skip = document.createElement('button');
  const queued = Promise.withResolvers(), idle = Promise.withResolvers();
  const portrait = { image, name: 'Ada', expressionSource: 'dialogue', portraitMode: 'expression' };
  client.expressionPresets = async () => ({ file: 'livingcast.json', names: ['Happy', 'Sad'] });
  let posts = 0;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (init.method === 'POST') { posts++; return Response.json({ job_id: jobId(1) }); }
    if (init.method === 'DELETE') { cancelled.push(url); return Response.json({}); }
    queued.resolve();
    return Response.json({ status: 'queued' });
  });
  const performance = livingPerformance({ chatId: 'chat', client, signal: signal(), notice: assert.fail,
    portraits: new Map([['ada', portrait]]), player: { stop() {}, follow() {} },
    stage: { status: {}, skip, setRendering(active) { if (!active) idle.resolve(); } } });
  performance.prepareExpressions(['Happy', 'Sad'].map(expression => ({ speakerId: 'ada', expression })));
  await queued.promise;
  assert.equal(skip.hidden, false);
  const turn = await performance.prepare('ada', buffer);
  assert.equal(turn.duration, buffer.duration);
  skip.click();
  await idle.promise;
  assert.equal(posts, 1);
  assert.deepEqual(cancelled, [endpoint + jobPath(1)]);
  assert.equal(portrait.still, undefined);
  assert.equal(skip.hidden, true);
});

test('mixed portrait modes retain every speaking turn and skip video preparation for expressions', async t => {
  browser(t);
  const portraits = new Map(['animation', 'expression', 'combined'].map(portraitMode =>
    [portraitMode, { image, emotion: 'happy', portraitMode, name: portraitMode }]));
  const rendered = [];
  const performance = livingPerformance({ chatId: 'chat', signal: signal(), stage: { status: {} },
    player: { stop() {}, follow() {} }, portraits, notice: assert.fail,
    client: { render(photo, emotion, samples) { rendered.push([photo, emotion, samples.id]); return null; } } });
  for (const id of portraits.keys()) performance.start(await performance.prepare(id, { ...buffer, id }), {}, 0);
  assert.deepEqual(rendered, [[image, 'happy', 'animation'], [image, 'happy', 'combined']]);
  performance.save({ id: 'm', swipe_id: 0 }, { swipe_id: 0, audio: { id: 'saved' } });
  const saved = JSON.parse(window.localStorage.getItem(livingTimelineKey('chat', 'saved')));
  assert.deepEqual(saved.turns.map(t => [t.speakerId, t.start]), [['animation', 0], ['expression', 1.25], ['combined', 2.5]]);
});

for (const endpoint of ['http://127.0.0.1:8188', 'https://10.10.1.5:8188'])
test('portrait upload, speech, polling, cache hits and expired job replacement on ' + endpoint, async t => {
  browser(t);
  const client = floatClient(endpoint);
  let jobs = 0, checks = 0, uploads = 0, missing = false;
  const statuses = ['queued', 'running'];
  const submissions = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(init.credentials, 'omit');
    assert.equal(init.redirect, 'error');
    assert.equal(init.referrerPolicy, 'no-referrer');
    const { origin, pathname } = new URL(url);
    assert.equal(origin, endpoint);
    if (pathname === '/api/livingcast/info') { checks++; return info(); }
    if (pathname === '/api/upload/image') {
      uploads++;
      assert.equal(init.body.get('subfolder'), 'LivingCast/portraits');
      return Response.json({ subfolder: 'LivingCast/portraits', type: 'input',
        name: init.body.get('image').name.replace('.', ' (1).') });
    }
    if (pathname === '/api/livingcast/render') {
      assert.equal(init.method, 'POST');
      submissions.push(init.body);
      return Response.json({ job_id: jobId(++jobs), status: 'queued' }, { status: 202 });
    }
    if (init.method === 'HEAD') {
      assert.equal(pathname, jobPath(1) + '/video');
      return new Response(null, { status: missing ? 404 : 200 });
    }
    assert.equal(pathname, jobPath(jobs));
    if (statuses.length) return Response.json({ status: statuses.shift() });
    const videoPath = jobs === 1 ? pathname.slice('/api'.length) : pathname;
    return Response.json({ status: 'completed', video_url: videoPath + '/video' });
  });
  const portrait = await client.portrait(new Blob(['test'], { type: 'image/png' }), signal());
  assert.match(portrait, / \(1\)\.png$/);
  const progress = [];
  const first = await client.render(portrait, 'none', buffer, signal(), state => progress.push(state));
  assert.deepEqual(progress, ['queued', 'running']);
  const canonical = jobPath(1) + '/video';
  const legacy = canonical.slice('/api'.length);
  assert.equal(first, canonical);
  assert.equal(client.mediaUrl(first), endpoint + canonical);
  assert.equal(client.mediaUrl(legacy), endpoint + canonical);
  const form = submissions[0];
  assert.deepEqual([...form.keys()].sort(), ['audio', 'embed_audio', 'emotion', 'fps', 'keep_uploaded_audio', 'portrait']);
  assert.equal(form.get('portrait'), 'LivingCast/portraits/' + portrait);
  assert.equal(form.get('embed_audio'), 'false');
  assert.equal(form.get('keep_uploaded_audio'), 'false');
  assert.equal(form.get('fps'), '25');
  assert.equal(form.get('audio').type, 'audio/wav');
  assert.deepEqual(await form.get('audio').arrayBuffer(), await livingCastWav(buffer).arrayBuffer());
  const cacheKey = window.localStorage.key(0);
  window.localStorage.setItem(cacheKey, legacy);
  assert.equal(await client.render(portrait, 'none', buffer, signal()), legacy);
  assert.equal(jobs, 1);
  missing = true;
  assert.equal(await client.render(portrait, 'none', buffer, signal()), jobPath(2) + '/video');
  assert.equal(await client.render(portrait, 'happy', buffer, signal()), jobPath(3) + '/video');
  assert.equal(submissions[2].get('emotion'), 'happy');
  assert.equal(uploads, 1);
  assert.equal(checks, 1);
});

test('a fresh client reuses a saved output without job history and replaces a deleted clip', async t => {
  browser(t);
  let jobs = 0, missing = false, checks = 0;
  const replacement = storedPath.replace('dddd', 'aaaa');
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const { origin, pathname, searchParams } = new URL(url);
    assert.equal(origin, endpoint);
    if (pathname === '/api/view') {
      checks++;
      assert.equal(init.method, 'HEAD');
      assert.deepEqual(Object.fromEntries(searchParams), { type: 'output',
        subfolder: 'LivingCast/dialogue', filename: storedPath.split('/').at(-1) });
      return new Response(null, { status: missing ? 404 : 200 });
    }
    if (pathname === '/api/livingcast/info') return info();
    if (pathname === '/api/livingcast/render') return Response.json({ job_id: jobId(++jobs) });
    assert.equal(pathname, jobPath(jobs));
    return Response.json({ status: 'completed', video_url: pathname + '/video',
      video_path: jobs === 1 ? storedPath : replacement });
  });
  const render = () => floatClient(endpoint).render(image, 'none', buffer, signal());
  assert.equal(await render(), storedPath);
  assert.equal(await render(), storedPath);
  assert.equal(jobs, 1);
  assert.equal(checks, 1);
  missing = true;
  assert.equal(await render(), replacement);
  assert.equal(jobs, 2);
});

test('unavailable API reports setup instructions without sending speech or a workflow', async t => {
  browser(t);
  const client = floatClient(endpoint);
  const replies = [new Response(null, { status: 404 }), Response.json({ render: false, version: 1 })];
  t.mock.method(globalThis, 'fetch', async url => {
    assert.equal(url, endpoint + '/api/livingcast/info');
    return replies.shift();
  });
  await assert.rejects(client.check(signal()), /Install or update ComfyUI-LivingCast/);
  await assert.rejects(client.render(image, 'none', buffer, signal()), /render API/);
});

test('stopping after submission cancels only the submitted job with a fresh signal', async t => {
  browser(t);
  const controller = new AbortController();
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const path = new URL(url).pathname;
    requests.push([options.method ?? 'GET', path]);
    if (path === '/api/livingcast/info') return info();
    if (path === '/api/livingcast/render') return Response.json({ job_id: jobId(1) });
    if (options.method === 'DELETE') {
      assert(!options.signal.aborted);
      return Response.json({ status: 'cancelled' });
    }
    controller.abort();
    return Response.json({ status: 'running' });
  });
  await assert.rejects(floatClient(endpoint).render(image, 'none', buffer, controller.signal), { name: 'AbortError' });
  assert.deepEqual(requests, [['GET', '/api/livingcast/info'], ['POST', '/api/livingcast/render'],
    ['GET', jobPath(1)], ['DELETE', jobPath(1)]]);
});

test('error responses and untrusted job or video paths never cause arbitrary requests', async t => {
  browser(t);
  const client = floatClient(endpoint);
  for (const ref of ['https://other.test/video', '/api/livingcast/jobs/../video', jobPath(1) + '/video?next=1',
    '../' + storedPath, storedPath + '?next=1', storedPath.replace('dialogue', 'portraits'), '/' + storedPath]) {
    assert.throws(() => client.mediaUrl(ref));
  }
  const replies = [Response.json({ error: 'Invalid WAV' }, { status: 400 }),
    Response.json({ job_id: '../queue' }),
    Response.json({ job_id: jobId(1) }), Response.json({ status: 'failed', error: 'Bad portrait' }),
    Response.json({ job_id: jobId(1) }), Response.json({ status: 'cancelled' }),
    Response.json({ job_id: jobId(1) }), Response.json({ status: 'completed', video_url: jobPath(2) + '/video' }),
    Response.json({ job_id: jobId(1) }), Response.json({ status: 'completed', video_url: jobPath(1) + '/video',
      video_path: '../' + storedPath })];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url === endpoint + '/api/livingcast/info') return info();
    assert.notEqual(options.method, 'DELETE');
    assert([endpoint + '/api/livingcast/render', endpoint + jobPath(1)].includes(url));
    return replies.shift();
  });
  for (const error of [/Invalid WAV/, /job ID/, /Bad portrait/, /cancelled/, /video URL/, /video path/]) {
    await assert.rejects(client.render(image, 'none', buffer, signal()), error);
  }
  assert.equal(replies.length, 0);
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
  const client = floatClient(endpoint);
  const urls = t.mock.method(client, 'mediaUrl');
  const stage = { cards, preloadNext: false };
  const player = createLivingPlayer(stage, client, assert.fail);
  const unsubscribe = observeLivingReplay('chat', player, { dom: { getMessageId: () => 'msg' }, messages: { getRecent: () => [{ id: 'msg', swipe_id: 1 }] } });
  const turns = ['ada', 'leo'].map((speakerId, i) => ({ speakerId, image, emotion: 'none', start: 2 * i, duration: 2,
    ...(i ? { filename } : { videoPath: storedPath, origin: endpoint }) }));
  window.localStorage.setItem(livingTimelineKey('chat', 'saved'), JSON.stringify({ messageId: 'msg', swipeId: 1, turns }));
  const audio = document.createElement('audio'); document.body.append(audio);
  audio.src = '/api/v1/audio/other';
  playing.add(audio);
  audio.dispatchEvent(new window.Event('play'));
  assert.equal(tick, undefined);
  audio.src = '/api/v1/audio/saved';
  audio.dispatchEvent(new window.Event('play'));
  const video = cards.get('ada').querySelector('video');
  assert.equal(new URL(video.src).pathname, '/api/view');
  assert.equal(new URL(video.src).searchParams.get('filename'), storedPath.split('/').at(-1));
  assert(video.muted && !video.hidden && !video.paused);
  assert.equal(urls.mock.callCount(), 1);
  stage.preloadNext = true;
  cards.get('leo').dataset.portraitMode = 'expression';
  tick();
  assert.equal(urls.mock.callCount(), 1, 'expression-only speakers never preload a saved clip');
  cards.get('leo').dataset.portraitMode = 'combined';
  audio.pause(); audio.currentTime = 1; tick();
  assert.equal(urls.mock.callCount(), 2);
  assert.equal(urls.mock.calls[1].arguments[0], filename);
  assert(video.paused);
  assert.equal(video.currentTime, 1);
  playing.add(audio); audio.currentTime = 3.5; audio.playbackRate = 1.5; tick();
  assert.equal(cards.get('ada').querySelector('video'), null);
  const next = cards.get('leo').querySelector('video');
  assert.equal(urls.mock.callCount(), 2);
  assert.equal(new URL(next.src).searchParams.get('filename'), filename);
  assert(next.muted && !next.paused);
  assert.equal(next.currentTime, 1.5);
  assert.equal(next.playbackRate, 1.5);
  cards.get('leo').dataset.portraitMode = 'expression';
  tick();
  assert(!cards.get('leo').querySelector('video'));
  assert(cards.get('leo').hasAttribute('data-speaking'));
  tick();
  assert.equal(urls.mock.callCount(), 2, 'still-only replay preserves highlighting without attaching video');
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
  assert.equal((await first).videoPath, undefined);
  assert.equal((await next).videoPath, undefined);
  assert.equal(count, 1);
  assert(skip.hidden);
});

test('two accepted jobs can overlap, keep progress ordered and release a slot as soon as either finishes', async t => {
  browser(t);
  const jobs = [];
  const stage = { status: {}, progress: {}, skip: document.createElement('button') };
  const portraits = new Map(['Ada', 'Bea', 'Cal'].map(name => [name, { name, image, emotion: 'happy' }]));
  const client = { render(photo, emotion, samples, signal, report, { onSubmitted }) {
    return new Promise(resolve => jobs.push({ onSubmitted, report, resolve }));
  } };
  const track = livingPerformance({ chatId: 'chat', signal: signal(), stage, player: { stop() {} },
    portraits, client, notice: assert.fail });
  const turns = [...portraits.keys()].map(name => track.prepare(name, buffer));
  const tick = () => new Promise(resolve => setImmediate(resolve));
  await tick();
  assert.equal(jobs.length, 1, 'preserve submission order until the first POST returns');
  jobs[0].onSubmitted();
  jobs[0].report('running', .5);
  await tick();
  jobs[1].onSubmitted();
  jobs[1].report('queued');
  await tick();
  assert.equal(jobs.length, 2);
  assert.equal(stage.progress.textContent, 'Rendering Ada 50% · Queued Bea…');
  jobs[1].resolve(null);
  await tick();
  assert.equal(jobs.length, 3);
  assert(!stage.skip.hidden);
  assert.match(stage.progress.textContent, /^Rendering Ada 50%/);
  jobs[0].resolve(null);
  jobs[2].resolve(null);
  assert.deepEqual((await Promise.all(turns)).map(turn => turn.speakerId), ['Ada', 'Bea', 'Cal']);
  assert.equal(stage.progress.textContent, '');
  assert(stage.skip.hidden);
});

for (const action of ['skip', 'stop']) test(action + ' cancels both accepted jobs and prevents another submission', async t => {
  browser(t);
  const controller = new AbortController();
  const skip = document.createElement('button');
  const cancelled = [], submitted = [];
  let polling = 0, bothStarted;
  const ready = new Promise(resolve => { bothStarted = resolve; });
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const path = new URL(url).pathname;
    if (path === '/api/livingcast/info') return info();
    if (path === '/api/livingcast/render') {
      submitted.push(init.body.get('emotion'));
      return Response.json({ job_id: jobId(submitted.length) });
    }
    if (init.method === 'DELETE') {
      cancelled.push(path);
      return Response.json({ status: 'cancelled' });
    }
    if (++polling === 2) bothStarted();
    return new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason)));
  });
  const portraits = new Map(['happy', 'sad', 'angry'].map(emotion => [emotion, { image, emotion, name: emotion }]));
  const track = livingPerformance({ chatId: 'chat', signal: controller.signal, stage: { status: {}, skip },
    player: { stop() {} }, portraits, client: floatClient(endpoint), notice: assert.fail });
  const turns = [...portraits.keys()].map(name => track.prepare(name, buffer));
  await ready;
  if (action === 'skip') skip.click(); else controller.abort();
  assert((await Promise.all(turns)).every(turn => !turn.videoPath));
  assert.deepEqual(submitted, ['happy', 'sad']);
  assert.deepEqual(cancelled.sort(), [jobPath(1), jobPath(2)]);
});

test('completed turns preload the API video, save its origin and never replay on another server', async t => {
  browser(t);
  const client = floatClient(endpoint);
  const stage = { status: {} };
  const player = { stop() {}, follow() {} };
  const videoPath = storedPath;
  client.render = async (photo, emotion, samples, abort, update) => {
    update('running', 0.5);
    assert.equal(stage.status.textContent, 'Rendering Ada 50%');
    return videoPath;
  };
  const proto = window.HTMLMediaElement.prototype;
  const src = Object.getOwnPropertyDescriptor(proto, 'src');
  Object.defineProperty(proto, 'src', { ...src, set(value) {
    src.set.call(this, value);
    queueMicrotask(() => this.dispatchEvent(new window.Event('canplay')));
  } });
  const performance = livingPerformance({ chatId: 'chat', signal: signal(), stage, player, client,
    portraits: new Map([['ada', { name: 'Ada', image, emotion: 'none' }]]), notice: assert.fail });
  const turn = await performance.prepare('ada', buffer);
  assert.equal(turn.preload.src, client.mediaUrl(videoPath));
  performance.start(turn, {}, 0);
  performance.save({ id: 'message', swipe_id: 1 }, { audio: { id: 'saved' }, swipe_id: 1 });
  const saved = JSON.parse(window.localStorage.getItem(livingTimelineKey('chat', 'saved')));
  assert.equal(saved.turns[0].videoPath, videoPath);
  assert.equal(saved.turns[0].origin, endpoint);
  assert.equal(saved.turns[0].preload, undefined);

  const card = document.createElement('figure');
  card.dataset.image = image;
  card.dataset.emotion = 'none';
  card.append(document.createElement('small'));
  window.requestAnimationFrame = () => 1;
  window.cancelAnimationFrame = () => {};
  for (const address of ['http://localhost:9000', 'https://172.16.0.10:8188']) {
    const other = floatClient(address);
    const replay = createLivingPlayer({ cards: new Map([['ada', card]]) }, other, assert.fail);
    const clock = () => ({ time: 0, paused: true, rate: 1 });
    replay.follow({}, saved.turns, clock);
    assert.equal(card.querySelector('video'), null);
    if (!other.loopback) {
      replay.follow({}, [{ speakerId: 'ada', image, emotion: 'none', filename, start: 0, duration: 1 }], clock);
      assert.equal(card.querySelector('video'), null);
    }
    replay.stop();
  }
});

test('cached only uses the selected FPS and never submits speech on cache misses', async t => {
  browser(t);
  const client = floatClient(endpoint);
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const path = new URL(url).pathname;
    requests.push([path, init.body?.get('fps')]);
    if (path === '/api/livingcast/info') return info();
    if (path === '/api/livingcast/render') return Response.json({ job_id: jobId(1) });
    if (path === '/api/view') return new Response(null, { status: 200 });
    return Response.json({ status: 'completed', video_url: jobPath(1) + '/video', video_path: storedPath });
  });
  const render = (fps, cachedOnly) => client.render(image, 'happy', buffer, signal(), null, { fps, cachedOnly });
  assert.equal(await render(15, true), null);
  assert.deepEqual(requests, []);
  assert.equal(await render(15, false), storedPath);
  assert.equal(await render(25, true), null);
  assert.equal(await render(15, true), storedPath);
  assert.deepEqual(requests, [['/api/livingcast/info', undefined], ['/api/livingcast/render', '15'],
    [jobPath(1), undefined], ['/api/view', undefined]]);
  await assert.rejects(render(60, false), /frame rate/);
});

test('audio first joins a late animation at the live audio position and updates a saved timeline after speech', async t => {
  browser(t);
  let tick, resolveRender;
  window.requestAnimationFrame = fn => { tick = fn; return 1; };
  window.cancelAnimationFrame = () => { tick = null; };
  const proto = window.HTMLMediaElement.prototype;
  Object.defineProperty(proto, 'readyState', { get: () => 4 });
  Object.defineProperty(proto, 'duration', { get: () => 1.25 });
  proto.load = proto.pause = () => {};
  proto.play = async function () { this.dispatchEvent(new window.Event('playing')); };
  const client = floatClient(endpoint);
  const options = [];
  client.render = async (...args) => {
    const { onSubmitted, ...settings } = args.at(-1);
    options.push(settings);
    onSubmitted();
    return new Promise(resolve => { resolveRender = resolve; });
  };
  const card = document.createElement('figure');
  card.dataset.image = image;
  card.dataset.emotion = 'happy';
  card.append(document.createElement('small'));
  const stage = { cards: new Map([['a', card]]), status: {}, progress: {} };
  const player = createLivingPlayer(stage, client, assert.fail);
  const performance = livingPerformance({ chatId: 'chat', signal: signal(), stage, player, client,
    mode: 'audio', fps: 12, portraits: new Map([['a', { name: 'Ada', image, emotion: 'happy' }]]), notice: assert.fail });
  const context = { state: 'running', currentTime: 2 };
  const first = await performance.prepare('a', buffer);
  const finish = performance.start(first, context, 2);
  assert.equal(card.querySelector('video'), null);
  resolveRender(storedPath);
  await new Promise(resolve => setImmediate(resolve));
  context.currentTime += .75;
  tick();
  const video = card.querySelector('video');
  assert.equal(video.currentTime, .75);
  assert(!video.hidden && video.muted);
  finish();
  const second = await performance.prepare('a', buffer);
  const end = performance.start(second, context, context.currentTime);
  end();
  performance.save({ id: 'm', swipe_id: 0 }, { swipe_id: 0, audio: { id: 'saved' } });
  const saved = () => JSON.parse(window.localStorage.getItem(livingTimelineKey('chat', 'saved'))).turns;
  assert.equal(saved()[0].videoPath, storedPath);
  assert.equal(saved()[1].videoPath, undefined);
  const later = storedPath.replace('dddd', 'aaaa');
  resolveRender(later);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(options, Array(2).fill({ fps: 12, cachedOnly: false }));
  assert.equal(saved()[1].videoPath, later);
  assert.equal(saved()[1].start, 1.25);
  assert.equal(card.querySelector('video'), null);
});
