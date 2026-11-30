import { browserFetch, getBrowserUserAgent } from './browser.js';
import { thumbnailSpec } from './media.js';
import { resolveVideo } from './video.js';
import { getCookieHeader } from './cookies.js';
import { captionURL, formatCaption } from './asset-format.js';

const MAX_ASSET_BYTES = 16 * 1024 * 1024;

// Read only a small bounded asset, not the media streams themselves.
async function readAsset(response) {
  if (!response.ok || !response.body)
    throw new MessageError('Unable to download media asset (' + response.status + ').');
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  let done = false;
  try {
    while (!done) {
      const result = await reader.read();
      done = result.done;
      if (done) break;
      const value = result.value;
      size += value.byteLength;
      if (size > MAX_ASSET_BYTES) throw new MessageError('Media asset exceeds size limit.');
      chunks.push(value);
    }
  } finally {
    try {
      await reader.cancel();
    } catch (_) {
      /* already closed */
    }
    try {
      reader.releaseLock();
    } catch (_) {
      /* minimal stream runtime */
    }
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

export async function assetBytes(labels, signal) {
  const video = await resolveVideo(labels.input, labels.type === 'metadata');
  if (signal.aborted) throw new Error('Cancelled');
  if (labels.type === 'metadata') {
    const bytes = new TextEncoder().encode(JSON.stringify(video.metadata, null, 2) + '\n');
    if (bytes.byteLength > MAX_ASSET_BYTES) throw new MessageError('Metadata exceeds size limit.');
    return bytes;
  }
  const request = browserFetch(await getBrowserUserAgent());
  if (labels.type === 'thumbnail') {
    const thumbnail = thumbnailSpec(
      video.thumbnails.filter((item) => thumbnailSpec([item])?.extension === labels.thumbnailExtension)
    );
    if (!thumbnail) throw new MessageError('Thumbnail is no longer available.');
    const response = await request(thumbnail.url, { signal, redirect: 'error' });
    const mime = response.headers.get('content-type')?.split(';')[0].trim();
    const expected = labels.thumbnailExtension === 'jpg' ? 'image/jpeg' : 'image/' + labels.thumbnailExtension;
    if (mime !== expected) throw new MessageError('Unexpected thumbnail format.');
    return await readAsset(response);
  }
  const track = video.captions.find(
    (t) =>
      t.vss_id === labels.captionId &&
      t.language_code === labels.captionLanguage &&
      (t.kind || '') === labels.captionKind
  );
  if (!track) throw new MessageError('Requested subtitle track is no longer available.');
  // Send configured authentication only to the explicitly allowlisted YouTube endpoint.
  const cookie = getCookieHeader();
  const response = await request(captionURL(track), {
    signal,
    redirect: 'error',
    ...(cookie ? { headers: { Cookie: cookie } } : {}),
  });
  const bytes = await readAsset(response);
  return formatCaption(bytes, labels.subtitleFormat);
}

export function lazyStream(open) {
  const lifetime = new AbortController();
  let reader, opening;
  return new ReadableStream(
    {
      async pull(controller) {
        try {
          if (!opening) opening = Promise.resolve(open(lifetime.signal));
          if (!reader) {
            const source = await opening;
            if (lifetime.signal.aborted) {
              await source.cancel();
              return;
            }
            reader = source.getReader();
          }
          const { done, value } = await reader.read();
          if (lifetime.signal.aborted) return;
          if (done) {
            controller.close();
            lifetime.abort();
          } else controller.enqueue(value);
        } catch (error) {
          if (!lifetime.signal.aborted) {
            lifetime.abort();
            controller.error(error);
          }
        }
      },
      async cancel(reason) {
        lifetime.abort();
        if (reader) await reader.cancel(reason).catch(() => {});
      },
    },
    { highWaterMark: 0 }
  );
}

export function assetStream(labels) {
  return lazyStream(async (signal) => {
    const bytes = await assetBytes(labels, signal);
    return new ReadableStream({
      start(c) {
        c.enqueue(bytes);
        c.close();
      },
    });
  });
}
