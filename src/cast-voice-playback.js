import { castAttachmentId, castVoiceWav, joinCastWavs } from './cast-voice-audio.js';
import { DEFAULT_CAST_PREVIEW_TEXT, MAX_CAST_DECISION_TEXT, castSpeechQuotes, inheritedCastNarrator, normalizeCastPreviewText, parseCastSpeech, planCastSpeech, readCastVoiceRef } from './cast-voices.js';

export async function castVoiceRequest(path, options) {
  const response = await fetch(`/api/v1${path}`, { credentials: 'include', ...options });
  if (response.ok) return response;
  const details = await response.json().catch(() => null);
  throw new Error(typeof details?.error === 'string' ? details.error : `Lumiverse returned HTTP ${response.status}.`);
}

const requestJson = (path, signal) => castVoiceRequest(path, { signal }).then(response => response.json());
const castVolume = value => Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : .8;
const readVoiceSettings = signal => requestJson('/settings/voiceSettings', AbortSignal.any([signal, AbortSignal.timeout(5000)]))
  .then(setting => setting.value).catch(() => null);

// The inline player normally starts at full volume, independently of TTS.
// Initialize it before play when possible, leaving the actual recording untouched.
function observeCastVolume(ctx, chatId) {
  const controller = new AbortController();
  const initialized = new WeakMap();
  let volume, pending;
  function initialize(audio) {
    const id = castAttachmentId(audio);
    if (!id || !ctx.dom.getMessageId(audio)) return;
    const previous = initialized.get(audio);
    // A regenerated reply can reuse the element. Keep manual slider changes
    // even on a source swap, and never reset volume on resume or seek.
    if (previous?.id === id || audio.volume !== (previous?.volume ?? 1)) return;
    if (volume === undefined) {
      pending ??= readVoiceSettings(controller.signal).then(settings => {
        if (!controller.signal.aborted && volume === undefined) setVolume(settings?.ttsVolume);
      });
      return;
    }
    initialized.set(audio, { id, volume });
    try { audio.volume = volume; } catch { /* Some devices only support system volume. */ }
  }
  function scan() {
    for (const audio of document.querySelectorAll('audio[src]')) initialize(audio);
  }
  function setVolume(value) {
    volume = castVolume(value);
    scan();
  }
  const onAudio = event => initialize(event.target);
  document.addEventListener('loadstart', onAudio, true);
  document.addEventListener('play', onAudio, true);
  scan();
  return {
    chatId, setVolume,
    destroy() {
      controller.abort();
      document.removeEventListener('loadstart', onAudio, true);
      document.removeEventListener('play', onAudio, true);
    },
  };
}

const abortError = () => new DOMException('Playback stopped', 'AbortError');
const rejectedVoice = /\b(?:unknown|invalid|unsupported|unrecognized)\s+voice\b|\bvoice(?:[_ -]id)?[_ -](?:not[_ -]found|does not exist)\b|\bvoice[^\n]{0,90}\b(?:not found|does not exist|is invalid|is not supported)\b/i;

export function createCastVoicePlayback(ctx, { context, readMessage, decide, living, feedback, decisionFeedback }) {
  let audioContext, session, confirmation, replay;
  const forwarded = new WeakSet();
  const AudioEngine = globalThis.AudioContext ?? globalThis.webkitAudioContext;

  function stop() {
    const job = session;
    session = null;
    if (job) { job.unmark(); job.controller.abort(); }
    confirmation?.dismiss();
    confirmation = null;
  }

  function unlock() {
    audioContext ??= new AudioEngine();
    // Start resuming synchronously, while the speaker click still has activation.
    const ready = audioContext.resume();
    ready.catch(() => {});
    return ready;
  }

  async function playClip(buffer, volume, signal, performanceTrack, turn) {
    signal.throwIfAborted();
    const source = audioContext.createBufferSource(), gain = audioContext.createGain();
    source.buffer = buffer;
    gain.gain.value = castVolume(volume);
    source.connect(gain).connect(audioContext.destination);
    await new Promise((resolve, reject) => {
      let finish;
      const abort = () => { finish?.(); source.stop(); reject(abortError()); };
      source.onended = () => { finish?.(); signal.removeEventListener('abort', abort); source.disconnect(); gain.disconnect(); resolve(); };
      signal.addEventListener('abort', abort, { once: true });
      const startTime = audioContext.currentTime;
      source.start(startTime);
      finish = performanceTrack?.start(turn, audioContext, startTime);
    });
  }

  async function synthesize(item, speed, signal) {
    const response = await castVoiceRequest('/tts/synthesize', {
      method: 'POST', signal: AbortSignal.any([signal, AbortSignal.timeout(120000)]),
      headers: { 'Content-Type': 'application/json', Accept: 'audio/*' },
      body: JSON.stringify({ connectionId: item.connectionId, model: item.model, voice: item.voice, text: item.text,
        parameters: { ...(Number.isFinite(speed) ? { speed } : {}), ...item.parameters } }),
    });
    const clip = await response.blob();
    if (!clip.size || clip.type && !clip.type.startsWith('audio/')) throw new Error('The TTS connection returned no audio.');
    return clip;
  }

  async function synthesizeCastSegment(item, speed, signal, unavailableVoices) {
    if (item.fallbackVoice === undefined) return synthesize(item, speed, signal);
    const key = JSON.stringify([item.connectionId, item.model, item.voice]);
    if (!unavailableVoices.has(key)) {
      try { return await synthesize(item, speed, signal); }
      catch (error) {
        if (signal.aborted || !rejectedVoice.test(error.message)) throw error;
        unavailableVoices.add(key);
      }
    }
    return synthesize({ ...item, voice: item.fallbackVoice, model: item.fallbackVoice ? item.model : undefined }, speed, signal);
  }

  function markButton(button) {
    if (!button) return () => {};
    const label = button.getAttribute('aria-label');
    const title = button.getAttribute('title');
    const stopLabel = 'Stop Cast Voices';
    button.dataset.sceCastPlaying = '';
    button.setAttribute('aria-label', stopLabel);
    button.setAttribute('title', stopLabel);
    return () => {
      delete button.dataset.sceCastPlaying;
      for (const [key, value] of [['aria-label', label], ['title', title]]) {
        if (button.getAttribute(key) !== stopLabel) continue;
        if (value === null) button.removeAttribute(key); else button.setAttribute(key, value);
      }
    };
  }

  function forward(button, chatId) {
    if (!button?.isConnected || context()?.chatId !== chatId) return;
    forwarded.add(button);
    try { button.click(); } finally { forwarded.delete(button); }
  }

  async function run(job, ready, { automatic = false, preview, expectedContent } = {}) {
    const { chatId, messageId, button, controller, routing } = job;
    const signal = controller.signal;
    const settingsPromise = readVoiceSettings(signal);
    const parts = [];
    try {
      const message = preview ? null : await readMessage(chatId, messageId, signal, automatic || !routing.profile.narrator);
      job.message = message;
      signal.throwIfAborted();
      if (!preview && (!message || automatic && (message.hasAudio || message.content !== expectedContent))) {
        if (!automatic && !routing.connection.modelOverride) forward(button, chatId);
        return;
      }
      const hostSettings = await settingsPromise;
      signal.throwIfAborted();
      if (!preview && replay?.chatId === chatId) replay.setVolume(hostSettings?.ttsVolume);
      if (automatic && (!hostSettings?.ttsEnabled || hostSettings.ttsAutoPlay)) return;
      let narrator;
      if (!preview && !routing.profile.narrator) {
        const choices = [message.chatNarrator, hostSettings?.narrationVoice].map(readCastVoiceRef).filter(Boolean);
        let connections = routing.connections;
        if (choices.some(choice => !connections.some(connection => connection.id === choice.connectionId))) {
          connections = await ctx.connections.list({ kind: 'tts' }).catch(() => connections);
        }
        narrator = inheritedCastNarrator(routing.profile, connections, ...choices);
      }
      signal.throwIfAborted();
      const speechRules = hostSettings?.speechDetectionRules;
      const segments = preview ? null : parseCastSpeech(message.content, routing.characters, speechRules).segments;
      const validPlan = plan => plan.length > 0 && plan.length <= 80 && plan.every(item => item.text.length <= 5000);
      const performanceTrack = preview ? null : living?.begin(signal, message);
      const options = { ...routing, narrator, speechRules, segments, identifySpeakers: Boolean(performanceTrack) };
      let plan = preview ? [{ connectionId: routing.connection.id, model: routing.connection.modelOverride, ...preview }] : planCastSpeech(message.content, options);
      if (!validPlan(plan)) {
        if (routing.connection.modelOverride) throw new Error('No valid playback plan for the selected TTS model.');
        if (!automatic) forward(button, chatId);
        return;
      }
      if (!preview && message.hasAudio && !await confirmReplacement(signal)) return;
      signal.throwIfAborted();
      // Uses Lumiverse's live Media permission check and stops any native playback.
      ctx.tts.stop();
      await Promise.race([ready, new Promise((_, reject) => {
        const resumeTimeout = AbortSignal.any([signal, AbortSignal.timeout(5000)]);
        if (resumeTimeout.aborted) reject(resumeTimeout.reason);
        else resumeTimeout.addEventListener('abort', () => reject(resumeTimeout.reason), { once: true });
      })]);
      signal.throwIfAborted();
      if (!preview && routing.useDecision) {
        const started = performance.now();
        const quotes = castSpeechQuotes(segments);
        const cast = new Map(routing.characters.filter(({ role }) => role === 'main' || role === 'npc').map(character => [character.id, character]));
        let outcome = !quotes.length ? 'no_quotes' : !routing.decisionAvailable ? 'unavailable' : !cast.size ? 'no_cast'
          : message.content.length > MAX_CAST_DECISION_TEXT ? 'oversize' : '';
        const includeExpressions = performanceTrack?.expressionSpeakers.size > 0;
        const result = outcome ? null : await decide(chatId, message, routing.speakerConnectionId, signal, includeExpressions);
        signal.throwIfAborted();
        outcome ||= result?.outcome ?? 'failed';
        let matched = 0;
        if (result?.attributions && Object.keys(result.attributions).length) {
          const attributedSegments = segments.map(segment => {
            const speaker = segment.action === 'speech' && segment.quoteIndex !== undefined
              ? cast.get(result.attributions[segment.quoteIndex]) : undefined;
            if (!speaker) return segment;
            matched++;
            const expression = performanceTrack?.expressionSpeakers.has(speaker.id) ? result.expressions?.[segment.quoteIndex] : undefined;
            return { ...segment, speaker, expression };
          });
          const attributedPlan = planCastSpeech(message.content, { ...options, segments: attributedSegments });
          if (validPlan(attributedPlan)) plan = attributedPlan;
          else { outcome = 'audio_limit'; matched = 0; }
        }
        const expressions = plan.filter(item => item.expression).map(item => cast.get(item.speakerId).name + ' → ' + item.expression);
        decisionFeedback({ outcome, matched, total: quotes.length, elapsedMs: performance.now() - started,
          expressions, expressionsLimited: result?.expressionsLimited }, message);
      }
      if (plan.some(item => item.model && !item.voice)) throw new Error('Choose a voice for the selected TTS model.');
      const unavailableVoices = new Set();
      const prepare = item => synthesizeCastSegment(item, hostSettings?.ttsSpeed, signal, unavailableVoices)
        .then(async clip => {
          signal.throwIfAborted();
          const buffer = await audioContext.decodeAudioData(await clip.arrayBuffer());
          signal.throwIfAborted();
          // Speech can buffer ahead even when the next animation must wait its turn.
          const animate = () => performanceTrack?.prepare(item.speakerId, buffer);
          // Lumiverse joins segments using the first input's stream parameters.
          // Save the decoded samples so a 48 kHz voice after a 24 kHz narrator
          // keeps its original duration and pitch. One clip needs no joining.
          const recording = plan.length > 1 ? castVoiceWav(buffer) : clip;
          return { recording, buffer, animate, turn: performanceTrack?.preloadNext ? animate() : undefined };
        }).catch(error => ({ error }));
      // Only one TTS request runs at a time. Animation capacity is independent.
      const ahead = performanceTrack?.speechAhead ?? 1;
      // Keep the portrait switch locked across gaps between live passages.
      performanceTrack?.setGenerating(true);
      const queue = [prepare(plan[0])];
      let next = 1;
      while (queue.length) {
        const { recording, buffer, turn, animate, error } = await queue.shift();
        if (error) throw error;
        signal.throwIfAborted();
        while (queue.length < ahead && next < plan.length) {
          const item = plan[next++];
          const previous = queue.at(-1);
          queue.push(previous ? previous.then(result =>
            result.error || signal.aborted ? result : prepare(item)) : prepare(item));
        }
        const prepared = turn ?? animate();
        const current = parts.length;
        performanceTrack?.prepareExpressions(plan.slice(current, current + (performanceTrack.preloadNext ? 2 : 1)));
        await playClip(buffer, hostSettings?.ttsVolume, signal, performanceTrack, await prepared);
        parts.push(recording);
      }
      performanceTrack?.setGenerating(false);
      if (preview) return;
      async function saveRecording(segments, filename) {
        const current = await readMessage(chatId, messageId, signal, true);
        if (!current || current.content !== message.content || current.swipe_id !== message.swipe_id
          || current.hasAudio !== message.hasAudio || current.audioId !== message.audioId) return;
        signal.throwIfAborted();
        const form = new FormData();
        form.append('chatId', chatId);
        form.append('messageId', messageId);
        form.append('swipeId', String(message.swipe_id));
        if (filename) form.append('filename', filename);
        segments.forEach((part, index) => form.append('segment', part, `cast-${index}`));
        return castVoiceRequest('/tts/save-message-audio', { method: 'POST', body: form, signal });
      }
      let saved;
      try { saved = await saveRecording(parts); }
      catch (error) {
        // Only this explicit pre-save rejection is safe to retry. Network errors
        // may mean the server already replaced the attachment.
        if (parts.length < 2 || !error.message?.startsWith('naive concat fallback only supports audio/mpeg segments')) throw error;
        signal.throwIfAborted();
        saved = await saveRecording([joinCastWavs(parts, audioContext.sampleRate)], `tts-${messageId}-swipe-${message.swipe_id}.wav`);
      }
      if (saved && performanceTrack) performanceTrack.save(message, await saved.json().catch(() => null));
    } catch (error) {
      if (!signal.aborted) {
        controller.abort();
        feedback(`Cast Voices: ${error.message ?? error}`, messageId);
        if (!routing.connection.modelOverride && !parts.length && !automatic && /connection not found|unknown TTS provider/i.test(error.message)) forward(button, chatId);
      }
    } finally {
      if (session === job) { job.unmark(); session = null; }
    }
  }

  function confirmReplacement(signal) {
    if (!ctx.ui.showModal) return Promise.resolve(window.confirm('Regenerate the saved audio with Cast Voices?'));
    return new Promise(resolve => {
      const modal = ctx.ui.showModal({ title: 'Regenerate audio with Cast Voices' });
      confirmation = modal;
      let approved = false;
      const close = () => modal.dismiss();
      const copy = document.createElement('p');
      copy.textContent = 'Replace the saved audio for this reply with the current cast voices?';
      const actions = document.createElement('div');
      actions.className = 'sce-actions';
      for (const [label, approve] of [['Cancel', false], ['Regenerate Audio', true]]) {
        const button = document.createElement('button');
        button.type = 'button'; button.className = approve ? 'sce-button sce-primary' : 'sce-button'; button.textContent = label;
        button.addEventListener('click', () => { approved = approve; close(); });
        actions.append(button);
      }
      modal.root.append(copy, actions);
      modal.onDismiss(() => {
        signal.removeEventListener('abort', close);
        if (confirmation === modal) confirmation = null;
        resolve(approved && !signal.aborted);
      });
      signal.addEventListener('abort', close, { once: true });
    });
  }

  function start(routing, { button, messageId, preview, automatic = false, expectedContent }) {
    stop();
    if (!preview) feedback('', messageId);
    const ready = unlock();
    const job = { chatId: routing.chatId, routing, button, messageId, preview: Boolean(preview), controller: new AbortController(), unmark: markButton(button) };
    session = job;
    return run(job, ready, { preview, automatic, expectedContent });
  }

  function click(event) {
    const routing = context();
    if (event.isTrusted && AudioEngine && routing?.autoPlay && audioContext?.state !== 'running') unlock();
    const button = event.target?.closest?.('button[aria-pressed]');
    if (!button || forwarded.has(button) || !button.hasAttribute('title')
      || !button.querySelector('svg.lucide-volume2, svg.lucide-volume-2') || button.getAttribute('aria-pressed') === 'true') return;
    const messageId = ctx.dom.getMessageId?.(button);
    if (!AudioEngine || !messageId || !routing || !ctx.messages.getContent(messageId)?.trim()) return;
    const message = ctx.messages.getRecent(200).find(item => item.id === messageId);
    if (message?.is_user || message?.is_system || message?.hidden || message?.extra?.hidden || button.closest('[data-part="user"], [data-part="streaming"]')) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (session?.messageId === messageId) { stop(); return; }
    if (routing.blocked) { feedback(routing.blocked, messageId); return; }
    void start(routing, { messageId, button }).catch(error => feedback(error.message, messageId));
  }

  document.addEventListener('click', click, true);
  const unsubscribe = ctx.tts.subscribe?.(speaking => { if (speaking && session) stop(); });
  return {
    setReplayChat(chatId) {
      if (replay?.chatId === chatId) return;
      replay?.destroy();
      replay = chatId ? observeCastVolume(ctx, chatId) : null;
    },
    preview(routing, voice, text) {
      if (!AudioEngine) return Promise.reject(new Error('Audio preview is unavailable in this browser.'));
      return start(routing, { preview: { voice, text: normalizeCastPreviewText(text) || DEFAULT_CAST_PREVIEW_TEXT } });
    },
    stopPreview() { if (session?.preview) stop(); },
    autoPlay(payload) {
      const routing = context();
      if (routing?.autoPlay && !routing.blocked && payload?.chatId === routing.chatId && payload.messageId && typeof payload.content === 'string'
        && payload.generationType !== 'impersonate' && !payload.impersonateDraft && !payload.error && audioContext?.state === 'running' && !session) {
        void start(routing, { messageId: payload.messageId, automatic: true, expectedContent: payload.content }).catch(error => feedback(error.message, payload.messageId));
      }
    },
    messageChanged(type, payload) {
      if (!session?.messageId || session.messageId !== (payload.messageId ?? payload.message?.id)) return;
      if (type === 'MESSAGE_DELETED' || type === 'MESSAGE_SWIPED' || type === 'SWIPE_EDITED') stop();
      else if (type === 'MESSAGE_EDITED' && session.message && payload.message &&
        (payload.message.content !== session.message.content || (payload.message.swipe_id ?? 0) !== session.message.swipe_id)) stop();
    },
    stop,
    destroy() { document.removeEventListener('click', click, true); replay?.destroy(); unsubscribe?.(); stop(); audioContext?.close().catch(() => {}); },
  };
}
