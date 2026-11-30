// Audio tracks can share an itag. Keep the exact format object.
function normalize(value) {
  return typeof value === 'string' ? value.trim().replace(/_/g, '-').toLowerCase() : '';
}

function isOriginal(format) {
  return format.isOriginal === true && !format.isDubbed && !format.isAutoDubbed &&
    !format.isDescriptive && !format.isSecondary && !format.isDrc;
}

function matchesLanguage(format, priority) {
  const language = normalize(format.language);
  return language === priority || (!priority.includes('-') && language.startsWith(priority + '-'));
}

export function selectAudioFormat(formats, preference = 'original,auto', { preferMP4 = true, preferWebM = false, allowDubbed = true, allowAutoDubbed = true } = {}) {
  const candidates = formats.filter((f) => {
    const mime = (f.mimeType || '').toLowerCase();
    return mime.startsWith('audio/') && (allowDubbed || (!f.isDubbed && !f.isAutoDubbed)) && (allowAutoDubbed || !f.isAutoDubbed) &&
      (preferWebM ? mime.includes('webm') : !preferMP4 || mime.includes('mp4'));
  });
  const priorities = String(preference).split(',').map(normalize).filter(Boolean);
  for (const priority of priorities) {
    const matching = candidates.filter((f) => priority === 'auto' ||
      (priority === 'original' ? isOriginal(f) : matchesLanguage(f, priority)));
    if (matching.length) return matching.sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0))[0];
  }
  return undefined;
}
