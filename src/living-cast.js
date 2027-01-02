import { livingImageBrowser, livingQuickGen, livingPortraitPrompt } from './living-cast-image-browser.js';
import { decodePortrait, portraitCrop } from './living-cast-crop.js';
import { LIVING_FPS, floatClient, floatOrigin } from './living-cast-comfy.js';
import { displayLivingPortrait, livingExpressionSession, livingPortraitControls, livingPortraitMode } from './living-cast-expressions.js';
import { createLivingPlayer, livingPerformance, observeLivingReplay } from './living-cast-player.js';

const livingDefault = 'http://127.0.0.1:8188';
const livingKey = id => 'sce:living:settings:' + id;
const livingSizes = [144, 208, 288, 512];
const livingQueueSizes = [2, 3, 4, 5, 6];
const livingModes = {
  sync: ['Synchronized', 'Wait for each animation before starting its line.'],
  audio: ['Audio first', 'Start speech immediately. Animations join in sync when ready.'],
  cached: ['Cached only', 'Use existing clips or still portraits. No new animations are rendered.'],
};
const livingDefaults = { names: true, highlight: true, scroll: true, speakerOnly: false,
  hideIdle: false, preloadNext: true, showProgress: true, optionsCollapsed: false };
export function livingPrefs(chatId) {
  let data;
  try { data = JSON.parse(window.localStorage.getItem(livingKey(chatId))); } catch { /* Disabled by default. */ }
  let origin = livingDefault;
  try { origin = floatOrigin(data?.origin); } catch { data = null; }
  const flags = { ...livingDefaults };
  for (const key of Object.keys(flags)) if (typeof data?.[key] === 'boolean') flags[key] = data[key];
  return { ...flags, origin, enabled: data?.enabled === true, size: livingSizes.includes(data?.size) ? data.size : 208,
    fps: LIVING_FPS.includes(data?.fps) ? data.fps : 25,
    preloadPassages: livingQueueSizes.includes(data?.preloadPassages) ? data.preloadPassages : 4,
    mode: typeof data?.mode === 'string' && Object.hasOwn(livingModes, data.mode) ? data.mode : 'sync',
    disabledSpeakers: Array.isArray(data?.disabledSpeakers) ? data.disabledSpeakers.filter(id => typeof id === 'string') : [],
    otherPortraits: data?.otherPortraits && typeof data.otherPortraits === 'object' ? data.otherPortraits : {},
    portraits: Array.isArray(data?.portraits) ? data.portraits : [] };
}

export function createLivingCast(ctx, { fields, element, button, control }) {
  const details = element('details', 'sce-details sce-cast-settings');
  const body = element('div', 'sce-details-body');
  details.append(element('summary', '', 'Living Cast'), body);

  let chatId, available = false, roster = [], characters = [], prefs = livingPrefs(null), currentKey, session, operation;
  const master = control('switch', body, 'Enable Living Cast on this device', false, {}, value => change({ enabled: value }));
  const animationHint = 'Choose a portrait for each speaker. ComfyUI keeps portraits, expressions and silent clips. Only animation sends speech to ComfyUI.';
  const masterHint = element('div', 'sce-hint', animationHint);
  body.append(masterHint);
  const content = element('div', 'sce-details-body');
  const server = element('input', 'sce-control');
  server.type = 'url';
  server.setAttribute('aria-label', 'ComfyUI URL');
  const label = element('label', 'sce-field', 'ComfyUI URL');
  label.append(server, element('span', 'sce-hint', 'Supports localhost and private LAN IP addresses.'));
  content.append(label);
  const actions = element('div', 'sce-actions');
  content.append(actions);
  const check = button(actions, 'Check connection', () => {
    if (applyServer()) void run('Checking Living Cast…', async (client, signal) => {
      const capabilities = await client.check(signal);
      const message = capabilities.video_path ? 'Connected. Living Cast is ready for saved replay.'
        : 'Connected. Update ComfyUI-LivingCast in ComfyUI Manager to replay animations after job links expire.';
      return message + (capabilities.expression ? ' Expressions supported.' : ' Update ComfyUI-LivingCast for expressions.');
    });
  });
  const info = element('div', 'sce-hint');
  info.setAttribute('aria-live', 'polite');
  content.append(element('div', 'sce-hint', 'For cross-origin access, start ComfyUI with --enable-cors-header ' + window.location.origin), info);
  fields.append(details);
  const manage = button(fields, 'Manage Living Cast', openSettings);
  manage.disabled = true;
  manage.setAttribute('aria-label', 'Manage Living Cast');
  manage.setAttribute('aria-haspopup', 'dialog');
  let modal, openedFromWidget;
  const settings = element('div', 'sce-living-settings');
  const preferences = element('details', 'sce-living-options');
  const summary = element('summary', '', 'Display and Playback');
  const columns = element('div', 'sce-living-columns');
  preferences.append(summary, columns);
  settings.append(preferences);
  preferences.addEventListener('toggle', () => {
    const collapsed = !preferences.open;
    if (!chatId || prefs.optionsCollapsed === collapsed) return;
    prefs.optionsCollapsed = collapsed;
    store();
  });
  function section(parent, title) {
    const group = element('section', 'sce-living-group');
    group.append(element('h3', '', title));
    parent.append(group);
    return group;
  }
  const display = section(columns, 'Display'), playback = section(columns, 'Playback'), portraits = section(settings, 'Portraits');
  const flags = new Map();
  function checkbox(group, key, title) {
    const label = element('label', 'sce-check');
    const input = element('input', 'sce-cast-checkbox');
    input.type = 'checkbox';
    input.addEventListener('change', () => configure({ [key]: input.checked }));
    flags.set(key, input);
    label.append(input, title);
    group.append(label);
  }
  // This form is detached between openings. Lumiverse releases mounted
  // components outside live panels, so keep its selects in the form itself.
  function select(group, title, options, onChange) {
    const label = element('label', 'sce-field', title);
    const input = element('select', 'sce-control');
    input.setAttribute('aria-label', title);
    for (const [value, text] of options) {
      const option = element('option', '', text);
      option.value = String(value);
      input.append(option);
    }
    input.addEventListener('change', () => onChange(input.value));
    label.append(input);
    group.append(label);
    return input;
  }
  const size = select(display, 'Portrait size', livingSizes.map(n => [n, n + ' px']),
    value => configure({ size: Number(value) }));
  checkbox(display, 'names', 'Show character names');
  checkbox(display, 'highlight', 'Highlight active speaker');
  checkbox(display, 'scroll', 'Automatically scroll to speaker');
  checkbox(display, 'speakerOnly', 'Show active speaker only');
  checkbox(display, 'hideIdle', 'Hide gallery when idle');
  display.append(element('div', 'sce-hint', 'To keep expressions visible after speech, leave both visibility filters off.'));
  const fps = select(playback, 'Frame rate', LIVING_FPS.map(n => [n, n + ' FPS']),
    value => configure({ fps: Number(value) }));
  const mode = select(playback, 'Playback mode', Object.entries(livingModes).map(([value, [label]]) => [value, label]),
    value => configure({ mode: value }));
  const hint = element('div', 'sce-hint');
  playback.append(hint);
  checkbox(playback, 'preloadNext', 'Preload next animation');
  const queueSize = select(playback, 'Preload queue size', livingQueueSizes.map(n => [n, n]),
    value => configure({ preloadPassages: Number(value) }));
  queueSize.parentElement.classList.add('sce-queue-size');
  playback.append(element('div', 'sce-hint', 'How many speech passages to prepare ahead. Larger queues use more memory.'));
  checkbox(playback, 'showProgress', 'Show rendering progress');
  const feedback = element('div', 'sce-hint');
  feedback.setAttribute('aria-live', 'polite');
  const rows = element('div', 'sce-living-rows');
  const browserHint = element('div', 'sce-hint');
  const generateHint = element('div', 'sce-hint');
  let browser, quickGen, edit, expressions;
  const portraitControls = [];
  function expressionDialog(open) {
    expressions?.close();
    expressions = open ? livingExpressionSession(floatClient(prefs.origin)) : null;
    for (const update of portraitControls) update(expressions);
  }
  function pickerStatus(hint, selector, description, reason) {
    hint.textContent = reason;
    for (const trigger of rows.querySelectorAll(selector)) {
      trigger.disabled = Boolean(reason);
      trigger.parentElement.title = trigger.title = reason || description;
      trigger.setAttribute('aria-description', trigger.title);
    }
  }
  const browserStatus = reason => pickerStatus(browserHint, '.sce-browse', 'Browse your Lumiverse image library', reason);
  const generateStatus = reason => pickerStatus(generateHint, '.sce-generate', 'Review a portrait prompt in QuickGen', reason);
  const speakerHint = 'Expression shows a still throughout speech. Animation + Expression returns to that still after each line. Turn off a portrait to keep just the voice.';
  const switchHint = element('div', 'sce-hint', speakerHint);
  const dialogueHint = element('div', 'sce-hint sce-dialogue-hint');
  portraits.append(switchHint, dialogueHint, generateHint, browserHint, feedback, rows);
  const footer = element('div', 'sce-actions');
  footer.append(element('span', 'sce-hint', 'Apply new expressions before closing. Other changes save automatically.'));
  button(footer, 'Done', () => closeSettings(), true);
  settings.append(footer);
  body.append(content);
  function showLivingDialog(title, content, persistent = false) {
    const previous = modal;
    const dialog = ctx.ui.showModal({ title, width: 680, maxHeight: 720, persistent });
    modal = dialog;
    dialog.onDismiss(() => { if (modal === dialog) closeSettings(false); });
    dialog.root.append(content);
    previous?.dismiss();
  }
  function openSettings(event) {
    if (modal || manage.disabled) return;
    openedFromWidget = event.currentTarget !== manage;
    // The widget already has a connected stage. Leave unfinished URL edits in the drawer.
    if (!openedFromWidget && !applyServer()) {
      details.open = true;
      server.focus();
      return;
    }
    if (ctx.ui.showModal) {
      showLivingDialog('Manage Living Cast', settings);
    } else {
      const root = element('section', 'sce-cast-library-inline');
      manage.after(root);
      modal = { root, dismiss: () => root.remove() };
      root.append(settings);
    }
    quickGen = livingQuickGen(ctx, generateStatus);
    browser = livingImageBrowser(ctx, browserStatus);
    expressionDialog(true);
    syncSettings();
    summary.focus({ preventScroll: true });
  }
  function closeSettings(dismiss = true) {
    if (!modal) return;
    const dialog = modal;
    modal = null;
    expressionDialog(false);
    cancelPortrait();
    quickGen?.destroy();
    quickGen = null;
    browser?.destroy();
    browser = null;
    settings.remove();
    if (dismiss) dialog.dismiss();
    // Changing a portrait can replace the widget while this dialog is open.
    const trigger = openedFromWidget && session?.gear.isConnected ? session.gear : manage;
    if (!content.hidden) trigger.focus({ preventScroll: true });
  }
  function syncSettings() {
    size.value = String(prefs.size);
    fps.value = String(prefs.fps);
    queueSize.value = String(prefs.preloadPassages);
    queueSize.disabled = !prefs.preloadNext;
    mode.value = prefs.mode;
    hint.textContent = livingModes[prefs.mode][1];
    for (const [key, input] of flags) input.checked = prefs[key];
    flags.get('scroll').disabled = prefs.speakerOnly;
    flags.get('showProgress').disabled = prefs.mode === 'cached';
  }
  function configure(patch) {
    prefs = { ...prefs, ...patch };
    syncSettings();
    session?.refresh();
    store();
  }
  server.addEventListener('change', applyServer);
  function applyServer() {
    let origin;
    try {
      origin = floatOrigin(server.value.trim());
    } catch (error) {
      operation?.abort();
      server.setAttribute('aria-invalid', 'true');
      info.textContent = error.message + ' Still using ' + prefs.origin + '.';
      return false;
    }
    if (server.hasAttribute('aria-invalid')) info.textContent = '';
    server.removeAttribute('aria-invalid');
    server.value = origin;
    if (origin === prefs.origin) return true;
    // Keep the active list in its original slot for existing installations.
    const otherPortraits = { ...prefs.otherPortraits };
    const portraits = otherPortraits[origin];
    delete otherPortraits[origin];
    if (prefs.portraits.length) otherPortraits[prefs.origin] = prefs.portraits;
    change({ origin, portraits: Array.isArray(portraits) ? portraits : [], otherPortraits });
    return true;
  }
  function settingsNotice(text) {
    info.textContent = feedback.textContent = text;
  }

  async function run(text, task, output = info) {
    operation?.abort();
    const controller = operation = new AbortController();
    check.disabled = true;
    output.textContent = text;
    try {
      const result = await task(floatClient(prefs.origin), controller.signal);
      if (!controller.signal.aborted) output.textContent = result;
    } catch (error) {
      if (!controller.signal.aborted) output.textContent = error.message + ' Check the ComfyUI URL, listening address, CORS and browser network permissions.';
    } finally {
      if (operation === controller) { operation = null; check.disabled = false; }
    }
  }

  function change(patch) {
    prefs = { ...prefs, ...patch };
    redraw();
    store();
  }

  function store() {
    try { window.localStorage.setItem(livingKey(chatId), JSON.stringify(prefs)); }
    catch { settingsNotice('Browser storage unavailable. These settings will only last until you leave this chat.'); }
  }

  function assign(id, image, previous) {
    const portraits = prefs.portraits.filter(p => p && p.id !== id);
    if (image) {
      // Replacing a still-only portrait must not opt that speaker into speech uploads.
      const next = { id, image, emotion: previous?.emotion ?? 'none' };
      if (previous?.portraitMode) next.portraitMode = livingPortraitMode(previous);
      if (previous?.expressionSource === 'dialogue') next.expressionSource = 'dialogue';
      portraits.push(next);
    }
    change({ portraits });
  }

  function cancelPortrait() {
    if (!edit) return;
    const { controller, trigger, editor, cropDialog } = edit;
    edit = null;
    controller.abort();
    editor?.remove();
    if (!modal) return;
    if (editor) {
      if (cropDialog) {
        try { showLivingDialog('Manage Living Cast', settings); }
        catch { /* Restore settings in the current host if the modal limit is reached. */ }
      }
      if (settings.parentElement !== modal.root) {
        modal.root.append(settings);
        modal.setTitle?.('Manage Living Cast');
      }
    }
    feedback.textContent = '';
    trigger.focus();
  }

  function usePortrait(person, assigned, image) {
    cancelPortrait();
    if (assigned?.image !== image) assign(person.id, image, assigned);
    feedback.textContent = 'Portrait ready for ' + person.name + '.';
    uploadButtons.get(person.id)?.focus();
  }

  async function openSavedPortraits(person, assigned, trigger, client) {
    if (!modal || edit) return;
    const controller = new AbortController();
    const { signal } = controller;
    const editor = element('section', 'sce-saved-portraits');
    edit = { controller, trigger, editor };
    const status = element('div', 'sce-hint', 'Loading saved portraits…');
    status.setAttribute('role', 'status');
    status.tabIndex = -1;
    const grid = element('div', 'sce-saved-grid');
    grid.setAttribute('role', 'radiogroup');
    grid.setAttribute('aria-label', 'Saved portraits for ' + person.name);
    const actions = element('div', 'sce-actions');
    button(actions, 'Cancel', cancelPortrait);
    const use = button(actions, 'Use portrait', () => {
      const selected = grid.querySelector('input:checked');
      if (selected && !signal.aborted) usePortrait(person, assigned, selected.value);
    }, true);
    use.disabled = true;
    editor.append(status, grid, actions);
    settings.replaceWith(editor);
    modal.setTitle?.('Saved Portraits — ' + person.name);
    status.focus();
    try {
      const names = await client.savedPortraits(signal);
      if (signal.aborted) return;
      status.textContent = names.length ? 'Choose a portrait for ' + person.name + '. Newest first.'
        : 'No saved portraits yet. Use Upload or Image Browser to add one.';
      for (const [index, name] of names.entries()) {
        const tile = element('label');
        const radio = element('input');
        radio.type = 'radio';
        radio.name = 'sce-saved-portrait';
        radio.value = name;
        radio.disabled = true;
        radio.setAttribute('aria-label', 'Portrait ' + (index + 1) + (name === assigned?.image ? ' (current)' : ''));
        radio.addEventListener('change', () => { use.disabled = false; });
        const image = element('img');
        image.alt = '';
        image.loading = 'lazy';
        image.referrerPolicy = 'no-referrer';
        image.addEventListener('load', () => { radio.disabled = false; });
        image.addEventListener('error', () => {
          tile.remove();
          if (!grid.childElementCount) status.textContent = 'Could not load the saved portraits. Check ComfyUI.';
        });
        image.src = client.mediaUrl(name, true);
        tile.append(image, radio);
        grid.append(tile);
      }
    } catch (error) {
      if (!signal.aborted) status.textContent = 'Could not load saved portraits. ' + error.message;
    }
  }

  function preparePortrait(person, assigned, trigger, source, localFile) {
    if (!modal || edit) return;
    const controller = new AbortController();
    const { signal } = controller;
    const current = edit = { controller, trigger };
    const generated = source === 'generate';
    const review = { chatId, name: person.name };
    if (assigned?.image) review.assignment = { origin: prefs.origin, image: assigned.image, name: person.name };
    let bitmapController;
    signal.addEventListener('abort', () => bitmapController?.abort(), { once: true });

    async function load() {
      if (current.loading || signal.aborted) return;
      current.loading = true;
      let next;
      try {
        let file = localFile, result;
        if (generated) {
          feedback.textContent = 'Opening QuickGen…';
          review.prompt = livingPortraitPrompt(characters.find(char => char.id === person.id));
          result = await quickGen.pick(signal, review);
          file = result?.file;
        } else if (!file) {
          feedback.textContent = 'Opening Image Browser…';
          file = await browser.pick(signal);
        }
        signal.throwIfAborted();
        if (!file) {
          if (!current.editor) cancelPortrait();
          return;
        }
        feedback.textContent = 'Reading portrait…';
        // Keep the previous crop available if a second review is cancelled.
        next = new AbortController();
        const bitmapSignal = AbortSignal.any([signal, next.signal]);
        const bitmap = await decodePortrait(file, bitmapSignal);
        bitmapSignal.throwIfAborted();
        const editor = portraitCrop(bitmap, { element, button, cancel: cancelPortrait, signal: bitmapSignal,
          regenerate: generated ? load : undefined,
          async save(blob) {
            const image = await floatClient(prefs.origin).portrait(blob, bitmapSignal);
            bitmapSignal.throwIfAborted();
            usePortrait(person, assigned, image);
          },
        });
        if (!current.editor && ctx.ui.showModal) {
          // The host fixes backdrop behavior when it creates the modal.
          showLivingDialog('Crop portrait — ' + person.name, editor, true);
          current.cropDialog = true;
        } else {
          (current.editor ?? settings).replaceWith(editor);
        }
        // Commit both drafts only when the new crop can replace the old one.
        if (result) {
          review.editedPrompt = result.editedPrompt;
          if (result.reference) review.reference = result.reference;
          else delete review.reference;
        }
        bitmapController?.abort();
        bitmapController = next;
        next = null;
        current.editor = editor;
        editor.querySelector('.sce-crop-box').focus();
      } catch (error) {
        next?.abort();
        if (signal.aborted) return;
        if (current.editor) throw error;
        cancelPortrait();
        feedback.textContent = error.message;
      } finally {
        current.loading = false;
      }
    }
    void load();
  }

  const uploadButtons = new Map();
  function portraitRow(person, client, assigned) {
    const row = element('div', 'sce-living-person');
    const thumb = element('div', 'sce-living-thumb', person.name.slice(0, 1));
    if (assigned) {
      const image = element('img');
      image.alt = '';
      displayLivingPortrait(image, client, assigned);
      thumb.replaceChildren(image);
    }
    const options = element('div', 'sce-living-choice');
    const name = element('label', 'sce-living-name');
    const toggle = element('input', 'sce-living-switch');
    toggle.type = 'checkbox';
    toggle.setAttribute('role', 'switch');
    toggle.setAttribute('aria-label', 'Show portrait for ' + person.name);
    toggle.checked = !prefs.disabledSpeakers.includes(person.id);
    toggle.addEventListener('change', () => {
      prefs.disabledSpeakers = prefs.disabledSpeakers.filter(id => id !== person.id);
      if (!toggle.checked) prefs.disabledSpeakers.push(person.id);
      store();
      if (assigned) rebuildStage(client);
    });
    name.append(element('strong', '', person.name), toggle);
    options.append(name);
    const choose = element('div', 'sce-actions');
    if (person.role !== 'narrator') {
      const generateSlot = element('span', 'sce-browse-slot');
      const generate = button(generateSlot, 'Generate', () => preparePortrait(person, assigned, generate, 'generate'));
      generate.classList.add('sce-generate');
      generate.setAttribute('aria-label', 'Generate portrait for ' + person.name);
      generate.setAttribute('aria-haspopup', 'dialog');
      choose.append(generateSlot);
    }
    const file = element('input');
    file.hidden = true; file.type = 'file'; file.accept = 'image/png,image/jpeg,image/webp';
    file.setAttribute('aria-label', 'Portrait for ' + person.name);
    const upload = button(choose, 'Upload', () => file.click());
    uploadButtons.set(person.id, upload);
    upload.title = 'Choose an image from your device';
    upload.setAttribute('aria-label', 'Upload portrait for ' + person.name);
    file.addEventListener('change', () => {
      const selection = file.files?.[0];
      file.value = '';
      if (selection) void preparePortrait(person, assigned, upload, 'upload', selection);
    });
    const slot = element('span', 'sce-browse-slot');
    const browse = button(slot, 'Image Browser', () => preparePortrait(person, assigned, browse, 'browser'));
    browse.classList.add('sce-browse');
    browse.setAttribute('aria-label', 'Image Browser for ' + person.name);
    choose.append(slot);
    const saved = button(choose, 'Saved Portraits', () => openSavedPortraits(person, assigned, saved, client));
    saved.setAttribute('aria-label', 'Saved Portraits for ' + person.name);
    saved.title = 'Reuse a portrait saved on the selected ComfyUI server';
    if (assigned) {
      const remove = button(choose, 'Remove', () => assign(person.id));
      remove.title = 'Remove this portrait assignment';
      remove.setAttribute('aria-label', 'Remove portrait for ' + person.name);
      portraitControls.push(livingPortraitControls({ element, button, select, options, client, person, assigned,
        commit(patch) {
          Object.assign(assigned, patch);
          Object.assign(assignedPortraits.get(person.id), patch);
          if (patch.expressionSource === 'fixed' || patch.portraitMode === 'animation') session?.cancelExpressions?.(person.id);
          if (!patch.expressionSource) {
            displayLivingPortrait(thumb.firstChild, client, assigned);
            session?.stage.updatePortrait(person.id);
          }
          store();
        },
      }));
    }
    options.append(choose, file); row.append(thumb, options); rows.append(row);
  }

  function createStage(client, portraits) {
    let speaker = null, rendering = false;
    function dimensions() {
      const pixels = Math.min(prefs.size, Math.max(100, window.innerWidth - 48));
      const count = prefs.speakerOnly ? 1 : portraits.size;
      return { width: pixels + 20,
        height: Math.min(Math.max(160, window.innerHeight - 110), 56 + count * (pixels + 8)) };
    }
    const { width, height } = dimensions();
    const widget = ctx.ui.createFloatWidget({ width, height, chromeless: true, snapToEdge: true, tooltip: 'Living Cast',
      persistGeometry: 'sce-living-cast', initialPosition: { x: Math.max(10, window.innerWidth - width - 24), y: 64 } });
    const root = element('section', 'sce-living-stage');
    const header = element('header');
    const status = element('span');
    status.setAttribute('aria-live', 'polite');
    function notice(text) { status.textContent = status.title = text; }
    const progress = element('span');
    progress.setAttribute('aria-live', 'polite');
    const messages = element('div', 'sce-living-messages');
    messages.append(status, progress);
    const skip = element('button', 'sce-button');
    skip.type = 'button';
    const title = element('div', 'sce-living-title');
    const gear = element('button', 'sce-living-gear');
    gear.type = 'button';
    gear.title = 'Manage Living Cast';
    gear.setAttribute('aria-label', gear.title);
    gear.setAttribute('aria-haspopup', 'dialog');
    gear.innerHTML = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round" aria-hidden="true">
      <path d="M10.4 2h3.2l.6 2.5 1.6.7L18 3.9 20.1 6l-1.3 2.2.7 1.6 2.5.6v3.2l-2.5.6-.7 1.6 1.3 2.2-2.1 2.1-2.2-1.3-1.6.7-.6 2.5h-3.2l-.6-2.5-1.6-.7L6 20.1 3.9 18l1.3-2.2-.7-1.6-2.5-.6v-3.2l2.5-.6.7-1.6L3.9 6 6 3.9l2.2 1.3 1.6-.7Z"/>
      <circle cx="12" cy="12" r="3.4"/>
    </svg>`;
    gear.addEventListener('click', openSettings);
    title.append(element('strong', '', 'Living Cast'), gear);
    header.append(title, skip, messages);
    skip.hidden = true;
    const list = element('div', 'sce-living-gallery');
    const cards = new Map();
    function updatePortrait(id) {
      const card = cards.get(id);
      if (!card) return;
      const item = portraits.get(id);
      card.dataset.image = item.image;
      card.dataset.emotion = item.emotion;
      card.dataset.portraitMode = livingPortraitMode(item);
      displayLivingPortrait(card.querySelector('img'), client, item, notice);
    }
    for (const [id, item] of portraits) {
      const card = element('figure');
      const image = element('img');
      image.alt = item.name;
      const caption = element('figcaption');
      caption.append(element('strong', '', item.name), element('small', '', 'Idle'));
      card.append(image, caption); list.append(card); cards.set(id, card);
      updatePortrait(id);
    }
    root.append(header, list); widget.root.append(root);
    const lifecycle = new AbortController();
    let playing = false, replayPaused = false, generating = false, busy = false, visible;
    function updateMaster() {
      const active = generating || rendering || (playing && !replayPaused);
      if (busy === active || lifecycle.signal.aborted) return;
      busy = active;
      master.disable(!available || busy);
      for (const toggle of rows.querySelectorAll('.sce-living-switch')) toggle.disabled = busy;
      switchHint.textContent = busy ? 'Stop playback or pause replay and wait for rendering to finish to change speakers.' : speakerHint;
      masterHint.textContent = busy ? 'Living Cast is active. Stop playback or wait for it to finish before changing this setting.' : animationHint;
    }
    function updateVisibility() {
      const show = !prefs.hideIdle || playing || rendering;
      if (visible === show) return;
      visible = show;
      if (widget.setVisible) widget.setVisible(show);
      else widget.root.hidden = !show;
    }
    function updateCards() {
      for (const card of cards.values()) card.hidden = prefs.speakerOnly && card !== speaker;
      if (speaker && prefs.scroll && !prefs.speakerOnly && list.scrollHeight > list.clientHeight) {
        const bounds = speaker.getBoundingClientRect(), viewport = list.getBoundingClientRect();
        if (bounds.top < viewport.top || bounds.bottom > viewport.bottom) list.scrollTop += bounds.top - viewport.top - 3;
      }
    }
    function refresh() {
      const size = dimensions();
      widget.setSize?.(size.width, size.height);
      root.classList.toggle('sce-living-no-names', !prefs.names);
      root.classList.toggle('sce-living-no-highlight', !prefs.highlight);
      root.classList.toggle('sce-living-one', prefs.speakerOnly);
      progress.hidden = !prefs.showProgress;
      updateVisibility();
      updateCards();
    }
    const stage = { cards, status, progress, skip, updatePortrait, signal: lifecycle.signal,
      get preloadNext() { return prefs.preloadNext; },
      setGenerating(value) { generating = value; updateMaster(); },
      setPlaying(value, paused = false) { playing = value; replayPaused = paused; updateMaster(); updateVisibility(); },
      setRendering(value) { rendering = value; updateMaster(); updateVisibility(); },
      setSpeaker(card) { speaker = card; updateCards(); },
    };
    refresh();
    const player = createLivingPlayer(stage, client, notice);
    const unsubscribe = observeLivingReplay(chatId, player, ctx);
    return { stage, player, client, portraits, refresh, notice, gear,
      destroy() { lifecycle.abort(); unsubscribe(); player.stop(); widget.destroy(); } };
  }

  function teardown() {
    expressionDialog(false);
    portraitControls.length = 0;
    cancelPortrait();
    operation?.abort(); operation = null; check.disabled = false;
    if (session) { session.destroy(); session = null; }
  }
  const assignedPortraits = new Map();
  function rebuildStage(client) {
    session?.destroy();
    session = null;
    const active = new Map([...assignedPortraits].filter(([id]) => !prefs.disabledSpeakers.includes(id)));
    if (!active.size) return;
    try { session = createStage(client, active); }
    catch { settingsNotice('Living Cast needs UI Panels permission and floating widget support.'); }
  }
  function redraw() {
    teardown();
    info.textContent = feedback.textContent = '';
    master.set(prefs.enabled); master.disable(!available);
    masterHint.textContent = animationHint;
    switchHint.textContent = speakerHint;
    preferences.open = !prefs.optionsCollapsed;
    server.removeAttribute('aria-invalid');
    server.value = prefs.origin;
    manage.disabled = content.hidden = !available || !prefs.enabled;
    uploadButtons.clear();
    assignedPortraits.clear();
    rows.replaceChildren();
    const client = floatClient(prefs.origin);
    for (const [role, title] of [['main', 'Main characters'], ['npc', 'NPCs'], ['narrator', 'Narrator']]) {
      const people = roster.filter(person => person.role === role);
      if (!people.length) continue;
      if (!content.hidden) rows.append(element('h4', '', title));
      for (const person of people) {
        let entry = prefs.portraits.find(p => p?.id === person.id);
        if (entry) {
          try { client.mediaUrl(entry.image, true); } catch { entry = null; }
        }
        if (!content.hidden) portraitRow(person, client, entry);
        if (entry) assignedPortraits.set(person.id, { ...entry, name: person.name });
      }
    }
    const count = assignedPortraits.size;
    manage.textContent = 'Manage Living Cast' + (count ? ' · ' + count + (count === 1 ? ' portrait' : ' portraits') : '');
    if (content.hidden) { closeSettings(); return; }
    if (modal) expressionDialog(true);
    browserStatus(browserHint.textContent);
    generateStatus(generateHint.textContent);
    rebuildStage(client);
  }
  const unsubscribeFork = ctx.events.on('CHAT_FORKED', payload => {
    const { sourceChatId, forkedChatId } = payload ?? {};
    if (typeof sourceChatId !== 'string' || !sourceChatId || typeof forkedChatId !== 'string' || !forkedChatId || sourceChatId === forkedChatId) return;
    // Snapshot only the immediate parent's settings. Replay timelines stay with their chat.
    try {
      const target = livingKey(forkedChatId);
      if (window.localStorage.getItem(target) !== null) return;
      const saved = window.localStorage.getItem(livingKey(sourceChatId));
      if (!saved) return;
      window.localStorage.setItem(target, saved);
    } catch {
      if (chatId === forkedChatId) settingsNotice('Browser storage unavailable. Living Cast settings could not be copied.');
      return;
    }
    // The chat switch can arrive before the fork notification.
    if (chatId === forkedChatId) {
      prefs = livingPrefs(chatId);
      redraw();
    }
  });
  return {
    update(id, enabled, snapshot, decisionHint) {
      dialogueHint.textContent = decisionHint || 'From dialogue suggests expressions in the playback summary and prepares missing images in ComfyUI. The default stays on screen.';
      characters = snapshot;
      const next = characters.filter(p => ['main', 'npc'].includes(p.role)).map(({ id, name, role }) => ({ id, name, role }));
      next.push({ id: '@narrator', name: 'Narrator', role: 'narrator' });
      const key = JSON.stringify([id, enabled, next]);
      if (currentKey === key) return;
      currentKey = key;
      if (chatId !== id) { closeSettings(); prefs = livingPrefs(id); details.open = false; }
      chatId = id; available = enabled; roster = next;
      redraw();
    },
    begin(signal, message) {
      if (!session) return null;
      const { stage, notice } = session;
      session.performance?.abort();
      session.performance = new AbortController();
      notice('');
      // A tracker refresh can change the roster mid-reply. Detach the gallery
      // without interrupting Cast Voices or attaching stale media to the new cast.
      signal = AbortSignal.any([signal, stage.signal, session.performance.signal]);
      signal.addEventListener('abort', () => {
        notice('');
        stage.progress.textContent = stage.progress.title = '';
        stage.skip.hidden = true;
        stage.setGenerating(false);
        stage.setRendering(false);
      }, { once: true });
      const { mode, fps, preloadNext, preloadPassages } = prefs;
      const track = livingPerformance({ ...session, chatId, signal, mode, fps, preloadNext });
      session.message = message;
      session.cancelExpressions = track.cancelExpressions;
      return { ...track, speechAhead: preloadNext ? preloadPassages : 1, setGenerating: stage.setGenerating };
    },
    messageChanged(type, payload) {
      const id = payload.messageId ?? payload.message?.id;
      session?.player.stopReplay(id);
      // An attachment-only edit is expected when Cast Voices saves the audio.
      if (session?.message && session.message.id === id && (type !== 'MESSAGE_EDITED' ||
          typeof payload.message?.content === 'string' && payload.message.content !== session.message.content ||
          Number.isInteger(payload.message?.swipe_id) && payload.message.swipe_id !== session.message.swipe_id)) {
        session.cancelExpressions?.();
      }
    },
    destroy() { unsubscribeFork(); closeSettings(); teardown(); },
  };
}
