// Global media preferences are snapshotted into the existing task labels.
export function mediaPreferences(settings = {}) {
  const oneOf = (value, choices, fallback) => (choices.includes(value) ? value : fallback);
  const yes = (value) => value === true || value === 'true';
  return {
    outputMode: oneOf(settings.outputMode, ['video', 'm4a', 'mp3', 'webm-audio'], 'video'),
    videoFormat: oneOf(settings.videoFormat, ['prefer-mp4', 'force-mp4', 'mkv', 'webm'], 'prefer-mp4'),
    highFrameRate: String(yes(settings.highFrameRate)),
    allowDubbed: String(settings.allowDubbed === true || settings.allowDubbed === 'true'),
    allowAutoDubbed: String(settings.allowAutoDubbed === true || settings.allowAutoDubbed === 'true'),
    allowDescriptiveAudio: String(settings.allowDescriptiveAudio === true || settings.allowDescriptiveAudio === 'true'),
    allowSecondaryAudio: String(settings.allowSecondaryAudio === true || settings.allowSecondaryAudio === 'true'),
    subtitleMode: oneOf(settings.subtitleMode, ['off', 'first', 'matching', 'all'], 'off'),
    subtitleLanguages: String(settings.subtitleLanguages || 'en'),
    autoSubtitles: String(yes(settings.autoSubtitles)),
    subtitleFormat: oneOf(settings.subtitleFormat, ['vtt', 'srt'], 'vtt'),
    embedSubtitles: String(yes(settings.embedSubtitles)),
    embedChapters: String(yes(settings.embedChapters)),
    saveThumbnail: String(yes(settings.saveThumbnail)),
    saveMetadata: String(yes(settings.saveMetadata)),
    filenameTemplate: String(settings.filenameTemplate || '{title}'),
  };
}

export function outputSpec(labels) {
  if (labels.outputMode === 'm4a')
    return {
      extension: 'm4a',
      contentType: 'audio/mp4',
      format: 'm4a',
      audioOnly: true,
      audioCodec: 'copy',
      strictAudioContainer: true,
    };
  if (labels.outputMode === 'mp3')
    return {
      extension: 'mp3',
      contentType: 'audio/mpeg',
      format: 'mp3',
      audioOnly: true,
      audioCodec: 'mp3',
      preferMP4: false,
    };
  if (labels.outputMode === 'webm-audio')
    return {
      extension: 'webm',
      contentType: 'audio/webm',
      format: 'webm',
      audioOnly: true,
      audioCodec: 'copy',
      preferWebM: true,
      strictAudioContainer: true,
    };
  if (labels.videoFormat === 'mkv')
    return { extension: 'mkv', contentType: 'video/x-matroska', format: 'matroska', preferMP4: false };
  if (labels.videoFormat === 'webm')
    return {
      extension: 'webm',
      contentType: 'video/webm',
      format: 'webm',
      preferWebM: true,
      strictAudioContainer: true,
    };
  return {
    extension: 'mp4',
    contentType: 'video/mp4',
    format: 'mp4',
    forceMP4: labels.videoFormat === 'force-mp4',
    strictAudioContainer: labels.videoFormat === 'force-mp4',
  };
}

export function wantsAssets(p) {
  return (
    p.subtitleMode !== 'off' ||
    p.saveThumbnail === 'true' ||
    p.saveMetadata === 'true' ||
    p.embedChapters === 'true' ||
    p.filenameTemplate?.includes('{channel}')
  );
}
function language(value) {
  return String(value || '')
    .trim()
    .replace(/_/g, '-')
    .toLowerCase();
}

export function selectCaptions(tracks = [], p = {}) {
  if (p.subtitleMode === 'off' || !p.subtitleMode) return [];
  const usable = tracks.filter(
    (t) => t?.vss_id && t.language_code && t.base_url && (p.autoSubtitles === 'true' || t.kind !== 'asr')
  );
  // Prefer human captions for each language, but retain multiple distinct tracks in all mode.
  const byHuman = [...usable].sort((a, b) => Number(a.kind === 'asr') - Number(b.kind === 'asr'));
  const result = [];
  const seen = new Set();
  const add = (t) => {
    if (t && !seen.has(t.vss_id)) {
      seen.add(t.vss_id);
      result.push(t);
    }
  };
  if (p.subtitleMode === 'all') {
    byHuman.forEach(add);
    return result;
  }
  const preferred = String(p.subtitleLanguages || '')
    .split(',')
    .map(language)
    .filter(Boolean);
  for (const lang of preferred) {
    const matches = byHuman.filter((t) => {
      const code = language(t.language_code);
      return code === lang || code.startsWith(lang + '-');
    });
    add(matches[0]);
    if (p.subtitleMode === 'first' && result.length) break;
  }
  return result;
}

export function thumbnailSpec(items = []) {
  const valid = [];
  for (const t of items) {
    try {
      const u = new URL(t.url);
      const ext = u.pathname.match(/\.(jpg|jpeg|png|webp)$/i)?.[1].toLowerCase();
      if (
        u.protocol !== 'https:' ||
        (u.port && u.port !== '443') ||
        u.username ||
        u.password ||
        !/(^|\.)ytimg\.com$/.test(u.hostname) ||
        !ext
      )
        continue;
      valid.push({
        url: u.toString(),
        extension: ext === 'jpeg' ? 'jpg' : ext,
        area: Number(t.width || 0) * Number(t.height || 0),
      });
    } catch (_) {
      /* invalid thumbnail URL */
    }
  }
  return valid.sort((a, b) => b.area - a.area)[0];
}
export function safeFilename(value) {
  // Do not allow user templates or metadata to produce paths.
  let cleaned = String(value || '')
    // eslint-disable-next-line no-control-regex
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
    .trim()
    .replace(/[. ]+$/, '');
  if (/^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(cleaned)) cleaned = '_' + cleaned;
  // Reserve bytes for suffixes and avoid splitting surrogate pairs.
  let result = '',
    bytes = 0;
  const encoder = new TextEncoder();
  for (const char of cleaned) {
    const size = encoder.encode(char).byteLength;
    if (bytes + size > 180) break;
    result += char;
    bytes += size;
  }
  return result.replace(/[. ]+$/, '') || 'youtube';
}

export function mediaStem(video, p, playlist = false) {
  const values = { title: video.title, id: video.id, channel: video.channel || '', index: video.index || '' };
  const template = p.filenameTemplate || '{title}';
  const stem = safeFilename(template.replace(/\{(title|id|channel|index)\}/g, (_, key) => String(values[key] || '')));
  return playlist && !template.includes('{index}') ? safeFilename(String(video.index) + '. ' + stem) : stem;
}

const MAX_CHAPTERS = 512;
const MAX_CHAPTER_METADATA_BYTES = 100 * 1024;
const MAX_CHAPTER_TITLE_BYTES = 4096;

function truncateUtf8(value, maxBytes) {
  const encoder = new TextEncoder();
  let output = '';
  let size = 0;
  for (const character of String(value || 'Chapter')) {
    const bytes = encoder.encode(character).byteLength;
    if (size + bytes > maxBytes) break;
    output += character;
    size += bytes;
  }
  return output || 'Chapter';
}

export function normalizeChapters(chapters = []) {
  const encoder = new TextEncoder();
  const result = [];
  let previousEnd = 0;
  let metadataBytes = 0;
  for (const chapter of chapters.slice(0, MAX_CHAPTERS)) {
    const startMs = Number(chapter?.startMs);
    const endMs = Number(chapter?.endMs);
    if (
      !Number.isSafeInteger(startMs) ||
      !Number.isSafeInteger(endMs) ||
      startMs < previousEnd ||
      endMs <= startMs ||
      endMs > 365 * 24 * 60 * 60 * 1000
    )
      continue;
    const normalized = { startMs, endMs, title: truncateUtf8(chapter.title, MAX_CHAPTER_TITLE_BYTES) };
    const size = encoder.encode(JSON.stringify(normalized)).byteLength;
    if (metadataBytes + size > MAX_CHAPTER_METADATA_BYTES) break;
    result.push(normalized);
    metadataBytes += size;
    previousEnd = endMs;
  }
  return result;
}

export function publicMetadata(info, id) {
  const b = info.basic_info || {};
  const markers = info.player_overlays?.decorated_player_bar?.player_bar?.markers_map || [];
  const rawChapters = markers.find((m) => m.value?.chapters?.length)?.value.chapters || [];
  const durationMs = Math.round(Number(b.duration) * 1000);
  const sortedChapters = rawChapters
    .map((c) => ({
      title: String(c.title || 'Chapter'),
      startMs: Number(c.time_range_start_millis),
    }))
    .filter((c) => Number.isSafeInteger(c.startMs) && c.startMs >= 0)
    .sort((a, b) => a.startMs - b.startMs);
  const chapters = normalizeChapters(
    sortedChapters.map((chapter, index) => ({
      ...chapter,
      endMs: sortedChapters[index + 1]?.startMs ?? durationMs,
    }))
  );
  return {
    id,
    url: 'https://www.youtube.com/watch?v=' + id,
    title: b.title,
    author: b.author,
    channelId: b.channel_id,
    description: b.short_description,
    duration: b.duration,
    category: b.category,
    keywords: b.keywords,
    ...(chapters?.length ? { chapters } : {}),
  };
}

export function buildMediaFiles(video, labels, playlist = false) {
  const stem = mediaStem(video, labels, playlist);
  const make = (name, type, more = {}) => ({
    name,
    req: { url: labels.input, rawUrl: labels.input, labels: { ...labels, type, ...more } },
  });
  const spec = outputSpec(labels);
  const tracks = selectCaptions(video.captions, labels);
  const embedded =
    labels.embedSubtitles === 'true' && !spec.audioOnly && ['mp4', 'matroska'].includes(spec.format) ? tracks[0] : null;
  const chapters =
    labels.embedChapters === 'true' && !spec.audioOnly && ['mp4', 'matroska'].includes(spec.format)
      ? normalizeChapters(video.metadata?.chapters || [])
      : [];
  const mergedLabels = {
    ...(embedded
      ? {
          embedCaption: 'true',
          captionId: embedded.vss_id,
          captionLanguage: embedded.language_code,
          captionKind: embedded.kind || '',
        }
      : {}),
    ...(chapters.length ? { chapters: JSON.stringify(chapters) } : {}),
  };
  const files = [make(stem + '.' + spec.extension, 'merged', mergedLabels)];
  const used = new Set();
  for (const track of tracks) {
    const base = safeFilename(String(track.language_code).slice(0, 35) + (track.kind === 'asr' ? '.auto' : ''));
    let suffix = base;
    for (let i = 2; used.has(suffix); i++) suffix = base + '.' + i;
    used.add(suffix);
    files.push(
      make(stem + '.' + suffix + '.' + labels.subtitleFormat, 'caption', {
        captionId: track.vss_id,
        captionLanguage: track.language_code,
        captionKind: track.kind || '',
      })
    );
  }
  const thumbnail = labels.saveThumbnail === 'true' && thumbnailSpec(video.thumbnails);
  if (thumbnail)
    files.push(make(stem + '.cover.' + thumbnail.extension, 'thumbnail', { thumbnailExtension: thumbnail.extension }));
  if (labels.saveMetadata === 'true') files.push(make(stem + '.info.json', 'metadata'));
  return files;
}
