import { FLOAT_EMOTIONS } from './living-cast-comfy.js';

const livingPortraitModes = [
  ['animation', 'Animation'], ['expression', 'Expression'], ['combined', 'Animation + Expression'],
];

export function livingPortraitMode(item) {
  return livingPortraitModes.find(([value]) => value === item.portraitMode)?.[0] ?? 'animation';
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
    preset.parentElement.hidden = actions.hidden = !expressive;
    const title = mode.value === 'combined' ? 'Idle expression' : 'Expression';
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
    const img = element('img');
    img.referrerPolicy = 'no-referrer';
    const stopLoading = () => img.removeAttribute('src');
    signal.addEventListener('abort', stopLoading, { once: true });
    try {
      const still = await client.expression(assigned.image, presets, preset.value, signal, state => {
        if (!signal.aborted) status.textContent = state === 'queued' ? 'Expression queued… Keep this dialog open.' : 'Rendering expression… Keep this dialog open.';
      });
      signal.throwIfAborted();
      img.src = client.expressionUrl(assigned.image, still);
      await img.decode();
      signal.throwIfAborted();
      commit({ portraitMode: mode.value, still });
      cancel.hidden = true;
      apply.textContent = 'Apply expression';
      status.textContent = 'Expression saved.';
    } catch (error) {
      if (job.signal.aborted) return;
      status.textContent = signal.aborted ? 'Expression timed out.' : error.message;
      apply.textContent = 'Retry';
    } finally {
      signal.removeEventListener('abort', stopLoading);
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
