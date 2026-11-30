import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { selectAudioFormat } from '../src/lib/sabr/audio.js';

function varint(value) {
  const bytes = [];
  while (value > 0x7f) {
    bytes.push((value & 0x7f) | 0x80);
    value >>>= 7;
  }
  bytes.push(value);
  return Buffer.from(bytes);
}
function field(number, value) {
  return Buffer.concat([varint((number << 3) | 2), varint(value.length), value]);
}
function xtags(audioContent) {
  const pair = Buffer.concat([field(1, Buffer.from('acont')), field(2, Buffer.from(audioContent))]);
  return Buffer.concat([field(1, pair)]).toString('base64url');
}

test('merged download opens one SABR session carrying both tracks', async () => {
  const source = readFileSync(new URL('../src/lib/sabr/streams.js', import.meta.url), 'utf8')
    .replace(/^import .*;\n/gm, '')
    .replace(/^export /gm, '');
  const starts = [];
  let sessions = 0;
  let aborted = 0;
  const video = { itag: 137 };
  const audio = {
    itag: 140,
    audioTrackId: 'en.0',
    mimeType: 'audio/mp4',
    language: 'en',
    isOriginal: true,
    xtags: xtags('original'),
  };
  const dub = {
    itag: 140,
    audioTrackId: 'pl.1',
    mimeType: 'audio/mp4',
    language: 'pl',
    isDubbed: true,
    xtags: xtags('dubbed'),
    bitrate: 256000,
  };
  const videoStream = new ReadableStream();
  const audioStream = new ReadableStream();
  const scope = {
    URL,
    MessageError: Error,
    Constants: { CLIENT_NAME_IDS: { WEB: 1 } },
    Utils: { generateRandomString: () => 'session-cpn' },
    EnabledTrackTypes: { VIDEO_AND_AUDIO: 3, VIDEO_ONLY: 1, AUDIO_ONLY: 2 },
    browserFetch: () => async () => {},
    getBrowserUserAgent: async () => 'browser-ua',
    buildSabrFormat: (format) => format,
    selectVideoFormat: () => video,
    selectAudioFormat,
    BoundedSabrStream: class {
      constructor() {
        sessions++;
      }
      async start(options) {
        starts.push(options);
        return { videoStream, audioStream };
      }
      abort() {
        aborted++;
      }
    },
  };
  vm.runInNewContext(source, scope);
  const prepared = {
    __sabrPrepared: true,
    videoId: 'example',
    yt: {
      session: {
        context: { client: { clientName: 'WEB', clientVersion: 'test' } },
        player: { decipher: async (url) => url },
      },
      getInfo: async () => ({
        streaming_data: {
          server_abr_streaming_url: 'https://example.test/sabr',
          adaptive_formats: [video, dub, audio],
        },
        player_config: {
          media_common_config: { media_ustreamer_request_config: { video_playback_ustreamer_config: 'config' } },
        },
      }),
    },
  };
  const session = await scope.preparePreparedSabrSession(prepared, 'token');
  const streams = await session.openStreams();
  assert.equal(sessions, 1);
  assert.equal(starts.length, 1);
  assert.equal(starts[0].enabledTrackTypes, 3);
  assert.equal(starts[0].audioFormat.audioTrackId, audio.audioTrackId);
  assert.equal(starts[0].audioFormat.itag, audio.itag);
  assert.equal(starts[0].audioFormat.language, audio.language);
  assert.equal(streams.videoStream, videoStream);
  assert.equal(streams.audioStream, audioStream);
  streams.abort();
  assert.equal(aborted, 1);
});

test('audio-only uses a minimal ABR video descriptor but enables only the audio track', async () => {
  const source = readFileSync(new URL('../src/lib/sabr/streams.js', import.meta.url), 'utf8')
    .replace(/^import .*;\n/gm, '')
    .replace(/^export /gm, '');
  const starts = [];
  let expectedAudioStream;
  const video = { itag: 137, mimeType: 'video/mp4', width: 1920, height: 1080 };
  const lowVideo = { itag: 18, mimeType: 'video/mp4', width: 640, height: 360 };
  const audio = {
    itag: 140,
    audioTrackId: 'en.0',
    mimeType: 'audio/mp4',
    language: 'en',
    xtags: xtags('original'),
    isOriginal: true,
  };
  const scope = {
    URL,
    MessageError: Error,
    Constants: { CLIENT_NAME_IDS: { WEB: 1 } },
    Utils: { generateRandomString: () => 'audio-only-cpn' },
    EnabledTrackTypes: { VIDEO_AND_AUDIO: 3, VIDEO_ONLY: 1, AUDIO_ONLY: 2 },
    browserFetch: () => async () => {},
    getBrowserUserAgent: async () => 'browser-ua',
    buildSabrFormat: (format) => format,
    selectVideoFormat: (formats, quality) => {
      assert.equal(quality, 'lowest');
      return lowVideo;
    },
    selectAudioFormat,
    BoundedSabrStream: class {
      constructor() {
        this.videoStream = {};
        this.audioStream = {};
        expectedAudioStream = this.audioStream;
      }
      async start(options) {
        starts.push(options);
        return { videoStream: this.videoStream, audioStream: this.audioStream };
      }
      abort() {}
    },
  };
  vm.runInNewContext(source, scope);
  const prepared = {
    __sabrPrepared: true,
    videoId: 'example',
    audioOnly: true,
    quality: '1080p',
    yt: {
      session: {
        context: { client: { clientName: 'WEB', clientVersion: 'test' } },
        player: { decipher: async (url) => url },
      },
      getInfo: async () => ({
        streaming_data: {
          server_abr_streaming_url: 'https://example.test/sabr',
          adaptive_formats: [video, lowVideo, audio],
        },
        player_config: {
          media_common_config: { media_ustreamer_request_config: { video_playback_ustreamer_config: 'config' } },
        },
      }),
    },
  };
  const session = await scope.preparePreparedSabrSession(prepared, 'token');
  const opened = await session.openAudioStream();
  assert.equal(starts[0].videoFormat, lowVideo);
  assert.equal(starts[0].enabledTrackTypes, 2);
  assert.equal(opened.stream, expectedAudioStream);
});
