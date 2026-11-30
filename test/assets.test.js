import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { thumbnailSpec } from '../src/lib/media.js';
import { captionURL, formatCaption } from '../src/lib/asset-format.js';

const source = readFileSync(new URL('../src/lib/assets.js', import.meta.url), 'utf8')
  .replace(/^import .*;\n/gm, '')
  .replace(/^export /gm, '');
const caption = {
  vss_id: '.en',
  language_code: 'en',
  base_url: 'https://www.youtube.com/api/timedtext?v=fixture',
};
const thumbnail = { url: 'https://i.ytimg.com/vi/fixture/maxresdefault.jpg', width: 1280, height: 720 };
const labels = { input: 'https://youtu.be/fixture', captionId: '.en', captionLanguage: 'en', captionKind: '' };
const vtt = 'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHello\n';

function setup(response, video = { captions: [caption], thumbnails: [thumbnail], metadata: { title: 'Fixture' } }) {
  const requests = [];
  const scope = {
    AbortController,
    ReadableStream,
    Uint8Array,
    TextEncoder,
    TextDecoder,
    MessageError: Error,
    thumbnailSpec,
    captionURL,
    formatCaption,
    resolveVideo: async () => video,
    getBrowserUserAgent: async () => 'fixture-agent',
    getCookieHeader: () => 'fixture-cookie=value',
    browserFetch: () => async (url, options) => {
      requests.push({ url, options });
      return response;
    },
  };
  vm.runInNewContext(source + '\nglobalThis.testApi = {assetBytes, assetStream};', scope);
  return { ...scope.testApi, requests };
}

test('caption sidecar uses the exact selected track, safe endpoint and requested format', async () => {
  const env = setup(new Response(vtt));
  const bytes = await env.assetBytes(
    { ...labels, type: 'caption', subtitleFormat: 'srt' },
    new AbortController().signal
  );
  assert.equal(new TextDecoder().decode(bytes), '1\n00:00:01,000 --> 00:00:02,000\nHello\n');
  assert.equal(new URL(env.requests[0].url).searchParams.get('fmt'), 'vtt');
  assert.equal(env.requests[0].options.redirect, 'error');
  assert.equal(env.requests[0].options.headers.Cookie, 'fixture-cookie=value');
});

test('thumbnail requests never receive configured YouTube cookies', async () => {
  const env = setup(new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'image/jpeg' } }));
  const bytes = await env.assetBytes(
    { ...labels, type: 'thumbnail', thumbnailExtension: 'jpg' },
    new AbortController().signal
  );
  assert.deepEqual(Array.from(bytes), [1, 2, 3]);
  assert.equal(env.requests[0].url, thumbnail.url);
  assert.equal(env.requests[0].options.redirect, 'error');
  assert.equal(env.requests[0].options.headers, undefined);
});

test('missing selected captions and HTTP errors fail rather than emit placeholder data', async () => {
  const missing = setup(new Response(vtt), { captions: [], thumbnails: [] });
  await assert.rejects(
    missing.assetBytes({ ...labels, type: 'caption', subtitleFormat: 'vtt' }, new AbortController().signal),
    /no longer available/
  );
  assert.equal(missing.requests.length, 0);
  const failed = setup(new Response('error', { status: 403 }));
  await assert.rejects(
    failed.assetBytes({ ...labels, type: 'caption', subtitleFormat: 'vtt' }, new AbortController().signal),
    /403/
  );
});

test('asset streams start lazily and reject oversized responses', async () => {
  const env = setup(new Response(vtt));
  const stream = env.assetStream({ ...labels, type: 'caption', subtitleFormat: 'vtt' });
  assert.equal(env.requests.length, 0);
  assert.equal(await new Response(stream).text(), vtt);
  assert.equal(env.requests.length, 1);
  const oversized = setup(new Response(new Uint8Array(16 * 1024 * 1024 + 1)));
  await assert.rejects(
    oversized.assetBytes({ ...labels, type: 'caption', subtitleFormat: 'vtt' }, new AbortController().signal),
    /size limit/
  );
});

test('metadata sidecars enforce the same bounded asset size as captions and thumbnails', async () => {
  const oversized = setup(new Response(vtt), {
    captions: [],
    thumbnails: [],
    metadata: { description: 'x'.repeat(16 * 1024 * 1024) },
  });
  await assert.rejects(
    oversized.assetBytes({ ...labels, type: 'metadata' }, new AbortController().signal),
    /Metadata exceeds size limit/
  );
  assert.equal(oversized.requests.length, 0);
});
