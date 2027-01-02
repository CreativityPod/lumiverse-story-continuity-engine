import { normalizePartialUpdate, normalizeAcceptedUpdates, activePartialUpdates } from "./partial.js";
import { validateState, publicTrackerSnapshot, remapStateSources } from "./schemas.js";
import { CHAT_KEYS, RETIRED_CHAT_KEYS, IMPORT_LOADED_TEXT, isInitializationNotice, stripInitializationNotices, isHiddenMessage, isNarrativeMessage, speakerId, cardSources, changedSetupTexts, fingerprint, isSpecializedCard, contentToText,
  transcriptContext, listEligibleTurns, prefixFingerprint, createStore, normalizeStore, validCheckpointPrefix, removableSnapshotEntities,
  validateSetupFile, importedSetupForMessage, exportInitialSetup, injectContinuity } from "./state.js";
import { DEFAULT_CONFIG, normalizeConfig, runTracker, recoverSetupPreview } from "./tracker.js";
import { TRACKER_CONTRACT_VERSION } from "./protocol.js";
import { sceneSnapshot, composeScenePrompt } from "./scene.js";
import { buildVisualContext } from "./context.js";
import { createInitialWorldDefaults, countdownValue, deadlineRemainingSeconds } from "./clock.js";
import { retrieveRelevantState, decisionRetrievalAvailability, clearRetrievalCache } from "./retrieval.js";
import { CAST_DECISION_TIMEOUT_MS, MAX_CAST_DECISION_TEXT, castCardPreferences, castProfileKey, checkCastProfileLimit, effectiveCastPreferences, normalizeCastPreviewText, normalizeCastVoices,
  readCastVoiceRef, updateCardCastPreferences, updateChatCastPreferences } from "./cast-voices.js";
import { rememberCastSpeakers, resolveCastSpeakers } from "./cast-speaker-decision.js";

const defaultCastVoices = normalizeCastVoices(null);
const defaultCastCard = castCardPreferences(defaultCastVoices);

export function createStoryEngine(api) {
  const queues = new Map(), selected = new Map(), users = new Map(), processing = new Set(), deleted = new Set(), generating = new Set(), beginning = new Set(), cleanupTokens = new Map(), noticeIds = new Map(), roleplayRetrieval = new Map();
  const cleanedMirrors = new Set();
  const generationTargets = new Map();
  const previewSettingsQueue = new Map();
  const castCardQueue = new Map();
  const configQueue = new Map();
  let configRevision = Date.now();
  const pendingCastDecisions = new Map();
  let registered = false;
  const userKey = userId => userId || "default";
  const safeToken = chatId => `${String(chatId).replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 150)}-${fingerprint(String(chatId))}`;
  const pathFor = chatId => `chats/${safeToken(chatId)}.json`;
  const has = permission => api.permissions.has(permission);
  const readConfig = async () => normalizeConfig(await api.storage.getJson("config.json", { fallback: DEFAULT_CONFIG }));
  const loadConfigSnapshot = async () => {
    await configQueue.get("config.json")?.catch(() => undefined);
    const revision = configRevision;
    return { config: await readConfig(), configRevision: revision };
  };
  const loadConfig = async () => (await loadConfigSnapshot()).config;
  const loadStore = async chatId => {
    const store = normalizeStore(await api.storage.getJson(pathFor(chatId), { fallback: createStore(chatId) }), chatId);
    // Older failed setups may still have a complete rejected response in their
    // bounded diagnostics. Recover only independently validated preview data.
    if (!store.baseline && !store.setupDraft && store.sources && store.initializationMode === "create"
      && store.trackerDiagnostics?.outcome === "failed" && store.trackerDiagnostics.sourceMessageId === "card-baseline") {
      for (const attempt of [...store.trackerDiagnostics.attempts].reverse()) {
        const preview = recoverSetupPreview(attempt.excerpt, store.sources);
        if (preview) { store.setupDraft = { ...preview, sourceFingerprint: store.sourceFingerprint, capturedAt: store.trackerDiagnostics.startedAt }; break; }
      }
    }
    return store;
  };
  const saveStore = async store => { if (!deleted.has(store.chatId)) await api.storage.setJson(pathFor(store.chatId), store, { indent: 2 }); };
  const castCardId = chat => typeof chat?.character_id === "string" && chat.character_id
    && !chat.metadata?.group && (!Array.isArray(chat.metadata?.character_ids) || chat.metadata.character_ids.length <= 1)
    ? chat.character_id : null;
  const castCardPath = (id, userId) => api.userStorage ? `cast-voices/${safeToken(id)}.json`
    : `cast-voices/${safeToken(userKey(userId))}/${safeToken(id)}.json`;
  const loadCastCard = async (id, userId) => {
    if (!id) return null;
    const saved = await (api.userStorage ?? api.storage).getJson(castCardPath(id, userId), { fallback: null, userId });
    return saved?.cardId === id ? castCardPreferences(normalizeCastVoices(saved.preferences)) : defaultCastCard;
  };
  function castPlaybackSettings(local, card) {
    return { castVoices: effectiveCastPreferences(local, card),
      castVoiceSettingsSource: card ? "card" : "chat" };
  }
  const send = (payload, userId) => api.sendToFrontend(payload, userId);
  const required = ["generation", "interceptor", "chat_mutation", "characters", "chats"];
  const rejectionRetryHint = " Automatic retries are paused for this turn. Use Reprocess Latest Turn to retry.";
  const interruptedSetupError = "Initial setup was interrupted. Inspect the last stage, then select Retry Setup to start again.";
  const previewForDrawer = (draft, includePrivate = false) => {
    const snapshot = includePrivate ? structuredClone(draft.state) : publicTrackerSnapshot(draft.state);
    for (const path of draft.unavailableFields) {
      const [kind, field, extra] = path.split(".");
      if (kind === "world" && !extra && Object.hasOwn(snapshot.world, field)) snapshot.world[field] = "Unavailable — needs repair";
    }
    return snapshot;
  };
  const selection = userId => selected.get(userKey(userId));
  function adopt(chatId, userId) { const id = typeof chatId === "string" && chatId && !deleted.has(chatId) ? chatId : null; selected.set(userKey(userId), id); if (id) users.set(id, userId); return id; }
  function requestChat(payload, userId) {
    if (payload.chatId === null) { adopt(null, userId); return null; }
    const current = selection(userId);
    if (current === undefined && typeof payload.chatId === "string") return adopt(payload.chatId, userId);
    return current && (!Object.hasOwn(payload, "chatId") || current === payload.chatId) ? current : null;
  }
  async function getSources(chatId, messages, userId) {
    const chat = await api.chats.get(chatId, userId);
    if (!chat) throw new Error("Chat not found");
    const ids = [...new Set([chat.character_id, ...(Array.isArray(chat.metadata?.character_ids) ? chat.metadata.character_ids : [])].filter(id => typeof id === "string" && id))];
    if (!ids.length) throw new Error("This chat has no character card");
    if (ids.length > 24) throw new Error("At most 24 card characters can be initialized");
    const cards = [];
    for (const id of ids) { const card = await api.characters.get(id, userId); if (!card) throw new Error("A chat character card is unavailable"); cards.push(card); }
    const lore = [];
    // Only always-active, enabled attached lore is read at initialization. Conditional
    // entries remain under the host's activation rules and are learned from narrative.
    if (has("world_books") && api.world_books?.entries?.list) {
      const books = [...new Set(cards.flatMap(card => card.world_book_ids ?? []))];
      for (const book of books) {
        let offset = 0;
        do {
          const page = await api.world_books.entries.list(book, { limit: 100, offset, userId });
          const entries = page?.data ?? [];
          for (const entry of entries) if (entry.constant === true && entry.disabled !== true) lore.push({ id: entry.id, content: entry.content });
          offset += entries.length;
          if (!entries.length || offset >= (page.total ?? offset)) break;
          if (offset > 5000) throw new Error("Attached lore is too large to initialize safely");
        } while (true);
      }
    }
    return { chat, cards, sources: cardSources(cards, messages, lore, chat) };
  }
  async function mirror(store) {
    if (!has("chat_mutation") || deleted.has(store.chatId)) return;
    for (const [key, value] of [[CHAT_KEYS.state, store.current && !store.blocked ? JSON.stringify(store.current) : ""],
      [CHAT_KEYS.public, store.current && !store.blocked ? JSON.stringify(publicTrackerSnapshot(store.current)) : ""],
      [CHAT_KEYS.visual, store.current && !store.blocked ? buildVisualContext(store.current, { sources: store.sources }) : ""]]) {
      if (!api.variables.chat.get || await api.variables.chat.get(store.chatId, key) !== value) await api.variables.chat.set(store.chatId, key, value);
    }
  }
  async function cleanRetiredMirrors(chatId) {
    if (cleanedMirrors.has(chatId) || deleted.has(chatId) || generating.has(chatId) || !has("chat_mutation") || !has("chats")) return;
    const variables = api.variables.chat;
    try {
      if (api.host?.capabilities?.["chat-variable-history-purge-v1"] >= 1) {
        if (!(await variables.purgeHistory(chatId, RETIRED_CHAT_KEYS))) return;
      } else {
        const stored = await variables.list(chatId);
        for (const key of RETIRED_CHAT_KEYS) {
          if (Object.hasOwn(stored, key) && !deleted.has(chatId)) await variables.delete(chatId, key);
        }
      }
      if (!deleted.has(chatId)) {
        cleanedMirrors.add(chatId);
        if (cleanedMirrors.size > 256) cleanedMirrors.delete(cleanedMirrors.values().next().value);
      }
    } catch (error) {
      api.log.warn(`Could not remove retired story continuity variables: ${String(error?.message ?? error)}`);
    }
  }
  async function status(chatId, userId, includePrivate = false) {
    const { config, configRevision: revision } = await loadConfigSnapshot();
    if (deleted.has(chatId)) chatId = null;
    const store = chatId ? await loadStore(chatId) : null;
    if (deleted.has(chatId)) return status(null, userId, includePrivate);
    const missing = required.filter(permission => !has(permission));
    const busy = chatId && processing.has(chatId);
    let setupProgress = store?.setupProgress && { ...store.setupProgress };
    if (setupProgress?.status === "running" && !busy) setupProgress = { ...setupProgress, status: "failed", error: interruptedSetupError, finishedAt: setupProgress.updatedAt, interrupted: true };
    if (setupProgress) setupProgress.elapsedMs = setupProgress.startedAt ? Math.max(0, (setupProgress.finishedAt ?? Date.now()) - setupProgress.startedAt) : 0;
    const partialUpdates = activePartialUpdates(store);
    const componentLabel = issue => {
      if (issue.kind === "world") return "Scene";
      const record = store.current?.[issue.kind]?.find(entry => entry.id === issue.id);
      if (issue.kind === "deadlines" && (record?.visibility !== "public" || record.status !== "active")) return "Deadline";
      const name = id => store.current?.characters.find(char => char.id === id)?.name ?? "Character";
      return issue.kind === "relationships" && record ? `${name(record.fromId)} → ${name(record.toId)}`
        : record?.name ?? ({ characters: "Character", relationships: "Relationship", places: "Place", objectives: "Objective", deadlines: "Deadline" }[issue.kind]);
    };
    const code = !chatId ? "idle" : missing.length ? "permissions" : !config.enabled ? "disabled" : store.blocked ? "specialized" : busy ? "processing" : store.lastError || setupProgress?.status === "failed" ? "degraded" : store.awaitingSetup ? "setup" : partialUpdates.length ? "partial" : store.current ? "active" : "ready";
    const text = { idle: "Open a character chat to begin.", permissions: `Grant required permissions: ${missing.join(", ")}.`, disabled: "Story continuity tracking is disabled.",
      specialized: store?.blocked, processing: "Updating character and world continuity…", degraded: setupProgress?.status === "failed" ? "Initial setup stopped. Expand error details below." : store?.lastError,
      partial: "Tracking partially updated. Valid changes are saved; some fields need attention.",
      setup: "Choose Import Saved Setup or Create From Character Card.", active: "Story continuity is current.", ready: "Checking story setup…" }[code];
    const castChat = chatId && !store?.blocked && has("media") && has("chats") ? await api.chats.get(chatId, userId).catch(() => null) : null;
    const castCard = await loadCastCard(castCardId(castChat), userId).catch(() => defaultCastCard);
    if (deleted.has(chatId)) return status(null, userId, includePrivate);
    const payload = { type: "story_status", chatId, config, configRevision: revision, code, text, processing: Boolean(busy), level: code === "active" ? "green" : "amber",
      partialUpdateCount: partialUpdates.length, partialUpdates: partialUpdates.slice(0, 32).map(update => ({ sourceMessageId: update.sourceMessageId,
        fields: [...new Set(update.issues.map(issue => issue.path))].slice(0, 24),
        components: update.issues.slice(0, 24).flatMap(issue => (issue.fields ?? ["record"]).map(field => ({ label: componentLabel(issue), field,
          reviewSource: issue.code === "review_source_section", shortened: issue.code === "truncated_text", ...(issue.originalLength ? { originalLength: issue.originalLength } : {}) }))) })),
      revision: store?.revision ?? 0, lastRevisionAt: store?.lastRevisionAt ?? "", cardChanged: Boolean(store?.pendingCardFingerprint),
      snapshot: store && !store.blocked ? publicTrackerSnapshot(store.current) : null, canExport: Boolean(store?.initialSetup),
      removableEntities: ["active", "partial"].includes(code) && !generating.has(chatId) ? removableSnapshotEntities(store) : null,
      ...castPlaybackSettings(castChat ? store.castVoices : defaultCastVoices, castCard), canUseCastVoices: Boolean(castChat),
      setupPreview: !store?.blocked && !store?.current && store?.setupDraft ? {
        snapshot: previewForDrawer(store.setupDraft), unavailableFields: store.setupDraft.unavailableFields, capturedAt: store.setupDraft.capturedAt,
      } : null,
      canBegin: Boolean(store?.canBegin && !busy && !generating.has(chatId)),
      canImport: Boolean(chatId && config.enabled && !missing.length && !busy && !generating.has(chatId) && store?.importable && !store?.blocked),
      canCreate: Boolean(chatId && config.enabled && !missing.length && !busy && !generating.has(chatId) && (store?.sources || setupProgress?.status === "failed") && (!store.baseline || setupProgress?.status === "failed") && !store.blocked && !store.epoch.startsWith("import:")),
      awaitingSetup: Boolean(store?.awaitingSetup), setupTargetMessageId: store?.setupTargetMessageId ?? null,
      fillMissingSceneDetails: store?.fillMissingSceneDetails === true,
      setupProgress: setupProgress ?? null,
      trackerInfo: { outputMode: store?.trackerDiagnostics?.outputMode ?? config.outputMode, provider: store?.trackerDiagnostics?.provider ?? "", model: store?.trackerDiagnostics?.model ?? "",
        lastTrackedMessageId: store?.lastTrackedMessageId ?? "", pendingMessageId: store?.rejectedTurn?.messageId || (store?.lastError ? store?.trackerDiagnostics?.sourceMessageId : "") || "", retryPaused: Boolean(store?.rejectedTurn),
        outcome: store?.trackerDiagnostics?.outcome ?? "", lastAttemptAt: store?.trackerDiagnostics?.startedAt ?? 0 },
      retrievalInfo: { ...decisionRetrievalAvailability(api), roleplay: roleplayRetrieval.get(chatId) ?? null, tracking: store?.trackerDiagnostics?.retrieval ?? null },
      privateStateIncluded: includePrivate };
    if (includePrivate && store && !store.blocked) {
      payload.privateState = store.current; payload.setupPreviewState = !store.current && store.setupDraft ? previewForDrawer(store.setupDraft, true) : null;
      payload.trackerDiagnostics = store.trackerDiagnostics; payload.trackerMetrics = store.trackerMetrics;
      if (store.current) {
        const world = store.current.world;
        let clockTurn = store.baseline?.world.sourceMessageId, prior = store.baseline?.world;
        let clockBasis = "Opening clock";
        for (const [key, checkpoint] of Object.entries(store.checkpoints)) {
          const current = checkpoint.state?.world;
          if (!current) continue;
          const fields = checkpoint.acceptedUpdates?.find(entry => entry.kind === "world")?.fields ?? [];
          if (current.date !== prior?.date || current.time !== prior?.time || fields.includes("clockSource")) {
            clockTurn = key.slice(0, key.lastIndexOf("::"));
            clockBasis = fields.includes("clockSource") ? "Explicit scene clock" : fields.includes("elapsed") ? "Elapsed story time" : "Tracked scene clock";
          }
          prior = current;
        }
        payload.countdownDiagnostics = store.current.deadlines.filter(entry => entry.status === "active").map(entry => {
          const { remainingSeconds, remainingIsReading } = countdownValue(entry, world);
          const absolute = deadlineRemainingSeconds(entry.dueAt, world) !== null;
          return { name: entry.name, lastReported: entry.remaining, readingTurn: entry.readingSourceMessageId ?? null,
            calculatedSeconds: remainingIsReading ? null : remainingSeconds, dueAt: entry.dueAt,
            clockEvidence: absolute ? { date: world.date, time: world.time, source: clockBasis, turn: clockTurn }
              : { elapsedSinceReading: entry.elapsedSinceReading ?? null } };
        });
      }
    }
    return payload;
  }
  async function publish(chatId, userId, includePrivate = false) {
    const payload = await status(chatId, userId, includePrivate);
    if ((selection(userId) ?? null) === chatId) send(payload, userId);
    return payload;
  }
  async function setupStage(store, stage, userId, { attempt = store.setupProgress?.attempt ?? 0, error = "", start = false, interrupted = false, unknownStart = false } = {}) {
    const now = Date.now(), previous = start ? null : store.setupProgress;
    const status = error ? "failed" : stage === "ready" ? "ready" : "running";
    store.setupProgress = { stage, status, startedAt: unknownStart ? 0 : previous?.startedAt ?? now, updatedAt: now,
      finishedAt: status === "running" ? null : interrupted ? previous?.updatedAt ?? now : now,
      attempt, interrupted, error: error.slice(0, 1200) };
    await saveStore(store); await publish(store.chatId, userId);
  }
  async function matches(chatId, messages, index) {
    if (deleted.has(chatId)) return false;
    const latest = await api.chat.getMessages(chatId);
    const currentIndex = latest.findIndex(message => message.id === messages[index]?.id);
    return currentIndex >= 0 && prefixFingerprint(latest, currentIndex) === prefixFingerprint(messages, index);
  }
  const commitRevision = store => { store.revision++; store.lastRevisionAt = new Date().toISOString(); };

  function rememberNotices(chatId, messages) {
    const ids = noticeIds.get(chatId) ?? new Set();
    for (const message of messages) if (isInitializationNotice(message)) ids.add(String(message.id));
    noticeIds.set(chatId, ids);
  }
  async function removeInitializationNotices(store) {
    if (deleted.has(store.chatId)) return;
    try {
      const messages = await api.chat.getMessages(store.chatId);
      const notices = messages.filter(message => isInitializationNotice(message) && !message.metadata?.story_continuity_setup);
      // Remember IDs before deleting: host delete events and an already assembled
      // prompt may still refer to these temporary setup rows.
      rememberNotices(store.chatId, notices);
      for (const notice of notices) {
        if (deleted.has(store.chatId)) return;
        await api.chat.deleteMessage(store.chatId, notice.id);
      }
      store.setupNoticeId = null;
      await saveStore(store);
    } catch {
      // Legacy notices have no setup authority; retry cleanup on a later check.
      api.log.warn("Story continuity setup panel could not be removed.");
    }
  }

  async function reconcile(chatId, options = {}, userId = users.get(chatId)) {
    if (!chatId || deleted.has(chatId)) return;
    await cleanRetiredMirrors(chatId);
    if (deleted.has(chatId)) return;
    const config = await loadConfig();
    if (!config.enabled || required.some(permission => !has(permission))) return publish(chatId, userId, options.includePrivate);
    let store = await loadStore(chatId);
    // Refresh builds an isolated candidate. Other readers keep seeing the committed store.
    const saved = options.refreshCards && store.baseline ? structuredClone(store) : null;
    const persist = async () => { if (!saved) await saveStore(store); };
    const publishMirrors = async () => { if (!saved) await mirror(store); };
    const stage = async (name, details) => {
      if (!saved) await setupStage(store, name, userId, details);
    };
    const captureDiagnostics = async diagnostics => {
      store.trackerDiagnostics = diagnostics;
      const metric = { first_pass: "firstPass", repaired: "repaired", partial: "partial", failed: "failed" }[diagnostics.outcome];
      if (metric) {
        store.trackerMetrics[metric]++;
        store.trackerMetrics.elapsedMs += diagnostics.elapsedMs;
        store.trackerMetrics.completionTokens += diagnostics.attempts.reduce((sum, attempt) => sum + attempt.usage.completionTokens, 0);
      }
    };
    processing.add(chatId);
    const deadline = Date.now() + 300000;
    let initializationNotice = null, trackerAttempt = null, setupRun = false;
    try {
      const messages = await api.chat.getMessages(chatId);
      // A selected empty swipe is a host staging row, not a changed greeting or a story turn.
      if (messages.some(message => message.role === "assistant" && message.swipe_id > 0 && !contentToText(message.content).trim()
        && generationTargets.get(chatId)?.some(target => target.targetMessageId === message.id))) return;
      rememberNotices(chatId, messages);
      initializationNotice = messages.find(isInitializationNotice) ?? null;
      if (initializationNotice) { store.setupNoticeId = initializationNotice.id; store.setupNoticeShown = true; }
      else store.setupNoticeId = null;
      const context = transcriptContext(messages);
      if (!context.anchor) {
        if (store.setupProgress?.status === "running") {
          store.lastError = interruptedSetupError;
          await stage(store.setupProgress.stage, { error: store.lastError, interrupted: true });
        } else if (!store.baseline && store.initializationMode === "create" && store.lastError && !store.setupProgress
          && !store.lastError.startsWith("Invalid saved state was discarded")) {
          await stage("setup", { error: store.lastError, unknownStart: true });
        }
        if (store.setupProgress?.status === "failed" && !options.retrySetup) {
          const narrative = messages.filter(isNarrativeMessage);
          store.setupTargetMessageId = store.baseline ? null : (narrative.find(message => message.role === "assistant") ?? narrative[0])?.id ?? null;
          store.importable = !messages.some(message => !isHiddenMessage(message) && message.role === "user");
          await persist(); return;
        }
        if (options.retrySetup || !store.baseline && store.initializationMode === "create") {
          setupRun = true; await stage("reading", { start: true, attempt: 0 });
        }
      }
      const { cards, sources } = await getSources(chatId, messages, userId);
      // A successful user-scoped host lookup establishes ownership for cleanup.
      if (userId) store.ownerId = userId;
      if (isSpecializedCard(cards, messages)) {
        store.blocked = "This Date Simulator/Storyteller chat belongs to Date Simulator Continuity Engine.";
        store.current = null; store.lastError = ""; store.setupTargetMessageId = null;
        store.setupProgress = null;
        await saveStore(store); await mirror(store); return;
      }
      store.blocked = "";
      const epoch = context.anchor ? `import:${context.anchor.id}` : `cards:${cards.map(card => card.id).join(",")}`;
      const currentFingerprint = fingerprint(sources);
      const openingChanged = !context.anchor && store.sources && store.sources.selectedOpening !== sources.selectedOpening;
      if (store.epoch !== epoch || openingChanged || options.refreshCards && !context.anchor) {
        const { ownerId, revision, lastRevisionAt, initializationMode, fillMissingSceneDetails, setupNoticeId, setupNoticeShown, castVoices, castSpeakerCache } = store;
        const setupProgress = setupRun ? store.setupProgress : null;
        store = { ...createStore(chatId), ownerId, revision, lastRevisionAt, epoch, initializationMode, fillMissingSceneDetails, setupProgress, setupNoticeId, setupNoticeShown, castVoices, castSpeakerCache };
      }
      // A deleted import anchor must discard all imported state, including its baseline.
      if (context.anchor && (!store.baseline || store.sourceFingerprint !== context.anchor.fingerprint)) {
        store.sources = context.anchor.setup.sources;
        store.sourceFingerprint = context.anchor.fingerprint;
        store.baseline = remapStateSources(context.anchor.setup.initialState, new Map(), context.anchor.id);
        store.initialSetup = { key: "", fingerprint: context.anchor.fingerprint, state: store.baseline };
        store.checkpoints = {};
        store.setupProgress = null;
      } else if (!context.anchor) {
        if (store.sources && store.sourceFingerprint !== currentFingerprint) store.pendingCardFingerprint = currentFingerprint;
        if (!store.sources || !store.baseline) { store.sources = sources; store.sourceFingerprint = currentFingerprint; store.pendingCardFingerprint = ""; }
      }
      if (options.refreshCards && context.anchor) {
        const refreshed = await runTracker(api, { initialize: true, refreshProfiles: true, sources: store.sources,
          previousState: store.baseline, sourceMessageId: context.anchor.id, remainingMs: Math.max(1000, deadline - Date.now()), onDiagnostic: captureDiagnostics }, config, userId);
        if (!(await matches(chatId, messages, context.anchor.index))) throw new Error("The imported setup changed during profile refresh.");
        const enriched = structuredClone(store.baseline);
        for (const char of enriched.characters) {
          const extracted = refreshed.characters.find(candidate => candidate.id === char.id);
          if (!extracted || char.controller === "user") continue;
          for (const key of Object.keys(char.profile)) if (char.profile[key] === "Unknown" && extracted.profile[key] !== "Unknown") char.profile[key] = extracted.profile[key];
        }
        if (JSON.stringify(enriched) !== JSON.stringify(store.baseline)) {
          store.baseline = validateState(enriched); store.initialSetup = { ...store.initialSetup, state: structuredClone(store.baseline) };
          store.checkpoints = {}; commitRevision(store);
        }
      }
      const turns = listEligibleTurns(messages, context, store.sources);
      store.importable = !context.anchor && !messages.some(message => !isHiddenMessage(message) && message.role === "user");
      store.canBegin = Boolean(context.anchor && !turns.length && !messages.some(message => !isHiddenMessage(message) && message.role === "user" && /^\/story-begin\b/.test(contentToText(message.content))));
      const narrative = messages.filter(isNarrativeMessage);
      // The opening is only a DOM target: setup controls never become chat content.
      store.setupTargetMessageId = store.baseline ? null : (narrative.find(message => message.role === "assistant") ?? narrative[0])?.id ?? null;
      if (!store.baseline && store.initializationMode !== "create") {
        store.awaitingSetup = true; store.current = null;
        await persist(); await publishMirrors();
        return;
      }
      store.awaitingSetup = false;
      if (!context.anchor && !store.baseline && !setupRun) {
        setupRun = true; await stage("reading", { start: true, attempt: 0 });
      }
      if (options.retryPartial) {
        const reusable = validCheckpointPrefix(store, turns);
        const active = activePartialUpdates({ ...store, checkpoints: reusable.checkpoints });
        const baselineRetry = active.some(update => update.sourceMessageId === "card-baseline") ? normalizePartialUpdate(store.baselinePartial) : null;
        const retryIndex = baselineRetry ? -1 : turns.slice(0, reusable.count).findIndex(turn => active.some(update => update.sourceMessageId === String(turn.assistant.id)));
        const checkpoint = retryIndex >= 0 ? store.checkpoints[turns[retryIndex].key] : null;
        const pending = baselineRetry ?? normalizePartialUpdate(checkpoint?.partial);
        if (pending) {
          let remainingPartial = null, acceptedUpdates = [];
          const turn = retryIndex >= 0 ? turns[retryIndex] : null;
          const corrected = await runTracker(api, { initialize: Boolean(baselineRetry), retryPartial: pending,
            focusCharacterId: speakerId(turn?.assistant), sources: store.sources, previousState: baselineRetry ? store.baseline : checkpoint.state,
            startClock: (retryIndex > 0 ? reusable.checkpoints[turns[retryIndex - 1].key]?.state : store.baseline)?.world,
            userText: turn?.userText ?? "", assistantText: contentToText(turn?.assistant?.content),
            sourceMessageId: baselineRetry ? "card-baseline" : String(turn.assistant.id),
            remainingMs: Math.max(1000, deadline - Date.now()),
            onPartial: value => { remainingPartial = value; }, onAccepted: value => { acceptedUpdates = value; }, onDiagnostic: captureDiagnostics }, config, userId);
          if (deleted.has(chatId) || (baselineRetry ? fingerprint((await getSources(chatId, await api.chat.getMessages(chatId), userId)).sources) !== currentFingerprint
            : !(await matches(chatId, messages, turn.index)))) throw new Error("The selected branch changed during retry; stale output was discarded.");
          if (baselineRetry) { store.baseline = corrected; store.baselinePartial = remainingPartial; store.checkpoints = {}; store.initialSetup = null; }
          else {
            checkpoint.state = corrected; checkpoint.partial = remainingPartial;
            checkpoint.acceptedUpdates = normalizeAcceptedUpdates([...(checkpoint.acceptedUpdates ?? []), ...acceptedUpdates]);
            for (let index = retryIndex + 1; index < turns.length; index++) delete store.checkpoints[turns[index].key];
          }
          commitRevision(store);
        }
      }
      let prefix = validCheckpointPrefix(store, turns);
      if (options.reprocess && !options.retryPartial && prefix.count && prefix.count === turns.length) {
        delete store.checkpoints[turns.at(-1).key];
        prefix = validCheckpointPrefix(store, turns);
      }
      store.current = prefix.previousState;
      store.lastTrackedMessageId = prefix.count ? String(turns[prefix.count - 1].assistant.id) : store.baseline ? context.anchor?.id ?? "card-baseline" : "";
      store.checkpoints = prefix.checkpoints;
      store.lastError = "";
      if (setupRun && store.baseline) await stage("saving");
      await persist(); await publishMirrors(); await publish(chatId, userId, options.includePrivate);
      if (setupRun && store.baseline) await stage("ready");
      const remaining = () => { const ms = deadline - Date.now(); if (ms < 1000) throw new Error("Reconciliation reached its time budget; completed checkpoints are saved. Reprocess to continue."); return ms; };
      if (deleted.has(chatId)) return;
      if (!store.baseline) {
        if (store.initialWorldDefaults?.sourceFingerprint !== store.sourceFingerprint) {
          store.initialWorldDefaults = { sourceFingerprint: store.sourceFingerprint, values: (!openingChanged && saved?.initialWorldDefaults?.values) || createInitialWorldDefaults() };
          await persist();
        }
        let baselinePartial = null;
        const baseline = await runTracker(api, { initialize: true, sources: store.sources, fillMissingSceneDetails: store.fillMissingSceneDetails,
          initialWorldDefaults: store.initialWorldDefaults.values,
          refreshOpening: saved && !openingChanged ? saved.baseline.world : null,
          refreshSourceTexts: saved && !openingChanged ? changedSetupTexts(saved.sources, sources) : [],
          onPartial: value => { baselinePartial = value; },
          sourceMessageId: "card-baseline", remainingMs: remaining(), onDiagnostic: captureDiagnostics,
          onSetupPreview: async preview => {
            store.setupDraft = { ...preview, sourceFingerprint: store.sourceFingerprint, capturedAt: Date.now() };
            await persist(); await publish(chatId, userId, options.includePrivate);
          }, onProgress: progress => stage(progress.stage, progress) }, config, userId);
        // Initialization must still refer to the same cards and selected opening.
        const freshMessages = await api.chat.getMessages(chatId);
        const fresh = await getSources(chatId, freshMessages, userId);
        if (fingerprint(fresh.sources) !== currentFingerprint || deleted.has(chatId)) throw new Error("Card or opening changed during initialization; retry on the selected state.");
        await stage("saving");
        store.baseline = baseline; store.baselinePartial = baselinePartial; store.current = baseline; store.setupDraft = null; store.setupTargetMessageId = null; commitRevision(store);
        await persist(); await publishMirrors();
        await stage("ready");
      }
      let previousState = prefix.previousState ?? store.baseline;
      for (let index = prefix.count; index < turns.length; index++) {
        if (deleted.has(chatId)) return;
        const turn = turns[index];
        const isOpening = !context.anchor && index === 0 && !turn.user && contentToText(turn.assistant.content) === store.sources.selectedOpening;
        // After generation and repair both fail, do not repeat an unchanged request
        // on every background event. Keep the proven prefix across worker restarts.
        const signature = isOpening ? null : fingerprint({ contract: TRACKER_CONTRACT_VERSION, userId, epoch: store.epoch, sources: store.sourceFingerprint,
          previousState, turn: turn.fingerprint, focusCharacterId: speakerId(turn.assistant),
          connectionId: config.connectionId, outputMode: config.outputMode, maxTokens: config.maxTokens, timeoutMs: config.timeoutMs,
          retrievalMode: config.retrievalMode, retrievalConnectionId: config.retrievalConnectionId });
        if (signature && store.rejectedTurn?.signature === signature && !options.reprocess && !options.refreshCards) {
          store.lastError = store.rejectedTurn.error + rejectionRetryHint;
          await persist();
          return;
        }
        store.rejectedTurn = null; trackerAttempt = signature;
        let partial = null, acceptedUpdates = [];
        const state = isOpening ? previousState : await runTracker(api, { sources: store.sources, previousState, focusCharacterId: speakerId(turn.assistant),
          userText: turn.userText, assistantText: contentToText(turn.assistant.content),
          sourceMessageId: String(turn.assistant.id), isOpening, pendingUpdates: activePartialUpdates(store), onPartial: value => { partial = value; },
          onAccepted: value => { acceptedUpdates = value; }, remainingMs: remaining(), onDiagnostic: captureDiagnostics }, config, userId);
        trackerAttempt = null;
        if (!(await matches(chatId, messages, turn.index))) throw new Error("The selected branch changed during tracking; stale output was discarded.");
        store.checkpoints[turn.key] = { fingerprint: turn.fingerprint, state, partial, acceptedUpdates, createdAt: new Date().toISOString() };
        store.current = state; previousState = state; store.lastTrackedMessageId = String(turn.assistant.id); commitRevision(store);
        if (!context.anchor && index === 0 && (!store.initialSetup || store.initialSetup.fingerprint !== turn.fingerprint)) store.initialSetup = { key: turn.key, fingerprint: turn.fingerprint, state: structuredClone(state) };
        await persist(); await publishMirrors();
      }
      store.rejectedTurn = null;
      if (store.initialSetup?.key && !turns.some(turn => turn.key === store.initialSetup.key && turn.fingerprint === store.initialSetup.fingerprint)) store.initialSetup = null;
      if (saved) {
        const freshMessages = await api.chat.getMessages(chatId);
        const fresh = await getSources(chatId, freshMessages, userId);
        if (fingerprint(fresh.sources) !== currentFingerprint || prefixFingerprint(freshMessages, freshMessages.length - 1) !== prefixFingerprint(messages, messages.length - 1)) throw new Error("The chat changed during profile refresh. Retry on the selected branch.");
        if (activePartialUpdates(store).length) throw new Error("Refreshed profiles or replayed turns still require repair.");
        if (deleted.has(chatId)) return;
        await saveStore(store);
        await mirror(store);
      } else await persist();
    } catch (error) {
      if (saved) {
        saved.lastError = `Profile refresh failed. Previous setup retained. ${String(error.message ?? error)}`.slice(0, 600);
        store = saved;
        await saveStore(store);
        await mirror(store);
        return;
      }
      store.lastError = String(error?.message ?? error).slice(0, 600);
      if (setupRun && store.setupProgress?.status === "running") await stage(store.setupProgress.stage, { error: store.lastError });
      if (trackerAttempt && error?.code === "TRACKER_STATE_REJECTED") {
        store.rejectedTurn = { signature: trackerAttempt, error: store.lastError.slice(0, 450), messageId: store.trackerDiagnostics?.sourceMessageId ?? "" };
        store.lastError = store.rejectedTurn.error + rejectionRetryHint;
      }
      await persist();
      api.log.warn(`Story continuity update failed: ${store.lastError}`);
    } finally {
      if (initializationNotice) await removeInitializationNotices(saved ? await loadStore(chatId) : store);
      processing.delete(chatId); await publish(chatId, userId, options.includePrivate);
    }
  }
  function enqueue(key, operation, queue = queues) {
    const next = (queue.get(key) ?? Promise.resolve()).catch(() => undefined).then(operation);
    queue.set(key, next);
    next.finally(() => { if (queue.get(key) === next) queue.delete(key); }).catch(error => api.log.warn(String(error?.message ?? error)));
    return next;
  }
  const schedule = (chatId, options = {}, userId) => { if (!chatId || deleted.has(chatId)) return Promise.resolve(); if (userId) users.set(chatId, userId); return enqueue(chatId, () => reconcile(chatId, options, userId ?? users.get(chatId))); };

  function removeDeletedChatStore(chatId, userId) {
    if (typeof chatId !== "string" || !chatId) return;
    deleted.add(chatId);
    cleanedMirrors.delete(chatId);
    const affectedUsers = new Set();
    if (userId) affectedUsers.add(userId);
    for (const [key, current] of selected) if (current === chatId) {
      selected.set(key, null); affectedUsers.add(key === "default" ? undefined : key);
    }
    users.delete(chatId); noticeIds.delete(chatId); generating.delete(chatId); generationTargets.delete(chatId); beginning.delete(chatId); roleplayRetrieval.delete(chatId);
    clearRetrievalCache(api);
    for (const affected of affectedUsers) send({ type: "story_chat_deleted", chatId }, affected);
    // Remove the saved profile immediately, even while a model request is pending.
    // A write already awaiting storage can still finish later, so clean up again
    // after the chat queue drains. The tombstone blocks all subsequent saves.
    const pending = queues.has(chatId), removal = api.storage.delete(pathFor(chatId));
    if (!pending) return removal;
    removal.catch(error => api.log.warn(`Immediate story profile cleanup failed; retrying after pending work: ${String(error?.message ?? error)}`));
    return enqueue(chatId, async () => { await removal.catch(() => undefined); await api.storage.delete(pathFor(chatId)); });
  }

  async function intercept(messages, context) {
    const config = await loadConfig(), chatId = context?.chatId;
    const stripNotices = (input, stored = []) => stripInitializationNotices(input, stored, noticeIds.get(chatId));
    let clean = stripNotices(messages);
    if (!config.enabled || !chatId || deleted.has(chatId) || required.some(permission => !has(permission))) {
      if (chatId && !deleted.has(chatId) && has("chat_mutation")) clean = stripNotices(clean, await api.chat.getMessages(chatId));
      return clean;
    }
    if (isSpecializedCard([], clean)) {
      clean = stripNotices(clean, await api.chat.getMessages(chatId));
      if (isSpecializedCard([], clean)) return clean;
    }
    const replacement = ["swipe", "regenerate"].includes(context.generationType);
    if (!replacement) await schedule(chatId, {}, context.userId ?? users.get(chatId));
    const store = await loadStore(chatId);
    const selectedMessages = await api.chat.getMessages(chatId);
    clean = stripNotices(clean, selectedMessages);
    if (!store.current || store.blocked) return clean;
    // Revalidate the currently selected prefix even when a tracker update failed.
    const userId = context.userId ?? users.get(chatId);
    const fresh = await getSources(chatId, selectedMessages, userId);
    if (isSpecializedCard(fresh.cards, selectedMessages) || (!store.epoch.startsWith("import:") && store.sources.selectedOpening !== fresh.sources.selectedOpening)) return clean;
    const selectedContext = transcriptContext(selectedMessages);
    if ((selectedContext.anchor ? `import:${selectedContext.anchor.id}` : store.epoch.startsWith("import:") ? "removed-import" : store.epoch) !== store.epoch) return clean;
    let history = selectedMessages;
    const targets = (generationTargets.get(chatId) ?? []).filter(target => target.generationType === context.generationType
      && (!context.generationId || context.generationId === target.generationId)
      && (!context.frontendSessionId || context.frontendSessionId === target.frontendSessionId));
    const target = targets.length === 1 && (!context.targetMessageId || targets[0].targetMessageId === context.targetMessageId) ? targets[0] : null;
    let targetSpeaker = target?.characterId;
    if (replacement) {
      let targetId = context.targetMessageId ?? target?.targetMessageId;
      // Older hosts can supply only projected history. The user row immediately before
      // the final reply identifies that reply if it is the last source row in the prompt.
      if (!targetId && !targets.length) {
        const lastSource = clean.findLast(message => message.__isChatHistory && message.sourceMessageId);
        const tail = history.filter(isNarrativeMessage).slice(-2);
        if (lastSource?.role === "user" && tail[0]?.role === "user" && tail[0].id === lastSource.sourceMessageId && tail[1]?.role === "assistant") targetId = tail[1].id;
      }
      if (!targetId) return clean;
      const index = history.findIndex(message => message.id === targetId);
      if (index < selectedContext.startIndex || history[index].role !== "assistant") return clean;
      targetSpeaker ??= speakerId(history[index]);
      if (!selectedContext.anchor && history.find(isNarrativeMessage)?.id === targetId) return clean;
      history = history.slice(0, index);
      if (!selectedContext.anchor && !history.some(isNarrativeMessage)) return clean;
    }
    const prefix = validCheckpointPrefix(store, listEligibleTurns(history, selectedContext, store.sources));
    const latestAssistant = history.slice(selectedContext.startIndex).findLast(message => isNarrativeMessage(message) && message.role === "assistant");
    if (!prefix.previousState) return clean;
    const castEnabled = store.castVoices.enabled && has("media") && context.generationType !== "impersonate";
    const castCard = castEnabled ? await loadCastCard(castCardId(fresh.chat), userId).catch(() => defaultCastCard) : null;
    const options = { focusCharacterId: context.characterId ?? context.targetCharacterId ?? targetSpeaker ?? speakerId(latestAssistant),
      castVoices: castEnabled && Boolean(castCard?.connectionId ?? store.castVoices.connectionId),
      recentText: contentToText(latestAssistant?.content), sources: store.sources };
    const latestUser = replacement ? history.findLast(message => message.role === "user" && isNarrativeMessage(message)) : clean.findLast(message => message.role === "user");
    if (replacement) options.userText = contentToText(latestUser?.content);
    const retrieval = await retrieveRelevantState(api, prefix.previousState,
      `${contentToText(latestUser?.content)}\n${options.recentText}`, config,
      { ...options, purpose: "roleplay", userText: contentToText(latestUser?.content), assistantText: options.recentText, userId: context.userId ?? users.get(chatId) });
    // Decisions are asynchronous. Never attach a selection from a discarded
    // branch, deleted chat, replaced setup or changed configuration.
    if (config.retrievalMode === "jev") {
      if (deleted.has(chatId)) return clean;
      const afterMessages = await api.chat.getMessages(chatId), afterStore = await loadStore(chatId), afterConfig = await loadConfig();
      if (prefixFingerprint(afterMessages, afterMessages.length - 1) !== prefixFingerprint(selectedMessages, selectedMessages.length - 1)
        || afterStore.revision !== store.revision || afterStore.epoch !== store.epoch || afterStore.sourceFingerprint !== store.sourceFingerprint
        || fingerprint(afterConfig) !== fingerprint(config) || required.some(permission => !has(permission))) return clean;
      const afterSources = await getSources(chatId, afterMessages, context.userId ?? users.get(chatId));
      if (isSpecializedCard(afterSources.cards, afterMessages) || afterSources.sources.selectedOpening !== fresh.sources.selectedOpening) return clean;
      // A permission can be revoked while the Decision request is in flight.
      if (!decisionRetrievalAvailability(api).available) retrieval.retrievedIds = undefined;
    }
    roleplayRetrieval.set(chatId, retrieval.info);
    while (roleplayRetrieval.size > 32) roleplayRetrieval.delete(roleplayRetrieval.keys().next().value);
    return injectContinuity(clean, prefix.previousState, store.lastError ? "using last valid checkpoint" : activePartialUpdates({ ...store, checkpoints: prefix.checkpoints }).length ? "partial tracking" : "active",
      { ...options, retrievedIds: retrieval.retrievedIds });
  }
  function register() { if (!registered && has("interceptor")) { api.registerInterceptor(intercept, 260); registered = true; } }

  async function inheritFork(payload, userId) {
    const { sourceChatId, forkedChatId, forkedAtMessageId, messageIdMap } = payload ?? {};
    if (!sourceChatId || !forkedChatId || sourceChatId === forkedChatId || !messageIdMap || !messageIdMap[forkedAtMessageId]) return false;
    const map = new Map(Object.entries(messageIdMap));
    if (new Set(map.values()).size !== map.size) return false;
    const source = await loadStore(sourceChatId), existing = await loadStore(forkedChatId);
    if (!source.baseline || existing.baseline) return false;
    const messages = await api.chat.getMessages(forkedChatId);
    const reverse = new Map([...map].map(([from, to]) => [to, from]));
    if (messages.length !== map.size || messages.some(message => !reverse.has(String(message.id)))) return false;
    const sourcePrefix = messages.map(message => ({ ...message, id: reverse.get(String(message.id)) }));
    const sourceContext = transcriptContext(sourcePrefix), context = transcriptContext(messages);
    const originalTurns = listEligibleTurns(sourcePrefix, sourceContext, source.sources), turns = listEligibleTurns(messages, context, source.sources);
    const prefix = validCheckpointPrefix(source, originalTurns);
    const next = createStore(forkedChatId);
    next.fillMissingSceneDetails = source.fillMissingSceneDetails;
    next.castVoices = structuredClone(source.castVoices);
    next.sources = source.sources;
    next.epoch = source.epoch.startsWith("import:") ? `import:${map.get(source.epoch.slice(7))}` : source.epoch;
    if (next.epoch === "import:undefined") return false;
    next.sourceFingerprint = context.anchor?.fingerprint ?? source.sourceFingerprint;
    next.baselinePartial = normalizePartialUpdate(source.baselinePartial);
    next.baseline = remapStateSources(source.baseline, map); next.current = next.baseline;
    for (let index = 0; index < prefix.count; index++) {
      const turn = turns[index], inherited = prefix.checkpoints[originalTurns[index].key];
      if (map.get(String(originalTurns[index].assistant.id)) !== String(turn.assistant.id)) break;
      const state = remapStateSources(inherited.state, map);
      next.checkpoints[turn.key] = { ...inherited, fingerprint: turn.fingerprint, state, partial: inherited.partial ? { ...inherited.partial, sourceMessageId: String(turn.assistant.id) } : null };
      next.current = state; commitRevision(next);
    }
    const initial = source.initialSetup;
    if (initial?.key) {
      const old = originalTurns.findIndex(turn => turn.key === initial.key && turn.fingerprint === initial.fingerprint);
      if (old >= 0 && next.checkpoints[turns[old].key]) next.initialSetup = { key: turns[old].key, fingerprint: turns[old].fingerprint, state: remapStateSources(initial.state, map) };
    } else if (context.anchor) next.initialSetup = { key: "", fingerprint: context.anchor.fingerprint, state: next.baseline };
    await saveStore(next); await mirror(next); users.set(forkedChatId, userId);
    return true;
  }

  async function scanUnusedStores(userId) {
    const entries = await api.storage.list("chats");
    const candidates = [];
    for (const entry of entries) {
      if (typeof entry !== "string" || !/^[a-zA-Z0-9_-]+\.json$/.test(entry)) continue;
      try {
        const value = JSON.parse(await api.storage.read(`chats/${entry}`));
        if (value.schemaVersion !== 1 || !value.chatId || pathFor(value.chatId) !== `chats/${entry}` || processing.has(value.chatId) || queues.has(value.chatId)) continue;
        if (userId && value.ownerId === userId && has("chats") && await api.chats.get(value.chatId, userId) === null) candidates.push(`chats/${entry}`);
      } catch { /* retain any file whose ownership or orphan status cannot be proved */ }
    }
    return candidates;
  }

  async function fillMissingIdentity(chatId, userId, includePrivate) {
    return enqueue(chatId, async () => {
      const config = await loadConfig(), store = await loadStore(chatId);
      if (!config.enabled || required.some(permission => !has(permission))) throw new Error("Enable tracking and grant the required permissions first.");
      if (!store.baseline || !store.current || store.blocked) throw new Error("Create or import a valid setup first.");
      if (selection(userId) !== chatId || generating.has(chatId)) throw new Error("Open the intended chat and wait for its response to finish.");
      const messages = await api.chat.getMessages(chatId), context = transcriptContext(messages);
      const turns = listEligibleTurns(messages, context, store.sources), prefix = validCheckpointPrefix(store, turns);
      if (prefix.count !== turns.length || fingerprint(prefix.previousState) !== fingerprint(store.current)) throw new Error("Finish tracking the selected turns before filling missing age and gender.");
      const fresh = await getSources(chatId, messages, userId);
      if (isSpecializedCard(fresh.cards, messages)) throw new Error("Use Date Simulator Continuity Engine for this card.");
      if (context.anchor ? store.epoch !== `import:${context.anchor.id}` || store.sourceFingerprint !== context.anchor.fingerprint
        : store.epoch.startsWith("import:") || store.sources.selectedOpening !== fresh.sources.selectedOpening
          || store.epoch !== `cards:${fresh.cards.map(card => card.id).join(",")}`) throw new Error("The selected setup changed; reconcile it before filling age and gender.");
      const unknown = value => /^unknown\.?$/i.test(value.trim());
      const missing = new Map(store.current.characters.map(char => [char.id, ["age", "gender"].filter(key => unknown(char.profile[key]))]));
      if (![...missing.values()].some(fields => fields.length)) return "Age and gender are already recorded.";
      const before = fingerprint(messages), sourceVersion = fingerprint(fresh.sources);
      processing.add(chatId);
      try {
        await publish(chatId, userId, includePrivate);
        let diagnostics;
        const extracted = await runTracker(api, { initialize: true, refreshProfiles: true, refreshIdentityOnly: true,
          sources: store.sources, previousState: store.current, sourceMessageId: context.anchor?.id ?? "card-baseline",
          onDiagnostic: value => { diagnostics = value; } }, config, userId);
        const selectedMessages = await api.chat.getMessages(chatId);
        const selectedSources = await getSources(chatId, selectedMessages, userId);
        if (selection(userId) !== chatId || generating.has(chatId) || deleted.has(chatId)
          || fingerprint(selectedMessages) !== before || fingerprint(selectedSources.sources) !== sourceVersion) throw new Error("The chat or its sources changed during extraction; no age/gender changes were saved.");
        const facts = new Map(extracted.characters.map(char => [char.id, Object.fromEntries((missing.get(char.id) ?? []).map(key => [key, char.profile[key]]))]));
        let changes = 0;
        const enrich = value => {
          if (!value) return value;
          const state = validateState(value);
          for (const char of state.characters) for (const key of ["age", "gender"]) {
            const fact = facts.get(char.id)?.[key];
            if (unknown(char.profile[key]) && fact && !unknown(fact)) { char.profile[key] = fact; changes++; }
          }
          return validateState(state);
        };
        // Only fill the two missing fields. Scene, identity prose, sources and
        // provenance remain intact; old checkpoints gain the same known facts.
        store.baseline = enrich(store.baseline); store.current = enrich(store.current);
        if (store.initialSetup) store.initialSetup.state = enrich(store.initialSetup.state);
        for (const checkpoint of Object.values(store.checkpoints)) checkpoint.state = enrich(checkpoint.state);
        if (changes) commitRevision(store);
        store.trackerDiagnostics = diagnostics;
        const metric = { first_pass: "firstPass", repaired: "repaired" }[diagnostics?.outcome];
        if (metric) {
          store.trackerMetrics[metric]++;
          store.trackerMetrics.elapsedMs += diagnostics.elapsedMs;
          store.trackerMetrics.completionTokens += diagnostics.attempts.reduce((sum, attempt) => sum + attempt.usage.completionTokens, 0);
        }
        await saveStore(store); await mirror(store);
        return changes ? "Missing age and gender filled from saved card sources." : "No additional age or gender was established by the saved cards; Unknown values were preserved.";
      } finally { processing.delete(chatId); await publish(chatId, userId, includePrivate); }
    });
  }

  async function removeSnapshotEntity(chatId, userId, { kind, entityId, revision }) {
    return enqueue(chatId, async () => {
      const store = await loadStore(chatId), config = await loadConfig();
      if (!config.enabled || required.some(permission => !has(permission))) throw new Error("Enable tracking and grant the required permissions first.");
      const canEdit = () => selection(userId) === chatId && !generating.has(chatId) && !deleted.has(chatId);
      const stale = "The latest snapshot changed. Wait for tracking to finish and try again.";
      if (!canEdit() || store.revision !== revision || !store.current || store.blocked || store.lastError) throw new Error(stale);
      if (!["characters", "places"].includes(kind) || !removableSnapshotEntities(store)[kind].includes(entityId)) {
        throw new Error("Only NPCs and places added during play can be deleted from the latest snapshot.");
      }
      const messages = await api.chat.getMessages(chatId), context = transcriptContext(messages);
      const turns = listEligibleTurns(messages, context, store.sources), turn = turns.at(-1);
      const prefix = validCheckpointPrefix(store, turns);
      if (!turn || prefix.count !== turns.length || fingerprint(prefix.previousState) !== fingerprint(store.current)) throw new Error(stale);
      const fresh = await getSources(chatId, messages, userId);
      const epoch = context.anchor ? `import:${context.anchor.id}` : `cards:${fresh.cards.map(card => card.id).join(",")}`;
      if (store.epoch !== epoch || isSpecializedCard(fresh.cards, messages)
        || (context.anchor ? store.sourceFingerprint !== context.anchor.fingerprint : store.sources.selectedOpening !== fresh.sources.selectedOpening)) throw new Error(stale);

      const checkpoint = prefix.checkpoints[turn.key], state = checkpoint.state;
      const entity = state[kind].find(entry => entry.id === entityId);
      const removed = new Map([[kind, new Set([entityId])]]);
      if (kind === "characters") {
        removed.set("relationships", new Set(state.relationships.filter(rel => rel.fromId === entityId || rel.toId === entityId).map(rel => rel.id)));
        removed.set("objectives", new Set(state.objectives.filter(objective => objective.ownerId === entityId).map(objective => objective.id)));
      }
      for (const [collection, ids] of removed) state[collection] = state[collection].filter(entry => !ids.has(entry.id));
      const retained = entry => !removed.get(entry.kind)?.has(entry.id);
      if (checkpoint.partial) checkpoint.partial = normalizePartialUpdate({ ...checkpoint.partial, issues: checkpoint.partial.issues.filter(retained) });
      checkpoint.acceptedUpdates = checkpoint.acceptedUpdates?.filter(retained);
      checkpoint.state = validateState(state);

      const latest = await api.chat.getMessages(chatId);
      if (!canEdit() || required.some(permission => !has(permission)) || prefixFingerprint(latest, latest.length - 1) !== prefixFingerprint(messages, messages.length - 1)) throw new Error(stale);
      store.checkpoints[turn.key] = checkpoint;
      store.current = checkpoint.state;
      commitRevision(store);
      await saveStore(store);
      try { await mirror(store); }
      catch { api.log.warn("Snapshot deletion was saved, but continuity mirrors could not be updated."); }
      return `Deleted ${entity.name} from the latest continuity snapshot.`;
    });
  }

  async function readCastVoiceMessage(chatId, messageId) {
    const find = messages => messages.find(entry => entry.id === messageId);
    const lean = api.host?.capabilities?.["chat-lean-messages-v1"] >= 1;
    const recent = lean && find(await api.chat.getMessages(chatId, { light: true, tail: 200 }));
    const message = recent || find(await api.chat.getMessages(chatId, lean ? { light: true } : undefined));
    if (!isNarrativeMessage(message) || message.role !== "assistant") throw new Error("This reply is unavailable for Cast Voices.");
    const swipeId = message.swipe_id ?? 0;
    const attachment = message.extra?.attachments?.find?.(entry => entry?.type === "audio" && (entry.swipe_id === undefined || entry.swipe_id === swipeId));
    return { id: message.id, content: contentToText(message.content), swipe_id: swipeId, hasAudio: Boolean(attachment), audioId: attachment?.image_id ?? null };
  }

  async function handleCastDecision(payload, userId, cancel) {
    const { requestId, chatId, messageId, content, swipeId, connectionId } = payload;
    if (typeof requestId !== "string" || requestId.length > 100 || typeof chatId !== "string") return;
    const requestKey = JSON.stringify([userKey(userId), chatId, requestId]);
    if (cancel) { pendingCastDecisions.get(requestKey)?.abort(); return; }
    if (pendingCastDecisions.has(requestKey)) return;
    const controller = new AbortController(), { signal } = controller;
    pendingCastDecisions.set(requestKey, controller);
    const timer = setTimeout(() => controller.abort(new DOMException("Decision playback timed out", "TimeoutError")), CAST_DECISION_TIMEOUT_MS);
    const stopped = new Promise(resolve => signal.addEventListener("abort", () => resolve(null), { once: true }));
    const stillActive = () => !signal.aborted && selection(userId) === chatId && !deleted.has(chatId)
      && has("chats") && has("media") && decisionRetrievalAvailability(api).available;
    const evaluate = async () => {
      if (!stillActive() || typeof content !== "string") return null;
      const chat = await api.chats.get(chatId, userId);
      if (!chat) return null;
      if (content.length > MAX_CAST_DECISION_TEXT) return { outcome: "oversize" };
      const store = await loadStore(chatId);
      if (store.blocked || !store.castVoices.enabled || !stillActive()) return null;
      const card = await loadCastCard(castCardId(chat), userId);
      const preferences = card ?? store.castVoices;
      if (preferences.speakerMode !== "decision" || connectionId !== preferences.speakerConnectionId || !stillActive()) return null;
      const message = await readCastVoiceMessage(chatId, messageId);
      if (message.content !== content || message.swipe_id !== swipeId) return { outcome: "stale" };
      if (!stillActive()) return null;
      return resolveCastSpeakers(api, { message, characters: store.current?.characters ?? [],
        connectionId, userId, cache: store.castSpeakerCache ?? [], includeExpressions: payload.includeExpressions === true }, signal);
    };
    let result;
    try { result = await Promise.race([evaluate(), stopped]); }
    catch { result = { outcome: "failed" }; }
    finally { clearTimeout(timer); pendingCastDecisions.delete(requestKey); }
    if (!stillActive()) result = null;
    const outcome = signal.reason?.name === "TimeoutError" ? "timeout" : result?.outcome ?? "unavailable";
    send({ type: "story_cast_voice_decision_result", chatId, requestId, outcome, attributions: result?.attributions ?? {},
      ...(result?.expressions ? { expressions: result.expressions } : {}),
      ...(result?.limited ? { expressionsLimited: true } : {}) }, userId);
    if (result?.cacheEntry) void enqueue(chatId, async () => {
      const store = await loadStore(chatId);
      store.castSpeakerCache = rememberCastSpeakers(store.castSpeakerCache ?? [], result.cacheEntry);
      await saveStore(store);
    }).catch(() => {});
  }

  const sceneJobs = new Map();
  async function handleScene(payload, userId, frontendSessionId) {
    const { chatId, requestId, type } = payload;
    if (typeof chatId !== "string" || !chatId || typeof requestId !== "string" || !requestId) return;
    const key = JSON.stringify([userKey(userId), chatId, requestId]);
    if (type === "story_scene_cancel") { sceneJobs.get(key)?.abort(); return; }
    const result = { type: "story_scene_result", chatId, requestId };
    const controller = new AbortController();
    sceneJobs.set(key, controller);
    try {
      const read = async () => {
        if (!has("chats") || selection(userId) !== chatId || !await api.chats.get(chatId, userId))
          throw new Error("Open the original chat and try again.");
        return sceneSnapshot(await loadStore(chatId), await api.chat.getMessages(chatId), payload);
      };
      const snapshot = await read();
      controller.signal.throwIfAborted();
      if (type === "story_scene_prompt") {
        if (payload.mode === "parsed_custom" && !has("generation")) throw new Error("Grant SCE Generation permission.");
        const config = await loadConfig();
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(config.timeoutMs)]);
        result.data = await composeScenePrompt(api, snapshot, payload, config, userId, signal);
        await read();
      } else result.data = snapshot.source;
      if (selection(userId) !== chatId) throw new Error("Chat changed.");
    } catch (error) { result.error = error.message; }
    finally { sceneJobs.delete(key); }
    if (!controller.signal.aborted) api.sendToFrontend(result, userId, { frontendSessionId });
  }

  async function handleFrontend(payload, userId, frontendSessionId) {
    const type = payload?.type;
    if (!type?.startsWith("story_")) return;
    if (["story_scene_read", "story_scene_prompt", "story_scene_cancel"].includes(type)) return handleScene(payload, userId, frontendSessionId);
    if (type === "story_cast_voice_decide" || type === "story_cast_voice_decision_cancel")
      return handleCastDecision(payload, userId, type === "story_cast_voice_decision_cancel");
    if (type === "story_cast_voice_preview_get" || type === "story_cast_voice_preview_save") {
      const reply = { type: "story_cast_voice_preview_text", requestId: payload.requestId };
      const userStorage = api.userStorage;
      const storage = userStorage ?? api.storage;
      const path = userStorage ? "cast-voice-preview.json" : `settings/cast-voice-preview-${safeToken(userKey(userId))}.json`;
      try {
        const text = await enqueue(userKey(userId), async () => {
          if (type === "story_cast_voice_preview_get") {
            const saved = await storage.getJson(path, { userId, fallback: null });
            return normalizeCastPreviewText(saved?.text);
          }
          const text = normalizeCastPreviewText(payload.text);
          await storage.setJson(path, { text }, { userId });
          return text;
        }, previewSettingsQueue);
        send({ ...reply, text }, userId);
      } catch (error) { send({ ...reply, error: String(error?.message ?? error) }, userId); }
      return;
    }
    if (type === "story_get_connections") {
      try { send({ type: "story_connections", requestId: payload.requestId, connections: has("generation") ? await api.connections.list(userId) : [], error: has("generation") ? "" : "Generation permission is required." }, userId); }
      catch (error) { send({ type: "story_connections", requestId: payload.requestId, connections: [], error: error.message }, userId); }
      return;
    }
    if (type === "story_get_retrieval_connections") {
      const availability = decisionRetrievalAvailability(api);
      try { send({ type: "story_retrieval_connections", requestId: payload.requestId, connections: availability.available ? await api.decisions.listConnections({ userId }) : [],
        error: availability.reason }, userId); }
      catch { send({ type: "story_retrieval_connections", requestId: payload.requestId, connections: [], error: "Decision connections are unavailable. Refresh after configuring a Decision connection in Lumiverse." }, userId); }
      return;
    }
    if (type === "story_save_config" || type === "story_set_widget_visibility") {
      let saved;
      try {
        const patch = type === "story_save_config" ? payload.config : { showStatusWidget: payload.showStatusWidget };
        saved = await enqueue("config.json", async () => {
          const config = normalizeConfig({ ...await readConfig(), ...patch });
          await api.storage.setJson("config.json", config, { indent: 2 });
          configRevision = Math.max(Date.now(), configRevision + 1);
          clearRetrievalCache(api); roleplayRetrieval.clear();
          return { config, configRevision };
        }, configQueue);
      } catch (error) {
        send({ type: "story_action_result", requestId: payload.requestId, ok: false, message: String(error?.message ?? error) }, userId);
        return;
      }
      send({ type: "story_config_saved", requestId: payload.requestId, ...saved }, userId);
      const chatId = requestChat(payload, userId);
      if (chatId) await schedule(chatId, { includePrivate: Boolean(payload.includePrivate) }, userId);
      else await publish(null, userId);
      return;
    }
    if (type === "story_scan_cleanup" || type === "story_cleanup_unused") {
      try {
        const candidates = await scanUnusedStores(userId), key = userKey(userId);
        if (type === "story_scan_cleanup") {
          const token = crypto.randomUUID(); cleanupTokens.set(key, { token, expires: Date.now() + 120000, paths: candidates });
          send({ type: "story_cleanup_scan", requestId: payload.requestId, count: candidates.length, token, message: candidates.length ? `Found ${candidates.length} unused tracking files. Click Delete to confirm.` : "No unused tracking files found." }, userId);
        } else {
          const confirmation = cleanupTokens.get(key); cleanupTokens.delete(key);
          if (!confirmation || confirmation.token !== payload.token || confirmation.expires < Date.now()) throw new Error("Cleanup confirmation expired; scan again.");
          let removed = 0;
          for (const path of candidates.filter(path => confirmation.paths.includes(path))) {
            const value = JSON.parse(await api.storage.read(path));
            await enqueue(value.chatId, async () => {
              const fresh = JSON.parse(await api.storage.read(path));
              if (fresh.chatId !== value.chatId || pathFor(fresh.chatId) !== path || processing.has(fresh.chatId)) return;
              if (userId && fresh.ownerId === userId && has("chats") && await api.chats.get(fresh.chatId, userId) === null) { await api.storage.delete(path); removed++; }
            });
          }
          send({ type: "story_action_result", requestId: payload.requestId, ok: true, message: `Deleted ${removed} unused tracking files.` }, userId);
        }
      } catch (error) { send({ type: "story_action_result", requestId: payload.requestId, ok: false, message: error.message }, userId); }
      return;
    }
    const chatId = requestChat(payload, userId);
    if (type === "story_save_cast_voices" || type === "story_cast_voice_message") {
      const reply = { type: type === "story_save_cast_voices" ? "story_cast_voices_saved" : "story_cast_voice_message_result", chatId: payload.chatId, requestId: payload.requestId };
      try {
        if (!chatId || deleted.has(chatId) || !has("media") || !has("chats")) throw new Error("Cast Voices needs Media permission and an open chat.");
        if (type === "story_save_cast_voices") {
          const scope = payload.scope;
          if (scope !== "chat" && scope !== "card") throw new Error("Invalid Cast Voices settings scope.");
          checkCastProfileLimit(payload.settings?.profiles);
          const settings = normalizeCastVoices(payload.settings);
          const view = await enqueue(chatId, async () => {
            const store = await loadStore(chatId);
            const activeChat = await api.chats.get(chatId, userId);
            if (!activeChat || store.blocked || deleted.has(chatId) || !has("media") || !has("chats"))
              throw new Error("Cast Voices is unavailable for this chat.");
            const id = castCardId(activeChat);
            if (id && scope === "card") {
              const path = castCardPath(id, userId);
              const previous = normalizeCastVoices(payload.previousSettings);
              const preferences = await enqueue(path, async () => {
                if (deleted.has(chatId) || !has("media") || !has("chats")) throw new Error("Cast Voices is unavailable for this chat.");
                const current = await loadCastCard(id, userId);
                const next = updateCardCastPreferences(current, previous, settings);
                await (api.userStorage ?? api.storage).setJson(path, { cardId: id, preferences: next }, { userId, indent: 2 });
                return next;
              }, castCardQueue);
              return castPlaybackSettings(store.castVoices, preferences);
            }
            const card = await loadCastCard(id, userId);
            if (!id) {
              // Group chats store settings and assignments together. Keep profiles
              // added by another open window since this draft was created.
              const keys = new Set(settings.profiles.map(castProfileKey));
              settings.profiles.push(...store.castVoices.profiles.filter(profile => !keys.has(castProfileKey(profile))));
              checkCastProfileLimit(settings.profiles);
            }
            store.castVoices = id ? updateChatCastPreferences(store.castVoices, settings) : settings;
            if (userId && !store.ownerId) store.ownerId = userId;
            await saveStore(store);
            return castPlaybackSettings(store.castVoices, card);
          });
          const { castVoices: settingsView, ...scopeView } = view;
          send({ ...reply, ...scopeView, settings: settingsView }, userId);
        } else {
          const chat = await api.chats.get(chatId, userId);
          if (!chat || deleted.has(chatId)) throw new Error("Cast Voices needs an open chat.");
          const message = await readCastVoiceMessage(chatId, payload.messageId);
          send({ ...reply, message: { ...message,
            chatNarrator: readCastVoiceRef(chat.metadata?.voiceOverrides?.narrator) } }, userId);
        }
      } catch (error) { send({ ...reply, error: String(error?.message ?? error) }, userId); }
      return;
    }
    if (type === "story_get_status") {
      await publish(chatId, userId, Boolean(payload.includePrivate));
      if (chatId) await schedule(chatId, { includePrivate: Boolean(payload.includePrivate) }, userId);
      return;
    }
    if (!chatId) { send({ type: "story_action_result", ok: false, requestId: payload.requestId, chatId: null, message: "Open the intended character chat first." }, userId); return; }
    try {
      if (type === "story_create_setup") {
        await enqueue(chatId, async () => {
          const config = await loadConfig(), store = await loadStore(chatId);
          if (!config.enabled || required.some(permission => !has(permission))) throw new Error("Enable tracking and grant the required permissions before creating a setup.");
          const messages = await api.chat.getMessages(chatId);
          if (isSpecializedCard([], messages)) throw new Error("Use Date Simulator Continuity Engine for this card.");
          if (transcriptContext(messages).anchor) throw new Error("A saved setup is already loaded.");
          if (selection(userId) !== chatId || generating.has(chatId)) throw new Error("Open the intended chat and wait for the current response to finish.");
          store.initializationMode = "create"; store.awaitingSetup = false; store.lastError = "";
          store.setupProgress = null;
          if (!store.baseline) store.fillMissingSceneDetails = payload.fillMissingSceneDetails === true;
          await saveStore(store);
          // Keep the choice and its attempt in one queue operation so a queued
          // status/event cannot start an extra attempt between them.
          await reconcile(chatId, { retrySetup: true }, userId);
        });
        const store = await loadStore(chatId);
        if (store.lastError || !store.current) throw new Error(store.lastError || store.blocked || "The initial story state could not be created.");
        send({ type: "story_setup_result", chatId, requestId: payload.requestId, ok: true, message: "Initial profiles and story state are ready." }, userId);
      } else if (type === "story_fill_identity") {
        const message = await fillMissingIdentity(chatId, userId, payload.includePrivate);
        send({ type: "story_action_result", requestId: payload.requestId, chatId, ok: true, message }, userId);
      } else if (type === "story_remove_snapshot_entity") {
        const message = await removeSnapshotEntity(chatId, userId, payload);
        send({ type: "story_action_result", requestId: payload.requestId, chatId, ok: true, message }, userId);
      } else if (type === "story_reprocess" || type === "story_retry_partial" || type === "story_refresh_cards") {
        await schedule(chatId, { reprocess: type === "story_reprocess", retryPartial: type === "story_retry_partial", refreshCards: type === "story_refresh_cards", includePrivate: payload.includePrivate }, userId);
        const store = await loadStore(chatId);
        if (store.lastError || store.blocked) throw new Error(store.lastError || store.blocked);
        send({ type: "story_action_result", requestId: payload.requestId, chatId, ok: true, message: type === "story_retry_partial" ? "Incomplete tracking retried; later turns reconciled where needed." : type === "story_reprocess" ? "Latest turn reprocessed." : "Card profiles refreshed and selected history reconciled." }, userId);
      } else if (type === "story_export_setup") {
        await enqueue(chatId, async () => {
          const messages = await api.chat.getMessages(chatId), store = await loadStore(chatId);
          if (store.blocked) throw new Error(store.blocked);
          const context = transcriptContext(messages);
          const setup = exportInitialSetup(store, listEligibleTurns(messages, context, store.sources), context);
          if (selection(userId) !== chatId) throw new Error("Chat changed while exporting.");
          send({ type: "story_setup_result", chatId, requestId: payload.requestId, ok: true, fileText: JSON.stringify(setup, null, 2), message: "Original starting state ready to save." }, userId);
        });
      } else if (type === "story_import_setup") {
        const setup = validateSetupFile(payload.fileText);
        await enqueue(chatId, async () => {
          const config = await loadConfig(), store = await loadStore(chatId);
          if (!config.enabled || required.some(permission => !has(permission))) throw new Error("Enable tracking and grant the required permissions before importing.");
          if (store.initializationMode === "create" && !store.baseline && !store.lastError) throw new Error("Setup creation is in progress; wait for it to finish before importing.");
          const messages = await api.chat.getMessages(chatId), prefix = fingerprint(messages);
          const { cards } = await getSources(chatId, messages, userId);
          if (isSpecializedCard(cards, messages) || isSpecializedCard(setup.sources.cards)) throw new Error("Use Date Simulator Continuity Engine for specialized setups.");
          if (messages.some(message => !isHiddenMessage(message) && (message.role === "user" || message.metadata?.story_continuity_setup)) || generating.has(chatId)) throw new Error("Import requires a fresh chat with no user turns or response in progress.");
          if (selection(userId) !== chatId || fingerprint(await api.chat.getMessages(chatId)) !== prefix) throw new Error("Selected chat changed during import.");
          await api.chat.appendMessage(chatId, { role: "assistant", content: IMPORT_LOADED_TEXT, metadata: { story_continuity_setup: setup } });
          // The appended anchor is authority; reconstruction remains possible after sidecar loss.
          store.current = null; await saveStore(store);
        });
        await schedule(chatId, {}, userId);
        send({ type: "story_setup_result", chatId, requestId: payload.requestId, ok: true, message: "Setup loaded. Select Begin Story." }, userId);
      } else if (type === "story_begin") {
        if (beginning.has(chatId) || required.some(permission => !has(permission)) || !(await loadConfig()).enabled) throw new Error("Begin Story is unavailable while another begin is running or required tracking permissions are missing.");
        const messages = await api.chat.getMessages(chatId), context = transcriptContext(messages);
        if (!context.anchor || listEligibleTurns(messages, context).length || generating.has(chatId)) throw new Error("Begin Story requires a loaded setup before play starts.");
        if (messages.some(message => !isHiddenMessage(message) && message.role === "user" && /^\/story-begin\b/.test(contentToText(message.content)))) throw new Error("The starting scene has already been presented.");
        // Begin invokes generation outside our queue; its interceptor can safely reconcile.
        beginning.add(chatId);
        try { await api.chat.appendMessage(chatId, { role: "user", content: "/story-begin\nPresent the current observable starting scene from saved continuity. Do not advance time, recast characters, or reveal private information.", metadata: { story_continuity_observation: true } }, { triggerGeneration: true }); }
        finally { beginning.delete(chatId); }
      }
    } catch (error) {
      if (type === "story_create_setup") {
        try {
          const store = await loadStore(chatId);
          if (!store.current && !store.blocked && store.setupProgress?.status !== "failed") {
            store.lastError = String(error?.message ?? error).slice(0, 600);
            await setupStage(store, "setup", userId, { error: store.lastError, start: true, attempt: 0 });
          }
        } catch { api.log.warn("Initial setup failure details could not be saved."); }
      }
      send({ type: type.includes("setup") ? "story_setup_result" : "story_action_result", chatId, requestId: payload.requestId, ok: false, message: String(error?.message ?? error) }, userId);
    }
  }

  register();
  api.onFrontendMessage(handleFrontend);
  api.on("CHAT_SWITCHED", (payload, userId) => { const chatId = adopt(payload?.chatId, userId); return chatId ? schedule(chatId, {}, userId) : publish(null, userId); });
  for (const name of ["MESSAGE_SENT", "MESSAGE_EDITED", "MESSAGE_DELETED", "MESSAGE_SWIPED", "SWIPE_EDITED"]) api.on(name, (payload, userId) => {
    if (!payload?.chatId) return;
    const id = payload.messageId ?? payload.message?.id;
    if (isInitializationNotice(payload.message) || id != null && noticeIds.get(payload.chatId)?.has(String(id))) return;
    return schedule(payload.chatId, {}, userId);
  });
  for (const name of ["GENERATION_STARTED", "GENERATION_ENDED", "GENERATION_STOPPED"]) api.on(name, payload => {
    if (!payload?.chatId) return;
    if (name === "GENERATION_STARTED") {
      generating.add(payload.chatId);
      const targets = generationTargets.get(payload.chatId) ?? [];
      generationTargets.set(payload.chatId, [...targets.filter(target => target.generationId !== payload.generationId), payload]);
    }
    else {
      const targets = (generationTargets.get(payload.chatId) ?? []).filter(target => target.generationId !== payload.generationId);
      if (targets.length) { generationTargets.set(payload.chatId, targets); return; }
      generationTargets.delete(payload.chatId);
      generating.delete(payload.chatId);
      if (!cleanedMirrors.has(payload.chatId) && !deleted.has(payload.chatId)) return enqueue(payload.chatId, () => cleanRetiredMirrors(payload.chatId));
    }
  });
  api.on("CHAT_FORKED", (payload, userId) => {
    if (!payload?.forkedChatId) return;
    const sourcePending = queues.get(payload.sourceChatId) ?? Promise.resolve();
    return enqueue(payload.forkedChatId, async () => { await sourcePending.catch(() => undefined); await inheritFork(payload, userId); await reconcile(payload.forkedChatId, {}, userId); });
  });
  api.on("CHAT_DELETED", (payload, userId) => removeDeletedChatStore(payload?.id ?? payload?.chatId, userId));
  api.permissions.onChanged(({ permission, granted }) => {
    if (permission === "interceptor" && granted) register();
    if (permission === "decisions") { clearRetrievalCache(api); roleplayRetrieval.clear(); }
    if (permission === "media" || permission === "decisions") for (const [userId, chatId] of selected) {
      if (chatId) void publish(chatId, userId === "default" ? undefined : userId).catch(error => api.log.warn(error.message));
    }
  });
  return { handleFrontend, schedule, reconcile, intercept, status, loadStore, pathFor, inheritFork, scanUnusedStores };
}

if (typeof spindle !== "undefined") createStoryEngine(spindle);
