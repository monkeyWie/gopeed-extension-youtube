import test from 'node:test';
import assert from 'node:assert/strict';
import {
  mediaPreferences,
  outputSpec,
  wantsAssets,
  selectCaptions,
  thumbnailSpec,
  safeFilename,
  mediaStem,
  publicMetadata,
  buildMediaFiles,
  normalizeChapters,
} from '../src/lib/media.js';
import { captionURL, formatCaption, vttToSrt } from '../src/lib/asset-format.js';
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

const tracks = [
  { vss_id: 'a.en', language_code: 'en', kind: 'asr', base_url: 'https://www.youtube.com/api/timedtext?v=1' },
  { vss_id: '.en', language_code: 'en', base_url: 'https://www.youtube.com/api/timedtext?v=1' },
  { vss_id: '.zh-Hans', language_code: 'zh-Hans', base_url: 'https://www.youtube.com/api/timedtext?v=1' },
];
const thumbnails = [
  { url: 'https://i.ytimg.com/vi/id/default.jpg', width: 120, height: 90 },
  { url: 'https://i.ytimg.com/vi/id/maxresdefault.jpg', width: 1280, height: 720 },
];

test('old settings preserve MP4 with no optional asset requests', () => {
  const p = mediaPreferences();
  assert.equal(outputSpec(p).extension, 'mp4');
  assert.equal(p.allowDubbed, 'false');
  assert.equal(p.allowAutoDubbed, 'false');
  assert.equal(p.allowDescriptiveAudio, 'false');
  assert.equal(p.allowSecondaryAudio, 'false');
  assert.equal(wantsAssets(p), false);
  assert.equal(buildMediaFiles({ title: 'Example' }, { ...p, input: 'url' }).length, 1);
});

test('caption priorities prefer manual tracks, deduplicate and respect opt-in', () => {
  assert.deepEqual(selectCaptions(tracks, mediaPreferences({ subtitleMode: 'first', subtitleLanguages: 'zh,en' })), [
    tracks[2],
  ]);
  assert.deepEqual(
    selectCaptions(
      tracks,
      mediaPreferences({ subtitleMode: 'matching', subtitleLanguages: 'en,en,zh', autoSubtitles: true })
    ),
    [tracks[1], tracks[2]]
  );
  assert.equal(selectCaptions(tracks, mediaPreferences({ subtitleMode: 'all' })).length, 2);
  assert.equal(selectCaptions(tracks, mediaPreferences({ subtitleMode: 'all', autoSubtitles: true })).length, 3);
  assert.deepEqual(selectCaptions(tracks, mediaPreferences({ subtitleMode: 'first', subtitleLanguages: 'zh-Hans' })), [
    tracks[2],
  ]);
});

test('output formats and capabilities are selected without changing the default', () => {
  for (const [mode, extension, format] of [
    ['m4a', 'm4a', 'm4a'],
    ['mp3', 'mp3', 'mp3'],
    ['webm-audio', 'webm', 'webm'],
  ]) {
    const spec = outputSpec(mediaPreferences({ outputMode: mode }));
    assert.equal(spec.extension, extension);
    assert.equal(spec.format, format);
    assert.equal(spec.audioOnly, true);
    if (mode === 'm4a' || mode === 'webm-audio') assert.equal(spec.strictAudioContainer, true);
  }
  assert.equal(outputSpec(mediaPreferences({ outputMode: 'm4a' })).audioCodec, 'copy');
  assert.equal(outputSpec(mediaPreferences({ outputMode: 'mp3' })).audioCodec, 'mp3');
  assert.equal(outputSpec(mediaPreferences({ outputMode: 'webm-audio' })).audioCodec, 'copy');
  assert.equal(outputSpec(mediaPreferences({ videoFormat: 'force-mp4' })).forceMP4, true);
  assert.equal(outputSpec(mediaPreferences({ videoFormat: 'force-mp4' })).strictAudioContainer, true);
  assert.equal(outputSpec(mediaPreferences({ videoFormat: 'mkv' })).format, 'matroska');
  assert.equal(outputSpec(mediaPreferences({ videoFormat: 'webm' })).preferWebM, true);
  assert.equal(outputSpec(mediaPreferences({ videoFormat: 'mkv' })).extension, 'mkv');
});

test('asset resources share snapshotted preferences and do not embed on incompatible output', () => {
  const p = mediaPreferences({
    subtitleMode: 'matching',
    subtitleLanguages: 'en,zh',
    subtitleFormat: 'srt',
    embedSubtitles: true,
    saveThumbnail: true,
    saveMetadata: true,
    embedChapters: true,
    filenameTemplate: '{title}-{id}',
  });
  const v = {
    title: 'a/b',
    id: 'video',
    index: 2,
    captions: tracks,
    thumbnails,
    metadata: { chapters: [{ title: 'Intro', startMs: 0, endMs: 500 }] },
  };
  const files = buildMediaFiles(v, { ...p, input: 'url' }, true);
  assert.deepEqual(
    files.map((f) => f.name),
    [
      '2. a_b-video.mp4',
      '2. a_b-video.en.srt',
      '2. a_b-video.zh-Hans.srt',
      '2. a_b-video.cover.jpg',
      '2. a_b-video.info.json',
    ]
  );
  assert.equal(files[0].req.labels.captionId, '.en');
  assert.equal(files[0].req.labels.embedCaption, 'true');
  assert.deepEqual(JSON.parse(files[0].req.labels.chapters), [{ title: 'Intro', startMs: 0, endMs: 500 }]);
  assert.ok(files.every((f) => Object.values(f.req.labels).every((v) => typeof v === 'string')));
  assert.ok(files.every((f) => f.req.labels.subtitleFormat === 'srt' && f.req.labels.input === 'url'));
  for (const incompatible of [{ outputMode: 'mp3' }, { videoFormat: 'webm' }]) {
    assert.equal(buildMediaFiles(v, { ...p, ...incompatible, input: 'url' })[0].req.labels.embedCaption, undefined);
  }
  const mkv = buildMediaFiles(v, { ...p, videoFormat: 'mkv', input: 'url' });
  assert.equal(mkv[0].name.endsWith('.mkv'), true);
  assert.equal(mkv[0].req.labels.embedCaption, 'true');
  assert.ok(mkv[0].req.labels.chapters);
});

test('caption conversion validates timestamps, skips metadata and preserves basic styling', () => {
  const vtt =
    '\uFEFFWEBVTT\r\n\r\nNOTE ignored\r\n\r\n1\r\n00:01.500 --> 00:03.000 align:start\r\n<c><b>Hello</b></c>\r\n\r\n00:00:04.000 --> 00:00:05.000\r\nWorld\r\n';
  assert.equal(
    vttToSrt(vtt),
    '1\n00:00:01,500 --> 00:00:03,000\n<b>Hello</b>\n\n2\n00:00:04,000 --> 00:00:05,000\nWorld\n'
  );
  assert.throws(() => vttToSrt('<html>error</html>'), /Invalid/);
  const noCueVtt = new TextEncoder().encode('WEBVTT\n\nNOTE no cues');
  assert.equal(formatCaption(noCueVtt, 'vtt'), noCueVtt);
  assert.throws(() => formatCaption(new TextEncoder().encode('<html>error</html>'), 'vtt'), /Invalid WebVTT/);
  assert.throws(() => formatCaption(noCueVtt, 'srt'), /No timed/);
  assert.deepEqual(formatCaption(new TextEncoder().encode(vtt), 'srt'), new TextEncoder().encode(vttToSrt(vtt)));
  assert.throws(() => vttToSrt('WEBVTT\n\nNOTE no cues'), /No timed/);
});

test('only intended HTTPS asset URLs are eligible; thumbnail quality is deterministic', () => {
  assert.equal(new URL(captionURL(tracks[0])).searchParams.get('fmt'), 'vtt');
  for (const base_url of [
    'http://www.youtube.com/api/timedtext',
    'https://www.youtube.com.evil.invalid/api/timedtext',
    'https://www.youtube.com/other',
    'https://user@www.youtube.com/api/timedtext',
    'https://www.youtube.com:8443/api/timedtext',
  ]) {
    assert.throws(() => captionURL({ base_url }), /Invalid/);
  }
  assert.equal(
    thumbnailSpec([...thumbnails, { url: 'https://example.com/fake.jpg', width: 9999, height: 9999 }]).url,
    thumbnails[1].url
  );
});

test('filename templates remain portable and metadata contains only explicit public fields', () => {
  assert.equal(safeFilename('CON'), '_CON');
  assert.equal(safeFilename('../bad:Name'), '.._bad_Name');
  assert.ok(new TextEncoder().encode(safeFilename('😀'.repeat(100))).byteLength <= 180);
  const info = publicMetadata(
    { basic_info: { title: 'a', author: 'b', short_description: 'c', privateToken: 'not-public' } },
    'video'
  );
  assert.equal(info.title, 'a');
  assert.equal(info.url, 'https://www.youtube.com/watch?v=video');
  assert.equal('privateToken' in info, false);
  const chapterSource = {
    basic_info: { duration: 12 },
    player_overlays: {
      decorated_player_bar: {
        player_bar: {
          markers_map: [
            {
              value: {
                chapters: [
                  { title: 'Intro', time_range_start_millis: 0 },
                  { title: 'Main', time_range_start_millis: 5000 },
                ],
              },
            },
          ],
        },
      },
    },
  };
  const chapterInfo = publicMetadata(chapterSource, 'video');
  assert.deepEqual(chapterInfo.chapters, [
    { title: 'Intro', startMs: 0, endMs: 5000 },
    { title: 'Main', startMs: 5000, endMs: 12000 },
  ]);
});

test('dub policy excludes automatically dubbed audio when alternate dubs are disabled', () => {
  const original = { mimeType: 'audio/mp4', isOriginal: true, xtags: xtags('original'), language: 'en', bitrate: 10 };
  const dubbed = {
    mimeType: 'audio/mp4',
    isAutoDubbed: true,
    xtags: xtags('dubbed-auto'),
    language: 'zh',
    bitrate: 20,
  };
  assert.equal(selectAudioFormat([dubbed, original], 'zh,original', { allowDubbed: false }), original);
  assert.equal(selectAudioFormat([dubbed, original], 'zh,original', { allowAutoDubbed: false }), original);
});

test('chapter labels are bounded, ordered, UTF-8 safe and compatible with host limits', () => {
  const huge = normalizeChapters([
    { startMs: 0, endMs: 100, title: '😀'.repeat(5000) },
    { startMs: 90, endMs: 200, title: 'overlap' },
    { startMs: 200, endMs: 300, title: 'next' },
  ]);
  assert.equal(huge.length, 2);
  assert.ok(new TextEncoder().encode(huge[0].title).byteLength <= 4096);
  assert.deepEqual(huge[1], { startMs: 200, endMs: 300, title: 'next' });
  assert.equal(normalizeChapters([{ startMs: 0, endMs: 100, title: 'x' }])[0].title, 'x');
  assert.equal(normalizeChapters([{ startMs: 0, endMs: 100, title: 'x'.repeat(4096) }]).length, 1);
  assert.equal(normalizeChapters([{ startMs: 0, endMs: 100, title: 'x'.repeat(4097) }])[0].title.length, 4096);
});

test('playlist filename prefix is included in the final byte budget', () => {
  const stem = mediaStem({ title: 'x'.repeat(300), index: 123456 }, mediaPreferences(), true);
  assert.ok(new TextEncoder().encode(stem).byteLength <= 180);
  assert.ok(stem.startsWith('123456. '));
});
