import { livingPrefs } from "./living-cast.js";

export function sceneActions(ctx, activeChat) {
  if (!ctx.ui.registerDomDecorator || !ctx.events.emit) return { close() {}, destroy() {} };
  const channel = "quick_gen:scene:";
  const uid = () => ctx.uuid?.v4?.() ?? crypto.getRandomValues(new Uint32Array(4)).join("-");
  const emit = (event, data) => ctx.events.emit(channel + event, { version: 1, requester: "story_continuity_engine", ...data });
  const pending = new Map();
  let active, available = false;
  function error(text) {
    const modal = ctx.ui.showModal({ title: "Generate Scene", width: 420 });
    modal.root.textContent = text;
  }
  function close() {
    const session = active;
    if (!session) return;
    active = null;
    clearTimeout(session.timer);
    for (const [requestId, job] of pending) {
      ctx.sendToBackend({ type: "story_scene_cancel", chatId: session.chatId, requestId });
      job.finish({ error: "Scene closed." });
    }
    emit("cancel", { chatId: session.chatId, requestId: session.requestId });
  }
  function read(session, type, input = {}) {
    return new Promise((resolve, reject) => {
      const requestId = uid();
      const finish = result => {
        clearTimeout(timer);
        pending.delete(requestId);
        if (result.error) reject(new Error(result.error));
        else resolve(result.data);
      };
      const timer = setTimeout(() => {
        ctx.sendToBackend({ type: "story_scene_cancel", requestId, chatId: session.chatId });
        finish({ error: "Scene request timed out." });
      }, type === "story_scene_prompt" ? 300000 : 20000);
      pending.set(requestId, { finish });
      try {
        ctx.sendToBackend({ ...input, type, requestId, chatId: session.chatId, messageId: session.messageId,
          swipeId: session.source?.swipeId ?? session.swipeId, token: session.source?.token });
      } catch (e) { finish({ error: e.message }); }
    });
  }
  async function open(messageId, trigger) {
    if (active || !activeChat()) return;
    available = false;
    emit("probe", {});
    if (!available) return error("Enable QuickGen with Scene support and grant its Image Generation permission.");
    const row = recentRow(messageId);
    const session = active = { requestId: uid(), chatId: activeChat(), messageId, swipeId: row?.swipe_id };
    trigger.disabled = true;
    try {
      session.source = await read(session, "story_scene_read");
      if (active !== session) return;
      session.timer = setTimeout(() => { if (active === session) { close(); error("QuickGen did not open."); } }, 5000);
      emit("request", { chatId: session.chatId, requestId: session.requestId, source: session.source });
    } catch (e) { if (active === session) { close(); error(e.message); } }
    finally { trigger.disabled = false; }
  }
  const matches = m => active && m?.provider === "quick_gen" && m.version === 1
    && m.chatId === active.chatId && m.requestId === active.requestId;
  async function action(m) {
    if (!matches(m)) return;
    const session = active;
    const reply = data => {
      if (active === session) emit("response", { chatId: m.chatId, requestId: m.requestId, actionId: m.actionId, ...data });
    };
    try {
      if (m.action === "assignment") {
        const person = session.source.characters.find(c => c.id === m.characterId);
        const prefs = livingPrefs(session.chatId);
        const portraits = prefs.origin === m.origin ? prefs.portraits : prefs.otherPortraits[m.origin];
        const entry = person && Array.isArray(portraits) && portraits.find(p => p?.id === person.id);
        reply({ data: entry ? { image: entry.image, origin: m.origin, name: person.name } : null });
      } else if (m.action === "prompt" || m.action === "check") {
        const data = await read(session, m.action === "prompt" ? "story_scene_prompt" : "story_scene_read", m.input);
        reply({ data });
      }
    } catch (e) { reply({ error: e.message }); }
  }

  // The host clones recent rows. Share one read across the whole mount pass.
  let recent;
  function recentRow(id) {
    if (!recent) {
      recent = new Map((ctx.messages?.getRecent?.(200) ?? []).map(m => [m.id, m]));
      queueMicrotask(() => { recent = null; });
    }
    return recent.get(id);
  }
  function render(root, { scope, node, mount }) {
    const bubble = mount === "message_actions";
    const match = (bubble ? /^message:(.+):actions$/ : /^message:(.+):minimal:footer$/).exec(scope);
    const card = node.closest("[data-message-id]");
    root.hidden = true;
    if (!match || !card || card.dataset.messageId !== match[1]) return;
    const button = document.createElement("button");
    button.type = "button";
    button.title = "Generate Scene with QuickGen";
    button.setAttribute("aria-label", button.title);
    button.setAttribute("aria-haspopup", "dialog");
    button.innerHTML = '<svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"><path d="M16 5h6M19 2v6M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h7M21 15l-4-4a2 2 0 0 0-3 0L4 21"/><circle cx="8.5" cy="8.5" r="1.5"/></svg>';
    button.onclick = event => { event.stopPropagation(); void open(match[1], button); };
    root.classList.add(bubble ? "sce-scene-action" : "sce-scene-footer");
    root.append(button);
    const refresh = () => {
      const row = recentRow(match[1]);
      const metadata = row?.extra?.spindle_metadata;
      root.hidden = row?.is_user || row?.extra?.hidden || row?.extra?.spindle_role === "system"
        || metadata?.story_continuity_setup || metadata?.story_continuity_notice || metadata?.quickGen
        || card.dataset.part !== "character" || /(?:^|[_\s-])hidden(?:[_\s-]|$)/i.test(card.className)
        || !!card.querySelector(".lucide-eye");
    };
    refresh();
    const observer = new window.MutationObserver(refresh);
    observer.observe(card, { attributes: true, attributeFilter: ["data-part", "class"] });
    return () => { observer.disconnect(); button.remove(); };
  }
  const off = [
    ctx.dom.addStyle('.sce-scene-action{order:-1;border-inline-end:1px solid var(--lumiverse-border);padding-inline-end:3px;margin-inline-end:2px}.sce-scene-action:not([hidden]){display:flex}.sce-scene-footer button{background:none;border:0;color:var(--lumiverse-text-muted);cursor:pointer;padding:6px}.sce-scene-footer button:hover{color:var(--lumiverse-primary)}'),
    ctx.events.on(channel + "availability", m => { if (m?.version === 1 && m.provider === "quick_gen") available = m.available; }),
    ctx.events.on(channel + "action", action),
    ctx.events.on(channel + "result", m => {
      if (!matches(m)) return;
      clearTimeout(active.timer);
      if (m.status !== "opened") { close(); if (m.error) error(m.error); }
    }),
    ctx.events.on("SPINDLE_EXTENSION_UNLOADED", m => { if (m?.identifier === "quick_gen") close(); }),
    ctx.onBackendMessage(m => {
      if (m?.type === "story_scene_result" && m.chatId === active?.chatId) pending.get(m.requestId)?.finish(m);
    }),
    ...["message_actions", "message_footer"].map(mount => ctx.ui.registerDomDecorator({ mount, render })),
  ];
  return { close, destroy() { close(); for (const cleanup of off) cleanup?.(); } };
}
