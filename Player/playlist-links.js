function playlistIdFromText(input) {
  const raw = String(input || "");
  const match = raw.match(/[?&]list=([A-Za-z0-9_-]+)/);
  if (match) return match[1];
  const id = raw.match(/\b((?:PL|OL|LL|UU|FL)[A-Za-z0-9_-]{10,})\b/);
  return id ? id[1] : "";
}

function playlistUrlFromId(listId, videoId) {
  if (!listId) return "";
  if (videoId) return "https://www.youtube.com/watch?v=" + videoId + "&list=" + listId;
  return "https://www.youtube.com/playlist?list=" + listId;
}

function normalizePlaylistUrl(input) {
  const raw = String(input || "").trim();
  if (!raw) return "";
  const cleaned = raw.replace("https://music.youtube.com", "https://www.youtube.com")
    .replace("http://music.youtube.com", "https://www.youtube.com")
    .replace("https://youtu.be/", "https://www.youtube.com/watch?v=");
  const listId = playlistIdFromText(cleaned);
  if (listId) {
    const videoMatch = cleaned.match(/[?&]v=([A-Za-z0-9_-]{11})/);
    return playlistUrlFromId(listId, videoMatch?.[1]);
  }
  return cleaned.startsWith("http") ? cleaned : "";
}

function findPlaylistId(value, depth = 0) {
  if (value == null || depth > 6) return "";
  if (typeof value === "string" || typeof value === "number") return playlistIdFromText(value);
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findPlaylistId(item, depth + 1);
      if (found) return found;
    }
    return "";
  }
  if (typeof value === "object") {
    for (const key of ["url", "playlistUrl", "playlist_url", "playlist", "playlistId", "playlist_id", "list", "id"]) {
      if (value[key] != null) {
        const found = findPlaylistId(value[key], depth + 1);
        if (found) return found;
      }
    }
    for (const item of Object.values(value)) {
      const found = findPlaylistId(item, depth + 1);
      if (found) return found;
    }
  }
  return "";
}

export function playlistUrlFromData(data, name) {
  const listId = findPlaylistId(data) || playlistIdFromText(name);
  const firstVideo = Array.isArray(data) ? data[0] : (data?.videos || data?.items || [])[0];
  const videoId = firstVideo?.video_id || firstVideo?.id || firstVideo?.videoId || "";
  return playlistUrlFromId(listId, videoId) || normalizePlaylistUrl(name);
}

export function currentPlaylistUrl(state) {
  if (state.customPlaylist) return "";
  const playlistUrl = normalizePlaylistUrl(state.playlistUrl);
  if (playlistUrl) return playlistUrl;
  const playlistName = normalizePlaylistUrl(state.playlistName);
  if (playlistName) return playlistName;
  for (const video of state.videos) {
    const url = normalizePlaylistUrl(video?.url || video?.playlistUrl || video?.playlist_id || "");
    if (url) return url;
  }
  const listId = findPlaylistId(state.videos);
  return listId ? playlistUrlFromId(listId, state.videos[0]?.video_id) : "";
}

export function youtubeUrl(videoId) {
  return "https://www.youtube.com/watch?v=" + videoId;
}
