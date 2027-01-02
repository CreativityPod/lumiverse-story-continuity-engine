import { CAST_DECISION_TIMEOUT_MS, DEFAULT_CAST_PREVIEW_TEXT, MAX_CAST_PREVIEW_LENGTH, MAX_CAST_PROFILES, CAST_PROFILE_LIMIT_NOTICE, castProfileKey, castVoiceDefaults, castVoiceGroup, normalizeCastPreviewText, normalizeCastVoices, resolveCastConnection } from './cast-voices.js';
import { createLivingCast } from './living-cast.js';
import { castVoiceRequest, createCastVoicePlayback } from './cast-voice-playback.js';
import { MAX_LIBRARY_BYTES, exportVoiceLibrary, readVoiceLibrary, voiceLibraryReview } from './cast-voice-library.js';

const voiceCacheKey = connection => `story-continuity:voice-catalog:${castProfileKey(connection)}`;

function readCachedVoices(connection) {
  try {
    const voices = JSON.parse(window.localStorage.getItem(voiceCacheKey(connection)));
    if (Array.isArray(voices)) return voices.filter(voice => typeof voice?.id === 'string' && typeof voice.name === 'string');
  } catch { /* Saved IDs are enough to render the library. */ }
  return [];
}

function cacheVoices(connection, voices, enabled) {
  const saved = new Set(enabled);
  const ordered = [...voices.filter(voice => saved.has(voice.id)), ...voices.filter(voice => !saved.has(voice.id))];
  const labels = ordered.slice(0, 2048).map(({ id, name, gender }) => ({ id, name, gender }));
  try { window.localStorage.setItem(voiceCacheKey(connection), JSON.stringify(labels)); }
  catch { /* Keep the catalog in memory if browser storage is unavailable. */ }
}

export function createCastVoicesUI(ctx, section, { element, control, button, requestStatus, requestId: newRequestId, downloadJson }) {
  let chatId, settings = normalizeCastVoices(null), authoritative = settings, allowed = false, characters = [];
  let settingsSource = 'chat';
  let canUseDecision = false, decisionReason = '', decisionConnections = [], decisionConnectionsError = '';
  let connections = [], liveCatalogKey = '', attemptedCatalogKey = '', catalogError = '', connectionsError = '';
  let catalogRequest, connectionsRequest, playbackNotice, decisionSummary, disposed = false, voiceLimit = 60;
  let libraryModal, previewTask, modelList, libraryImport;
  let previewTextDirty = false, previewReadRequest, previewSaveRequest, previewSaveTimer;
  const pendingSaves = new Map(), messageRequests = new Map(), decisionRequests = new Map(), profileRows = [];
  const knownCatalogs = new Map();
  const supported = typeof ctx.tts?.stop === 'function' && typeof ctx.connections?.list === 'function'
    && typeof ctx.messages?.getContent === 'function' && typeof ctx.messages?.getRecent === 'function' && typeof ctx.dom.getMessageId === 'function';
  const activeConnection = () => resolveCastConnection(settings, connections);
  const savedConnection = () => connections.find(entry => entry.id === settings.connectionId);
  const currentModels = () => modelList?.id === settings.connectionId ? modelList : null;
  const unavailableModel = () => Boolean(settings.modelOverride && currentModels()?.models?.length
    && !modelList.models.some(model => model.id === settings.modelOverride));
  const missingModelMessage = () => `Saved TTS model “${settings.modelOverride}” is unavailable. Refresh models or choose another model.`;
  const activeProfile = () => {
    const connection = activeConnection();
    return connection && settings.profiles.find(profile => castProfileKey(profile) === castProfileKey(connection));
  };
  function knownVoices(connection) {
    const key = castProfileKey(connection);
    if (!knownCatalogs.has(key)) knownCatalogs.set(key, new Map(readCachedVoices(connection).map(voice => [voice.id, voice])));
    return knownCatalogs.get(key);
  }

  const voiceEntries = (includeMissing = false) => {
    const profile = activeProfile(), connection = activeConnection();
    if (!connection) return [];
    const known = knownVoices(connection);
    const live = liveCatalogKey === castProfileKey(connection);
    const entries = live ? new Map(known) : new Map();
    const savedIds = [connection.voice, ...(profile?.custom ?? [])];
    for (const id of savedIds) if (id && !entries.has(id)) entries.set(id, known.get(id) ?? { id, name: id });
    if (!live || includeMissing) for (const id of profile?.enabled ?? []) {
      if (!entries.has(id)) entries.set(id, { ...(known.get(id) ?? { id, name: id }), missingFromCatalog: live });
    }
    return [...entries.values()];
  };
  const usableVoices = () => {
    const enabled = new Set(activeProfile()?.enabled);
    return voiceEntries().filter(voice => enabled.has(voice.id));
  };
  const routing = () => {
    const connection = activeConnection(), profile = activeProfile();
    if (!supported || !allowed || !chatId || !settings.enabled) return null;
    if (unavailableModel()) return { blocked: missingModelMessage() };
    if (!profile && connection && settings.profiles.length >= MAX_CAST_PROFILES) return { blocked: CAST_PROFILE_LIMIT_NOTICE };
    if (!connection || !profile) return settings.modelOverride ? { blocked: 'Check the saved TTS connection and model in Cast Voices.' } : null;
    const voices = usableVoices();
    return { chatId, connection, connections, profile, voices, characters, autoPlay: settings.autoPlay,
      useDecision: settings.speakerMode === 'decision', decisionAvailable: canUseDecision, speakerConnectionId: settings.speakerConnectionId };
  };

  function showPlaybackNotice(text, messageId) {
    if (!messageId && previewTask) {
      libraryNotice.textContent = text;
      return;
    }
    notice.textContent = text;
    decisionSummary = null;
    showChatPlaybackNotice(text, messageId);
  }

  function showChatPlaybackNotice(text, messageId, decision = false) {
    try {
      if (playbackNotice) ctx.dom.uninject?.(playbackNotice);
      playbackNotice = null;
      const target = text && messageId && ctx.dom.findMessageElement?.(messageId);
      if (!target || !ctx.dom.inject) return;
      const annotation = element('div', 'sce-cast-playback-notice', text);
      annotation.setAttribute('role', 'status');
      if (decision) annotation.dataset.sceDecisionSummary = '';
      playbackNotice = ctx.dom.inject(target, annotation.outerHTML, 'beforeend');
    } catch { /* The drawer still shows the notice when the message bubble is unavailable. */ }
  }

  function showDecisionSummary({ outcome, matched, total, elapsedMs, expressions, expressionsLimited }, message) {
    const detail = {
      cached: 'Cached matches', timeout: 'Decision timed out', failed: 'Decision request failed',
      unavailable: 'Decision unavailable', no_cast: 'Tracked cast unavailable', oversize: 'Decision batch too large',
      stale: 'Reply changed', audio_limit: 'Voice plan exceeds playback limits',
    }[outcome];
    const elapsed = ['evaluated', 'cached', 'timeout', 'failed'].includes(outcome) ? `${(elapsedMs / 1000).toFixed(1)} s` : '';
    const counts = total ? [`Decision matches ${matched}/${total} quotes`, `Local fallback ${total - matched}`] : ['No spoken quotes'];
    const picks = expressionsLimited ? 'Expression questions skipped for this long reply' : expressions?.length
      ? 'Expression picks · ' + expressions.slice(0, 4).join(', ') + (expressions.length > 4 ? ' …' : '') : '';
    const text = ['Cast Voices', ...counts, detail, elapsed, picks].filter(Boolean).join(' · ');
    notice.textContent = text;
    decisionSummary = { message, text };
    showChatPlaybackNotice(settings.showPlaybackSummaryInChat ? text : '', message.id, true);
  }

  function readMessage(targetChatId, messageId, signal, authoritativeRead = false) {
    if (targetChatId !== chatId || signal.aborted) return Promise.resolve(null);
    const current = ctx.messages.getRecent(200).find(message => message.id === messageId);
    if (current && !authoritativeRead) {
      if (current.is_user || current.is_system || current.hidden || current.extra?.hidden || typeof current.content !== 'string' || !current.content.trim()) return Promise.resolve(null);
      const swipeId = current.swipe_id ?? 0;
      const attachment = current.extra?.attachments?.find?.(entry => entry?.type === 'audio' && (entry.swipe_id === undefined || entry.swipe_id === swipeId));
      return Promise.resolve({ id: messageId, content: current.content, swipe_id: swipeId, hasAudio: Boolean(attachment), audioId: attachment?.image_id ?? null });
    }
    const requestId = newRequestId();
    const timeout = AbortSignal.any([signal, AbortSignal.timeout(8000)]);
    return new Promise((resolve, reject) => {
      const finish = (value, error) => {
        messageRequests.delete(requestId);
        timeout.removeEventListener('abort', abort);
        if (error) reject(error); else resolve(value);
      };
      const abort = () => finish(null);
      timeout.addEventListener('abort', abort, { once: true });
      messageRequests.set(requestId, { chatId: targetChatId, finish });
      try { ctx.sendToBackend({ type: 'story_cast_voice_message', chatId: targetChatId, requestId, messageId }); }
      catch (error) { finish(null, error); }
    });
  }

  function decide(targetChatId, message, connectionId, signal, includeExpressions) {
    if (targetChatId !== chatId || signal.aborted) return Promise.resolve(null);
    const requestId = newRequestId();
    const timeout = AbortSignal.any([signal, AbortSignal.timeout(CAST_DECISION_TIMEOUT_MS)]);
    return new Promise(resolve => {
      const finish = value => {
        decisionRequests.delete(requestId);
        timeout.removeEventListener('abort', abort);
        resolve(value);
      };
      const abort = () => {
        finish(signal.aborted ? null : { outcome: 'timeout' });
        try { ctx.sendToBackend({ type: 'story_cast_voice_decision_cancel', chatId: targetChatId, requestId }); } catch { /* backend has its own deadline */ }
      };
      timeout.addEventListener('abort', abort, { once: true });
      decisionRequests.set(requestId, { chatId: targetChatId, finish });
      try { ctx.sendToBackend({ type: 'story_cast_voice_decide', chatId: targetChatId, requestId,
        messageId: message.id, content: message.content, swipeId: message.swipe_id, connectionId,
        ...(includeExpressions ? { includeExpressions: true } : {}) }); }
      catch { finish(null); }
    });
  }

  const fields = element('fieldset', 'sce-cast-fields');
  const living = supported ? createLivingCast(ctx, { fields, element, control, button }) : null;
  const playback = supported ? createCastVoicePlayback(ctx, { context: routing, readMessage, decide, living, feedback: showPlaybackNotice, decisionFeedback: showDecisionSummary }) : null;
  const description = element('div', 'sce-hint', 'Enable text-to-speech in Lumiverse, then use the existing speaker button to hear the cast voices in this chat.');
  section.append(description);
  const master = control('switch', section, 'Use Cast Voices in this chat', false, {}, value => {
    if (value && !settings.connectionId) ttsDetails.open = true;
    update(draft => { draft.enabled = value; }, 'chat');
  });
  section.append(fields);
  const ttsDetails = element('details', 'sce-details sce-cast-settings');
  const defaults = element('div', 'sce-details-body');
  ttsDetails.append(element('summary', '', 'TTS settings'), defaults);
  fields.append(ttsDetails);
  const settingsScope = element('div', 'sce-hint');
  defaults.append(settingsScope);
  const connectionControl = control('select', defaults, 'TTS connection', '', { options: [] }, value => update(draft => {
    if (draft.connectionId !== value) draft.modelOverride = '';
    draft.connectionId = value;
  }));
  const modelControl = control('select', defaults, 'TTS model', '', { options: [] }, value => update(draft => { draft.modelOverride = value; }));
  const modelHint = element('div', 'sce-hint');
  modelHint.setAttribute('aria-live', 'polite');
  defaults.append(modelHint);
  const refreshModels = button(defaults, 'Refresh models', () => void loadConnections(true));
  const profileLimit = element('div', 'sce-hint');
  profileLimit.setAttribute('aria-live', 'polite');
  defaults.append(profileLimit);
  const defaultFields = [['narrator', 'Default narrator voice'], ['main', 'Default main character voice'], ['npc', 'Default NPC voice']];
  // A nonempty option value that cannot match a valid voice ID after trimming.
  const npcMatchOption = { value: ' ', label: 'Voice Library Match' };
  const defaultsControls = Object.fromEntries(defaultFields.map(([key, label]) => [key,
    control('select', defaults, label, '', { options: [], ...(key === 'main' ? {
      hint: 'Choose “Use connection default” to follow both the voice and model saved on the TTS connection.',
    } : key === 'npc' ? {
      hint: 'Voice Library Match uses tracked gender and prefers enabled voices unused in this chat.',
    } : {}) }, value => updateProfile(profile => {
      if (key === 'npc') profile.npcAutoMatch = value === npcMatchOption.value;
      profile[key] = key === 'npc' && profile.npcAutoMatch ? '' : value;
    }))]));
  const defaultLabels = { narrator: 'Follow Lumiverse narrator', main: 'Use connection default', npc: 'Use default main character voice' };
  const speakerDetection = control('select', defaults, 'Speaker detection', 'local', { options: [
    { value: 'local', label: 'Local' }, { value: 'decision', label: 'Local + Decision' },
  ] }, value => {
    update(draft => { draft.speakerMode = value; });
    if (value === 'decision') refreshDecisionConnections();
  });
  const decisionFields = element('div', 'sce-details-body');
  defaults.append(decisionFields);
  const decisionConnection = control('select', decisionFields, 'Speaker Decision connection', '', { options: [] },
    value => update(draft => { draft.speakerConnectionId = value; }));
  const decisionHint = element('div', 'sce-hint');
  decisionFields.append(decisionHint);
  const showSummary = control('switch', defaults, 'Show playback summary in chat', true, {},
    value => update(draft => { draft.showPlaybackSummaryInChat = value; }));

  const libraryButton = button(fields, 'Voice library', openLibrary);
  libraryButton.setAttribute('aria-haspopup', 'dialog');
  const library = element('div', 'sce-cast-library');
  const fileTools = element('div', 'sce-cast-tools sce-library-files');
  const fileSummary = element('div', 'sce-hint');
  fileTools.append(fileSummary);
  const saveLibrary = button(fileTools, 'Save Library', downloadLibrary);
  const loadLibrary = button(fileTools, 'Load Library', chooseLibrary);
  const fileNotice = element('div', 'sce-hint');
  fileNotice.setAttribute('role', 'status');
  const tools = element('div', 'sce-cast-tools'), search = element('input', 'sce-control');
  search.type = 'search'; search.placeholder = 'Search voices'; search.setAttribute('aria-label', 'Search voices'); tools.append(search);
  const only = element('label', 'sce-check'), filter = element('input');
  filter.type = 'checkbox'; only.append(filter, 'Enabled only'); tools.append(only);
  const refresh = button(tools, 'Refresh voices', () => void loadConnections(true));
  const sample = element('div', 'sce-cast-tools sce-cast-sample');
  const sampleLabel = element('label', 'sce-field', 'Preview text');
  const previewText = element('textarea', 'sce-control');
  previewText.setAttribute('aria-label', 'Preview text');
  previewText.rows = 2;
  previewText.maxLength = MAX_CAST_PREVIEW_LENGTH;
  previewText.placeholder = 'Uses the default sentence when blank';
  previewText.value = DEFAULT_CAST_PREVIEW_TEXT;
  sampleLabel.append(previewText); sample.append(sampleLabel);
  button(sample, 'Reset to default', () => {
    previewText.value = DEFAULT_CAST_PREVIEW_TEXT;
    previewTextDirty = true;
    savePreviewText();
  });
  const groups = element('div', 'sce-cast-groups');
  const catalogNotice = element('div', 'sce-hint');
  catalogNotice.setAttribute('role', 'status');
  catalogNotice.hidden = true;
  const voiceGroups = [['female', 'Female'], ['male', 'Male'], ['other', 'Other / Unspecified']].map(([key, title]) => {
    const group = element('section', 'sce-cast-group');
    const header = element('div', 'sce-cast-group-header');
    const count = element('span', 'sce-hint');
    header.append(element('h4', '', title), count);
    const list = element('div', 'sce-cast-scroll');
    list.setAttribute('role', 'region'); list.setAttribute('aria-label', `${title} voices`); list.tabIndex = 0;
    group.append(header, list); groups.append(group);
    return { key, count, list };
  });
  const libraryFeedback = element('div', 'sce-cast-preview-feedback');
  const libraryNotice = element('div', 'sce-hint'); libraryNotice.setAttribute('role', 'status');
  libraryFeedback.append(libraryNotice);
  const hiddenPreviewStop = previewButton(libraryFeedback, stopLibraryPreview);
  hiddenPreviewStop.setAttribute('aria-label', 'Stop preview');
  hiddenPreviewStop.title = 'Stop preview';
  hiddenPreviewStop.setAttribute('data-sce-preview-playing', '');
  hiddenPreviewStop.setAttribute('data-sce-preview-inactive', '');
  hiddenPreviewStop.disabled = true;
  const custom = element('details', 'sce-details'), customInput = element('input', 'sce-control');
  custom.append(element('summary', '', 'Add by voice ID'));
  const form = element('form', 'sce-cast-tools');
  customInput.type = 'text'; customInput.maxLength = 512; customInput.required = true;
  customInput.placeholder = 'Voice ID'; customInput.setAttribute('aria-label', 'Custom voice ID');
  form.append(customInput);
  const add = element('button', 'sce-button', 'Add voice'); add.type = 'submit'; form.append(add); custom.append(form);
  const libraryContents = [fileTools, fileNotice, tools, catalogNotice, sample, groups, libraryFeedback, custom];
  library.append(...libraryContents);
  const autoPlay = control('switch', fields, 'Auto-play Cast Voices', false, {
    hint: 'Turn off Lumiverse’s Auto-play responses before using cast autoplay.',
  }, value => update(draft => { draft.autoPlay = value; }, 'chat'));
  const notice = element('div', 'sce-hint'); notice.setAttribute('role', 'status'); section.append(notice);
  function resetVoiceView() {
    voiceLimit = 60;
    for (const { list } of voiceGroups) list.scrollTop = 0;
    renderVoices();
  }
  search.addEventListener('input', resetVoiceView);
  filter.addEventListener('change', resetVoiceView);
  previewText.addEventListener('input', () => {
    previewTextDirty = true;
    previewReadRequest = null;
    clearTimeout(previewSaveTimer);
    previewSaveTimer = setTimeout(savePreviewText, 400);
  });
  previewText.addEventListener('change', savePreviewText);
  form.addEventListener('submit', event => {
    event.preventDefault();
    const id = customInput.value.trim(), connection = activeConnection();
    if (!id || !connection) return;
    updateProfile(profile => {
      if (id !== connection.voice && !profile.custom.includes(id) && !knownVoices(connection).has(id)) profile.custom.push(id);
      if (!profile.enabled.includes(id)) profile.enabled.push(id);
    });
    customInput.value = ''; search.value = ''; resetVoiceView();
  });

  function canEdit() { return Boolean(supported && allowed && chatId && !disposed); }

  function fileMessage(text) {
    fileNotice.textContent = text;
    fileNotice.hidden = !text;
  }

  function downloadLibrary() {
    const connection = activeConnection(), profile = activeProfile();
    if (!libraryModal || !connection || !profile?.enabled.length) return;
    try {
      const file = exportVoiceLibrary(connection, profile, knownVoices(connection));
      const suffix = (file.model || file.provider || 'default').replace(/[^\p{L}\p{N}_.-]+/gu, '_').slice(0, 80);
      downloadJson(`SCE_Voice_Library_${suffix}.json`, JSON.stringify(file, null, 2));
      fileMessage(`Exported ${file.voices.length} enabled voice${file.voices.length === 1 ? '' : 's'}.`);
    } catch (error) { fileMessage(`Could not save the library. ${error.message}`); }
  }

  function canLoadLibrary(connection) {
    return Boolean(libraryModal && canEdit() && connection && activeProfile() && !connectionsError && !catalogError
      && !connectionsRequest && !catalogRequest && liveCatalogKey === castProfileKey(connection) && !unavailableModel());
  }

  function importCurrent(task) {
    const connection = activeConnection(), profile = activeProfile();
    return libraryImport === task && canLoadLibrary(connection) && task.catalog === knownVoices(connection)
      && task.provider === connection.provider && task.selection === JSON.stringify([profile.enabled, profile.custom]);
  }

  function endImport(message = '') {
    libraryImport = null;
    library.replaceChildren(...libraryContents);
    fileMessage(message);
    loadLibrary.disabled = !canLoadLibrary(activeConnection());
    loadLibrary.focus();
  }

  async function chooseLibrary() {
    const connection = activeConnection(), profile = activeProfile();
    if (libraryImport || !canLoadLibrary(connection)) return;
    const task = { catalog: knownVoices(connection), provider: connection.provider, selection: JSON.stringify([profile.enabled, profile.custom]) };
    libraryImport = task;
    loadLibrary.disabled = true;
    fileMessage('');
    stopLibraryPreview();
    try {
      const files = await ctx.uploads.pickFile({ accept: ['.json', 'application/json'], multiple: false, maxSizeBytes: MAX_LIBRARY_BYTES });
      if (libraryImport !== task) return;
      if (!files?.length) return endImport();
      if (!importCurrent(task)) return endImport('The library changed. Choose the file again.');
      const file = readVoiceLibrary(files[0].bytes);
      const review = voiceLibraryReview({ file, connection, profile, catalog: task.catalog, element, button,
        cancel: () => { if (libraryImport === task) endImport(); },
        apply(plan) {
          if (libraryImport !== task) return;
          if (!importCurrent(task)) return endImport('The library changed. Choose the file again.');
          endImport();
          search.value = ''; filter.checked = false;
          updateProfile(current => { current.enabled = plan.enabled; current.custom = plan.custom; });
          resetVoiceView();
          const pending = pendingSaves.get(chatId);
          if (!pending) return fileMessage(notice.textContent || 'Could not save voice selections.');
          pending.libraryModal = libraryModal;
          fileMessage(`${plan.added} added · ${plan.existing} already enabled · ${plan.removed} disabled · ${plan.skipped} skipped.`);
        },
      });
      library.replaceChildren(review);
      review.querySelector('input').focus();
    } catch (error) {
      if (libraryImport === task) endImport(error.name === 'AbortError' ? '' : `Could not load library. ${error.message}`);
    }
  }

  const selectionChanged = (before, after) => before.connectionId !== after.connectionId || before.modelOverride !== after.modelOverride;

  function resetVoiceSelection() {
    closeLibrary();
    playback?.stop();
    catalogRequest?.controller.abort();
    catalogRequest = null;
    if (notice.textContent === CAST_PROFILE_LIMIT_NOTICE || notice.textContent.startsWith('Saved TTS model')) notice.textContent = '';
    search.value = ''; filter.checked = false; voiceLimit = 60; attemptedCatalogKey = ''; catalogError = '';
  }

  function update(change, scope = 'card') {
    if (!canEdit()) return;
    const previousSettings = settings;
    const draft = structuredClone(settings);
    change(draft);
    const connection = resolveCastConnection(draft, connections);
    const changed = selectionChanged(settings, draft);
    if (scope === 'card' && connection && changed && !ensureProfile(draft, connection)) {
      // A different connection may have saved models even if its default has no profile.
      if (draft.connectionId === settings.connectionId || !draft.profiles.some(p => p.connectionId === connection.id)) {
        render();
        notice.textContent = CAST_PROFILE_LIMIT_NOTICE;
        return;
      }
    }
    const decisionChanged = draft.speakerMode !== settings.speakerMode || draft.speakerConnectionId !== settings.speakerConnectionId;
    settings = normalizeCastVoices(draft);
    if (changed) resetVoiceSelection();
    else if (!settings.enabled) { closeLibrary(); playback?.stop(); }
    else if (decisionChanged) playback?.stop();
    if (decisionSummary && (decisionChanged || !settings.enabled || changed))
      showPlaybackNotice('', decisionSummary.message.id);
    save(scope, previousSettings);
    render();
    const returningToDefault = previousSettings.modelOverride && !settings.modelOverride;
    if ((settings.enabled && !previousSettings.enabled) || returningToDefault) void loadConnections(true);
    else void loadCatalog();
  }

  function ensureProfile(draft, connection) {
    let profile = draft.profiles.find(entry => castProfileKey(entry) === castProfileKey(connection));
    if (!profile) {
      if (draft.profiles.length >= MAX_CAST_PROFILES) return null;
      const voice = connection.voice || '';
      profile = { connectionId: connection.id, model: connection.model ?? '', enabled: voice ? [voice] : [], custom: [], narrator: '', main: '', npc: '', assignments: {} };
      draft.profiles.unshift(profile);
    }
    return profile;
  }

  function updateProfile(change, scope = 'card') {
    const connection = activeConnection();
    if (!connection) return;
    if (!activeProfile() && settings.profiles.length >= MAX_CAST_PROFILES) { render(); return; }
    update(draft => change(ensureProfile(draft, connection)), scope);
  }

  function save(scope, previousSettings) {
    const requestId = newRequestId();
    pendingSaves.set(chatId, { requestId, settings, scope });
    try { ctx.sendToBackend({ type: 'story_save_cast_voices', chatId, requestId, settings, scope, previousSettings }); }
    catch (error) {
      pendingSaves.delete(chatId);
      if (selectionChanged(settings, authoritative)) resetVoiceSelection();
      settings = authoritative;
      notice.textContent = `Cast Voices settings could not be saved. ${error.message}`;
    }
  }

  function refreshDecisionConnections() {
    if (!canUseDecision) return;
    try { ctx.sendToBackend({ type: 'story_get_retrieval_connections' }); } catch { /* Default remains usable */ }
  }

  async function loadConnections(force = false) {
    if (!canEdit() || connectionsRequest && !force) return;
    const token = {};
    connectionsRequest = token;
    try {
      const result = await ctx.connections.list({ kind: 'tts' });
      if (connectionsRequest !== token || disposed) return;
      const previous = activeConnection();
      connections = result.filter(value => typeof value?.id === 'string');
      if (previous && castProfileKey(previous) !== castProfileKey(activeConnection() ?? {})) resetVoiceSelection();
      connectionsError = '';
    } catch (error) {
      if (connectionsRequest !== token || disposed) return;
      connectionsError = `Could not load TTS connections. ${error.message}`;
    } finally {
      if (connectionsRequest === token) { connectionsRequest = null; render(); }
    }
    if (connectionsRequest || disposed) return;
    await loadCatalog(force, true);
  }

  async function loadModels(connection) {
    modelList?.controller.abort();
    const request = { id: connection.id, controller: new AbortController(), loading: true };
    modelList = request;
    render();
    try {
      const response = await castVoiceRequest(`/tts-connections/${encodeURIComponent(connection.id)}/models`, {
        signal: AbortSignal.any([request.controller.signal, AbortSignal.timeout(30000)]),
      });
      const result = await response.json();
      if (result.error || !Array.isArray(result.models)) throw new Error(result.error || 'Invalid model list.');
      request.models = result.models.filter(model => typeof model?.id === 'string' && model.id.trim() && model.id.length <= 512);
    } catch (error) {
      request.error = error.message;
    } finally {
      request.loading = false;
      if (currentModels() === request && !disposed) {
        if (unavailableModel()) playback?.stop();
        render();
      }
    }
  }

  async function loadCatalog(force = false, refreshModelList = false) {
    const connection = activeConnection();
    if (!canEdit() || !connection) return;
    if (refreshModelList || !currentModels()) void loadModels(connection);
    if (unavailableModel() || (!activeProfile() && settings.profiles.length >= MAX_CAST_PROFILES)) return;
    const key = castProfileKey(connection);
    if (!force && attemptedCatalogKey === key) return;
    catalogRequest?.controller.abort();
    const controller = new AbortController(), request = { key, controller };
    catalogRequest = request;
    attemptedCatalogKey = key;
    render();
    const isCurrent = () => catalogRequest === request && !disposed && key === castProfileKey(activeConnection() ?? {});
    try {
      const pinned = settings.modelOverride;
      const response = await castVoiceRequest(pinned ? '/tts-connections/voices/preview' : `/tts-connections/${encodeURIComponent(connection.id)}/voices`, {
        ...(pinned ? { method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ connection_id: connection.id, provider: connection.provider, model: pinned }) } : {}),
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(30000)]),
      });
      const result = await response.json();
      if (!isCurrent()) return;
      if (result.error) throw new Error(result.error);
      if (!Array.isArray(result.voices)) throw new Error('The TTS connection returned an invalid voice catalog.');
      const voices = result.voices.filter(voice => typeof voice?.id === 'string' && voice.id.trim())
        .map(voice => ({ ...voice, name: typeof voice.name === 'string' ? voice.name : voice.id }));
      knownCatalogs.set(key, new Map(voices.map(voice => [voice.id, voice])));
      liveCatalogKey = key;
      catalogError = '';
      cacheVoices(connection, voices, activeProfile()?.enabled);
    } catch (error) {
      if (!isCurrent()) return;
      if (liveCatalogKey === key) liveCatalogKey = '';
      catalogError = `Could not load voices. ${error.message}`;
    } finally {
      if (!disposed && catalogRequest === request) {
        catalogRequest = null;
        render();
        if (canEdit() && key === castProfileKey(activeConnection() ?? {}) && !activeProfile() && settings.enabled && !unavailableModel()) updateProfile(() => {});
      }
    }
  }

  function voiceOptions(current, label) {
    const options = [{ value: '', label }];
    const voices = usableVoices();
    if (current && !voices.some(voice => voice.id === current)) {
      const hidden = !activeProfile()?.enabled.includes(current);
      options.push({ value: current, label: `${voiceName(current)} · ${hidden ? 'hidden from library' : 'unavailable'}` });
    }
    return [...options, ...voices.map(voice => ({ value: voice.id, label: voice.name || voice.id }))];
  }

  function voiceName(id) {
    const connection = activeConnection();
    return (connection && knownVoices(connection).get(id)?.name) || id;
  }

  function loadPreviewText() {
    if (previewTextDirty) { savePreviewText(); return; }
    if (previewSaveRequest) return;
    const requestId = newRequestId();
    previewReadRequest = requestId;
    try { ctx.sendToBackend({ type: 'story_cast_voice_preview_get', requestId }); }
    catch (error) { previewReadRequest = null; libraryNotice.textContent = `Could not load preview text. ${error.message}`; }
  }

  function savePreviewText() {
    clearTimeout(previewSaveTimer);
    if (!previewTextDirty) return;
    previewTextDirty = false;
    previewReadRequest = null;
    const requestId = newRequestId();
    previewSaveRequest = requestId;
    try { ctx.sendToBackend({ type: 'story_cast_voice_preview_save', requestId, text: normalizeCastPreviewText(previewText.value) }); }
    catch (error) {
      previewSaveRequest = null;
      previewTextDirty = true;
      libraryNotice.textContent = `Could not save preview text. ${error.message}`;
    }
  }

  function previewButton(root, action) {
    const icon = button(root, '', action);
    icon.classList.add('sce-cast-preview-button');
    icon.innerHTML = '<svg class="sce-cast-speaker-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 5 6 9H3v6h3l5 4zM15.5 8.5a5 5 0 0 1 0 7M19 5a10 10 0 0 1 0 14"/></svg>'
      + '<svg class="sce-cast-stop-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><rect x="5" y="5" width="14" height="14" rx="2" fill="currentColor"/></svg>';
    return icon;
  }

  function openLibrary() {
    const connection = activeConnection();
    if (libraryModal || !canEdit() || !settings.enabled || !connection) return;
    libraryNotice.textContent = '';
    fileMessage('');
    if (ctx.ui.showModal) {
      const modal = ctx.ui.showModal({ title: 'Voice library', width: 720, maxHeight: 700 });
      libraryModal = modal;
      modal.root.append(library);
      modal.onDismiss(() => {
        if (libraryModal === modal) closeLibrary(false);
      });
    } else {
      // Older hosts can still manage the catalog from the drawer.
      const inline = element('section', 'sce-cast-library-inline');
      button(inline, 'Close voice library', () => closeLibrary());
      inline.append(library);
      libraryButton.after(inline);
      libraryModal = { dismiss: () => inline.remove() };
    }
    loadPreviewText();
    render();
    search.focus();
    if (catalogRequest?.key !== castProfileKey(connection)) void loadCatalog(true);
  }

  function closeLibrary(dismiss = true) {
    const modal = libraryModal;
    if (!modal) return;
    savePreviewText();
    libraryModal = null;
    libraryImport = null;
    library.replaceChildren(...libraryContents);
    stopLibraryPreview();
    library.remove();
    if (dismiss) modal.dismiss();
    if (!libraryButton.disabled) libraryButton.focus({ preventScroll: true });
  }

  function renderPreviewButtons() {
    let activeVisible = false;
    for (const preview of library.querySelectorAll('button[data-sce-preview-id]')) {
      const active = preview.dataset.scePreviewId === previewTask?.id;
      activeVisible ||= active;
      preview.disabled = Boolean(previewTask && !active);
      const label = `${active ? 'Stop preview for' : 'Preview'} ${preview.dataset.scePreviewName}`;
      preview.toggleAttribute('data-sce-preview-playing', active);
      preview.setAttribute('aria-label', label);
      preview.title = label;
    }
    hiddenPreviewStop.disabled = !previewTask || activeVisible;
    hiddenPreviewStop.toggleAttribute('data-sce-preview-inactive', hiddenPreviewStop.disabled);
  }

  function stopLibraryPreview() {
    if (!previewTask) return;
    previewTask = null;
    playback.stopPreview();
    libraryNotice.textContent = '';
    renderPreviewButtons();
  }

  async function previewVoice(voice) {
    if (previewTask) {
      if (previewTask.id === voice.id) stopLibraryPreview();
      return;
    }
    const connection = activeConnection();
    if (!connection || !libraryModal) return;
    const task = { id: voice.id, label: `Previewing ${voice.name || voice.id}…` };
    previewTask = task;
    libraryNotice.textContent = task.label;
    renderPreviewButtons();
    try {
      await playback.preview({ chatId, connection }, voice.id, previewText.value);
    } catch (error) {
      if (previewTask === task) libraryNotice.textContent = error.message;
    } finally {
      if (previewTask === task) {
        previewTask = null;
        if (libraryNotice.textContent === task.label) libraryNotice.textContent = '';
        renderPreviewButtons();
      }
    }
  }

  function renderVoices() {
    const profile = activeProfile();
    const enabled = new Set(profile?.enabled ?? []);
    libraryButton.textContent = enabled.size ? `Voice library · ${enabled.size} enabled` : 'Voice library';
    libraryButton.setAttribute('aria-label', 'Voice library');
    if (!libraryModal) return;
    const query = search.value.trim().toLowerCase();
    const { sceVoiceId: focusVoice, scePreviewId: focusPreview } = document.activeElement?.dataset ?? {};
    const connection = activeConnection();
    if (libraryImport && !importCurrent(libraryImport)) endImport('The library changed. Choose the file again.');
    fileSummary.textContent = `${connection?.model || connection?.provider || 'Default model'} · ${enabled.size} enabled`;
    saveLibrary.disabled = !enabled.size;
    loadLibrary.disabled = Boolean(libraryImport) || !canLoadLibrary(connection);
    const matches = { female: [], male: [], other: [] };
    for (const voice of voiceEntries(true)) {
      if ((!filter.checked || enabled.has(voice.id)) && `${voice.name || ''} ${voice.id}`.toLowerCase().includes(query)) {
        matches[castVoiceGroup(voice, connection)].push(voice);
      }
    }
    for (const { key, count, list } of voiceGroups) {
      const visible = matches[key].sort((a, b) => (a.name || a.id).localeCompare(b.name || b.id));
      count.textContent = `${visible.length}`;
      const offset = list.scrollTop;
      list.replaceChildren();
      for (const voice of visible.slice(0, voiceLimit)) {
        const tile = element('div', 'sce-cast-voice'), body = element('div');
        body.append(element('span', '', voice.name || voice.id));
        if (voice.name && voice.name !== voice.id) body.append(element('small', 'sce-hint', voice.id));
        if (voice.missingFromCatalog) body.append(element('small', 'sce-hint', 'Unavailable in catalog'));
        const preview = previewButton(tile, () => void previewVoice(voice));
        preview.dataset.scePreviewId = voice.id; preview.dataset.scePreviewName = voice.name || voice.id;
        const enable = element('label', 'sce-cast-enable');
        const toggle = element('input', 'sce-cast-checkbox');
        toggle.type = 'checkbox'; toggle.checked = enabled.has(voice.id);
        toggle.setAttribute('aria-label', `Enable ${voice.name || voice.id}`); toggle.dataset.sceVoiceId = voice.id;
        toggle.addEventListener('change', () => updateProfile(current => {
          current.enabled = toggle.checked ? [...current.enabled, voice.id] : current.enabled.filter(id => id !== voice.id);
        }));
        enable.append(toggle);
        tile.prepend(body); tile.append(enable); list.append(tile);
        if (focusVoice === voice.id) toggle.focus({ preventScroll: true });
        if (focusPreview === voice.id) preview.focus({ preventScroll: true });
      }
      if (!visible.length) list.append(element('div', 'sce-hint', catalogRequest ? 'Loading voices…' : 'No matching voices.'));
      if (visible.length > voiceLimit) button(list, 'Show more voices', () => { voiceLimit += 60; renderVoices(); });
      list.scrollTop = offset;
    }
    renderPreviewButtons();
  }

  function renderProfiles() {
    const profile = activeProfile(), connection = activeConnection();
    const saved = savedConnection();
    const connectionLabel = ['Connection default', saved?.model, saved?.voice].filter(Boolean).join(' · ');
    const voices = usableVoices();
    const defaults = profile ? castVoiceDefaults(profile, voices, connection, characters) : {};
    for (const { character, select, effect } of profileRows) {
      const isNpc = character.role === 'npc';
      const fallback = isNpc ? defaults.npc : defaults.main;
      const matched = defaults.npcMatches?.get(character.id);
      const selected = profile && Object.hasOwn(profile.assignments, character.id) ? profile.assignments[character.id] : '';
      select.replaceChildren(...voiceOptions(selected, isNpc ? 'Use default NPC voice' : 'Use default main character voice').map(entry => {
        const option = element('option', '', entry.label); option.value = entry.value;
        return option;
      }));
      select.value = selected;
      select.disabled = !canEdit() || !settings.enabled || !profile || unavailableModel() || !selected && !voices.length;
      effect.textContent = !settings.enabled ? 'Uses Lumiverse TTS' : selected ? ''
        : matched ? `Auto-matched · ${voiceName(matched)}`
        : fallback ? `Inherited · ${voiceName(fallback)}` : connectionLabel;
    }
  }

  function renderModels(connection) {
    const list = currentModels();
    const choices = new Map([['', 'Default model']]);
    for (const model of list?.models ?? []) choices.set(model.id, model.label || model.id);
    const defaultModel = savedConnection()?.model;
    if (defaultModel && !choices.has(defaultModel) && !list?.models?.length) choices.set(defaultModel, defaultModel);
    for (const profile of settings.profiles) {
      if (profile.connectionId === settings.connectionId && profile.model && !choices.has(profile.model))
        choices.set(profile.model, list?.models?.length ? `${profile.model} · unavailable` : profile.model);
    }
    const pin = settings.modelOverride;
    if (pin && !choices.has(pin)) choices.set(pin, unavailableModel() ? `${pin} · unavailable` : pin);
    modelControl.options([...choices].map(([value, label]) => ({ value, label })));
    modelControl.set(pin);
    modelControl.disable(!connection);
    refreshModels.disabled = !connection || Boolean(list?.loading);
    const selection = pin ? 'This model stays selected when the connection default changes.'
      : defaultModel ? `Currently using ${defaultModel} from the selected connection.` : 'Uses the connection’s default model.';
    modelHint.textContent = !connection ? '' : unavailableModel() ? missingModelMessage()
      : list?.error ? `${selection} Could not refresh models. ${list.error}` : selection;
    profileLimit.hidden = settings.profiles.length < MAX_CAST_PROFILES;
    profileLimit.textContent = profileLimit.hidden ? '' : CAST_PROFILE_LIMIT_NOTICE;
  }

  function render() {
    const editable = canEdit(), profile = activeProfile(), connection = activeConnection();
    master.set(settings.enabled); master.disable(!editable);
    autoPlay.set(settings.autoPlay); autoPlay.disable(!settings.enabled);
    showSummary.set(settings.showPlaybackSummaryInChat);
    if (decisionSummary && Boolean(playbackNotice) !== settings.showPlaybackSummaryInChat)
      showChatPlaybackNotice(settings.showPlaybackSummaryInChat ? decisionSummary.text : '', decisionSummary.message.id, true);
    fields.disabled = !editable;
    playback?.setReplayChat(editable && settings.enabled ? chatId : undefined);
    const expressionHint = settings.speakerMode !== 'decision'
      ? 'From dialogue needs Local + Decision under TTS settings → Speaker detection. The default stays on screen.'
      : !canUseDecision ? 'From dialogue needs the Decisions permission and a Decision connection. Using the default expression.'
      : '';
    living?.update(chatId, editable && settings.enabled, characters, expressionHint);
    settingsScope.textContent = settingsSource === 'card' ? 'TTS settings and the Voice Library are shared across chats for this card.'
      : 'TTS settings and the Voice Library are saved for this chat.';
    const options = [{ value: '', label: 'Choose a TTS connection' }, ...connections.map(entry => ({ value: entry.id, label: entry.name || entry.provider || entry.id }))];
    if (settings.connectionId && !connection) options.push({ value: settings.connectionId, label: 'Saved connection unavailable' });
    connectionControl.options(options); connectionControl.set(settings.connectionId);
    renderModels(connection);
    const blocked = unavailableModel() || !profile && settings.profiles.length >= MAX_CAST_PROFILES;
    const voices = usableVoices();
    for (const [key, input] of Object.entries(defaultsControls)) {
      const voice = profile?.[key] || '';
      const options = voiceOptions(voice, defaultLabels[key]);
      if (key === 'npc') options.splice(1, 0, npcMatchOption);
      input.options(options);
      input.set(key === 'npc' && profile?.npcAutoMatch ? npcMatchOption.value : voice);
      input.disable(!connection || blocked || key === 'narrator' && !voice && !voices.length);
    }
    speakerDetection.set(settings.speakerMode);
    decisionFields.hidden = settings.speakerMode !== 'decision';
    const decisionOptions = [{ value: '', label: 'Default Decision connection' }, ...decisionConnections];
    if (settings.speakerConnectionId && !decisionOptions.some(entry => entry.value === settings.speakerConnectionId))
      decisionOptions.push({ value: settings.speakerConnectionId, label: 'Saved Decision connection unavailable' });
    decisionConnection.options(decisionOptions);
    decisionConnection.set(settings.speakerConnectionId); decisionConnection.disable(!canUseDecision);
    decisionHint.textContent = !canUseDecision ? `${decisionReason || 'The Decision API is unavailable.'} Using local speaker detection.`
      : decisionConnectionsError || 'Sends the reply and cast names to review all spoken quotes together. Local detection fills in missing matches and takes over after 3 seconds.';
    libraryButton.disabled = !editable || !settings.enabled || !connection || Boolean(blocked);
    search.disabled = filter.disabled = customInput.disabled = add.disabled = !connection;
    refresh.disabled = !settings.enabled || !editable;
    if (!supported) notice.textContent = 'This version of Lumiverse lacks the extension controls for Cast Voices.';
    else if (chatId && !allowed) notice.textContent = 'Cast Voices needs Media permission and an eligible chat.';
    else if (connectionsError || catalogError) notice.textContent = connectionsError || catalogError;
    else if (notice.textContent.startsWith('Could not') || notice.textContent.startsWith('Cast Voices needs')) notice.textContent = '';
    if (libraryModal && libraryButton.disabled) closeLibrary();
    const provider = connection?.provider === 'openvox_tts' ? 'OpenVox' : 'The TTS provider';
    catalogNotice.textContent = connectionsError || (catalogError ? `${provider} is unavailable. Showing saved voices.` : '');
    if (catalogNotice.textContent) catalogNotice.textContent += ' Refresh voices before loading a library.';
    catalogNotice.hidden = !catalogNotice.textContent;
    renderVoices(); renderProfiles();
  }

  function setChat(nextId) {
    if (chatId === nextId) return;
    closeLibrary();
    playback?.stop();
    if (playbackNotice) ctx.dom.uninject?.(playbackNotice);
    playbackNotice = decisionSummary = null;
    catalogRequest?.controller.abort(); catalogRequest = null; attemptedCatalogKey = '';
    modelList?.controller.abort(); modelList = null; connectionsRequest = null;
    chatId = nextId; allowed = canUseDecision = false; characters = []; settings = authoritative = normalizeCastVoices(null);
    settingsSource = 'chat';
    ttsDetails.open = false;
    search.value = ''; filter.checked = false; voiceLimit = 60; catalogError = ''; notice.textContent = ''; render();
  }

  return {
    setChat,
    showStatus(status) {
      setChat(status.chatId);
      const wasAllowed = allowed;
      const wasDecisionAvailable = canUseDecision;
      const previous = settings;
      allowed = status.canUseCastVoices === true;
      canUseDecision = status.retrievalInfo?.available === true;
      decisionReason = status.retrievalInfo?.reason;
      if (!allowed) playback?.stop();
      characters = status.snapshot?.characters ?? [];
      settingsSource = status.castVoiceSettingsSource ?? 'chat';
      authoritative = normalizeCastVoices(status.castVoices);
      settings = pendingSaves.get(chatId)?.settings ?? authoritative;
      if (selectionChanged(previous, settings)) resetVoiceSelection();
      else if (!settings.enabled) { closeLibrary(); playback?.stop(); }
      render();
      if (allowed && canUseDecision && !wasDecisionAvailable && settings.speakerMode === 'decision') refreshDecisionConnections();
      if (allowed && !wasAllowed) void loadConnections();
      else if (allowed) void loadCatalog();
    },
    addProfile(card, character) {
      if (!supported || !['main', 'npc'].includes(character.role)) return;
      const row = element('label', 'sce-cast-profile', 'Voice'), select = element('select', 'sce-control');
      select.setAttribute('aria-label', `Voice for ${character.name}`); row.append(select);
      const effect = element('div', 'sce-hint'); effect.setAttribute('aria-live', 'polite'); card.append(row, effect);
      select.addEventListener('change', () => updateProfile(profile => {
        if (select.value) profile.assignments = { ...profile.assignments, [character.id]: select.value };
        else delete profile.assignments[character.id];
      }, 'chat'));
      profileRows.push({ character, select, effect });
    },
    clearProfiles() { profileRows.length = 0; },
    renderProfiles,
    autoPlay(payload) { playback?.autoPlay(payload); },
    activate() {
      if (canEdit()) void loadConnections();
      if (settings.speakerMode === 'decision') refreshDecisionConnections();
    },
    setDecisionConnections(payload) {
      decisionConnections = (payload.connections ?? []).map(entry => ({ value: entry.id, label: entry.name ?? entry.id }));
      decisionConnectionsError = payload.error ?? '';
      render();
    },
    messageChanged(type, payload) {
      if (payload?.chatId !== chatId) return;
      const previous = decisionSummary?.message, current = payload.message;
      if (previous && previous.id === (payload.messageId ?? current?.id)
        && (['MESSAGE_DELETED', 'MESSAGE_SWIPED', 'SWIPE_EDITED'].includes(type)
          || type === 'MESSAGE_EDITED' && current && (typeof current.content === 'string' && current.content !== previous.content
            || Number.isInteger(current.swipe_id) && current.swipe_id !== previous.swipe_id))) showPlaybackNotice('', previous.id);
      if (type !== 'MESSAGE_SENT') living?.messageChanged(type, payload);
      playback?.messageChanged(type, payload);
    },
    receive(payload) {
      if (payload.type === 'story_cast_voices_saved') {
        const pending = pendingSaves.get(payload.chatId);
        if (pending?.requestId !== payload.requestId) return;
        pendingSaves.delete(payload.chatId);
        if (payload.chatId !== chatId) {
          if (!payload.error && pending.scope === 'card' && payload.castVoiceSettingsSource === 'card' && chatId) requestStatus();
          return;
        }
        if (payload.error) {
          if (libraryModal && pending.libraryModal === libraryModal) fileMessage(`Could not save voice selections. ${payload.error}`);
          if (selectionChanged(settings, authoritative)) resetVoiceSelection();
          settings = authoritative; render(); notice.textContent = payload.error; requestStatus();
        } else {
          const previous = settings;
          authoritative = normalizeCastVoices(payload.settings); settings = authoritative;
          settingsSource = payload.castVoiceSettingsSource ?? settingsSource;
          if (selectionChanged(previous, settings)) {
            resetVoiceSelection();
            void loadCatalog();
          }
          render();
        }
      } else if (payload.type === 'story_cast_voice_message_result') {
        const pending = messageRequests.get(payload.requestId);
        if (pending?.chatId === payload.chatId) pending.finish(payload.error ? null : payload.message);
      } else if (payload.type === 'story_cast_voice_decision_result') {
        const pending = decisionRequests.get(payload.requestId);
        if (pending?.chatId === payload.chatId) pending.finish(payload);
      } else if (payload.type === 'story_cast_voice_preview_text') {
        if (previewReadRequest && payload.requestId === previewReadRequest) {
          previewReadRequest = null;
          if (payload.error) libraryNotice.textContent = `Could not load preview text. ${payload.error}`;
          else previewText.value = normalizeCastPreviewText(payload.text) || DEFAULT_CAST_PREVIEW_TEXT;
        } else if (previewSaveRequest && payload.requestId === previewSaveRequest) {
          previewSaveRequest = null;
          if (payload.error) {
            previewTextDirty = true;
            libraryNotice.textContent = `Could not save preview text. ${payload.error}`;
          } else if (libraryNotice.textContent.startsWith('Could not save preview text.')) libraryNotice.textContent = '';
        }
      }
    },
    destroy() { disposed = true; connectionsRequest = null; modelList?.controller.abort(); catalogRequest?.controller.abort(); closeLibrary(); living?.destroy(); playback?.destroy(); if (playbackNotice) ctx.dom.uninject?.(playbackNotice); },
  };
}
