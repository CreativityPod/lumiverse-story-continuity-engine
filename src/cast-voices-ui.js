import { castVoiceDefaults, normalizeCastVoices } from './cast-voices.js';
import { castVoiceRequest, createCastVoicePlayback } from './cast-voice-playback.js';

export function createCastVoicesUI(ctx, section, { element, control, button, requestStatus }) {
  let chatId, settings = normalizeCastVoices(null), authoritative = settings, allowed = false, characters = [];
  let connections = [], catalog = [], catalogKey = '', attemptedCatalogKey = '', catalogError = '', connectionsError = '', requestNumber = 0;
  let catalogRequest, connectionsRequest, playbackNotice, disposed = false, voiceLimit = 60;
  const pendingSaves = new Map(), messageRequests = new Map(), profileRows = [];
  const sessionId = ctx.frontendSessionId || globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random()}`;
  const nextRequest = purpose => `cast-${purpose}-${sessionId}-${++requestNumber}`;
  const supported = typeof ctx.tts?.stop === 'function' && typeof ctx.connections?.list === 'function'
    && typeof ctx.messages?.getContent === 'function' && typeof ctx.messages?.getRecent === 'function' && typeof ctx.dom.getMessageId === 'function';
  const activeConnection = () => connections.find(connection => connection.id === settings.connectionId);
  const profileKey = connection => JSON.stringify([connection.id ?? connection.connectionId, connection.model ?? '']);
  const activeProfile = () => {
    const connection = activeConnection();
    return connection && settings.profiles.find(profile => profileKey(profile) === profileKey(connection));
  };
  const voiceEntries = () => {
    const profile = activeProfile(), connection = activeConnection();
    if (!connection) return [];
    const entries = new Map(catalogKey === profileKey(connection) ? catalog.map(voice => [voice.id, voice]) : []);
    if (connection.voice && !entries.has(connection.voice)) entries.set(connection.voice, { id: connection.voice, name: connection.voice });
    for (const id of profile?.custom ?? []) if (!entries.has(id)) entries.set(id, { id, name: id });
    return [...entries.values()];
  };
  const usableVoices = () => {
    const enabled = new Set(activeProfile()?.enabled);
    return voiceEntries().filter(voice => enabled.has(voice.id));
  };
  const routing = () => {
    const connection = activeConnection(), profile = activeProfile();
    if (!supported || !allowed || !chatId || !settings.enabled || !connection || !profile) return null;
    return { chatId, connection, profile, usable: usableVoices().map(voice => voice.id), connectionVoice: connection.voice, characters, autoPlay: settings.autoPlay };
  };

  function showPlaybackNotice(text, messageId) {
    notice.textContent = text;
    if (playbackNotice) ctx.dom.uninject?.(playbackNotice);
    const target = messageId && ctx.dom.findMessageElement?.(messageId);
    if (target && ctx.dom.inject) {
      playbackNotice = ctx.dom.inject(target, '<div class="sce-cast-playback-notice" role="status"></div>', 'beforeend');
      const child = playbackNotice?.querySelector('.sce-cast-playback-notice');
      if (child) child.textContent = text;
    }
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
    const requestId = nextRequest('message');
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

  const playback = supported ? createCastVoicePlayback(ctx, { context: routing, readMessage, feedback: showPlaybackNotice }) : null;
  const description = element('div', 'sce-hint', 'Enable text-to-speech in Lumiverse, then use the existing speaker button to hear the cast voices in this chat.');
  section.append(description);
  const master = control('switch', section, 'Use Cast Voices in this chat', false, {}, value => update(draft => { draft.enabled = value; }));
  const fields = element('fieldset', 'sce-cast-fields');
  section.append(fields);
  const connectionControl = control('select', fields, 'TTS connection', '', { options: [] }, value => update(draft => { draft.connectionId = value; }));
  const defaults = element('div', 'sce-cast-defaults');
  fields.append(defaults);
  const defaultsControls = Object.fromEntries([['narrator', 'Default narrator voice'], ['main', 'Default main character voice']].map(([key, label]) => [key,
    control('select', defaults, label, '', { options: [] }, value => updateProfile(profile => { profile[key] = value; }))]));

  const library = element('details', 'sce-details sce-cast-library');
  const libraryLabel = element('summary', '', 'Voice library'), libraryBody = element('div', 'sce-details-body');
  library.open = true; library.append(libraryLabel, libraryBody); fields.append(library);
  const tools = element('div', 'sce-cast-tools'), search = element('input', 'sce-control');
  search.type = 'search'; search.placeholder = 'Search voices'; search.setAttribute('aria-label', 'Search voices'); tools.append(search);
  const only = element('label', 'sce-check'), filter = element('input');
  filter.type = 'checkbox'; only.append(filter, 'Enabled only'); tools.append(only);
  const refresh = button(tools, 'Refresh voices', () => void loadConnections(true));
  const tiles = element('div', 'sce-cast-tiles');
  const custom = element('details', 'sce-details'), customInput = element('input', 'sce-control');
  custom.append(element('summary', '', 'Add by voice ID'));
  const form = element('form', 'sce-cast-tools');
  customInput.type = 'text'; customInput.maxLength = 512; customInput.required = true;
  customInput.placeholder = 'Voice ID'; customInput.setAttribute('aria-label', 'Custom voice ID');
  form.append(customInput);
  const add = element('button', 'sce-button', 'Add voice'); add.type = 'submit'; form.append(add); custom.append(form);
  libraryBody.append(tools, tiles, custom);
  const autoPlay = control('switch', fields, 'Auto-play Cast Voices', false, {
    hint: 'Turn off Lumiverse’s Auto-play responses before using cast autoplay.',
  }, value => update(draft => { draft.autoPlay = value; }));
  const notice = element('div', 'sce-hint'); notice.setAttribute('role', 'status'); section.append(notice);
  search.addEventListener('input', () => { voiceLimit = 60; renderVoices(); });
  filter.addEventListener('change', () => { voiceLimit = 60; renderVoices(); });
  form.addEventListener('submit', event => {
    event.preventDefault();
    const id = customInput.value.trim();
    if (!id || !activeConnection()) return;
    updateProfile(profile => {
      if (!voiceEntries().some(voice => voice.id === id)) profile.custom.push(id);
      if (!profile.enabled.includes(id)) profile.enabled.push(id);
    });
    customInput.value = ''; search.value = ''; renderVoices();
  });

  function canEdit() { return Boolean(supported && allowed && chatId && !disposed); }

  function update(change) {
    if (!canEdit()) return;
    const draft = structuredClone(settings);
    change(draft);
    const connection = connections.find(entry => entry.id === draft.connectionId);
    if (draft.enabled && connection?.voice) ensureProfile(draft, connection);
    const priorConnection = settings.connectionId;
    settings = normalizeCastVoices(draft);
    if (settings.connectionId !== priorConnection || !settings.enabled) playback?.stop();
    if (settings.connectionId !== priorConnection) { search.value = ''; filter.checked = false; voiceLimit = 60; attemptedCatalogKey = ''; catalogError = ''; }
    save();
    render();
    void loadCatalog();
  }

  function ensureProfile(draft, connection) {
    let profile = draft.profiles.find(entry => profileKey(entry) === profileKey(connection));
    if (!profile) {
      const voice = connection.voice || '';
      profile = { connectionId: connection.id, model: connection.model ?? '', enabled: voice ? [voice] : [], custom: [], narrator: voice, main: voice, assignments: {} };
      draft.profiles.unshift(profile);
    }
    return profile;
  }

  function updateProfile(change) {
    const connection = activeConnection();
    if (!connection) return;
    update(draft => change(ensureProfile(draft, connection)));
  }

  function save() {
    const requestId = nextRequest('save');
    pendingSaves.set(chatId, { requestId, settings });
    try { ctx.sendToBackend({ type: 'story_save_cast_voices', chatId, requestId, settings }); }
    catch (error) {
      pendingSaves.delete(chatId);
      settings = authoritative;
      notice.textContent = `Cast Voices settings could not be saved. ${error.message}`;
    }
  }

  async function loadConnections(force = false) {
    if (!canEdit() || connectionsRequest && !force) return;
    const token = {};
    connectionsRequest = token;
    try {
      const result = await ctx.connections.list({ kind: 'tts' });
      if (connectionsRequest !== token || disposed) return;
      connections = result.filter(value => typeof value?.id === 'string');
      connectionsError = '';
    } catch (error) {
      if (connectionsRequest !== token || disposed) return;
      connectionsError = `Could not load TTS connections. ${error.message}`;
    } finally {
      if (connectionsRequest === token) { connectionsRequest = null; render(); }
    }
    if (connectionsRequest || disposed) return;
    await loadCatalog(force);
  }

  async function loadCatalog(force = false) {
    const connection = activeConnection();
    if (!canEdit() || !connection) return;
    const key = profileKey(connection);
    if (!force && attemptedCatalogKey === key) return;
    catalogRequest?.controller.abort();
    const controller = new AbortController(), request = { key, controller };
    catalogRequest = request;
    attemptedCatalogKey = key;
    catalogError = '';
    render();
    try {
      const response = await castVoiceRequest(`/tts-connections/${encodeURIComponent(connection.id)}/voices`, {
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(30000)]),
      });
      const result = await response.json();
      if (catalogRequest !== request || disposed) return;
      if (result.error) throw new Error(result.error);
      catalog = Array.isArray(result.voices) ? result.voices.filter(voice => typeof voice?.id === 'string' && voice.id.trim()) : [];
      catalogKey = key;
    } catch (error) {
      if (catalogRequest !== request || disposed) return;
      catalogError = `Could not load voices. ${error.message}`;
    } finally {
      if (catalogRequest === request) {
        catalogRequest = null;
        render();
        if (canEdit() && key === profileKey(activeConnection() ?? {}) && !activeProfile() && connection.voice && settings.enabled) updateProfile(() => {});
      }
    }
  }

  function voiceOptions(current, label) {
    const options = [{ value: '', label }];
    const voices = usableVoices();
    if (current && !voices.some(voice => voice.id === current)) options.push({ value: current, label: `${voiceName(current)} · unavailable` });
    return [...options, ...voices.map(voice => ({ value: voice.id, label: voice.name || voice.id }))];
  }

  function voiceName(id) { return voiceEntries().find(voice => voice.id === id)?.name || id; }

  function renderVoices() {
    const profile = activeProfile();
    const available = voiceEntries();
    const enabled = new Set(profile?.enabled ?? []);
    const query = search.value.trim().toLowerCase();
    libraryLabel.textContent = `Voice library · ${available.filter(voice => enabled.has(voice.id)).length} enabled`;
    const focusVoice = document.activeElement?.dataset?.sceVoiceId;
    tiles.replaceChildren();
    const visible = available.filter(voice => (!filter.checked || enabled.has(voice.id)) && `${voice.name || ''} ${voice.id}`.toLowerCase().includes(query));
    for (const voice of visible.slice(0, voiceLimit)) {
      const tile = element('div', 'sce-cast-voice'), body = element('div'), name = element('span', '', voice.name || voice.id);
      body.append(name);
      if (voice.name && voice.name !== voice.id) body.append(element('small', 'sce-hint', voice.id));
      const preview = button(tile, 'Preview', () => {
        notice.textContent = `Previewing ${voice.name || voice.id}…`;
        const connection = activeConnection();
        if (!connection) return;
        void playback.preview({ chatId, connection }, voice.id).then(() => {
          if (notice.textContent.startsWith('Previewing')) notice.textContent = '';
        }).catch(error => { notice.textContent = error.message; });
      });
      preview.setAttribute('aria-label', `Preview ${voice.name || voice.id}`);
      const toggle = element('input', 'sce-cast-switch');
      toggle.type = 'checkbox'; toggle.setAttribute('role', 'switch'); toggle.checked = enabled.has(voice.id);
      toggle.setAttribute('aria-label', `Enable ${voice.name || voice.id}`); toggle.dataset.sceVoiceId = voice.id;
      toggle.addEventListener('change', () => updateProfile(current => {
        current.enabled = toggle.checked ? [...current.enabled, voice.id] : current.enabled.filter(id => id !== voice.id);
      }));
      tile.prepend(body); tile.append(toggle); tiles.append(tile);
      if (focusVoice === voice.id) toggle.focus();
    }
    if (!visible.length) tiles.append(element('div', 'sce-hint', catalogRequest ? 'Loading voices…' : activeConnection() ? 'No matching voices.' : 'Choose a TTS connection.'));
    if (visible.length > voiceLimit) button(tiles, 'Show more voices', () => { voiceLimit += 60; renderVoices(); });
  }

  function renderProfiles() {
    const profile = activeProfile(), connection = activeConnection();
    const usable = usableVoices().map(voice => voice.id);
    const defaults = profile ? castVoiceDefaults(profile, usable, connection.voice) : {};
    for (const { character, select, effect } of profileRows) {
      const selected = profile && Object.hasOwn(profile.assignments, character.id) ? profile.assignments[character.id] : '';
      select.replaceChildren(...voiceOptions(selected, 'Use default main character voice').map(entry => {
        const option = element('option', '', entry.label); option.value = entry.value;
        option.disabled = Boolean(entry.value && !usable.includes(entry.value)); return option;
      }));
      select.value = selected;
      select.disabled = !canEdit() || !settings.enabled || !profile || !usable.length;
      effect.textContent = !settings.enabled || !defaults.main ? 'Uses Lumiverse TTS' : selected && usable.includes(selected) ? ''
        : `${selected ? 'Assigned voice unavailable · ' : 'Inherited · '}${voiceName(defaults.main)}`;
    }
  }

  function render() {
    const editable = canEdit(), profile = activeProfile(), connection = activeConnection();
    master.set(settings.enabled); master.disable(!editable);
    autoPlay.set(settings.autoPlay);
    fields.disabled = !editable || !settings.enabled;
    const options = [{ value: '', label: 'Choose a TTS connection' }, ...connections.map(entry => ({ value: entry.id, label: [entry.name || entry.provider, entry.model].filter(Boolean).join(' · ') }))];
    if (settings.connectionId && !connection) options.push({ value: settings.connectionId, label: 'Saved connection unavailable' });
    connectionControl.options(options); connectionControl.set(settings.connectionId);
    const usable = usableVoices().map(voice => voice.id);
    for (const [key, input] of Object.entries(defaultsControls)) {
      const selected = profile?.[key] || '';
      input.options(voiceOptions(selected, 'Use an enabled voice')); input.set(selected); input.disable(!connection || !usable.length);
    }
    search.disabled = filter.disabled = customInput.disabled = add.disabled = !connection;
    refresh.disabled = !settings.enabled || !editable;
    if (!supported) notice.textContent = 'This version of Lumiverse lacks the extension controls for Cast Voices.';
    else if (chatId && !allowed) notice.textContent = 'Cast Voices needs Media permission and an eligible chat.';
    else if (connectionsError || catalogError) notice.textContent = connectionsError || catalogError;
    else if (notice.textContent.startsWith('Could not') || notice.textContent.startsWith('Cast Voices needs')) notice.textContent = '';
    renderVoices(); renderProfiles();
  }

  function setChat(nextId) {
    if (chatId === nextId) return;
    playback?.stop();
    if (playbackNotice) ctx.dom.uninject?.(playbackNotice);
    playbackNotice = null;
    catalogRequest?.controller.abort(); catalogRequest = null; attemptedCatalogKey = '';
    chatId = nextId; allowed = false; characters = []; settings = authoritative = normalizeCastVoices(null);
    search.value = ''; filter.checked = false; voiceLimit = 60; catalogError = ''; notice.textContent = ''; render();
  }

  return {
    setChat,
    showStatus(status) {
      setChat(status.chatId);
      const wasAllowed = allowed;
      const priorConnection = settings.connectionId;
      allowed = status.canUseCastVoices === true;
      if (!allowed) playback?.stop();
      characters = status.snapshot?.characters ?? [];
      authoritative = normalizeCastVoices(status.castVoices);
      settings = pendingSaves.get(chatId)?.settings ?? authoritative;
      if (!settings.enabled || settings.connectionId !== priorConnection) playback?.stop();
      render();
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
      }));
      profileRows.push({ character, select, effect });
    },
    clearProfiles() { profileRows.length = 0; },
    renderProfiles,
    autoPlay(payload) { playback?.autoPlay(payload); },
    activate() { if (canEdit()) void loadConnections(); },
    messageChanged(type, payload) { if (payload?.chatId === chatId) playback?.messageChanged(type, payload); },
    receive(payload) {
      if (payload.type === 'story_cast_voices_saved') {
        if (pendingSaves.get(payload.chatId)?.requestId !== payload.requestId) return;
        pendingSaves.delete(payload.chatId);
        if (payload.chatId !== chatId) return;
        if (payload.error) {
          settings = authoritative; render(); notice.textContent = payload.error; requestStatus();
        } else { authoritative = normalizeCastVoices(payload.settings); settings = authoritative; render(); }
      } else if (payload.type === 'story_cast_voice_message_result') {
        const pending = messageRequests.get(payload.requestId);
        if (pending?.chatId === payload.chatId) pending.finish(payload.error ? null : payload.message);
      }
    },
    destroy() { disposed = true; catalogRequest?.controller.abort(); playback?.destroy(); if (playbackNotice) ctx.dom.uninject?.(playbackNotice); },
  };
}
