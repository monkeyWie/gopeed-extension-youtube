import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { mediaPreferences, outputSpec, wantsAssets, buildMediaFiles, publicMetadata } from '../src/lib/media.js';

const browserSource = readFileSync(new URL('../src/lib/browser.js', import.meta.url), 'utf8').replace(/^export /gm, '');
const browserScope = {};
vm.runInNewContext(browserSource, browserScope);

const source = readFileSync(new URL('../src/index.js', import.meta.url), 'utf8').replace(/^import .*;\n/gm, '');
class MessageError extends Error {}
function setup({
  browserUA = 'Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15',
  available = true,
  missingFFmpeg = false,
  legacyFFmpeg = false,
  legacyHost = false,
  prepareError,
  playlist,
  streamError,
  metadataError,
  video,
  mediaRuntime = false,
  settings = {},
} = {}) {
  const events = {},
    openers = new Map(),
    revoked = [],
    calls = { sessions: 0, opens: 0, aborts: 0, webviewOptions: [], pageCloses: 0 };
  const track = () =>
    new ReadableStream({
      start(c) {
        c.enqueue(new Uint8Array([1, 2]));
        c.close();
      },
    });
  const gopeed = {
    info: { identity: 'monkeyWie@youtube' },
    settings,
    ...(legacyHost ? {} : { host: { env: { version: '2.0.0-beta.3', os: 'darwin', arch: 'arm64' } } }),
    events: Object.fromEntries(
      ['onResolve', 'onStart', 'onError'].map((name) => [
        name,
        (fn) => {
          events[name] = fn;
        },
      ])
    ),
    runtime: {
      webview: {
        isAvailable: () => available,
        open: async (options) => {
          calls.webviewOptions.push(options);
          let loaded = false;
          return {
            goto: async () => {
              loaded = true;
            },
            execute: async (expression) => {
              assert.equal(loaded, true, 'navigate before executing on a new WebView');
              return expression === '() => navigator.userAgent'
                ? browserUA
                : {
                    poToken: 'token',
                    player: { id: 'test-player', timestamp: 123, data: { output: 'script' } },
                  };
            },
            close: async () => {
              calls.pageCloses++;
            },
          };
        },
      },
      blob: {
        createObjectURL: async (open, options) => {
          const url = `blob:${openers.size}`;
          openers.set(url, { open, options });
          return url;
        },
        revokeObjectURL: async (url) => revoked.push(url),
      },
      ffmpeg: missingFFmpeg
        ? {}
        : {
            supportsInputFactory: !legacyFFmpeg,
            supportsProducerProgress: !legacyFFmpeg,
            ...(mediaRuntime
              ? {
                  supportsSubtitleInput: true,
                  supportsChapters: true,
                  convert: ({ input, output }) => {
                    calls.convertOutput = output;
                    return new ReadableStream({
                      async start(c) {
                        const lifetime = new AbortController();
                        try {
                          const source = await input({ signal: lifetime.signal });
                          calls.convertInput = source;
                          const data = await new Response(source).arrayBuffer();
                          c.enqueue(new Uint8Array(data));
                          lifetime.abort();
                          c.close();
                        } catch (e) {
                          lifetime.abort();
                          c.error(e);
                        }
                      },
                    });
                  },
                }
              : {}),
            merge: ({ inputs, format, withSubtitle, chapters }) => {
              calls.mergeFormat = format;
              calls.withSubtitle = withSubtitle;
              calls.chapters = chapters;
              assert.equal(typeof inputs, 'function');
              const lifetime = new AbortController();
              let emitted = false;
              return new ReadableStream(
                {
                  async pull(c) {
                    if (emitted) {
                      lifetime.abort();
                      c.close();
                      return;
                    }
                    emitted = true;
                    try {
                      const { video, audio, subtitle } = await inputs({ signal: lifetime.signal });
                      calls.inputs = [video, audio];
                      calls.subtitle = subtitle;
                      if (streamError) throw streamError;
                      c.enqueue(new Uint8Array([1, 2]));
                    } catch (error) {
                      lifetime.abort();
                      c.error(error instanceof MessageError ? error : new MessageError(error.message));
                    }
                  },
                  cancel() {
                    lifetime.abort();
                  },
                },
                { highWaterMark: 0 }
              );
            },
          },
    },
  };
  vm.runInNewContext(source, {
    getBrowserProfile: async () => ({
      overrideUserAgent:
        browserScope.desktopUserAgent(browserUA) === browserUA ? undefined : browserScope.desktopUserAgent(browserUA),
    }),
    gopeed,
    mediaPreferences,
    outputSpec,
    wantsAssets,
    buildMediaFiles,
    assetStream: () => track(),
    syncWebViewCookies: async () => {},
    extractPlaylistId: () => (playlist ? 'PLtest' : null),
    resolvePlaylist: async () => playlist,
    resolveVideo: async () => {
      if (metadataError) throw metadataError;
      return video || { id: 'dQw4w9WgXcQ', title: 'Video: title', captions: [], thumbnails: [] };
    },
    MessageError,
    ReadableStream,
    AbortController,
    prepareSabrStreams: async (options) => {
      assert.equal(options.withPlayer, false);
      if (prepareError) throw prepareError;
      calls.sessions++;
      calls.audioPreference = options.audioPreference;
      calls.allowDescriptiveAudio = options.allowDescriptiveAudio;
      calls.allowSecondaryAudio = options.allowSecondaryAudio;
      return {
        poTokenExpression: '',
        prepareSession: async (verification) => {
          assert.equal(verification.poToken, 'token');
          assert.equal(verification.player.id, 'test-player');
          return {
            info: { basic_info: { title: 'Video: title' } },
            openAudioStream: async () => {
              calls.audioOnlyOpens = (calls.audioOnlyOpens || 0) + 1;
              return { stream: track(), abort: () => calls.aborts++ };
            },
            openStreams: async () => {
              calls.opens++;
              return {
                videoStream: track(),
                audioStream: track(),
                abort: () => {
                  calls.aborts++;
                },
              };
            },
          };
        },
      };
    },
  });
  return { events, openers, calls, revoked };
}
const resolve = async (env) => {
  const ctx = { req: { url: 'https://youtu.be/dQw4w9WgXcQ' } };
  await env.events.onResolve(ctx);
  return ctx.res;
};

const makeTask = (req) => ({
  meta: { req },
  setUrl: async (url) => {
    req.url = url;
  },
});
const start = async (env, res) => {
  await env.events.onStart({ task: makeTask(res.files[0].req) });
};

test('one unnamed MP4 resource consumes one SABR stream pair and releases it', async () => {
  const env = setup(),
    res = await resolve(env);
  assert.equal(res.name, undefined);
  assert.equal(res.files.length, 1);
  assert.equal(res.files[0].name, 'Video_ title.mp4');
  assert.equal(env.calls.sessions, 0);
  assert.equal(env.openers.size, 0);
  await start(env, res);
  assert.equal(env.calls.sessions, 0);
  assert.equal(env.calls.opens, 0);
  const blob = env.openers.get(res.files[0].req.url);
  assert.equal(blob.options.range, false);
  assert.equal(blob.options.size, undefined);
  const output = await blob.open();
  const reader = output.getReader();
  assert.equal((await reader.read()).value.length, 2);
  assert.equal((await reader.read()).done, true);
  assert.equal(env.calls.opens, 1);
  assert.equal(env.calls.aborts, 1);
  await new Response(await blob.open()).arrayBuffer();
  assert.equal(env.calls.sessions, 2);
  assert.equal(env.calls.aborts, 2);
});

test('resume replaces the expired Blob URL', async () => {
  const env = setup(),
    res = await resolve(env),
    req = res.files[0].req;
  req.putLabel = async (key, value) => {
    req.labels[key] = value;
  };
  const task = {
    meta: { req },
    setUrl: async (url) => {
      req.url = url;
    },
  };
  await env.events.onStart({ task });
  assert.equal(req.url, 'blob:0');
  await env.events.onStart({ task });
  assert.equal(req.url, 'blob:1');
  assert.deepEqual(env.revoked, ['blob:0']);
});

test('runtime and preparation errors are visible MessageErrors', async () => {
  for (const options of [
    { available: false },
    { missingFFmpeg: true },
    { legacyFFmpeg: true },
    { metadataError: new Error('upstream failed') },
  ]) {
    await assert.rejects(resolve(setup(options)), MessageError);
  }
});

test('legacy Gopeed without gopeed.host is asked to upgrade on resolve', async () => {
  await assert.rejects(
    resolve(setup({ legacyHost: true })),
    (error) => error instanceof MessageError && /Gopeed v2\.0\.0-beta/.test(error.message)
  );
});

test('automatic recovery replaces the source once and does not loop on persistent failures', async () => {
  const env = setup(),
    res = await resolve(env),
    req = res.files[0].req;
  req.putLabel = async (key, value) => {
    req.labels[key] = value;
  };
  let continued = 0;
  const task = {
    meta: { req },
    setUrl: async (url) => {
      req.url = url;
    },
    continue: async () => {
      continued++;
      await env.events.onStart({ task });
    },
  };
  await env.events.onStart({ task });
  await env.events.onError({ task });
  await env.events.onError({ task });
  assert.equal(continued, 1);
  assert.equal(req.url, 'blob:1');
  assert.deepEqual(env.revoked, ['blob:0']);
});

test('YouTube.js 18 evaluator returns the result appended by the library', async () => {
  const common = readFileSync(new URL('../src/lib/sabr/common.js', import.meta.url), 'utf8')
    .replace(/^import .*;\n/gm, '')
    .replace(/^export /gm, '');
  const Platform = { shim: {} };
  vm.runInNewContext(common, { Platform, MessageError, URL, sha1Hash: async () => 'sha1-test' });
  const result = await Platform.shim.eval({
    output: 'const window = Object.assign({}, globalThis);\nreturn { n: "decoded", sig: "signature" };',
  });
  assert.equal(result.n, 'decoded');
  assert.equal(result.sig, 'signature');
});

test('playlist has a folder and numbered files, and prepares SABR only on start', async () => {
  const env = setup({
    playlist: {
      title: 'My: playlist',
      videos: [
        { id: 'dQw4w9WgXcQ', title: 'Same', index: 1 },
        { id: 'dQw4w9WgXcQ', title: 'Same', index: 3 },
      ],
    },
  });
  const res = await resolve(env);
  assert.equal(res.name, 'My_ playlist');
  assert.equal(res.files.length, 2);
  assert.equal(res.files[0].name, '1. Same.mp4');
  assert.equal(res.files[1].name, '3. Same.mp4');
  assert.equal(env.calls.sessions, 0);
  assert.equal(env.openers.size, 0);
  await start(env, res);
  await new Response(await env.openers.get(res.files[0].req.url).open()).arrayBuffer();
  assert.equal(env.calls.sessions, 1);
});

test('preparation is deferred and its failure reaches the Blob as MessageError', async () => {
  const env = setup({
    playlist: { title: 'Playlist', videos: [{ id: 'dQw4w9WgXcQ', title: 'Video', index: 1 }] },
    prepareError: new Error('unavailable'),
  });
  const res = await resolve(env);
  await start(env, res);
  assert.equal(env.openers.size, 1);
  await assert.rejects(new Response(await env.openers.get(res.files[0].req.url).open()).arrayBuffer(), MessageError);
});

test('playlist reads continuations, skips unavailable entries and keeps original positions', async () => {
  const source = readFileSync(new URL('../src/lib/playlist.js', import.meta.url), 'utf8')
    .replace(/^import .*;\n/gm, '')
    .replace(/^export /gm, '');
  const scope = {
    URL,
    MessageError,
    createLocalApiInnertube: async (options) => {
      assert.equal(options.withPlayer, false);
      return {
        getPlaylist: async () => ({
          info: { title: 'List' },
          items: [
            { id: 'dQw4w9WgXcQ', title: 'One' },
            { id: 'aaaaaaaaaaa', is_playable: false },
          ],
          has_continuation: true,
          getContinuation: async () => ({ items: [{ id: 'bbbbbbbbbbb', title: 'Three' }], has_continuation: false }),
        }),
      };
    },
  };
  vm.createContext(scope);
  vm.runInContext(source, scope);
  assert.equal(scope.extractPlaylistId('https://www.youtube.com/watch?v=dQw4w9WgXcQ'), null);
  assert.equal(scope.extractPlaylistId('https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PLtest'), null);
  assert.equal(scope.extractPlaylistId('https://www.youtube.com/playlist?list=PLtest'), 'PLtest');
  assert.equal(scope.extractPlaylistId('https://www.youtube.com/playlist/?list=PLtest'), 'PLtest');
  assert.equal(scope.extractPlaylistId('https://youtu.be/dQw4w9WgXcQ?list=PLtest'), null);
  assert.throws(() => scope.extractPlaylistId('https://www.youtube.com/playlist'), MessageError);
  const result = await scope.resolvePlaylist('PLtest');
  assert.equal(result.title, 'List');
  assert.deepEqual(
    Array.from(result.videos, (v) => v.index),
    [1, 3]
  );
});

test('asynchronous merge failures are MessageErrors and abort the SABR producer', async () => {
  const env = setup({ streamError: new Error('mux failed') });
  const res = await resolve(env);
  await start(env, res);
  const output = await env.openers.get(res.files[0].req.url).open();
  await assert.rejects(output.getReader().read(), MessageError);
  assert.equal(env.calls.aborts, 1);
});

test('metadata resolution disables player parsing and uses only basic info', async () => {
  const source = readFileSync(new URL('../src/lib/video.js', import.meta.url), 'utf8')
    .replace(/^import .*;\n/gm, '')
    .replace(/^export /gm, '');
  const scope = {
    MessageError,
    publicMetadata,
    extractVideoId: () => 'dQw4w9WgXcQ',
    createLocalApiInnertube: async (options) => {
      assert.equal(options.withPlayer, false);
      return {
        getBasicInfo: async (id) => {
          assert.equal(id, 'dQw4w9WgXcQ');
          return { basic_info: { title: 'Title' } };
        },
      };
    },
  };
  vm.createContext(scope);
  vm.runInContext(source, scope);
  assert.equal((await scope.resolveVideo('https://youtu.be/dQw4w9WgXcQ')).title, 'Title');
});

test('verification preserves the native UA on desktop browsers', async () => {
  for (const browserUA of [
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15',
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/140.0.0.0',
  ]) {
    const env = setup({ browserUA });
    const res = await resolve(env);
    await start(env, res);
    await new Response(await env.openers.get(res.files[0].req.url).open()).arrayBuffer();
    assert.equal(env.calls.webviewOptions.length, 1);
    assert.equal(env.calls.webviewOptions[0].userAgent, undefined);
    assert.equal(env.calls.pageCloses, 1);
  }
});

test('Android uses the shared desktop profile for verification', async () => {
  const env = setup({
    browserUA:
      'Mozilla/5.0 (Linux; Android 16; device; wv) AppleWebKit/537.36 Version/4.0 Chrome/151.0.0.0 Mobile Safari/537.36',
  });
  const res = await resolve(env);
  await start(env, res);
  await new Response(await env.openers.get(res.files[0].req.url).open()).arrayBuffer();
  assert.equal(env.calls.webviewOptions.length, 1);
  assert.match(env.calls.webviewOptions[0].userAgent, /Chrome\/151\.0\.0\.0/);
  assert.doesNotMatch(env.calls.webviewOptions[0].userAgent, /Android|Mobile|\bwv\b/);
  assert.equal(env.calls.pageCloses, 1);
});

test('global audio preference is snapshotted and reused on start', async () => {
  const settings = { audioPreference: 'en,original' };
  const env = setup({ settings }),
    res = await resolve(env);
  assert.equal(res.files[0].req.labels.audioPreference, 'en,original');
  settings.audioPreference = 'pl,auto';
  await start(env, res);
  await new Response(await env.openers.get(res.files[0].req.url).open()).arrayBuffer();
  assert.equal(env.calls.audioPreference, 'en,original');
  assert.equal(env.calls.allowDescriptiveAudio, false);
  assert.equal(env.calls.allowSecondaryAudio, false);
});

test('older tasks without audio preference retain automatic selection', async () => {
  const env = setup(),
    res = await resolve(env);
  delete res.files[0].req.labels.audioPreference;
  await start(env, res);
  await new Response(await env.openers.get(res.files[0].req.url).open()).arrayBuffer();
  assert.equal(env.calls.audioPreference, 'auto');
});

test('audio-only output uses typed host conversion and requests no video stream', async () => {
  const env = setup({ mediaRuntime: true, settings: { outputMode: 'mp3' } });
  const res = await resolve(env);
  assert.equal(res.files[0].name, 'Video_ title.mp3');
  await start(env, res);
  const blob = env.openers.get(res.files[0].req.url);
  assert.equal(blob.options.contentType, 'audio/mpeg');
  assert.equal((await new Response(await blob.open()).arrayBuffer()).byteLength, 2);
  assert.deepEqual(JSON.parse(JSON.stringify(env.calls.convertOutput)), { format: 'mp3', audio: { codec: 'mp3' } });
  assert.ok(env.calls.convertInput instanceof ReadableStream);
  assert.equal(env.calls.audioOnlyOpens, 1);
  assert.equal(env.calls.opens, 0);
});

test('M4A and WebM audio use the generic convert contract with stream copy', async (t) => {
  for (const [mode, format, codec, contentType] of [
    ['m4a', 'm4a', 'copy', 'audio/mp4'],
    ['webm-audio', 'webm', 'copy', 'audio/webm'],
  ]) {
    await t.test(mode, async () => {
      const env = setup({ mediaRuntime: true, settings: { outputMode: mode } });
      const res = await resolve(env);
      assert.equal(res.files[0].name.endsWith('.' + (mode === 'm4a' ? 'm4a' : 'webm')), true);
      await start(env, res);
      const blob = env.openers.get(res.files[0].req.url);
      assert.equal(blob.options.contentType, contentType);
      assert.equal((await new Response(await blob.open()).arrayBuffer()).byteLength, 2);
      assert.deepEqual(JSON.parse(JSON.stringify(env.calls.convertOutput)), { format, audio: { codec } });
      assert.ok(env.calls.convertInput instanceof ReadableStream);
      assert.equal(env.calls.audioOnlyOpens, 1);
      assert.equal(env.calls.opens, 0);
    });
  }
});

test('older host reports an explicit upgrade error for audio conversion', async () => {
  await assert.rejects(resolve(setup({ settings: { outputMode: 'mp3' } })), /audio conversion runtime/);
});

test('embedded and separate subtitle resources use host and blob paths respectively', async () => {
  const video = {
    id: 'dQw4w9WgXcQ',
    title: 'Video',
    captions: [{ vss_id: '.en', language_code: 'en', base_url: 'https://www.youtube.com/api/timedtext?v=1' }],
    thumbnails: [],
  };
  const settings = { subtitleMode: 'first', embedSubtitles: true, subtitleFormat: 'srt' };
  const env = setup({ video, settings, mediaRuntime: true });
  const res = await resolve(env);
  assert.equal(res.files.length, 2);
  await start(env, res);
  const merged = env.openers.get(res.files[0].req.url);
  await new Response(await merged.open()).arrayBuffer();
  assert.equal(env.calls.withSubtitle, true);
  assert.ok(env.calls.subtitle);
  await env.events.onStart({ task: makeTask(res.files[1].req) });
  const caption = env.openers.get(res.files[1].req.url);
  assert.equal(caption.options.contentType, 'application/x-subrip');
  assert.equal((await new Response(await caption.open()).arrayBuffer()).byteLength, 2);
  await assert.rejects(resolve(setup({ video, settings })), /subtitle input support/);
});

test('chapter preferences are snapshotted and passed to the typed FFmpeg host API', async () => {
  const video = {
    id: 'dQw4w9WgXcQ',
    title: 'Video',
    captions: [],
    thumbnails: [],
    metadata: { chapters: [{ title: 'Intro', startMs: 0, endMs: 500 }] },
  };
  const env = setup({ video, mediaRuntime: true, settings: { embedChapters: true } });
  const res = await resolve(env);
  assert.deepEqual(JSON.parse(res.files[0].req.labels.chapters), [{ title: 'Intro', startMs: 0, endMs: 500 }]);
  assert.ok(Object.values(res.files[0].req.labels).every((value) => typeof value === 'string'));
  res.files[0].req = JSON.parse(JSON.stringify(res.files[0].req));
  await start(env, res);
  const merged = env.openers.get(res.files[0].req.url);
  await new Response(await merged.open()).arrayBuffer();
  assert.deepEqual(JSON.parse(JSON.stringify(env.calls.chapters)), [{ title: 'Intro', startMs: 0, endMs: 500 }]);
});

test('older host gives an explicit upgrade error when chapter embedding is requested', async () => {
  const video = {
    id: 'dQw4w9WgXcQ',
    title: 'Video',
    captions: [],
    thumbnails: [],
    metadata: { chapters: [{ title: 'Intro', startMs: 0, endMs: 500 }] },
  };
  await assert.rejects(resolve(setup({ video, settings: { embedChapters: true } })), /chapter metadata support/);
});

test('Matroska preference sends the host-supported format and embeds selected assets', async () => {
  const video = {
    id: 'dQw4w9WgXcQ',
    title: 'Video',
    captions: [{ vss_id: '.en', language_code: 'en', base_url: 'https://www.youtube.com/api/timedtext?v=1' }],
    thumbnails: [],
    metadata: { chapters: [{ title: 'Intro', startMs: 0, endMs: 500 }] },
  };
  const env = setup({
    video,
    mediaRuntime: true,
    settings: {
      videoFormat: 'mkv',
      subtitleMode: 'first',
      embedSubtitles: true,
      embedChapters: true,
    },
  });
  const res = await resolve(env);
  assert.equal(res.files[0].name, 'Video.mkv');
  await start(env, res);
  const merged = env.openers.get(res.files[0].req.url);
  await new Response(await merged.open()).arrayBuffer();
  assert.equal(env.calls.mergeFormat, 'matroska');
  assert.equal(env.calls.withSubtitle, true);
  assert.deepEqual(JSON.parse(JSON.stringify(env.calls.chapters)), [{ title: 'Intro', startMs: 0, endMs: 500 }]);
});
