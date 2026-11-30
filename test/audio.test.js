import test from 'node:test';
import assert from 'node:assert/strict';
import { selectAudioFormat } from '../src/lib/sabr/audio.js';

const original = { itag: 140, audioTrackId: 'en.0', language: 'en', mimeType: 'audio/mp4', isOriginal: true, bitrate: 128000 };
const dub = { ...original, audioTrackId: 'pl.1', language: 'pl', isOriginal: false, isDubbed: true, bitrate: 256000 };
const autoDub = { ...dub, audioTrackId: 'zh-Hans.2', language: 'zh-Hans', isAutoDubbed: true, bitrate: 192000 };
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
  const unknown = { ...dub, isOriginal: undefined, isDubbed: undefined };
  assert.equal(selectAudioFormat([unknown], 'original'), undefined);
  assert.equal(selectAudioFormat([unknown], 'original,auto'), unknown);
});
