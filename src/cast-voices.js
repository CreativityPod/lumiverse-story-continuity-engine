export const CAST_VOICE_ATTRIBUTION = 'For audio playback, identify who speaks each stretch of dialogue. Use the speaker’s name or established title near the quotation, for example “Stay here,” Mara said, or Mara: “Stay here.” Identify new speakers too. Keep the story in its usual writing style.';

const voiceId = value => typeof value === 'string' && value.length <= 512 ? value.trim() : '';
const uniqueVoiceIds = value => Array.isArray(value) ? [...new Set(value.slice(0, 512).map(voiceId).filter(Boolean))] : [];

export function normalizeCastVoices(value) {
  const profiles = Array.isArray(value?.profiles) ? value.profiles.slice(0, 16) : [];
  return {
    enabled: value?.enabled === true,
    autoPlay: value?.autoPlay === true,
    connectionId: voiceId(value?.connectionId),
    profiles: profiles.flatMap(profile => {
      const connectionId = voiceId(profile?.connectionId);
      if (!connectionId) return [];
      const assignments = profile.assignments && typeof profile.assignments === 'object' ? Object.entries(profile.assignments) : [];
      return [{ connectionId, model: voiceId(profile.model), enabled: uniqueVoiceIds(profile.enabled), custom: uniqueVoiceIds(profile.custom),
        narrator: voiceId(profile.narrator), main: voiceId(profile.main),
        assignments: Object.fromEntries(assignments.slice(0, 96).filter(([id, voice]) => id.length > 0 && id.length <= 256 && voiceId(voice)).map(([id, voice]) => [id, voiceId(voice)])) }];
    }),
  };
}

export function castVoiceDefaults(profile, usable, connectionVoice) {
  const main = usable.includes(profile.main) ? profile.main : usable.includes(connectionVoice) ? connectionVoice : usable[0];
  return { main, narrator: usable.includes(profile.narrator) ? profile.narrator : main };
}

const SPEECH_VERB = '(?:said|says|asked|asks|replied|replies|answered|answers|whispered|whispers|murmured|murmurs|shouted|shouts|added|adds|called|calls|muttered|mutters|warned|warns|continued|continues|exclaimed|exclaims|interjected|insisted|responded|told|said softly)';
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

export function planCastSpeech(content, { characters, profile, usable, connectionVoice, speechRules }) {
  const defaults = castVoiceDefaults(profile, usable, connectionVoice);
  if (!defaults.main) return [];
  const roster = new Map();
  for (const { id, name, role } of characters) {
    if (typeof name !== 'string' || !name.trim() || !['main', 'npc'].includes(role)) continue;
    const normalized = normalizeSpeaker(name);
    roster.set(normalized, roster.has(normalized) ? null : id);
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
  const append = (type, spoken, speakerId) => {
    const action = speechRules?.[type] ?? ({ quoted: 'speech', asterisked: 'skip', undecorated: 'narration' })[type];
    const normalized = spoken.replace(/[*_~]+/g, '').replace(/\s+/g, ' ').trim();
    if (action === 'skip' || !/[\p{L}\p{N}]/u.test(normalized)) return;
    const assigned = speakerId && Object.hasOwn(profile.assignments, speakerId) ? profile.assignments[speakerId] : '';
    const voice = action === 'narration' ? defaults.narrator : usable.includes(assigned) ? assigned : defaults.main;
    const last = output.at(-1);
    if (last?.voice === voice && last.text.length + normalized.length < 3500) last.text += ` ${normalized}`;
    else output.push({ voice, text: normalized });
  };
  let cursor = 0;
  for (const match of text.matchAll(/\*([^*]+)\*|“([^”]+)”|"([^"\n]+)"/g)) {
    const before = text.slice(cursor, match.index);
    const end = match.index + match[0].length;
    if (match[1] !== undefined) {
      append('undecorated', before);
      append('asterisked', match[1]);
    } else {
      const prefix = leading && leading.exec(before);
      const after = trailing && trailing.exec(text.slice(end, end + 480));
      const previous = prefix && (prefix[1] || prefix[2]);
      const next = after && (after[1] || after[2]);
      const speaker = previous && next && normalizeSpeaker(previous) !== normalizeSpeaker(next) ? '' : previous || next;
      // A script-style name label is read by the player as attribution, not prose.
      append('undecorated', prefix?.[1] ? before.slice(0, before.length - prefix[0].length + (/[\n.!?:;]/.test(prefix[0][0]) ? 1 : 0)) : before);
      append('quoted', match[2] ?? match[3], speaker ? roster.get(normalizeSpeaker(speaker)) : null);
    }
    cursor = end;
  }
  append('undecorated', text.slice(cursor));
  return output;
}
