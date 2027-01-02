export const CAST_VOICE_ATTRIBUTION = 'For audio playback, identify who speaks each stretch of dialogue. Use the speaker’s name or established title near the quotation, for example “Stay here,” Mara said, or Mara: “Stay here.” Identify new speakers too. Keep the story in its usual writing style.';
export const DEFAULT_CAST_PREVIEW_TEXT = 'The lantern is lit. We can find our way from here.';
export const MAX_CAST_PREVIEW_LENGTH = 500;
export const CAST_DECISION_TIMEOUT_MS = 3000;
export const MAX_CAST_DECISION_TEXT = 24000;
// Decision choices are independent of any user-defined ComfyUI preset library.
export const CAST_EXPRESSION_CRITERIA = {
  Hold: 'No clear visible change, ambiguous speaker or insufficient evidence.',
  Neutral: 'Explicitly returns to a neutral or relaxed face.',
  Happy: 'Broad smile with open eyes.',
  Laughing: 'Laughing with narrowed eyes and a raised chin.',
  'Big Laugh': 'Wide open smile with open eyes.',
  Shy: 'Smiling with a downward glance.',
  Playful: 'Wink or teasing, tilted smile.',
  Affectionate: 'Soft, warm smile with eye contact.',
  Pouting: 'Pursed, protruding lips.',
  Surprised: 'Raised brows and a wide, rounded mouth.',
  Shocked: 'Frozen stare, mouth slightly open.',
  Afraid: 'Wide eyes and a tense mouth.',
  Worried: 'Raised inner brows and tense lips.',
  Sad: 'Lowered gaze, downturned lips.',
  Angry: 'Lowered brows and pressed lips.',
  Skeptical: 'One raised brow and a sideways glance.',
  Thoughtful: 'Eyes turned up or away in thought.',
  Disappointed: 'Chin down, heavy eyelids and averted gaze.',
};
export const MAX_CAST_PROFILES = 16;
export const MAX_CAST_VOICES = 512;
export const CAST_PROFILE_LIMIT_NOTICE = `All ${MAX_CAST_PROFILES} Cast Voices profiles are in use. Choose a saved connection and model to keep your existing settings.`;

export function normalizeCastPreviewText(value) {
  return typeof value === 'string' ? value.trim().slice(0, MAX_CAST_PREVIEW_LENGTH).replace(/[\uD800-\uDBFF]$/, '') : '';
}

const voiceId = value => typeof value === 'string' && value.length <= 512 ? value.trim() : '';
const uniqueVoiceIds = value => Array.isArray(value) ? [...new Set(value.slice(0, MAX_CAST_VOICES).map(voiceId).filter(Boolean))] : [];
export const castProfileKey = profile => JSON.stringify([profile.id ?? profile.connectionId, profile.model ?? '']);

export function checkCastProfileLimit(profiles) {
  if (profiles?.length > MAX_CAST_PROFILES) throw new Error(CAST_PROFILE_LIMIT_NOTICE);
}

export function resolveCastConnection(settings, connections) {
  const connection = connections.find(entry => entry.id === settings.connectionId);
  if (!connection || !settings.modelOverride) return connection;
  // A connection's default voice may belong to a completely different model.
  return { ...connection, model: settings.modelOverride, modelOverride: settings.modelOverride,
    voice: connection.model === settings.modelOverride ? connection.voice : '' };
}

export function normalizeCastVoices(value) {
  const profiles = Array.isArray(value?.profiles) ? value.profiles.slice(0, MAX_CAST_PROFILES) : [];
  return {
    enabled: value?.enabled === true,
    autoPlay: value?.autoPlay === true,
    showPlaybackSummaryInChat: value?.showPlaybackSummaryInChat !== false,
    connectionId: voiceId(value?.connectionId),
    modelOverride: value?.connectionId ? voiceId(value.modelOverride) : '',
    speakerMode: value?.speakerMode === 'decision' ? 'decision' : 'local',
    speakerConnectionId: voiceId(value?.speakerConnectionId),
    profiles: profiles.flatMap(profile => {
      const connectionId = voiceId(profile?.connectionId);
      if (!connectionId) return [];
      const assignments = profile.assignments && typeof profile.assignments === 'object' ? Object.entries(profile.assignments) : [];
      return [{ connectionId, model: voiceId(profile.model), enabled: uniqueVoiceIds(profile.enabled), custom: uniqueVoiceIds(profile.custom),
        narrator: voiceId(profile.narrator), main: voiceId(profile.main), npc: profile.npcAutoMatch === true ? '' : voiceId(profile.npc),
        ...(profile.npcAutoMatch === true ? { npcAutoMatch: true } : {}),
        assignments: Object.fromEntries(assignments.slice(0, 96).filter(([id, voice]) => id.length > 0 && id.length <= 256 && voiceId(voice)).map(([id, voice]) => [id, voiceId(voice)])) }];
    }),
  };
}

export function castCardPreferences(settings) {
  const { enabled, autoPlay, profiles, ...shared } = settings;
  return { ...shared, profiles: profiles.map(({ assignments, ...profile }) => profile) };
}

export function effectiveCastPreferences(chat, card) {
  if (!card) return chat;
  const chatProfiles = new Map(chat.profiles.map(profile => [castProfileKey(profile), profile]));
  return { ...card, enabled: chat.enabled, autoPlay: chat.autoPlay,
    profiles: card.profiles.map(profile => ({ ...profile, assignments: chatProfiles.get(castProfileKey(profile))?.assignments ?? {} })) };
}

export function updateChatCastPreferences(chat, draft) {
  const profiles = new Map(chat.profiles.map(profile => [castProfileKey(profile), profile]));
  const added = [];
  for (const profile of draft.profiles) {
    const key = castProfileKey(profile);
    if (!Object.keys(profile.assignments).length) profiles.delete(key);
    else if (profiles.has(key)) profiles.set(key, profile);
    else added.push(profile);
  }
  const merged = [...added, ...profiles.values()];
  checkCastProfileLimit(merged);
  return normalizeCastVoices({ enabled: draft.enabled, autoPlay: draft.autoPlay,
    profiles: merged.map(({ connectionId, model, assignments }) => ({ connectionId, model, assignments })) });
}

export function updateCardCastPreferences(current, previous, draft) {
  const { profiles, ...settings } = castCardPreferences(draft);
  const result = { ...current };
  for (const [field, value] of Object.entries(settings)) if (value !== previous[field]) result[field] = value;
  // Concurrent edits must never pair a model with another chat's connection.
  if (settings.connectionId !== previous.connectionId || settings.modelOverride !== previous.modelOverride) {
    result.connectionId = settings.connectionId;
    result.modelOverride = settings.modelOverride;
  }
  const byKey = entries => new Map(entries.map(profile => [castProfileKey(profile), profile]));
  const before = byKey(castCardPreferences(previous).profiles), updated = byKey(current.profiles), addedProfiles = [];
  for (const profile of profiles) {
    const key = castProfileKey(profile), prior = before.get(key), latest = updated.get(key);
    if (JSON.stringify(prior) === JSON.stringify(profile)) continue;
    if (!latest) { addedProfiles.push(profile); continue; }
    const changed = { ...latest };
    for (const field of ['main', 'narrator']) if (profile[field] !== prior?.[field]) changed[field] = profile[field];
    if (profile.npc !== prior?.npc || profile.npcAutoMatch !== prior?.npcAutoMatch) {
      changed.npc = profile.npc;
      changed.npcAutoMatch = profile.npcAutoMatch;
    }
    for (const field of ['enabled', 'custom']) {
      const oldIds = prior?.[field] ?? [], newIds = profile[field];
      const removed = oldIds.filter(id => !newIds.includes(id));
      const added = newIds.filter(id => !oldIds.includes(id));
      changed[field] = [...new Set([...changed[field].filter(id => !removed.includes(id)), ...added])];
      if (changed[field].length > MAX_CAST_VOICES) throw new Error(`The Voice Library would exceed ${MAX_CAST_VOICES} ${field} voices. Refresh and try again.`);
    }
    updated.set(key, changed);
  }
  const merged = [...addedProfiles, ...updated.values()];
  checkCastProfileLimit(merged);
  return castCardPreferences(normalizeCastVoices({ ...result, profiles: merged }));
}

export function castVoiceDefaults(profile, voices, connection, characters) {
  const usable = voices.map(voice => voice.id);
  // A saved role can keep using a voice hidden by a library change, like a character assignment.
  const assigned = id => id && (usable.includes(id) || profile.enabled && !profile.enabled.includes(id));
  // An empty voice delegates both voice and model to the saved Lumiverse connection.
  const main = assigned(profile.main) ? profile.main : '';
  const narrator = assigned(profile.narrator) ? profile.narrator
    : !profile.narrator && usable.includes(connection?.voice) ? connection.voice : main;
  const npc = !profile.npcAutoMatch && assigned(profile.npc) ? profile.npc : main;
  const npcMatches = profile.npcAutoMatch ? matchCastNpcVoices(characters, profile, voices, connection, main || connection?.voice, narrator) : new Map();
  return { main, npc, narrator, npcMatches };
}

export function readCastVoiceRef(value) {
  const connectionId = voiceId(value?.connectionId);
  if (!connectionId) return null;
  const parameters = value.parameters && typeof value.parameters === 'object' && !Array.isArray(value.parameters) ? value.parameters : undefined;
  return { connectionId, voice: voiceId(value.voice), ...(parameters ? { parameters } : {}) };
}

export function inheritedCastNarrator(profile, connections, ...choices) {
  if (profile.narrator) return null;
  for (const choice of choices) {
    const ref = readCastVoiceRef(choice);
    if (ref && connections.some(connection => connection.id === ref.connectionId)) return ref;
  }
  return null;
}

function castGender(value) {
  const gender = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (['female', 'f', 'woman', 'girl', 'feminine', 'trans woman', 'transgender woman'].includes(gender)) return 'female';
  if (['male', 'm', 'man', 'boy', 'masculine', 'trans man', 'transgender man'].includes(gender)) return 'male';
  if (['nonbinary', 'non-binary', 'non binary', 'enby'].includes(gender)) return 'nonbinary';
  return ['unknown', 'unspecified', 'unidentified'].includes(gender) ? '' : gender;
}

function castVoiceGender(voice, connection) {
  const gender = castGender(voice.gender);
  if (gender) return gender;
  const name = typeof voice.name === 'string' ? voice.name.trim() : '';
  const label = /^(female|male|non[ -]?binary)$|[([](female|male|non[ -]?binary)[)\]]\s*$|\s[-–·:]\s(female|male|non[ -]?binary)\s*$/i.exec(name);
  if (label) return castGender(label[1] || label[2] || label[3]);
  if (/kokoro/i.test(`${connection?.provider ?? ''} ${connection?.model ?? ''}`)) {
    const prefix = /^[a-z]([fm])_/i.exec(voice.id)?.[1]?.toLowerCase();
    if (prefix) return prefix === 'f' ? 'female' : 'male';
  }
  return '';
}

export function castVoiceGroup(voice, connection) {
  const gender = castVoiceGender(voice, connection);
  return gender === 'female' || gender === 'male' ? gender : 'other';
}

function matchCastNpcVoices(characters, profile, voices, connection, main, narrator) {
  const byGender = new Map();
  for (const voice of voices) {
    const gender = castVoiceGender(voice, connection);
    if (!gender || ['other', 'n/a', 'not applicable'].includes(gender)) continue;
    if (!byGender.has(gender)) byGender.set(gender, []);
    byGender.get(gender).push(voice.id);
  }
  for (const pool of byGender.values()) pool.sort();

  const used = new Set([main, narrator]);
  for (const { id, role } of characters) {
    if ((role === 'main' || role === 'npc') && Object.hasOwn(profile.assignments, id)) used.add(profile.assignments[id]);
  }
  const matches = new Map();
  // The tracker appends new characters, so match in roster order to keep earlier voices.
  for (const { id, role, gender } of characters) {
    if (role !== 'npc' || Object.hasOwn(profile.assignments, id)) continue;
    const pool = byGender.get(castGender(gender));
    if (!pool) continue;
    const voice = pool.find(id => !used.has(id)) ?? pool[0];
    matches.set(id, voice);
    used.add(voice);
  }
  return matches;
}

const SPEECH_VERB = '(?:said|says|asked|asks|replied|replies|answered|answers|whispered|whispers|murmured|murmurs|shouted|shouts|added|adds|called|calls|muttered|mutters|warned|warns|continued|continues|exclaimed|exclaims|interjected|insisted|responded|told|said softly)';
const CHARACTER_NAME = String.raw`(\p{Lu}[\p{L}\p{M}’'\p{Pd}]*(?:[\t ]+\p{Lu}[\p{L}\p{M}’'\p{Pd}]*){0,3})`;
const NON_SPEAKER_NAMES = new Set(['i', 'you', 'he', 'she', 'we', 'they', 'it', 'someone', 'somebody', 'everyone', 'everybody', 'nobody', 'narrator', 'the narrator']);
const NEW_SPEAKER_PREFIX = new RegExp(`(?:^|[\\n])\\s*${CHARACTER_NAME}\\s*:\\s*$|(?:^|[\\n.!?:;])\\s*${CHARACTER_NAME}\\s+${SPEECH_VERB}\\s*[, :]\\s*$`, 'u');
const NEW_SPEAKER_SUFFIX = new RegExp(`^\\s*[,—–-]?\\s*(?:${CHARACTER_NAME}\\s+${SPEECH_VERB}\\b|${SPEECH_VERB}\\s+${CHARACTER_NAME}(?![\\p{L}\\p{M}’']))`, 'u');
const CAST_PROSE_TAGS = 'p|div|span|section|article|header|footer|main|aside|blockquote|q|cite|ol|ul|li|dl|dt|dd|h[1-6]|b|strong|i|em|s|small|sub|sup|ruby|rt|a|table|tr|td|th';
const CAST_METADATA_BLOCK = new RegExp(`<(?!(?:${CAST_PROSE_TAGS})(?=[\\s/>]))([a-z][\\w-]*)\\b[^>]*>((?:(?!<\\1\\b)[\\s\\S])*?)<\\/\\1\\s*>`, 'gi');
const escapeRegExp = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const normalizeSpeaker = value => value.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();

function cleanCastSpeech(text) {
  let speech = text.replace(/```[\s\S]*?(?:```|$)|`[^`\n]*`|<!--[\s\S]*?(?:-->|$)/g, ' ');
  for (let pass = 0; pass < 8; pass++) {
    const cleaned = speech.replace(CAST_METADATA_BLOCK, ' ');
    if (cleaned === speech) break;
    speech = cleaned;
  }
  return speech
    .replace(/<(think(?:ing)?|reasoning|analysis|tracker|state|status|script|style|details|tool(?:[-_]\w+)?)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/<\/?(?:p|div|br|li)\b[^>]*>/gi, '\n').replace(/<\/?\w[^>]*>/g, '')
    .replace(/&(?:quot|ldquo|rdquo|apos|nbsp|amp);/g, entity => ({ '&quot;': '"', '&ldquo;': '“', '&rdquo;': '”', '&apos;': "'", '&nbsp;': ' ', '&amp;': '&' })[entity]);
}

export function parseCastSpeech(content, characters, speechRules) {
  const roster = new Map();
  for (const { id, name, role } of characters) {
    if (typeof name !== 'string' || !name.trim() || !['main', 'npc'].includes(role)) continue;
    const normalized = normalizeSpeaker(name);
    roster.set(normalized, roster.has(normalized) ? null : { id, role });
  }
  const firstNames = new Map();
  for (const [name, id] of roster) {
    const first = name.split(' ')[0];
    if (first === name) continue;
    firstNames.set(first, firstNames.has(first) ? null : id);
  }
  for (const [name, id] of firstNames) if (!roster.has(name)) roster.set(name, id);
  const names = [...roster.keys()].sort((a, b) => b.length - a.length).map(escapeRegExp).join('|');
  const named = `(${names})`;
  const leading = names && new RegExp(`(?:^|[\\n.!?:;])\\s*(?:${named}\\s*:\\s*|${named}\\s+${SPEECH_VERB}(?:\\s+\\p{L}+){0,2}\\s*[, :]\\s*)$`, 'iu');
  const trailing = names && new RegExp(`^\\s*[,—–-]?\\s*(?:${named}\\s+${SPEECH_VERB}\\b|${SPEECH_VERB}\\s+${named}(?![\\p{L}\\p{N}_’']))`, 'iu');
  const text = cleanCastSpeech(content);
  const output = [];
  const append = (type, spoken, speaker, quoteIndex) => {
    const action = speechRules?.[type] ?? ({ quoted: 'speech', asterisked: 'skip', undecorated: 'narration' })[type];
    const normalized = spoken.replace(/[*_~]+/g, '').replace(/\s+/g, ' ').trim();
    if (action === 'skip' || !/[\p{L}\p{N}]/u.test(normalized)) return;
    output.push({ action, text: normalized, speaker, quoteIndex });
  };
  let cursor = 0;
  for (const match of text.matchAll(/\*([^*]+)\*|“([^”]+)”|"([^"\n]+)"/g)) {
    const before = text.slice(cursor, match.index);
    const end = match.index + match[0].length;
    if (match[1] !== undefined) {
      append('undecorated', before);
      append('asterisked', match[1]);
    } else {
      const following = text.slice(end, end + 480);
      const prefix = (leading && leading.exec(before)) || NEW_SPEAKER_PREFIX.exec(before);
      const after = (trailing && trailing.exec(following)) || NEW_SPEAKER_SUFFIX.exec(following);
      const previous = prefix ? normalizeSpeaker(prefix[1] || prefix[2]) : '';
      const next = after ? normalizeSpeaker(after[1] || after[2]) : '';
      const attributed = previous && next && previous !== next ? '' : previous || next;
      const speaker = roster.has(attributed) ? roster.get(attributed) : attributed && !NON_SPEAKER_NAMES.has(attributed) ? { role: 'npc' } : null;
      // A script-style name label is read by the player as attribution, not prose.
      append('undecorated', prefix?.[1] ? before.slice(0, before.length - prefix[0].length + (/[\n.!?:;]/.test(prefix[0][0]) ? 1 : 0)) : before);
      append('quoted', match[2] ?? match[3], speaker, match.index);
    }
    cursor = end;
  }
  append('undecorated', text.slice(cursor));
  return { text, segments: output };
}

export function castSpeechQuotes(segments) {
  return segments.filter(({ action, quoteIndex }) => action === 'speech' && quoteIndex !== undefined);
}

export function planCastSpeech(content, { characters, profile, voices, connection, speechRules, narrator, segments, identifySpeakers = false }) {
  const defaults = castVoiceDefaults(profile, voices, connection, characters);
  if (!connection?.id && !defaults.main && !Object.keys(profile.assignments).length) return [];
  const output = [];
  const leads = identifySpeakers ? characters.filter(person => person.role === 'main') : [];
  for (const { action, text, speaker, expression } of segments ?? parseCastSpeech(content, characters, speechRules).segments) {
    const selectedVoice = speaker?.id && Object.hasOwn(profile.assignments, speaker.id)
      ? profile.assignments[speaker.id] : defaults.npcMatches.get(speaker?.id);
    const inherited = action === 'narration' ? narrator : null;
    const fallback = defaults[speaker?.role === 'npc' ? 'npc' : 'main'];
    const voice = inherited?.voice ?? (action === 'narration' ? defaults.narrator : selectedVoice || fallback) ?? '';
    const fallbackVoice = action !== 'narration' && selectedVoice && selectedVoice !== fallback ? fallback ?? '' : undefined;
    const connectionId = inherited?.connectionId ?? connection?.id;
    const model = inherited || !voice ? undefined : connection?.modelOverride;
    const parameters = inherited?.parameters;
    // A shared fallback voice must never cause two faces to share a clip.
    const speakerId = !identifySpeakers ? undefined : action === 'narration' ? '@narrator'
      : speaker?.id ?? (!speaker && leads.length === 1 ? leads[0].id : null);
    const last = output.at(-1);
    if (last && last.speakerId === speakerId && last.voice === voice && last.connectionId === connectionId && last.model === model && last.parameters === parameters
      && last.fallbackVoice === fallbackVoice && last.text.length + text.length < 3500) last.text += ` ${text}`;
    else output.push({ voice, text, ...(identifySpeakers ? { speakerId } : {}), ...(connectionId ? { connectionId } : {}), ...(model ? { model } : {}), ...(parameters ? { parameters } : {}),
      ...(fallbackVoice !== undefined ? { fallbackVoice } : {}) });
    // A merged passage has a single audio boundary. Hold preserves an earlier cue.
    if (identifySpeakers && action === 'speech' && speaker?.id && expression !== 'Hold'
        && typeof expression === 'string' && Object.hasOwn(CAST_EXPRESSION_CRITERIA, expression)) {
      output.at(-1).expression = expression;
    }
  }
  return output;
}
