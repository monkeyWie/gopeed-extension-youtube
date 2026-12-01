import { syncWebViewCookies } from './lib/cookies.js';
import './polyfills.js';
import { getBrowserProfile } from './lib/browser.js';
import { resolveVideo } from './lib/video.js';
import { extractPlaylistId, resolvePlaylist } from './lib/playlist.js';
import { prepareSabrStreams } from './lib/sabr/index.js';
import { mediaPreferences, outputSpec, wantsAssets, buildMediaFiles } from './lib/media.js';
import { assetStream } from './lib/assets.js';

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
  const close = () => (closing ||= page.close());
  const onAbort = () => {
    void close().catch(() => {});
  };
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

async function prepareSession(labels, spec, signal) {
  checkCancelled(signal);
  const prepared = await prepareSabrStreams({
    input: labels.input,
    quality: labels.quality,
    preferWebM: spec.preferWebM === true,
    preferH264: spec.preferWebM !== true,
    preferMP4: spec.preferMP4,
    requiredContainer: spec.preferWebM ? 'webm' : spec.forceMP4 ? 'mp4' : undefined,
    highFrameRate: labels.highFrameRate === 'true',
    audioOnly: spec.audioOnly === true,
    strictAudioContainer: spec.strictAudioContainer === true,
    allowDubbed: labels.allowDubbed !== 'false',
    allowAutoDubbed: labels.allowAutoDubbed !== 'false',
    allowDescriptiveAudio: labels.allowDescriptiveAudio !== 'false',
    allowSecondaryAudio: labels.allowSecondaryAudio !== 'false',
    fallbackToBest: labels.fallbackToBest === 'true',
    audioPreference: labels.audioPreference || 'auto',
    withPlayer: false,
  });
  checkCancelled(signal);
  const verification = await executePoTokenExpression(prepared.poTokenExpression, signal);
  checkCancelled(signal);
  return await prepared.prepareSession(verification);
}

function requireMediaOperation(labels) {
  const spec = outputSpec(labels);
  if (spec.audioOnly && typeof gopeed.runtime.ffmpeg.convert !== 'function') {
    throw new MessageError('Audio-only output requires a Gopeed build with the audio conversion runtime.');
  }
  if (labels.embedCaption === 'true' && gopeed.runtime.ffmpeg.supportsSubtitleInput !== true) {
    throw new MessageError(
      'Embedded subtitles require a Gopeed build with subtitle input support. Select separate subtitles instead.'
    );
  }
  if (labels.chapters?.length && gopeed.runtime.ffmpeg.supportsChapters !== true) {
    throw new MessageError(
      'Embedded chapters require a Gopeed build with chapter metadata support. Disable Embed Chapters or upgrade Gopeed.'
    );
  }
}

async function createMergedURL(labels) {
  const spec = outputSpec(labels);
  requireMediaOperation(labels);
  return await gopeed.runtime.blob.createObjectURL(
    () => {
      let producer;
      let stopped = false;
      const stop = () => {
        if (stopped) return;
        stopped = true;
        producer?.abort();
      };
      if (spec.audioOnly) {
        return gopeed.runtime.ffmpeg.convert({
          input: userFacing(async ({ signal }) => {
            const session = await prepareSession(labels, spec, signal);
            if (signal.aborted) throw new Error('Download cancelled');
            producer = await session.openAudioStream();
            if (signal.aborted || stopped) {
              producer.abort();
              throw new Error('Download cancelled');
            }
            signal.addEventListener('abort', stop, { once: true });
            return producer.stream;
          }),
          output: { format: spec.format, audio: { codec: spec.audioCodec } },
        });
      }
      const options = {
        format: spec.format,
        ...(labels.embedCaption === 'true' ? { withSubtitle: true } : {}),
        ...(labels.chapters ? { chapters: JSON.parse(labels.chapters) } : {}),
        inputs: userFacing(async ({ signal }) => {
          // Inputs download to temporary chunks while FFmpeg waits for capacity.
          const session = await prepareSession(labels, spec, signal);
          if (signal.aborted) throw new Error('Download cancelled');
          producer = await session.openStreams();
          if (signal.aborted || stopped) {
            producer.abort();
            throw new Error('Download cancelled');
          }
          signal.addEventListener('abort', stop, { once: true });
          const inputs = { video: producer.videoStream, audio: producer.audioStream };
          if (labels.embedCaption === 'true')
            inputs.subtitle = assetStream({ ...labels, type: 'caption', subtitleFormat: 'srt' });
          return inputs;
        }),
      };
      return gopeed.runtime.ffmpeg.merge(options);
    },
    { contentType: spec.contentType, range: false }
  );
}

async function createMediaURL(labels) {
  if (labels.type === 'merged') return createMergedURL(labels);
  const contentType =
    labels.type === 'metadata'
      ? 'application/json'
      : labels.type === 'thumbnail'
      ? 'image/' + (labels.thumbnailExtension === 'jpg' ? 'jpeg' : labels.thumbnailExtension)
      : labels.subtitleFormat === 'srt'
      ? 'application/x-subrip'
      : 'text/vtt';
  return await gopeed.runtime.blob.createObjectURL(() => assetStream(labels), { contentType, range: false });
}

async function playlistFiles(playlist, preferences) {
  // Only requested sidecars or channel naming need extra per-video metadata.
  const files = new Array(playlist.videos.length);
  let next = 0;
  const worker = async () => {
    while (next < playlist.videos.length) {
      const i = next++;
      const video = playlist.videos[i];
      const input = 'https://www.youtube.com/watch?v=' + video.id;
      let details = video;
      if (wantsAssets(preferences)) {
        try {
          details = {
            ...video,
            ...(await resolveVideo(input, preferences.saveMetadata === 'true' || preferences.embedChapters === 'true')),
          };
        } catch (_) {
          /* a missing optional asset does not block the entire playlist */
        }
      }
      files[i] = buildMediaFiles(details, { ...preferences, input }, true);
    }
  };
  await Promise.all(Array.from({ length: Math.min(3, playlist.videos.length) }, worker));
  return files.flat();
}

async function refreshMergedURL(task) {
  requireRuntime();
  const req = task.meta.req;
  const previous = req.url;
  const next = await createMediaURL(req.labels);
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

gopeed.events.onResolve(
  userFacing(async (ctx) => {
    requireHostVersion();
    requireRuntime();
    const input = ctx.req.url;
    const quality = String(getSetting('quality', '1080p'));
    const fallbackToBest = getBooleanSetting('fallbackToBest', true);
    const audioPreference = String(getSetting('audioPreference', 'original,auto'));
    const preferences = {
      [gopeed.info.identity]: '1',
      quality,
      fallbackToBest: String(fallbackToBest),
      audioPreference,
      ...mediaPreferences(gopeed.settings),
    };
    requireMediaOperation(preferences);
    const playlistId = extractPlaylistId(input);
    if (playlistId) {
      const playlist = await resolvePlaylist(playlistId);
      const files = await playlistFiles(playlist, preferences);
      for (const file of files) if (file.req.labels.type === 'merged') requireMediaOperation(file.req.labels);
      ctx.res = { name: sanitizeFileName(playlist.title), range: false, files };
      return;
    }

    const video = await resolveVideo(
      input,
      preferences.saveMetadata === 'true' || preferences.embedChapters === 'true'
    );
    const files = buildMediaFiles(video, { ...preferences, input });
    requireMediaOperation(files[0].req.labels);
    ctx.res = { range: false, files };
  })
);

gopeed.events.onStart(
  userFacing(async (ctx) => {
    const req = ctx.task.meta.req;
    if (!['merged', 'caption', 'thumbnail', 'metadata'].includes(req.labels.type)) return;
    requireRuntime();
    await refreshMergedURL(ctx.task);
  })
);

gopeed.events.onError(
  userFacing(async (ctx) => {
    const req = ctx.task.meta.req;
    if (!['merged', 'caption', 'thumbnail', 'metadata'].includes(req.labels.type) || req.labels.retried === '1') return;
    await req.putLabel('retried', '1');
    await ctx.task.continue();
  })
);
