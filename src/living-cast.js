import { FLOAT_EMOTIONS, floatClient, floatOrigin } from './living-cast-comfy.js';
import { createLivingPlayer, livingPerformance, observeLivingReplay } from './living-cast-player.js';

const livingDefault = 'http://127.0.0.1:8188';
const livingKey = id => 'sce:living:settings:' + id;
function livingPrefs(chatId) {
  let data;
  try { data = JSON.parse(window.localStorage.getItem(livingKey(chatId))); } catch { /* Disabled by default. */ }
  let origin = livingDefault;
  try { origin = floatOrigin(data?.origin); } catch { data = null; }
  return { origin, enabled: data?.enabled === true, size: [144, 208, 288, 512].includes(data?.size) ? data.size : 208,
    portraits: Array.isArray(data?.portraits) ? data.portraits : [] };
}

export function createLivingCast(ctx, { element, button, control }) {
  const details = element('details', 'sce-details sce-cast-settings');
  const body = element('div', 'sce-details-body');
  details.append(element('summary', '', 'Living Cast'), body);

  let chatId, available = false, roster = [], prefs = livingPrefs(null), currentKey, session, operation;
  const master = control('switch', body, 'Animate portraits on this device', false, {}, value => change({ enabled: value }));
  body.append(element('div', 'sce-hint', 'Choose a square portrait for each speaker you want to animate. Local ComfyUI keeps portraits and silent clips. Speech is sent for rendering without saving a WAV.'));
  const content = element('div', 'sce-details-body');
  const server = element('input', 'sce-control');
  server.type = 'url';
  server.setAttribute('aria-label', 'Local ComfyUI URL');
  const label = element('label', 'sce-field', 'Local ComfyUI URL');
  label.append(server);
  content.append(label);
  const actions = element('div', 'sce-actions');
  content.append(actions);
  const check = button(actions, 'Check connection', () => {
    if (applyServer()) void run('Checking Living Cast…', async (client, signal) => {
      const capabilities = await client.check(signal);
      return capabilities.video_path ? 'Connected. Living Cast is ready for saved replay.'
        : 'Connected. Update ComfyUI-LivingCast for replay after job links expire.';
    });
  });
  const size = control('select', content, 'Portrait size', '208', {
    options: [144, 208, 288, 512].map(n => ({ value: String(n), label: n + ' px' })),
  }, value => change({ size: Number(value) }));
  const info = element('div', 'sce-hint');
  info.setAttribute('aria-live', 'polite');
  const rows = element('div', 'sce-living-rows');
  content.append(element('div', 'sce-hint', 'For cross-origin access, start ComfyUI with --enable-cors-header ' + window.location.origin), info, rows);
  body.append(content);
  server.addEventListener('change', applyServer);
  function applyServer() {
    try {
      const origin = floatOrigin(server.value.trim());
      if (origin !== prefs.origin) change({ origin, portraits: [] });
      return true;
    } catch (error) { info.textContent = error.message; return false; }
  }
  function notice(text) {
    info.textContent = text;
    if (session) session.stage.status.textContent = text;
  }

  async function run(text, task) {
    operation?.abort();
    const controller = operation = new AbortController();
    check.disabled = true;
    notice(text);
    try {
      const result = await task(floatClient(prefs.origin), controller.signal);
      if (!controller.signal.aborted) notice(result);
    } catch (error) {
      if (!controller.signal.aborted) notice(error.message + ' Check the local URL, browser permissions and ComfyUI origin.');
    } finally {
      if (operation === controller) { operation = null; check.disabled = false; }
    }
  }

  function change(patch) {
    prefs = { ...prefs, ...patch };
    redraw();
    try { window.localStorage.setItem(livingKey(chatId), JSON.stringify(prefs)); }
    catch { notice('Browser storage unavailable. These settings will only last until you leave this chat.'); }
  }

  function assign(id, image, emotion) {
    const portraits = prefs.portraits.filter(p => p && p.id !== id);
    if (image) portraits.push({ id, image, emotion });
    change({ portraits });
  }

  function portraitRow(person, client, assigned) {
    const row = element('div', 'sce-living-person');
    const thumb = element('div', 'sce-living-thumb', person.name.slice(0, 1));
    if (assigned) {
      const image = element('img');
      image.alt = ''; image.src = client.mediaUrl(assigned.image, true);
      thumb.replaceChildren(image);
    }
    const options = element('div', 'sce-living-choice');
    options.append(element('strong', '', person.name));
    const choose = element('div', 'sce-actions');
    const file = element('input');
    file.hidden = true; file.type = 'file'; file.accept = 'image/png,image/jpeg,image/webp';
    file.setAttribute('aria-label', 'Portrait for ' + person.name);
    file.addEventListener('change', () => {
      const selection = file.files?.[0];
      file.value = '';
      if (selection) void run('Uploading portrait…', async (service, signal) => {
        const image = await service.portrait(selection, signal);
        signal.throwIfAborted();
        assign(person.id, image, assigned?.emotion ?? 'none');
        return 'Portrait ready.';
      });
    });
    button(choose, assigned ? 'Change' : 'Choose portrait', () => file.click()).setAttribute('aria-label', 'Choose portrait for ' + person.name);
    if (assigned) {
      button(choose, 'Remove', () => assign(person.id)).setAttribute('aria-label', 'Remove portrait for ' + person.name);
      const emotion = element('select', 'sce-control');
      emotion.setAttribute('aria-label', 'FLOAT expression for ' + person.name);
      for (const value of FLOAT_EMOTIONS) {
        const option = element('option', '', value === 'none' ? 'From speech' : value[0].toUpperCase() + value.slice(1));
        option.value = value; emotion.append(option);
      }
      emotion.value = assigned.emotion;
      emotion.addEventListener('change', () => assign(person.id, assigned.image, emotion.value));
      options.append(emotion);
    }
    options.append(choose, file); row.append(thumb, options); rows.append(row);
  }

  function createStage(client, portraits) {
    const pixels = Math.min(prefs.size, Math.max(100, window.innerWidth - 48));
    const width = pixels + 20;
    const height = Math.min(Math.max(160, window.innerHeight - 110), 56 + portraits.size * (pixels + 8));
    const widget = ctx.ui.createFloatWidget({ width, height, chromeless: true, snapToEdge: true, tooltip: 'Living Cast',
      persistGeometry: 'sce-living-cast', initialPosition: { x: Math.max(10, window.innerWidth - width - 24), y: 64 } });
    // Lumiverse restores both coordinates and dimensions when a widget was dragged.
    // Keep its position but honor the current cast count and selected size.
    widget.setSize?.(width, height);
    const root = element('section', 'sce-living-stage');
    const header = element('header');
    const status = element('span');
    status.setAttribute('aria-live', 'polite');
    header.append(element('strong', '', 'Living Cast'), status);
    const skip = element('button', 'sce-button', 'Use audio now');
    skip.type = 'button';
    header.append(skip);
    skip.hidden = true;
    const list = element('div', 'sce-living-gallery');
    const cards = new Map();
    for (const [id, item] of portraits) {
      const card = element('figure');
      card.dataset.image = item.image;
      card.dataset.emotion = item.emotion;
      const image = element('img');
      image.alt = item.name;
      image.addEventListener('error', () => { status.textContent = 'Portrait unavailable. Check ComfyUI.'; });
      image.src = client.mediaUrl(item.image, true);
      const caption = element('figcaption');
      caption.append(element('strong', '', item.name), element('small', '', 'Idle'));
      card.append(image, caption); list.append(card); cards.set(id, card);
    }
    root.append(header, list); widget.root.append(root);
    const lifecycle = new AbortController();
    const stage = { cards, status, skip, signal: lifecycle.signal };
    const player = createLivingPlayer(stage, client, notice);
    const unsubscribe = observeLivingReplay(chatId, player, ctx);
    return { stage, player, client, portraits,
      destroy() { lifecycle.abort(); unsubscribe(); player.stop(); widget.destroy(); } };
  }

  function teardown() {
    operation?.abort(); operation = null; check.disabled = false;
    if (session) { session.destroy(); session = null; }
  }
  function redraw() {
    teardown();
    info.textContent = '';
    master.set(prefs.enabled); master.disable(!available);
    size.set(String(prefs.size));
    server.value = prefs.origin;
    content.hidden = !available || !prefs.enabled;
    rows.replaceChildren();
    if (content.hidden) return;
    const client = floatClient(prefs.origin), portraits = new Map();
    for (const person of roster) {
      let entry = prefs.portraits.find(p => p?.id === person.id);
      if (entry) {
        try { client.mediaUrl(entry.image, true); } catch { entry = null; }
      }
      portraitRow(person, client, entry);
      if (entry) portraits.set(person.id, { ...entry, name: person.name });
    }
    if (!portraits.size) return;
    try { session = createStage(client, portraits); }
    catch { notice('Living Cast needs UI Panels permission and floating widget support.'); }
  }
  return {
    details,
    update(id, enabled, characters) {
      const next = characters.filter(p => ['main', 'npc'].includes(p.role)).map(({ id, name }) => ({ id, name }));
      next.push({ id: '@narrator', name: 'Narrator' });
      const key = JSON.stringify([id, enabled, next]);
      if (currentKey === key) return;
      currentKey = key;
      if (chatId !== id) { prefs = livingPrefs(id); details.open = false; }
      chatId = id; available = enabled; roster = next;
      redraw();
    },
    begin(signal) {
      if (!session) return null;
      const { stage } = session;
      notice('');
      // A tracker refresh can change the roster mid-reply. Detach the gallery
      // without interrupting Cast Voices or attaching stale media to the new cast.
      signal = AbortSignal.any([signal, stage.signal]);
      signal.addEventListener('abort', () => { stage.status.textContent = ''; }, { once: true });
      return livingPerformance({ ...session, chatId, signal, notice });
    },
    messageChanged(type, payload) { session?.player.stopReplay(payload.messageId ?? payload.message?.id); },
    destroy: teardown,
  };
}
