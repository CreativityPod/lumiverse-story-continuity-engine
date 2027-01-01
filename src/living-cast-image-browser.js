// Both optional providers use the same request, cancel and selection lifecycle.
export function livingImageBrowser(ctx, onChange) {
  return livingPicker(ctx, onChange, {
    provider: 'image_browser', prefix: 'image_browser:picker:', name: 'Image Browser',
    missing: 'Install or enable the Image Browser extension.',
    update: 'Update Image Browser to 0.1.10 or later for Living Cast.',
    permission: 'Grant Image Browser the Images permission.',
  });
}

export function livingQuickGen(ctx, onChange) {
  return livingPicker(ctx, onChange, {
    provider: 'quick_gen', prefix: 'quick_gen:portrait:', name: 'QuickGen',
    missing: 'Enable QuickGen 0.2.0 or later to generate portraits.',
    update: 'Update QuickGen and Lumiverse to enable portrait generation.',
    permission: 'Grant QuickGen the Image Generation permission and refresh QuickGen.',
  });
}

// Keep the physical description separate from the reusable composition.
// Only read visual fields on the selected public character.
export function livingPortraitPrompt(person) {
  const { appearance = {}, visible = {} } = person;
  const fields = [
    ['Age', person.age], ['Gender', person.gender], ['Face', appearance.face],
    ['Eyes', appearance.eyes], ['Skin', appearance.skin], ['Build', appearance.body],
    ['Distinctive features', appearance.distinguishingFeatures],
    ['Hair and grooming', visible.hairAndGrooming], ['Clothing', visible.dressAndLayers],
    ['Visible condition', visible.physicalState],
  ];
  return fields.filter(([, value]) => typeof value === 'string' && value.trim() && !/^unknown\.?$/i.test(value.trim()))
    .map(([label, value]) => label + ': ' + value.trim()).join('\n');
}

function livingPicker(ctx, onChange, { provider, prefix, name, missing, update, permission }) {
  const requester = 'story_continuity_engine';
  let pending, reason = missing;
  const emit = (event, data) => ctx.events.emit?.(prefix + event, { version: 1, requester, ...data });
  function finish(result) {
    if (!pending) return;
    const { resolve, timer, signal, cancel } = pending;
    pending = null;
    clearTimeout(timer);
    signal.removeEventListener('abort', cancel);
    resolve(result);
  }
  function availability(message) {
    if (message?.provider !== provider || message.version !== 1) return;
    if (message.reason === 'unloaded') reason = missing;
    else if (!Array.isArray(message.requesters) || !message.requesters.includes(requester) || message.reason === 'unsupported') reason = update;
    else if (message.reason === 'permission') reason = permission;
    else reason = message.available === true ? '' : 'Waiting for ' + name + '.';
    if (reason) pending?.cancel();
    onChange(reason);
  }
  const off = [
    ctx.events.on(prefix + 'availability', availability),
    ctx.events.on('SPINDLE_EXTENSION_UNLOADED', message => {
      if (message?.identifier === provider) availability({ provider, version: 1, reason: 'unloaded' });
    }),
    ctx.events.on(prefix + 'result', message => {
      if (!pending || message?.provider !== provider || message.version !== 1
        || message.requester !== requester || message.requestId !== pending.requestId
        || (pending.chatId && pending.chatId !== message.chatId)) return;
      if (message.status === 'opened') clearTimeout(pending.timer);
      else finish(message);
    }),
  ];
  onChange(reason);
  emit('probe');
  return {
    async pick(signal, input = {}) {
      signal.throwIfAborted();
      if (reason || pending) return null;
      const requestId = ctx.uuid?.v4?.() ?? crypto.getRandomValues(new Uint32Array(4)).join('-');
      const cancelProvider = () => {
        try { emit('cancel', { requestId, chatId: input.chatId }); } catch { /* Host already unloaded. */ }
      };
      const result = await new Promise(resolve => {
        const cancel = () => { finish(null); cancelProvider(); };
        const timer = setTimeout(() => {
          finish({ status: 'error', error: name + ' did not open. Try reopening Manage Living Cast.' });
          cancelProvider();
          reason = missing;
          onChange(reason);
        }, 3000);
        pending = { requestId, chatId: input.chatId, resolve, timer, signal, cancel };
        signal.addEventListener('abort', cancel, { once: true });
        try { emit('request', { ...input, requestId }); }
        catch { finish({ status: 'error', error: 'Cannot open ' + name + '.' }); }
      });
      signal.throwIfAborted();
      if (!result || result.status === 'cancelled') return null;
      if (result.status === 'error') throw new Error(result.error || name + ' could not open.');
      const { imageId } = result;
      const url = '/api/v1/images/' + imageId;
      if (result.status !== 'selected' || typeof imageId !== 'string' || !/^[\w-]{1,256}$/.test(imageId)
        || (provider === 'image_browser' && result.url !== url)) throw new Error('Invalid ' + name + ' selection.');
      const response = await fetch(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]),
        credentials: 'same-origin', mode: 'same-origin', redirect: 'error' });
      if (!response.ok) throw new Error('This image is unavailable. Choose another image.');
      if (Number(response.headers.get('content-length')) > 16 * 1024 * 1024) {
        await response.body?.cancel();
        throw new Error('Choose an image up to 16 MB.');
      }
      const file = await response.blob();
      if (provider === 'image_browser') return file;
      const review = { editedPrompt: result.editedPrompt };
      const ref = result.reference;
      // A ComfyUI Load Image selection lives in QuickGen's workflow fields.
      // Only an Image Browser override carries a Lumiverse source ID.
      if (ref && (ref.imageId === undefined || (typeof ref.imageId === 'string' && /^[\w-]{1,256}$/.test(ref.imageId)))
        && typeof ref.prompt === 'string' && typeof ref.connectionId === 'string' && typeof ref.workflowId === 'string') {
        review.reference = { prompt: ref.prompt, connectionId: ref.connectionId, workflowId: ref.workflowId };
        if (ref.imageId) review.reference.imageId = ref.imageId;
        if (ref.files) review.reference.files = Object.fromEntries(Object.entries(ref.files).filter(([key, value]) =>
          /^[\w-]+:image$/.test(key) && typeof value === 'string' && /^LivingCast\/portraits\/[a-f0-9]{64}(?: \(\d+\))?\.(png|jpe?g|webp)$/.test(value)));
      }
      return { file, ...review };
    },
    destroy() {
      pending?.cancel();
      for (const unsubscribe of off) unsubscribe?.();
    },
  };
}
