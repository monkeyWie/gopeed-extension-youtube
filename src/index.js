import { syncWebViewCookies } from './lib/cookies.js';
import './polyfills.js';
import { getBrowserProfile } from './lib/browser.js';
import { resolveVideo } from './lib/video.js';
import { extractPlaylistId, resolvePlaylist } from './lib/playlist.js';
import { prepareSabrStreams } from './lib/sabr/index.js';

function messageError(error) {
  return error instanceof MessageError ? error : new MessageError(`YouTube: ${error?.message || String(error)}`);
}

function userFacing(handler) {
  return async (...args) => {
    try {
      return await handler(...args);
    } catch (error) {
      throw messageError(error);
    }
  };
}

function sanitizeFileName(value) {
  // eslint-disable-next-line no-control-regex
  return (value || 'youtube').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').trim() || 'youtube';
}

function checkCancelled(signal) {
  if (signal?.aborted) throw new MessageError('YouTube download cancelled.');
}

async function executePoTokenExpression(expression, signal) {
  const { overrideUserAgent } = await getBrowserProfile();
  const options = {
    headless: true,
    title: 'gopeed-youtube-sabr',
    ...(overrideUserAgent ? { userAgent: overrideUserAgent } : {}),
    width: 1280,
    height: 800,
  };
  checkCancelled(signal);
  const page = await gopeed.runtime.webview.open(options);
  let closing;
  const close = () => closing ||= page.close();
  const onAbort = () => { void close().catch(() => {}); };
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    checkCancelled(signal);
    await page.goto('https://www.youtube.com/robots.txt', { timeoutMs: 30000 });
    await syncWebViewCookies(page);
    return await page.execute(expression);
  } finally {
    signal?.removeEventListener('abort', onAbort);
    await close();
  }
}

function getSetting(name, fallback) {
  const value = gopeed.settings?.[name];
  return value === undefined || value === null || value === '' ? fallback : value;
}

function getBooleanSetting(name, fallback = false) {
  const value = gopeed.settings?.[name];

  if (value === undefined || value === null || value === '') {
    return fallback;
  }

  if (typeof value === 'boolean') {
    return value;
  }

  if (typeof value === 'string') {
    return value === 'true';
  }

  return Boolean(value);
}

// gopeed.host only exists on Gopeed v2.0.0-beta and later.
function requireHostVersion() {
  if (!gopeed.host?.env?.version) {
    throw new MessageError('This extension requires Gopeed v2.0.0-beta or later. Please upgrade Gopeed and try again.');
  }
}

function requireRuntime() {
  if (
    typeof gopeed.runtime?.ffmpeg?.merge !== 'function' ||
    gopeed.runtime.ffmpeg.supportsInputFactory !== true ||
    gopeed.runtime.ffmpeg.supportsProducerProgress !== true ||
    typeof gopeed.runtime?.blob?.createObjectURL !== 'function'
  ) {
    throw new MessageError('Please upgrade Gopeed to a build with disk-backed media merging support.');
  }
  if (typeof gopeed.runtime?.webview?.isAvailable !== 'function' || !gopeed.runtime.webview.isAvailable()) {
    throw new MessageError('YouTube SABR downloads require an available Gopeed WebView runtime.');
  }
}

async function prepareSession(input, quality, fallbackToBest, signal) {
  checkCancelled(signal);
  const prepared = await prepareSabrStreams({
    input,
    quality,
    preferWebM: false,
    preferH264: true,
    fallbackToBest,
    withPlayer: false,
  });
  checkCancelled(signal);
  const verification = await executePoTokenExpression(prepared.poTokenExpression, signal);
  checkCancelled(signal);
  return await prepared.prepareSession(verification);
}

async function createMergedURL(labels) {
  const { input, quality, fallbackToBest } = labels;
  return await gopeed.runtime.blob.createObjectURL(
    () => {
      let producer;
      let stopped = false;
      const stop = () => {
        if (stopped) return;
        stopped = true;
        producer?.abort();
      };
      const output = gopeed.runtime.ffmpeg.merge({
        inputs: userFacing(async ({ signal }) => {
          // Inputs download to temporary chunks while FFmpeg waits for capacity.
          const session = await prepareSession(input, quality, fallbackToBest === 'true', signal);
          if (signal.aborted) throw new Error('Download cancelled');
          producer = await session.openStreams();
          if (signal.aborted || stopped) {
            producer.abort();
            throw new Error('Download cancelled');
          }
          signal.addEventListener('abort', stop, { once: true });
          return { video: producer.videoStream, audio: producer.audioStream };
        }),
      });
      return output;
    },
    { contentType: 'video/mp4', range: false }
  );
}

async function refreshMergedURL(task) {
  requireRuntime();
  const req = task.meta.req;
  const previous = req.url;
  const selected = req.extension?.options ?? {};
  const next = await createMergedURL({
    ...req.labels,
    quality: selected.quality ?? req.labels.quality,
    fallbackToBest: String(selected.fallbackToBest ?? req.labels.fallbackToBest),
  });
  try {
    await task.setUrl(next);
  } catch (error) {
    await gopeed.runtime.blob.revokeObjectURL(next);
    throw error;
  }
  try {
    if (previous !== req.labels.input) await gopeed.runtime.blob.revokeObjectURL(previous);
  } catch (_) {
    /* A registration from a previous Gopeed process has expired. */
  }
}

// Playlist entries only include listing metadata. Keep quality a preference
// until SABR opens that video, without fetching every player during preview.
const preferredResolutions = ['4320p', '2160p', '1440p', '1080p', '720p', '480p', '360p'];

function downloadFields(resolutions, defaults = {}) {
  const known = resolutions?.length > 0;
  return [
    {
      name: 'quality',
      title: known ? 'Video quality' : 'Preferred quality',
      type: 'string',
      required: true,
      value: defaults.quality,
      options: [
        { label: 'Best', value: 'best' },
        ...(known ? resolutions : preferredResolutions).map((value) => ({ label: value, value })),
        { label: 'Lowest', value: 'lowest' },
      ],
    },
    {
      name: 'fallbackToBest',
      title: 'Use best quality if unavailable',
      type: 'boolean',
      value: defaults.fallbackToBest,
    },
  ];
}

function videoFile(video, input, quality, fallbackToBest) {
  const { id, title, resolutions, index } = video;
  const unavailable = resolutions?.length && !['best', 'lowest', ...resolutions].includes(quality);
  const defaults = {
    ...(!unavailable || fallbackToBest ? { quality: unavailable ? 'best' : quality } : {}),
    fallbackToBest,
  };
  const labels = {
    [gopeed.info.identity]: '1',
    input,
    quality,
    fallbackToBest: String(fallbackToBest),
    type: 'merged',
  };
  return {
    name: `${index ? index + '. ' : ''}${sanitizeFileName(title)}.mp4`,
    req: { url: input, rawUrl: input, labels, extension: { options: defaults } },
    options: downloadFields(resolutions, defaults),
    ...(id ? { thumbnail: `https://i.ytimg.com/vi/${id}/default.jpg` } : {}),
  };
}

gopeed.events.onResolve(
  userFacing(async (ctx) => {
    requireHostVersion();
    requireRuntime();
    const input = ctx.req.url;
    const quality = String(getSetting('quality', '1080p'));
    const fallbackToBest = getBooleanSetting('fallbackToBest', true);
    const playlistId = extractPlaylistId(input);
    if (playlistId) {
      const playlist = await resolvePlaylist(playlistId);
      const files = playlist.videos.map((video) =>
        videoFile(video, `https://www.youtube.com/watch?v=${video.id}`, quality, fallbackToBest)
      );
      ctx.res = { name: sanitizeFileName(playlist.title), range: false, options: downloadFields(), files };
      return;
    }

    const video = await resolveVideo(input);
    ctx.res = { range: false, files: [videoFile(video, input, quality, fallbackToBest)] };
  })
);

gopeed.events.onStart(
  userFacing(async (ctx) => {
    const req = ctx.task.meta.req;
    if (req.labels.type !== 'merged') return;
    requireRuntime();
    await refreshMergedURL(ctx.task);
  })
);

gopeed.events.onError(
  userFacing(async (ctx) => {
    const req = ctx.task.meta.req;
    if (req.labels.type !== 'merged' || req.labels.retried === '1') return;
    await req.putLabel('retried', '1');
    await ctx.task.continue();
  })
);
