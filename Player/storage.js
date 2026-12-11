import { isYouTubeVideoId } from "./project-links.js";

const STORAGE_KEYS = Object.freeze({
  player: "brdvr.playlist.player",
  titleCache: "brdvr.playlist.titleCache"
});

export function createPlayerStorage(state) {
  function loadStore() {
    try {
      const raw = localStorage.getItem(STORAGE_KEYS.player);
      if (!raw) return;
      const saved = JSON.parse(raw);
      if (!saved || typeof saved !== "object" || Array.isArray(saved)) {
        throw new Error("Saved player state must be an object.");
      }
      if (typeof saved.volume === "number") state.volume = saved.volume;
      if (typeof saved.lastVolume === "number") state.lastVolume = saved.lastVolume;
      if (typeof saved.muted === "boolean") state.muted = saved.muted;
      if (typeof saved.playbackRate === "number") state.playbackRate = saved.playbackRate;
      if (typeof saved.shuffle === "boolean") state.shuffle = saved.shuffle;
      if (typeof saved.loopCurrent === "boolean") state.loopCurrent = saved.loopCurrent;
      if (typeof saved.duration === "number") state.duration = saved.duration;
      if (saved.theme === "classic" || saved.theme === "modern") state.theme = saved.theme;
      if (saved.playlistName) state.playlistName = saved.playlistName;
      if (Array.isArray(saved.queueIds)) state._savedQueueIds = saved.queueIds;
      if (Number.isInteger(saved.queuePos) && saved.queuePos >= 0) state._savedQueuePos = saved.queuePos;
      if (typeof saved.currentVideoId === "string") state._savedCurrentVideoId = saved.currentVideoId;
      if (Number.isInteger(saved.currentVideoOccurrence) && saved.currentVideoOccurrence >= 0) {
        state._savedCurrentVideoOccurrence = saved.currentVideoOccurrence;
      }
      if (typeof saved.currentTime === "number") state._savedTime = saved.currentTime;
      if (Array.isArray(saved.unavailable)) state._savedUnavailable = saved.unavailable;
      if (saved.customQueue && typeof saved.customQueue === "object" && !Array.isArray(saved.customQueue)) {
        state._savedCustomQueue = saved.customQueue;
      }
    } catch (error) {
      console.warn("Could not restore settings", error);
    }
  }

  function persist() {
    try {
      const queueIds = state.queue.map(index => state.videos[index] && state.videos[index].video_id).filter(Boolean);
      const currentVideoId = queueIds[state.queuePos] || "";
      const savedState = {
        volume: state.volume,
        lastVolume: state.lastVolume,
        muted: state.muted,
        playbackRate: state.playbackRate,
        shuffle: state.shuffle,
        loopCurrent: state.loopCurrent,
        theme: state.theme,
        playlistName: state.playlistName,
        playlistAuthor: state.playlistAuthor,
        queueIds,
        queuePos: state.queuePos,
        currentVideoId,
        currentVideoOccurrence: currentVideoId
          ? queueIds.slice(0, state.queuePos).filter(id => id === currentVideoId).length
          : 0,
        currentTime: state.currentTime,
        unavailable: Object.keys(state.unavailable),
        ...(state.customPlaylist ? {
          customQueue: {
            name: state.playlistName,
            author: state.playlistAuthor,
            ids: state.videos.map(video => video.video_id)
          }
        } : {})
      };
      localStorage.setItem(STORAGE_KEYS.player, JSON.stringify(savedState));
    } catch (error) {
      console.warn("Could not save player settings", error);
    }
  }

  function loadTitleCache() {
    let raw;
    try {
      raw = localStorage.getItem(STORAGE_KEYS.titleCache);
    } catch (error) {
      console.warn("Could not read cached titles", error);
      return;
    }
    if (!raw) return;
    try {
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error("Cached titles must be an object.");
      }
      state.titleCache = Object.fromEntries(Object.entries(parsed)
        .filter(([id, entry]) => isYouTubeVideoId(id) && entry && typeof entry === "object" && !Array.isArray(entry))
        .map(([id, entry]) => [id, {
          ...entry,
          title: typeof entry.title === "string" ? entry.title : "",
          author: typeof entry.author === "string" ? entry.author : "",
          sources: Array.isArray(entry.sources) ? entry.sources.filter(source =>
            source && typeof source === "object" && !Array.isArray(source) &&
            (source.type === "custom" || source.type === "builtin") && typeof source.name === "string"
          ).map(source => ({ type: source.type, name: source.name })) : []
        }]));
    } catch (error) {
      state.titleCache = {};
      console.warn("Could not restore cached titles", error);
    }
  }

  function saveTitleCache() {
    try {
      localStorage.setItem(STORAGE_KEYS.titleCache, JSON.stringify(state.titleCache));
    } catch (error) {
      console.warn("Could not save cached titles", error);
    }
  }

  function cacheVideoSource(id, type, name) {
    if (!isYouTubeVideoId(id) || !name) return;
    const entry = state.titleCache[id] ||= { title: "", author: "", sources: [] };
    if (!Array.isArray(entry.sources)) entry.sources = [];
    if (!entry.sources.some(source => source.type === type && source.name === name)) {
      entry.sources.push({ type, name });
    }
  }

  function cacheVideoMetadata(video, metadata) {
    const entry = state.titleCache[video.video_id] ||= { title: "", author: "", sources: [] };
    if (metadata.title) entry.title = metadata.title;
    if (metadata.author) entry.author = metadata.author;
    video.title = entry.title || video.title || "";
    video.author = entry.author || video.author || "";
  }

  function applyTitleCache() {
    for (const video of state.videos) {
      if (!video?.video_id) continue;
      const cached = state.titleCache[video.video_id];
      if (!cached) continue;
      video.title = cached.title || video.title;
      video.author = cached.author || video.author;
    }
  }

  return {
    loadStore,
    persist,
    loadTitleCache,
    saveTitleCache,
    cacheVideoSource,
    cacheVideoMetadata,
    applyTitleCache
  };
}
