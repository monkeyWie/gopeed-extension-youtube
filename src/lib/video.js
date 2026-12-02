import { createLocalApiInnertube, extractVideoId } from './sabr/common.js';
import { publicMetadata } from './media.js';

export async function resolveVideo(input, detailed = false) {
  const id = extractVideoId(input);
  const yt = await createLocalApiInnertube({ withPlayer: false });
  let info;
  if (detailed) {
    try {
      info = await yt.getInfo(id);
    } catch (_) {
      /* basic metadata remains available */
    }
  }
  if (!info) info = await yt.getBasicInfo(id);
  const title = info.basic_info?.title;
  if (!title) throw new MessageError(info.playability_status?.reason || 'Unable to read YouTube video information.');
  return {
    id,
    title,
    channel: info.basic_info.author,
    captions: info.captions?.caption_tracks || [],
    thumbnails: info.basic_info.thumbnail || [],
    metadata: publicMetadata(info, id),
  };
}
