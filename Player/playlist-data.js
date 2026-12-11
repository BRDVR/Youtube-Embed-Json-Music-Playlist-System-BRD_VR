import { isYouTubeVideoId } from "./project-links.js";

export function expandPlaylist(playlist) {
  const ids = [], titles = {}, authors = {};
  for (const row of playlist.videos || []) {
    const title = row[0] || "", id = row[1] || "", author = row[2] || "";
    if (!isYouTubeVideoId(id)) continue;
    ids.push(id);
    titles[id] = title;
    authors[id] = author;
  }
  return {
    name: playlist.name,
    author: typeof playlist.author === "string" ? playlist.author : "",
    url: playlist.custom === true ? "" : playlist.url || "",
    custom: playlist.custom === true,
    ids,
    titles,
    authors,
    unavailable: {},
    queue: [],
    queue_pos: 0
  };
}

export function normalizeVideos(data) {
  const list = Array.isArray(data) ? data : (data.videos || data.items || []);
  return list.map(item => ({
    video_id: item.video_id || item.id || item.videoId || item.snippet?.resourceId?.videoId || "",
    title: "",
    author: "",
    url: item.url || item.link || item.webpage_url || ""
  })).filter(video => isYouTubeVideoId(video.video_id));
}
