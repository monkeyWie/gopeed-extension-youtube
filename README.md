# Gopeed YouTube Extension

Download YouTube videos and playlists with [Gopeed](https://gopeed.com).

> Requires Gopeed version >= 2.0.0.

## Features

- **Videos and Shorts** — Download regular YouTube videos and Shorts.
- **Playlists** — Load a playlist and select the videos you want to download.
- **Up to 8K** — Download in up to 8K resolution when available in the source video.
- **Automatic audio/video merging** — FFmpeg combines separate video and audio tracks into a single MP4, with no manual steps.
- **Quality selection** — Choose your preferred resolution or select **Best** for the highest available quality.

## Install

Open the `Gopeed` extension page, enter `https://github.com/monkeyWie/gopeed-extension-youtube`, and click install.

![](image/install.gif)

## Usage

Open Gopeed's **Create Task** panel, paste a YouTube URL, and click **Download**. The following three URL formats are supported (replace the placeholder IDs with those from your actual link):

| Type     | Example URL                                         |
| -------- | --------------------------------------------------- |
| Video    | `https://www.youtube.com/watch?v=VIDEO_ID`          |
| Playlist | `https://www.youtube.com/playlist?list=PLAYLIST_ID` |
| Shorts   | `https://www.youtube.com/shorts/VIDEO_ID`           |

For a playlist, select the videos you want to download in the panel.

> After you start a download, the speed may stay at zero for a while before data begins downloading. This is normal: the extension needs to complete YouTube’s PO Token verification first. Please wait; the download will begin automatically once verification is complete.

![](image/create.gif)

### Playlists

Paste a playlist URL into Gopeed to load its available videos, then select the entries you want to download. Video links download only the current video, even when opened from a playlist.

### Video Quality

Choose your preferred resolution in the extension settings. Enable **Fallback to Best Quality** to use the highest available quality when your preferred resolution is unavailable.

### Audio Track Preference

Configure a comma-separated priority list once in the extension settings.
The default `original,auto` prefers original audio only when YouTube explicitly marks the `acont=original` XTag; it does not trust the upstream parser’s inferred `isOriginal` flag when that metadata is absent. Dubbed and auto-dubbed tracks are excluded by default, so the automatic fallback only considers tracks not marked as dubs. Enable the corresponding settings if you want those tracks. Use e.g. `en,original,auto` to prefer English or `zh-Hans,en,original` to try Simplified Chinese, English, then original audio.
Omit `auto` to report an error when no compatible track matches. Preferences are stored at task resolution and reused on start/retry, including playlist entries. Existing tasks without the new setting retain automatic selection. The default MP4 compatibility policy is unchanged.

### Media download preferences

All settings are global, snapshotted when a task is resolved, and reused for retries, playlist entries and automated downloads. No per-download prompt is required.

| Setting                                   | Behavior                                                                      |
| ----------------------------------------- | ----------------------------------------------------------------------------- |
| Media Output                              | Video + audio, M4A (AAC stream copy), MP3, or WebM audio.                     |
| Video Format                              | Prefer MP4, require MP4 source streams, or choose MKV/WebM.                   |
| Prefer High Frame Rate                    | Prefer higher FPS among otherwise comparable formats.                         |
| Allow Dubbed / Automatically Dubbed Audio | Filter eligible audio tracks before applying language priority.               |
| Download Subtitles                        | Off, first preferred language, all matching languages, or all tracks.         |
| Subtitle Language Priorities              | Ordered comma-separated language tags; human captions preferred.              |
| Include Automatic Captions                | Include ASR tracks when requested.                                            |
| Subtitle File Format                      | WebVTT or SRT (converted from WebVTT cues).                                   |
| Embed First Selected Subtitle             | Embed the first selected track in MP4/MKV, while retaining sidecars.          |
| Embed Chapters                            | Embed available chapter markers in MP4/MKV.                                   |
| Save Thumbnail / Metadata                 | Optional image and public JSON metadata (including available chapters).       |
| Filename Template                         | Use {title}, {id}, {channel}, {index}; playlist numbering remains by default. |

Audio-only tasks now use the maintainer-requested generic `ffmpeg.convert({ input, output, signal? })` API: MP3 selects `{ format: 'mp3', audio: { codec: 'mp3' } }`; M4A uses `{ format: 'm4a', audio: { codec: 'copy' } }`; WebM audio uses `{ format: 'webm', audio: { codec: 'copy' } }`. The input callback receives the host AbortSignal and returns the SABR audio stream. Video+audio muxing, subtitle embedding and chapter metadata continue to use the backward-compatible `ffmpeg.merge()` API. The extension detects audio conversion with `typeof ffmpeg.convert === 'function'`; it no longer depends on `convertAudio()`.

Audio-only conversion, embedded subtitles and chapter metadata need the extended host FFmpeg runtime (see [Gopeed PR #1720](https://github.com/GopeedLab/gopeed/pull/1720)). Older hosts retain the default download path, and unsupported operations report an explicit upgrade error. Standalone subtitles, metadata and thumbnails remain separate resources. Media assets are resolved again on retry and restricted to HTTPS YouTube/YouTube image endpoints. No account credentials are saved in task metadata.

Container selection is stream-copy except for explicit MP3 conversion and MP4 subtitle encoding and chapter metadata; device playback compatibility depends on the source codecs. Availability of captions, audio tracks, thumbnail sizes and chapters depends on YouTube and the video.

### Agent / MCP automation

When an AI agent receives a YouTube URL, it must call Gopeed MCP `resolve_task` first. The extension's `onResolve` returns independent media resources in `res.files` (video/audio and optional subtitle/metadata assets); it may not return a resource `id`.

- If the resolve result contains an `id`, create the task with `create_task({ rid: result.id, opts: ... })`. For a multi-file BitTorrent resource, `opts.selectFiles` contains the selected original file indexes.
- If the result contains `res.files` without an `id`, let the user select the desired resources, then call `create_task` once per selected file with the complete `file.req` and `opts: { name: file.name }`.
- **Pass `file.req` through unchanged.** Do not rebuild it from `file.req.url` or copy only the URL. The video and subtitle requests can use the same URL; their `labels` tell the extension which media operation to run. Dropping labels can turn a subtitle task into the wrong operation or make it fail.

Example MCP flow:

```js
const result = await resolve_task({ req: { url: youtubeUrl } });

if (result.id) {
  await create_task({ rid: result.id, opts: taskOptions });
} else {
  const selectedFiles = result.res.files.filter((file) => userSelected(file));
  for (const file of selectedFiles) {
    await create_task({ req: file.req, opts: { name: file.name } });
  }
}
```

For REST clients, send the selected independent files in one `POST /api/v1/tasks/batch` request. Preserve each complete request object:

```js
const reqs = selectedFiles.map((file) => ({
  req: file.req, // preserve labels and all other fields
  opts: { name: file.name },
}));
await fetch(`${baseUrl}/api/v1/tasks/batch`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ reqs }),
});
```

For a resource-ID result, use `{ "rid": result.id, "opts": { "selectFiles": [/* original indexes */] } }` as a batch member. The same `rid`/`req` distinction applies to other Gopeed extensions. Calling `create_task` with a newly constructed raw URL before resolving it bypasses the extension's URL-matching `onResolve` flow.

## Useful Links

- [YouTube.js](https://github.com/LuanRT/YouTube.js)
- [How to develop a gopeed extension](https://docs.gopeed.com/dev-extension.html)
