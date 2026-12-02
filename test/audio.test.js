import test from 'node:test';
import assert from 'node:assert/strict';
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

const original = {
  itag: 140,
  audioTrackId: 'en.0',
  language: 'en',
  mimeType: 'audio/mp4',
  isOriginal: true,
  xtags: xtags('original'),
  bitrate: 128000,
};
const dub = {
  ...original,
  audioTrackId: 'pl.1',
  language: 'pl',
  isOriginal: false,
  isDubbed: true,
  xtags: xtags('dubbed'),
  bitrate: 256000,
};
const autoDub = {
  ...dub,
  audioTrackId: 'zh-Hans.2',
  language: 'zh-Hans',
  isAutoDubbed: true,
  xtags: xtags('dubbed-auto'),
  bitrate: 192000,
};
const formats = [dub, autoDub, original];

test('original beats higher-bitrate dubs sharing an itag', () => {
  assert.equal(selectAudioFormat(formats), original);
  assert.equal(selectAudioFormat(formats, 'auto'), dub);
  assert.equal(selectAudioFormat(formats, 'pl,original'), dub);
});

test('honors ordered languages, normalization and explicit fallback', () => {
  assert.equal(selectAudioFormat(formats, 'fr, ZH_hans ,en'), autoDub);
  assert.equal(selectAudioFormat(formats, 'zh'), autoDub);
  assert.equal(selectAudioFormat(formats, 'zh-Hant'), undefined);
  assert.equal(selectAudioFormat(formats, 'fr,original'), original);
});

test('unknown metadata is not treated as original', () => {
  const unknown = { ...dub, isOriginal: true, isDubbed: undefined, xtags: undefined };
  assert.equal(selectAudioFormat([unknown], 'original'), undefined);
  assert.equal(selectAudioFormat([unknown], 'original,auto'), unknown);
  assert.equal(selectAudioFormat([{ ...unknown, xtags: 'not-valid-base64' }], 'original'), undefined);
});

test('default original-first policy refuses tracks explicitly marked as dubs', () => {
  assert.equal(
    selectAudioFormat([dub, autoDub], 'original,auto', { allowDubbed: false, allowAutoDubbed: false }),
    undefined
  );
  assert.equal(selectAudioFormat([dub, autoDub], 'pl,auto', { allowDubbed: true, allowAutoDubbed: false }), dub);
});

test('real YouTube multi-audio XTags select original over same-itag auto-dubs', () => {
  const original = {
    itag: 140,
    audioTrackId: 'en-US.4',
    language: 'en-US',
    mimeType: 'audio/mp4; codecs="mp4a.40.2"',
    xtags: 'ChEKBWFjb250EghvcmlnaW5hbAoNCgRsYW5nEgVlbi1VUw',
    isOriginal: true,
    bitrate: 128000,
  };
  const autoDub = {
    itag: 140,
    audioTrackId: 'de-DE.10',
    language: 'de-DE',
    mimeType: 'audio/mp4; codecs="mp4a.40.2"',
    xtags: 'ChQKBWFjb250EgtkdWJiZWQtYXV0bwoNCgRsYW5nEgVkZS1ERQ',
    isOriginal: false,
    isAutoDubbed: true,
    bitrate: 256000,
  };
  const selected = selectAudioFormat([autoDub, original], 'original,auto', {
    allowDubbed: false,
    allowAutoDubbed: false,
  });
  assert.equal(selected.audioTrackId, 'en-US.4');
  assert.equal(selected.itag, 140);
  assert.equal(selected.language, 'en-US');
});

test('preferred MP4 audio falls back only for non-strict video outputs', () => {
  const opus = {
    itag: 249,
    audioTrackId: 'en.0',
    language: 'en',
    mimeType: 'audio/webm; codecs=opus',
    bitrate: 160000,
  };
  assert.equal(selectAudioFormat([opus], 'original,auto', { preferMP4: true }), opus);
  assert.equal(selectAudioFormat([opus], 'original,auto', { preferMP4: true, strictContainer: true }), undefined);
  assert.equal(selectAudioFormat([opus], 'original,auto', { preferWebM: true, strictContainer: true }), opus);
});

test('audio language priority precedes a non-strict container preference', () => {
  const webmOriginal = { ...original, mimeType: 'audio/webm; codecs="opus"' };
  assert.equal(selectAudioFormat([dub, webmOriginal], 'original,auto'), webmOriginal);
  assert.equal(selectAudioFormat([dub, webmOriginal], 'original,auto', { strictContainer: true }), dub);
  const unknown = { ...original, xtags: undefined, language: 'fr-FR' };
  assert.equal(selectAudioFormat([unknown, webmOriginal], 'original,auto'), webmOriginal);
});

test('unknown length-delimited XTag fields are skipped without losing synchronization', () => {
  const unknownField = field(7, Buffer.from('ignored'));
  const tagged = {
    ...original,
    xtags: Buffer.concat([unknownField, Buffer.from(original.xtags, 'base64url')]).toString('base64url'),
  };
  assert.equal(selectAudioFormat([tagged], 'original'), tagged);
});

test('BCP 47 language priorities match more specific subtags', () => {
  const simplified = { ...original, language: 'zh-Hans-CN', audioTrackId: 'zh-Hans-CN.0', xtags: xtags('original') };
  assert.equal(selectAudioFormat([simplified], 'zh-Hans'), simplified);
  assert.equal(selectAudioFormat([simplified], 'zh-Hant'), undefined);
});

test('descriptive and secondary tracks are opt-in and independent of dubbed tracks', () => {
  const descriptive = {
    ...original,
    isOriginal: false,
    isDescriptive: true,
    language: 'en',
    xtags: xtags('descriptive'),
  };
  const secondary = { ...original, isOriginal: false, isSecondary: true, language: 'en', xtags: xtags('secondary') };
  assert.equal(
    selectAudioFormat([descriptive, secondary], 'auto', { allowDescriptiveAudio: false, allowSecondaryAudio: false }),
    undefined
  );
  assert.equal(
    selectAudioFormat([descriptive, secondary], 'auto', { allowDescriptiveAudio: true, allowSecondaryAudio: false }),
    descriptive
  );
  assert.equal(
    selectAudioFormat([descriptive, secondary], 'auto', { allowDescriptiveAudio: false, allowSecondaryAudio: true }),
    secondary
  );
});
