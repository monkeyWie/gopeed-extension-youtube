import { base64ToU8 } from 'googlevideo/utils';

// Audio tracks can share an itag. Keep the exact format object.
function normalize(value) {
  return typeof value === 'string' ? value.trim().replace(/_/g, '-').toLowerCase() : '';
}

function readVarint(bytes, state) {
  let value = 0;
  let shift = 0;
  while (state.offset < bytes.length && shift < 35) {
    const byte = bytes[state.offset++];
    if (shift === 28 && byte & 0xf0) throw new Error('Invalid XTag varint');
    value |= (byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) return value >>> 0;
    shift += 7;
  }
  throw new Error('Invalid XTag varint');
}

function skipField(bytes, state, wireType) {
  if (wireType === 0) {
    readVarint(bytes, state);
    return;
  }
  if (wireType === 1) {
    if (state.offset + 8 > bytes.length) throw new Error('Truncated XTag field');
    state.offset += 8;
    return;
  }
  if (wireType === 2) {
    readBytes(bytes, state);
    return;
  }
  if (wireType === 5) {
    if (state.offset + 4 > bytes.length) throw new Error('Truncated XTag field');
    state.offset += 4;
    return;
  }
  throw new Error('Unsupported XTag wire type');
}

function readBytes(bytes, state) {
  const length = readVarint(bytes, state);
  const end = state.offset + length;
  if (end > bytes.length) throw new Error('Truncated XTag field');
  const value = bytes.subarray(state.offset, end);
  state.offset = end;
  return value;
}

function decodeKeyValuePair(bytes) {
  const state = { offset: 0 };
  const pair = {};
  while (state.offset < bytes.length) {
    const tag = readVarint(bytes, state);
    const field = tag >>> 3;
    const wire = tag & 7;
    if ((field === 1 || field === 2) && wire === 2) {
      pair[field === 1 ? 'key' : 'value'] = new TextDecoder().decode(readBytes(bytes, state));
    } else skipField(bytes, state, wire);
  }
  return pair;
}

// YouTube.js infers isOriginal=true when the explicit `acont` XTag is absent.
// Treat absence as unknown instead: only an explicit `acont=original` is proof.
function explicitAudioContent(format) {
  if (typeof format.xtags !== 'string' || !format.xtags || format.xtags.length > 8192) return null;
  try {
    const encoded = decodeURIComponent(format.xtags).replace(/-/g, '+').replace(/_/g, '/');
    const bytes = base64ToU8(encoded);
    const state = { offset: 0 };
    while (state.offset < bytes.length) {
      const tag = readVarint(bytes, state);
      if (tag >>> 3 === 1 && (tag & 7) === 2) {
        const pair = decodeKeyValuePair(readBytes(bytes, state));
        if (pair.key === 'acont') return pair.value || null;
      } else skipField(bytes, state, tag & 7);
    }
  } catch (_) {
    // Malformed or absent metadata is unknown, never inferred as original.
  }
  return null;
}

function isOriginal(format) {
  return explicitAudioContent(format) === 'original' && !format.isDrc;
}

function matchesLanguage(format, priority) {
  const language = normalize(format.language);
  return language === priority || language.startsWith(priority + '-');
}

export function selectAudioFormat(
  formats,
  preference = 'original,auto',
  {
    preferMP4 = true,
    preferWebM = false,
    strictContainer = false,
    allowDubbed = true,
    allowAutoDubbed = true,
    allowDescriptiveAudio = true,
    allowSecondaryAudio = true,
  } = {}
) {
  const eligible = formats.filter((f) => {
    const mime = (f.mimeType || '').toLowerCase();
    return (
      mime.startsWith('audio/') &&
      (allowDubbed || (!f.isDubbed && !f.isAutoDubbed)) &&
      (allowAutoDubbed || !f.isAutoDubbed) &&
      (allowDescriptiveAudio || !f.isDescriptive) &&
      (allowSecondaryAudio || !f.isSecondary)
    );
  });
  const preferredContainer = (f) => {
    const mime = (f.mimeType || '').toLowerCase();
    return preferWebM ? mime.includes('webm') : !preferMP4 || mime.includes('mp4');
  };
  const candidates = strictContainer ? eligible.filter(preferredContainer) : eligible;
  const priorities = String(preference).split(',').map(normalize).filter(Boolean);
  for (const priority of priorities) {
    const matching = candidates.filter(
      (f) => priority === 'auto' || (priority === 'original' ? isOriginal(f) : matchesLanguage(f, priority))
    );
    // Apply language/track policy before the non-strict container preference.
    const preferred = matching.filter(preferredContainer);
    const choices = preferred.length ? preferred : matching;
    if (choices.length) return choices.sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0))[0];
  }
  return undefined;
}
