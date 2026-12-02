import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('../src/lib/sabr/common.js', import.meta.url), 'utf8')
  .replace(/^import .*;\n/gm, '')
  .replace(/^export /gm, '');
const scope = { MessageError: Error, Platform: { shim: {} }, sha1Hash: () => {} };
vm.runInNewContext(source, scope);
const { selectVideoFormat } = scope;

const mp4 = { itag: 137, mimeType: 'video/mp4; codecs="avc1"', width: 1920, height: 1080, fps: 30, bitrate: 1000 };
const webm = { itag: 248, mimeType: 'video/webm; codecs="vp9"', width: 1920, height: 1080, fps: 60, bitrate: 2000 };
const lower = { ...mp4, itag: 136, width: 1280, height: 720 };

test('preferred MP4 does not sacrifice requested resolution', () => {
  assert.equal(selectVideoFormat([mp4, webm], '1080p', { preferMP4: true }), mp4);
  assert.equal(selectVideoFormat([lower, webm], '1080p', { preferMP4: true }), webm);
});

test('strict container preference follows the configured resolution fallback', () => {
  const formats = [lower, webm];
  assert.throws(() => selectVideoFormat(formats, '1080p', {}, { requiredContainer: 'mp4' }), /1080p/);
  assert.equal(selectVideoFormat(formats, '1080p', {}, { requiredContainer: 'mp4', fallbackToBest: true }), lower);
  assert.equal(selectVideoFormat(formats, 'best', {}, { requiredContainer: 'webm' }), webm);
});

test('high frame rate is preferred among comparable container and codec formats', () => {
  const highFPS = { ...mp4, itag: 299, fps: 60, bitrate: 900 };
  assert.equal(selectVideoFormat([mp4, highFPS], '1080p', { preferMP4: true, highFrameRate: true }), highFPS);
  assert.equal(selectVideoFormat([mp4, highFPS], '1080p', { preferMP4: true }), mp4);
});
