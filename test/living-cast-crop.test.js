import assert from 'node:assert/strict';
import test from 'node:test';
import { portraitSquare, resizePortrait, decodePortrait } from '../src/living-cast-crop.js';
import { livingImageBrowser, livingQuickGen } from '../src/living-cast-image-browser.js';

test('crop stays inside the original and each corner anchors its opposite', () => {
  assert.deepEqual(portraitSquare(1200, 800, 500, -20, 960), { x: 400, y: 0, side: 800 });
  assert.deepEqual(portraitSquare(800, 1200, -30, 1000, 470), { x: 0, y: 730, side: 470 });
  const start = { x: 200, y: 100, side: 400 };
  for (const corner of ['nw', 'ne', 'sw', 'se']) {
    const w = corner.endsWith('w'), n = corner.startsWith('n');
    for (const delta of [-1000, -20, 0, 90, 1000]) {
      const rect = resizePortrait(900, 720, start, corner, w ? -delta : delta, n ? -delta : delta, 64);
      assert.equal(rect.side, Math.min(w ? 600 : 700, n ? 500 : 620, Math.max(64, 400 + delta)));
      assert.equal(w ? rect.x + rect.side : rect.x, w ? 600 : 200);
      assert.equal(n ? rect.y + rect.side : rect.y, n ? 500 : 100);
    }
  }
});

test('invalid and oversized files are refused before decoding', async () => {
  for (const file of [{ type: 'image/png', size: 0 }, { type: 'image/jpeg', size: 16777217 }, { type: 'image/svg+xml', size: 42 }]) {
    await assert.rejects(decodePortrait(file, new AbortController().signal), /PNG, JPEG or WebP/);
  }
});

test('picker matches requests, rejects external references, cancels and releases all listeners', async t => {
  const listeners = new Map(), requests = [];
  const events = {
    on(name, fn) { listeners.set(name, fn); return () => listeners.delete(name); },
    emit(name, payload) { requests.push({ name, payload }); },
  };
  const picker = livingImageBrowser({ events }, () => {});
  const base = { version: 1, provider: 'image_browser' };
  listeners.get('image_browser:picker:availability')({ ...base, available: true, requesters: ['story_continuity_engine'] });
  const reply = listeners.get('image_browser:picker:result');
  const controller = new AbortController();
  let fetches = 0;
  t.mock.method(globalThis, 'fetch', () => fetches++);
  const selected = picker.pick(controller.signal);
  const request = requests.at(-1).payload;
  reply({ ...base, ...request, status: 'opened' });
  reply({ ...base, ...request, status: 'cancelled', requester: 'quick_gen' });
  reply({ ...base, ...request, status: 'cancelled', requestId: 'late' });
  reply({ ...base, ...request, status: 'selected', imageId: 'a', url: 'https://example.com/api/v1/images/a' });
  await assert.rejects(selected, /Invalid Image Browser/);
  assert.equal(fetches, 0);
  const second = picker.pick(controller.signal);
  controller.abort();
  await assert.rejects(second, { name: 'AbortError' });
  assert.equal(requests.at(-1).name, 'image_browser:picker:cancel');
  picker.destroy();
  assert.equal(listeners.size, 0);
});

test('QuickGen can return an edited reference prompt without a library image ID', async t => {
  const listeners = new Map();
  let request;
  const picker = livingQuickGen({ events: {
    on(name, fn) { listeners.set(name, fn); return () => listeners.delete(name); },
    emit(name, data) { request = data; },
  } }, () => {});
  t.after(() => picker.destroy());
  const base = { version: 1, provider: 'quick_gen', requesters: ['story_continuity_engine'] };
  listeners.get('quick_gen:portrait:availability')({ ...base, available: true });
  t.mock.method(globalThis, 'fetch', async url => {
    assert.equal(url, '/api/v1/images/generated');
    return new Response('image');
  });
  const reference = { prompt: 'Keep the freckles', connectionId: 'local', workflowId: 'portrait' };
  const pending = picker.pick(new AbortController().signal, { chatId: 'chat' });
  listeners.get('quick_gen:portrait:result')({ ...base, ...request, status: 'selected', imageId: 'generated',
    reference: { ...reference, filename: 'ignored.png' }, editedPrompt: 'Character draft' });
  const result = await pending;
  assert.deepEqual(result.reference, reference);
  assert.equal(result.editedPrompt, 'Character draft');
});
