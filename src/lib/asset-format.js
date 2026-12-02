// YouTube returns WebVTT directly. Convert only actual timed cues to SRT.
export function vttToSrt(text) {
  const blocks = text
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .trim()
    .split(/\n[ \t]*\n/);
  if (!blocks[0]?.startsWith('WEBVTT')) throw new Error('Invalid WebVTT header');
  const timestamp = (s) => {
    const parts = s.split(':');
    if (parts.length === 2) parts.unshift('00');
    return parts.join(':').replace('.', ',');
  };
  const timing = /^(\d{2,}:\d{2}(?::\d{2})?\.\d{3})\s+-->\s+(\d{2,}:\d{2}(?::\d{2})?\.\d{3})(?:\s+.*)?$/;
  const cues = [];
  for (const block of blocks.slice(1)) {
    const lines = block.split('\n');
    if (/^(NOTE(?:\s|$)|STYLE(?:\s|$)|REGION(?:\s|$))/.test(lines[0])) continue;
    const index = timing.test(lines[0]) ? 0 : timing.test(lines[1] || '') ? 1 : -1;
    if (index === -1) continue;
    const match = timing.exec(lines[index]);
    const body = lines
      .slice(index + 1)
      .join('\n')
      .replace(/<[^>]+>/g, (tag) => (/^<\/?[biu]>$/i.test(tag) ? tag : ''))
      .trim();
    if (!body) continue;
    cues.push([String(cues.length + 1), timestamp(match[1]) + ' --> ' + timestamp(match[2]), body].join('\n'));
  }
  if (!cues.length) throw new Error('No timed subtitle cues returned');
  return cues.join('\n\n') + '\n';
}

export function captionURL(track) {
  const url = new URL(track.base_url);
  if (
    url.protocol !== 'https:' ||
    url.hostname !== 'www.youtube.com' ||
    (url.port && url.port !== '443') ||
    url.pathname !== '/api/timedtext' ||
    url.username ||
    url.password
  )
    throw new Error('Invalid caption URL');
  url.searchParams.set('fmt', 'vtt');
  return url.toString();
}

export function formatCaption(bytes, format = 'vtt') {
  if (format !== 'srt') {
    if (!/^WEBVTT(?:[ \t]|\r?\n|$)/.test(new TextDecoder().decode(bytes.subarray(0, 128)).replace(/^\uFEFF/, ''))) {
      throw new Error('Invalid WebVTT header');
    }
    return bytes;
  }
  return new TextEncoder().encode(vttToSrt(new TextDecoder().decode(bytes)));
}
