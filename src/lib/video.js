import { createLocalApiInnertube, extractVideoId, getAvailableResolutions } from './sabr/common.js';

export async function resolveVideo(input) {
  const id = extractVideoId(input);
  const yt = await createLocalApiInnertube({ withPlayer: false });
  const info = await yt.getBasicInfo(id);
  const title = info.basic_info?.title;
  if (!title) throw new MessageError(info.playability_status?.reason || 'Unable to read YouTube video information.');
  const formats = info.streaming_data?.adaptive_formats?.filter((format) => format.has_video && format.width && format.height);
  return { id, title, resolutions: formats?.length ? getAvailableResolutions(formats) : [] };
}
