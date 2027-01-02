import { FLOAT_EMOTIONS } from './living-cast-comfy.js';
import { CAST_EXPRESSION_CRITERIA } from './cast-voices.js';

const livingPortraitModes = [
  ['animation', 'Animation'], ['expression', 'Expression'], ['combined', 'Animation + Expression'],
];

export function livingPortraitMode(item) {
  return livingPortraitModes.find(([value]) => value === item.portraitMode)?.[0] ?? 'animation';
}

export function usesDialogueExpression(id, item) {
  return id !== '@narrator' && item?.expressionSource === 'dialogue' && livingPortraitMode(item) !== 'animation';
}

const livingStillKey = origin => 'sce:living:expressions:v1:' + origin;

function indexedStills(origin) {
  try {
    const items = JSON.parse(window.localStorage.getItem(livingStillKey(origin)));
    if (Array.isArray(items)) return items.slice(0, 128);
  } catch { /* Browser storage is optional. */ }
  return [];
}

function rememberStill(origin, still) {
  const others = indexedStills(origin).filter(item => item?.path !== still.path);
  try { window.localStorage.setItem(livingStillKey(origin), JSON.stringify([still, ...others.slice(0, 127)])); }
  catch { /* ComfyUI also caches the image on disk. */ }
}

async function decodeLivingStill(client, image, still, signal) {
  signal.throwIfAborted();
  const img = document.createElement('img');
  img.referrerPolicy = 'no-referrer';
  const stop = () => img.removeAttribute('src');
  signal.addEventListener('abort', stop, { once: true });
  try {
    img.src = client.expressionUrl(image, still);
    await img.decode();
    signal.throwIfAborted();
  } finally { signal.removeEventListener('abort', stop); }
}

// One queue per performance. The audio player never awaits an expression.
export function livingExpressionQueue({ client, portraits, cachedOnly, signal, videoSubmitted, progress, notice }) {
  const speakers = new Set([...portraits].filter(([id, item]) => usesDialogueExpression(id, item)).map(([id]) => id));
  const seen = new Set(), pending = [];
  let active, catalog, unavailable = false, warned = false;

  async function prepare(item, name, timeout) {
    const prior = [item.still, ...indexedStills(client.origin)].find(still =>
      still?.source === item.image && still.file === 'livingcast.json' && still.name === name && still.intensity === 1);
    if (prior) {
      try {
        await decodeLivingStill(client, item.image, prior, timeout);
        return;
      } catch { timeout.throwIfAborted(); }
    }
    if (cachedOnly || unavailable) return;
    if (!catalog) {
      try { catalog = await client.expressionPresets(timeout); }
      catch (error) {
        // Do not retry a missing API for every remaining passage.
        if (!timeout.aborted) unavailable = true;
        throw error;
      }
    }
    timeout.throwIfAborted();
    if (catalog.file !== 'livingcast.json' || !catalog.names.includes(name)) throw new Error('Preset unavailable.');
    // Give any imminent FLOAT upload the first slot in ComfyUI's shared queue.
    await videoSubmitted();
    timeout.throwIfAborted();
    const still = await client.expression(item.image, catalog, name, timeout);
    await decodeLivingStill(client, item.image, still, timeout);
    timeout.throwIfAborted();
    rememberStill(client.origin, still);
  }

  async function drain() {
    if (active) return;
    while (!signal.aborted && pending.length) {
      const job = pending.shift();
      const { id, name } = job;
      const item = portraits.get(id);
      if (!speakers.has(id) || !usesDialogueExpression(id, item)) continue;
      active = job;
      progress('Preparing ' + item.name + ' · ' + name);
      const timeout = AbortSignal.any([signal, job.controller.signal, AbortSignal.timeout(90000)]);
      try {
        await prepare(item, name, timeout);
      } catch {
        if (!signal.aborted && !job.controller.signal.aborted && !warned) {
          warned = true;
          notice('Could not prepare an expression. Check the Living Cast presets and ComfyUI.');
        }
      } finally {
        active = null;
      }
    }
    progress('');
  }

  function enqueue(items) {
    if (signal.aborted || !speakers.size) return;
    for (const { speakerId: id, expression: name } of items) {
      if (!speakers.has(id) || typeof name !== 'string' || !Object.hasOwn(CAST_EXPRESSION_CRITERIA, name)
          || name === 'Neutral' || name === 'Hold') continue;
      const key = JSON.stringify([portraits.get(id).image, name]);
      if (seen.has(key)) continue;
      seen.add(key);
      pending.push({ id, name, controller: new AbortController() });
    }
    if (pending.length) void drain();
  }
  function cancel(id) {
    if (id === undefined) speakers.clear();
    else speakers.delete(id);
    if (active && !speakers.has(active.id)) active.controller.abort();
  }
  signal.addEventListener('abort', () => { pending.length = 0; speakers.clear(); }, { once: true });
  return { speakers, enqueue, cancel };
}

// Both the thumbnail and the gallery keep the original available if an output
// has been cleaned up. A missing original must not trigger a retry loop.
export function displayLivingPortrait(img, client, item, notice) {
  const original = client.mediaUrl(item.image, true);
  img.referrerPolicy = 'no-referrer';
  img.onerror = () => notice?.('Portrait unavailable. Check ComfyUI.');
  if (livingPortraitMode(item) !== 'animation' && item.still) {
    try {
      const url = client.expressionUrl(item.image, item.still);
      const failed = img.onerror;
      img.onerror = () => {
        img.onerror = failed;
        img.src = original;
        notice?.('Expression unavailable. Apply it again in Manage Living Cast.');
      };
      img.src = url;
      return;
    } catch { /* Ignore an invalid or obsolete stored reference. */ }
  }
  img.src = original;
}

// The catalog is shared by the rows of one open dialog. Each Apply owns its
// own job so cancelling one speaker never cancels work for another.
export function livingExpressionSession(client) {
  const controller = new AbortController();
  let catalog;
  return {
    close: () => controller.abort(),
    presets() {
      catalog ??= client.expressionPresets(controller.signal).catch(error => {
        catalog = null;
        throw error;
      });
      return catalog;
    },
  };
}

export function livingPortraitControls({ element, button, select, options, client, person, assigned, commit }) {
  const fields = element('div', 'sce-portrait-fields');
  const mode = select(fields, 'Portrait mode', livingPortraitModes, changeMode);
  mode.setAttribute('aria-label', 'Portrait mode for ' + person.name);
  const emotions = FLOAT_EMOTIONS.map(value =>
    [value, value === 'none' ? 'From speech' : value[0].toUpperCase() + value.slice(1)]);
  const emotion = select(fields, 'Animation emotion', emotions, value => commit({ emotion: value }));
  emotion.setAttribute('aria-label', 'Animation emotion for ' + person.name);
  emotion.value = assigned.emotion;
  const source = person.role === 'narrator' ? null : select(fields, 'Expression source',
    [['fixed', 'Fixed'], ['dialogue', 'From dialogue']], value => {
      commit({ expressionSource: value });
      visibility();
    });
  if (source) {
    source.setAttribute('aria-label', 'Expression source for ' + person.name);
    source.parentElement.classList.add('sce-expression-source');
    source.value = assigned.expressionSource === 'dialogue' ? 'dialogue' : 'fixed';
  }
  const preset = select(fields, 'Expression', [], updateDraft);
  const actions = element('div', 'sce-actions');
  const apply = button(actions, 'Apply expression', () => presets ? render() : load());
  apply.setAttribute('aria-label', 'Apply expression for ' + person.name);
  const cancel = button(actions, 'Cancel expression', reset);
  cancel.setAttribute('aria-label', 'Cancel expression for ' + person.name);
  const status = element('span', 'sce-hint');
  status.setAttribute('role', 'status');
  actions.append(status);
  options.append(fields, actions);
  let session, presets, pending;

  function updateDraft() {
    const switching = mode.value !== livingPortraitMode(assigned);
    const changed = preset.value !== assigned.still?.name || presets.file !== assigned.still?.file;
    cancel.hidden = !switching && !changed;
    apply.textContent = 'Apply expression';
    status.textContent = switching ? 'Apply an expression to switch modes.' : changed ? 'Apply to save this expression.' : '';
  }

  function visibility() {
    const expressive = mode.value !== 'animation';
    emotion.parentElement.hidden = mode.value === 'expression';
    if (source) source.parentElement.hidden = !expressive;
    preset.parentElement.hidden = actions.hidden = !expressive;
    const title = source?.value === 'dialogue' ? 'Default expression' : mode.value === 'combined' ? 'Idle expression' : 'Expression';
    preset.parentElement.firstChild.textContent = title;
    preset.setAttribute('aria-label', title + ' for ' + person.name);
  }
  function reset() {
    pending?.abort();
    pending = null;
    mode.disabled = false;
    mode.value = livingPortraitMode(assigned);
    visibility();
    cancel.hidden = true;
    status.textContent = '';
    apply.textContent = 'Apply expression';
    apply.disabled = false;
    preset.disabled = !presets;
    if (presets) preset.value = presets.names.includes(assigned.still?.name) ? assigned.still.name : presets.names[0];
    if (session && !presets && !actions.hidden) void load();
  }
  function changeMode(value) {
    // A new expression mode only takes effect once its first image is usable.
    if (value === 'animation' || assigned.still) commit({ portraitMode: value });
    if (value === 'animation') return reset();
    visibility();
    cancel.hidden = value === livingPortraitMode(assigned);
    if (!presets) void load();
    else updateDraft();
  }
  async function load() {
    const current = session;
    apply.disabled = preset.disabled = true;
    status.textContent = 'Loading expressions…';
    try {
      const result = await current.presets();
      if (current !== session || actions.hidden) return;
      presets = result;
      preset.replaceChildren(...presets.names.map(name => {
        const option = element('option', '', name);
        option.value = name;
        return option;
      }));
      if (presets.names.includes(assigned.still?.name)) preset.value = assigned.still.name;
      preset.disabled = apply.disabled = false;
      updateDraft();
    } catch (error) {
      if (current !== session || actions.hidden) return;
      status.textContent = error.message;
      apply.textContent = 'Retry';
      apply.disabled = false;
    }
  }
  async function render() {
    const job = pending = new AbortController();
    const signal = AbortSignal.any([job.signal, AbortSignal.timeout(90000)]);
    mode.disabled = apply.disabled = preset.disabled = true;
    cancel.hidden = false;
    status.textContent = 'Preparing expression… Keep this dialog open.';
    try {
      const still = await client.expression(assigned.image, presets, preset.value, signal, state => {
        if (!signal.aborted) status.textContent = state === 'queued' ? 'Expression queued… Keep this dialog open.' : 'Rendering expression… Keep this dialog open.';
      });
      await decodeLivingStill(client, assigned.image, still, signal);
      signal.throwIfAborted();
      rememberStill(client.origin, still);
      commit({ portraitMode: mode.value, still });
      cancel.hidden = true;
      apply.textContent = 'Apply expression';
      status.textContent = 'Expression saved.';
    } catch (error) {
      if (job.signal.aborted) return;
      status.textContent = signal.aborted ? 'Expression timed out.' : error.message;
      apply.textContent = 'Retry';
    } finally {
      if (pending === job) {
        pending = null;
        mode.disabled = apply.disabled = preset.disabled = false;
      }
    }
  }
  return next => {
    session = next;
    presets = null;
    preset.replaceChildren();
    reset();
  };
}
