import { castAttachmentId } from './cast-voice-audio.js';
import { livingExpressionQueue } from './living-cast-expressions.js';

function livingVideo() {
  const clip = document.createElement('video');
  clip.muted = clip.defaultMuted = clip.playsInline = true;
  clip.preload = 'auto';
  clip.crossOrigin = 'anonymous';
  clip.hidden = true;
  clip.disablePictureInPicture = true;
  clip.setAttribute('aria-hidden', 'true');
  return clip;
}

// A single muted video follows either a Web Audio source during synthesis or
// Lumiverse's <audio> element during saved playback. No independent audio timer.
export function createLivingPlayer(stage, client, notice) {
  let active, frame, owner;
  let video, ahead;
  function matches(turn, card) {
    if (!card || card.dataset.portraitMode === 'expression' || !(turn.videoPath || turn.filename)) return false;
    // Older filename-only timelines predate LAN support and have no origin.
    if (turn.videoPath || turn.origin) {
      if (turn.origin !== client.origin) return false;
    } else if (!client.loopback) return false;
    return turn.image === card.dataset.image && turn.emotion === card.dataset.emotion;
  }
  function preloadSaved(turn) {
    if (turn && !matches(turn, stage.cards.get(turn.speakerId))) turn = null;
    if (turn === ahead?.turn || !turn && !ahead) return;
    if (ahead) {
      ahead.clip.removeAttribute('src');
      ahead.clip.load();
      ahead = null;
    }
    if (!turn) return;
    try {
      const clip = livingVideo();
      clip.src = client.mediaUrl(turn.videoPath ?? turn.filename);
      ahead = { turn, clip };
    } catch { /* A stale reference must not interrupt the current speaker. */ }
  }
  function attach(turn, card) {
    const next = ahead?.turn === turn;
    const clip = next ? ahead.clip : turn.preload ?? livingVideo();
    if (next) ahead = null;
    video = clip;
    clip.onerror = () => {
      if (video !== clip) return;
      clip.hidden = true;
      notice('Clip unavailable. Playing audio with the portrait.');
    };
    clip.onplaying = () => { if (video === clip && !clip.error) clip.hidden = false; };
    card.append(clip);
    if (!clip.hasAttribute('src')) clip.src = client.mediaUrl(turn.videoPath ?? turn.filename);
    if (clip.error) clip.onerror();
  }

  function clear() {
    if (!active) return;
    active.card.removeAttribute('data-speaking');
    active.card.querySelector('small').textContent = 'Idle';
    active = null;
    stage.setSpeaker?.(null);
    detachVideo();
  }
  function detachVideo() {
    if (video) {
      video.onerror = video.onplaying = null;
      video.pause();
      video.hidden = true;
      video.removeAttribute('src');
      video.load();
      video.remove();
      video = null;
    }
  }
  function stop() {
    if (frame !== undefined) window.cancelAnimationFrame(frame);
    frame = owner = undefined;
    preloadSaved(null);
    clear();
    stage.setPlaying?.(false);
  }
  function show(turn, time, paused, rate) {
    if (active?.turn !== turn) {
      clear();
      const card = stage.cards.get(turn?.speakerId);
      if (!card) return;
      active = { card, turn };
      card.dataset.speaking = '';
      card.querySelector('small').textContent = 'Speaking';
      stage.setSpeaker?.(card);
    }
    if (video && !matches(turn, active.card)) detachVideo();
    // Audio-first turns can acquire their clip after speech has already started.
    if (active && !video && matches(turn, active.card)) attach(turn, active.card);
    if (!active || !video || video.error || active.failed) return;
    if (video.readyState < 1) return;
    if (paused && !video.paused) video.pause();
    const desired = Math.min(time, Math.max(0, video.duration - 0.04));
    if (!video.seeking && Math.abs(video.currentTime - desired) > 0.085) video.currentTime = desired;
    if (!paused && video.paused && !video.ended && !active.pending) {
      const current = active;
      current.pending = true;
      video.play().catch(() => {
        if (active !== current || current.paused) return;
        current.failed = video.hidden = true;
        notice('Video playback blocked. Continuing with audio.');
      }).finally(() => { current.pending = false; });
    }
    active.paused = paused;
    if (video.playbackRate !== rate) video.playbackRate = rate;
  }
  function follow(source, turns, readClock) {
    stop();
    owner = source;
    let replayPaused;
    const tick = () => {
      if (source !== owner) return;
      try {
        const clock = readClock();
        if (!clock) return stop();
        // Keep the paused frame visible. Seeking or buffering alone isn't a user pause.
        const paused = source.tagName === 'AUDIO' && source.paused;
        if (paused !== replayPaused) {
          replayPaused = paused;
          stage.setPlaying?.(true, paused);
        }
        const index = turns.findIndex(item => clock.time >= item.start && clock.time < item.start + item.duration);
        const turn = turns[index];
        show(turn, clock.time - (turn?.start ?? 0), clock.paused, clock.rate);
        if (turns.length > 1) preloadSaved(stage.preloadNext && index >= 0 ? turns[index + 1] : null);
        frame = window.requestAnimationFrame(tick);
      } catch { stop(); notice('Video unavailable. Continuing with audio.'); }
    };
    tick();
    return () => { if (owner === source) stop(); };
  }
  return { follow, stop, stopReplay(messageId) {
    if (owner?.tagName === 'AUDIO' && (!messageId || owner.dataset.sceLivingMessage === messageId)) stop();
  } };
}

export function livingTimelineKey(chatId, audioId) {
  return 'sce:living:audio:' + JSON.stringify([chatId, audioId]);
}

// Listen in capture phase because HTMLMediaElement play events do not bubble.
// Ignore unrelated audio and bind to the actual immutable attachment returned by SCE.
export function observeLivingReplay(chatId, player, ctx) {
  const onPlay = event => {
    const audio = event.target;
    if (audio.tagName !== 'AUDIO' || !audio.src) return;
    player.stopReplay();
    const id = castAttachmentId(audio);
    if (!id) return;
    let saved;
    try { saved = JSON.parse(window.localStorage.getItem(livingTimelineKey(chatId, id))); } catch { return; }
    if (!Array.isArray(saved?.turns) || ctx.dom.getMessageId(audio) !== saved.messageId) return;
    const message = ctx.messages.getRecent(200).find(item => item.id === saved.messageId);
    if (message && (message.swipe_id ?? 0) !== saved.swipeId) return;
    const src = audio.src;
    audio.dataset.sceLivingMessage = saved.messageId;
    player.follow(audio, saved.turns, () => {
      if (!audio.isConnected || audio.src !== src || audio.ended) return null;
      return { time: audio.currentTime, rate: audio.playbackRate, paused: audio.paused || audio.seeking || audio.readyState < 3 };
    });
  };
  document.addEventListener('play', onPlay, true);
  return () => document.removeEventListener('play', onPlay, true);
}

// ComfyUI schedules GPU work. Submit in speech order, but allow polling and
// video buffering to overlap the next submission and the current audio.
export function livingPerformance({ chatId, client, portraits, stage, player, signal, notice,
  mode = 'sync', fps = 25, preloadNext = true }) {
  const turns = [];
  const progress = stage.progress ?? stage.status;
  const active = new Set();
  const capacity = preloadNext ? 2 : 1;
  let failed = false, elapsed = 0, nextSubmission = Promise.resolve(), attachment;
  const skip = new AbortController();
  let expressionProgress = '';
  const expressions = livingExpressionQueue({ client, portraits, cachedOnly: mode === 'cached', notice,
    signal: AbortSignal.any([signal, skip.signal]), videoSubmitted: () => nextSubmission,
    progress(text) { expressionProgress = text; updateQueue(); } });
  function updateQueue() {
    if (signal.aborted) return;
    if (stage.progress || !failed && !skip.signal.aborted) {
      const text = [...active].map(job => job.text).concat(expressionProgress).filter(Boolean).join(' · ');
      if (progress.textContent !== text) progress.textContent = progress.title = text;
    }
    const busy = active.size > 0 || Boolean(expressionProgress);
    if (stage.skip) {
      stage.skip.hidden = !busy;
      const audioNow = mode !== 'audio' && active.size > 0;
      stage.skip.textContent = audioNow ? 'Audio now' : 'Skip render';
      stage.skip.title = audioNow ? 'Use audio now' : 'Skip rendering';
      stage.skip.setAttribute('aria-label', stage.skip.title);
    }
    stage.setRendering?.(busy);
  }
  if (stage.skip) stage.skip.onclick = () => skip.abort();
  player.stop();

  function prepare(speakerId, buffer) {
    const turn = { speakerId, duration: buffer.duration, start: 0 };
    const portrait = portraits.get(speakerId);
    if (!portrait || portrait.portraitMode === 'expression' || failed || signal.aborted || skip.signal.aborted) return Promise.resolve(turn);

    // Only the next submission waits on this gate. Playback awaits the full
    // job, including canplay. Cache hits and errors also release the gate.
    const previous = nextSubmission;
    let release;
    nextSubmission = new Promise(resolve => { release = resolve; });
    const job = { text: '' };
    job.done = previous.then(async () => {
      if (active.size >= capacity) await Promise.race([...active].map(item => item.done));
      if (portrait.portraitMode === 'expression' || failed || signal.aborted || skip.signal.aborted) return turn;
      return render(job, turn, portrait, buffer, release);
    }).finally(release);
    return mode === 'audio' ? Promise.resolve(turn) : job.done;
  }
  async function render(job, turn, portrait, buffer, release) {
    if (buffer.duration > 30) {
      notice('Passages over 30 seconds use a still portrait to limit FLOAT memory use.');
      return turn;
    }
    active.add(job);
    const timeout = AbortSignal.any([signal, skip.signal, AbortSignal.timeout(90000)]);
    job.text = mode === 'cached' ? '' : 'Preparing ' + portrait.name + '…';
    updateQueue();
    try {
      Object.assign(turn, { image: portrait.image, emotion: portrait.emotion });
      turn.origin = client.origin;
      const path = await client.render(turn.image, turn.emotion, buffer, timeout, (status, fraction) => {
        if (timeout.aborted) return;
        const percent = Number.isFinite(fraction) ? ' ' + Math.round(fraction * 100) + '%' : '';
        job.text = status === 'queued' ? 'Queued ' + portrait.name + '…' : 'Rendering ' + portrait.name + percent;
        updateQueue();
      }, { fps, cachedOnly: mode === 'cached', onSubmitted: release });
      timeout.throwIfAborted();
      release(); // A cached clip can buffer while the next request starts.
      job.text = '';
      updateQueue();
      if (!path) return turn;
      turn.videoPath = path;
      if (attachment) persist();
      // The player picks up late clips on its next clock tick. Only preload
      // audio-first turns which have not begun yet.
      if (mode === 'audio' && turns.some(item => item.turn === turn)) return turn;
      const preload = turn.preload = livingVideo();
      if (mode === 'audio') {
        preload.src = client.mediaUrl(path);
        return turn;
      }
      await new Promise(resolve => {
        const finish = () => {
          clearTimeout(timer);
          timeout.removeEventListener('abort', finish);
          preload.oncanplay = preload.onerror = null;
          resolve();
        };
        const timer = setTimeout(finish, 2500);
        timeout.addEventListener('abort', finish, { once: true });
        preload.oncanplay = preload.onerror = finish;
        preload.src = client.mediaUrl(turn.videoPath);
      });
      timeout.throwIfAborted();
    } catch (error) {
      if (skip.signal.aborted) {
        delete turn.videoPath;
        delete turn.preload;
        stage.status.textContent = stage.status.title = 'Audio only';
      } else if (!signal.aborted) {
        failed = true;
        notice((timeout.aborted ? 'FLOAT timed out.' : error.message) + ' Continuing with audio.');
      }
    } finally {
      active.delete(job);
      updateQueue();
    }
    return turn;
  }

  function start(turn, context, startTime) {
    if (signal.aborted) return;
    turns.push({ turn, start: elapsed });
    elapsed += turn.duration;
    const finish = player.follow(turn, [turn], () =>
      signal.aborted ? null : { time: context.currentTime - startTime, paused: context.state !== 'running', rate: 1 });
    delete turn.preload;
    return finish;
  }
  function save(message, result) {
    if (signal.aborted || !result?.audio?.id || result.swipe_id !== message.swipe_id || !turns.length) return;
    attachment = { id: result.audio.id, messageId: message.id, swipeId: message.swipe_id };
    persist();
  }
  function persist() {
    const { id, messageId, swipeId } = attachment;
    try {
      const timeline = turns.map(({ turn, start }) => ({ ...turn, start }));
      window.localStorage.setItem(livingTimelineKey(chatId, id),
        JSON.stringify({ messageId, swipeId, turns: timeline }));
    } catch { notice('Audio saved. Browser storage is full, so portrait replay is unavailable.'); }
  }
  return { prepare, start, save, preloadNext, expressionSpeakers: expressions.speakers,
    prepareExpressions: expressions.enqueue, cancelExpressions: expressions.cancel };
}
