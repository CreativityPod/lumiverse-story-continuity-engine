import { MAX_CAST_VOICES } from './cast-voices.js';

export const MAX_LIBRARY_BYTES = 4 * 1024 * 1024;
const LIBRARY_FORMAT = 'sce_voice_library';
const LIBRARY_VERSION = 1;

export function exportVoiceLibrary(connection, profile, catalog) {
  const custom = new Set(profile.custom);
  const voices = profile.enabled.map(id => {
    const voice = catalog.get(id);
    return { id, name: typeof voice?.name === 'string' ? voice.name.slice(0, 256) : id,
      ...(typeof voice?.gender === 'string' ? { gender: voice.gender.slice(0, 64) } : {}),
      ...(custom.has(id) ? { custom: true } : {}) };
  });
  return { format: LIBRARY_FORMAT, version: LIBRARY_VERSION, provider: connection.provider ?? '', model: connection.model ?? '', voices };
}

export function readVoiceLibrary(bytes) {
  if (bytes.byteLength > MAX_LIBRARY_BYTES) throw new Error('Voice Library files must be 4 MB or smaller.');
  let file;
  try { file = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
  catch { throw new Error('Choose a valid JSON file saved with Save Library.'); }
  if (file?.format !== LIBRARY_FORMAT || file.version !== LIBRARY_VERSION || !Array.isArray(file.voices)
    || ![file.provider, file.model].every(value => typeof value === 'string' && value.length <= 512))
    throw new Error('Unsupported Voice Library file or version. Choose a file saved with Save Library.');

  const voices = new Map();
  for (const entry of file.voices) {
    const id = entry?.id;
    if (typeof id !== 'string' || !id || id.length > 512 || id.trim() !== id)
      throw new Error('The file contains an invalid voice ID. No selections changed.');
    if (voices.has(id)) continue;
    if (voices.size >= MAX_CAST_VOICES) throw new Error(`A library can contain up to ${MAX_CAST_VOICES} distinct voices.`);
    voices.set(id, { id, name: typeof entry.name === 'string' ? entry.name.slice(0, 256) : '', custom: entry.custom === true });
  }
  return { provider: file.provider, model: file.model, voices: [...voices.values()], duplicates: file.voices.length - voices.size };
}

// Only the live destination catalog verifies IDs. Saved names never establish a match.
export function matchVoiceLibrary(file, catalog) {
  const matched = [], missing = [], unverified = [];
  for (const voice of file.voices) {
    if (catalog.has(voice.id)) matched.push(voice.id);
    else if (voice.custom) unverified.push(voice);
    else missing.push(voice);
  }
  return { matched, missing, unverified };
}

export function planVoiceImport(profile, matches, { replace = false, includeCustom = false } = {}) {
  const selected = new Set(matches.matched);
  const custom = new Set(profile.custom);
  if (includeCustom) for (const { id } of matches.unverified) {
    selected.add(id);
    custom.add(id);
  }
  const previous = new Set(profile.enabled);
  const enabled = replace && selected.size ? selected : new Set([...previous, ...selected]);
  const added = [...selected].filter(id => !previous.has(id)).length;
  const removed = previous.size + added - enabled.size;
  const skipped = matches.missing.length + (includeCustom ? 0 : matches.unverified.length);
  let error = '';
  if (!selected.size) error = 'No matching voices to load. Your current selections will stay unchanged.';
  else if (enabled.size > MAX_CAST_VOICES) error = `Merging would exceed ${MAX_CAST_VOICES} enabled voices. Choose Replace or load fewer voices.`;
  else if (custom.size > MAX_CAST_VOICES) error = `This would exceed ${MAX_CAST_VOICES} custom voices. Leave unverified IDs unchecked.`;
  return { enabled: [...enabled], custom: [...custom], added, removed, skipped, existing: selected.size - added, error };
}

export function voiceLibraryReview({ file, connection, profile, catalog, element, button, cancel, apply }) {
  const matches = matchVoiceLibrary(file, catalog);
  const root = element('section', 'sce-library-review');
  const label = source => [source.provider, source.model].filter(Boolean).join(' · ') || 'Unspecified';
  const source = element('dl', 'sce-record');
  for (const [title, value] of [['From file', label(file)], ['Current library', label(connection)]]) {
    const row = element('div', 'sce-row');
    row.append(element('dt', '', title), element('dd', '', value));
    source.append(row);
  }
  root.append(element('h4', 'sce-heading', 'Load Voice Library'), source);
  const differentProvider = file.provider !== (connection.provider ?? '');
  if (differentProvider || file.model !== (connection.model ?? '')) {
    root.append(element('div', 'sce-hint sce-notice',
      `Different ${differentProvider ? 'provider' : 'model'}. The same voice ID may sound different here. Only exact IDs match.`));
  }
  const counts = [`${file.voices.length + file.duplicates} in file`, `${matches.matched.length} matched`, `${matches.missing.length} missing`];
  if (file.duplicates) counts.push(`${file.duplicates} duplicate${file.duplicates === 1 ? '' : 's'} ignored`);
  root.append(element('div', '', counts.join(' · ')));
  for (const [title, entries] of [['Missing voices', matches.missing], ['Unverified custom IDs', matches.unverified]]) {
    if (!entries.length) continue;
    const details = element('details', 'sce-details'), list = element('ul');
    for (const { id, name } of entries) list.append(element('li', '', name && name !== id ? `${name} · ${id}` : id));
    details.append(element('summary', '', `${title} (${entries.length})`), list);
    root.append(details);
  }

  const choice = (text, radio = false) => {
    const row = element('label', 'sce-check'), input = element('input', 'sce-cast-checkbox');
    input.type = radio ? 'radio' : 'checkbox';
    if (radio) input.name = 'sce-library-action';
    row.append(input, text);
    root.append(row);
    return input;
  };
  const merge = choice('Merge with current selections', true);
  merge.checked = true;
  const replace = choice('Replace current selections', true);
  const include = matches.unverified.length ? choice('Include unverified custom voice IDs') : null;
  const confirm = differentProvider ? choice('I want to load voices from a different provider') : null;
  const result = element('div', 'sce-hint'), actions = element('div', 'sce-actions');
  result.setAttribute('role', 'status');
  root.append(result, actions);
  button(actions, 'Cancel', cancel);
  const submit = button(actions, 'Load Voices', () => {
    const plan = preview();
    if (!submit.disabled) apply(plan);
  }, true);
  function preview() {
    const plan = planVoiceImport(profile, matches, { replace: replace.checked, includeCustom: include?.checked });
    result.textContent = plan.error || `${plan.added} to add · ${plan.existing} already enabled · ${plan.removed} to disable · ${plan.skipped} to skip. Voice defaults and assignments stay unchanged.`;
    submit.disabled = Boolean(plan.error || (confirm && !confirm.checked));
    return plan;
  }
  root.addEventListener('change', preview);
  preview();
  return root;
}
