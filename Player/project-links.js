export const MAX_PROJECT_LINK_LENGTH = 1800;
const MAX_CUSTOM_LINK_IDS = 1000;
const PROJECT_LINK_KEYS = new Set([
  "v", "playlist", "ids", "start", "occ", "time", "volume", "muted",
  "shuffle", "speed", "loop", "theme", "name", "author", "place", "sig"
]);
const YOUTUBE_VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;

export function isYouTubeVideoId(value) {
  return typeof value === "string" && YOUTUBE_VIDEO_ID.test(value);
}

function projectLinkChecksum(value) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

export function parseProjectLink(raw, playlists, allowLong = false) {
  const input = String(raw || "").trim();
  if (!input || input.length > 50000) throw new Error("Paste a complete project link (up to 50,000 characters).");
  if (input.length > MAX_PROJECT_LINK_LENGTH && !allowLong) {
    throw new Error("This link is longer than the safe 1,800-character limit. Paste the complete link below to load it.");
  }
  let url;
  try {
    const normalized = /^[a-z][a-z\d+.-]*:/i.test(input) || input.startsWith("?")
      ? input
      : `?${input}`;
    url = new URL(normalized, location.href);
  } catch {
    throw new Error("That is not a valid project link.");
  }
  const params = new URLSearchParams(url.search);
  if (!params.has("v") || !params.has("sig")) throw new Error("The project link is incomplete or missing its integrity marker.");
  for (const [key, value] of params) {
    if (!PROJECT_LINK_KEYS.has(key)) throw new Error(`Unknown project-link field: ${key}.`);
    if (key !== "place" && params.getAll(key).length !== 1) throw new Error(`Project-link field "${key}" must appear only once.`);
    if (key === "place" && !value) throw new Error("A queue-position override is empty.");
  }
  const signature = params.get("sig");
  if (!/^[\da-f]{8}$/i.test(signature)) throw new Error("The project link has an invalid integrity marker.");
  params.delete("sig");
  if (projectLinkChecksum(params.toString()) !== signature.toLowerCase()) {
    throw new Error("The project link is incomplete or has been changed. Load it in Project Tools to edit and regenerate it.");
  }
  if (params.get("v") !== "1") throw new Error("This project link uses an unsupported format version.");

  const hasPlaylist = params.has("playlist");
  const hasIds = params.has("ids");
  if (hasPlaylist === hasIds) throw new Error("A project link must select exactly one built-in playlist or custom ID list.");
  let ids, playlist = "";
  if (hasPlaylist) {
    playlist = params.get("playlist");
    const block = playlists[playlist];
    if (!block) throw new Error(`Built-in playlist "${playlist}" was not found.`);
    ids = block.ids.slice();
  } else {
    ids = params.get("ids").split(",");
    if (!ids.length || ids.length > MAX_CUSTOM_LINK_IDS || ids.some(id => !isYouTubeVideoId(id))) {
      throw new Error(`The custom queue must contain 1–${MAX_CUSTOM_LINK_IDS} valid YouTube video IDs.`);
    }
  }
  if (!ids.length) throw new Error("The selected playlist has no videos.");

  const numberParam = (key, min, max, integer = false) => {
    if (!params.has(key)) return undefined;
    const text = params.get(key);
    if (!text.trim()) throw new Error(`Project-link field "${key}" must be a number.`);
    const value = Number(text);
    if (!Number.isFinite(value) || value < min || value > max || (integer && !Number.isInteger(value))) {
      throw new Error(`Project-link field "${key}" is outside its allowed range.`);
    }
    return value;
  };
  const booleanParam = key => {
    if (!params.has(key)) return undefined;
    const value = params.get(key);
    if (value !== "0" && value !== "1") throw new Error(`Project-link field "${key}" must be 0 or 1.`);
    return value === "1";
  };
  const settings = {
    time: numberParam("time", 0, 86400),
    volume: numberParam("volume", 0, 100, true),
    muted: booleanParam("muted"),
    shuffle: booleanParam("shuffle"),
    loop: booleanParam("loop"),
    speed: numberParam("speed", 0.75, 2)
  };
  if (settings.speed !== undefined && ![0.75, 1, 1.25, 1.5, 2].includes(settings.speed)) {
    throw new Error("Project-link speed is not supported by this player.");
  }
  if (params.has("theme")) {
    settings.theme = params.get("theme");
    if (settings.theme !== "classic" && settings.theme !== "modern") throw new Error("Project-link theme must be classic or modern.");
  }

  let start = "";
  let occurrence = 1;
  if (params.has("start")) {
    start = params.get("start");
    occurrence = numberParam("occ", 1, ids.length, true) ?? 1;
    let found = 0;
    for (const id of ids) if (id === start && ++found === occurrence) break;
    if (!isYouTubeVideoId(start) || found < occurrence) throw new Error("The starting video or occurrence is not in this playlist.");
  } else if (params.has("occ")) {
    throw new Error('Project-link field "occ" requires a starting video.');
  }
  if (settings.time !== undefined && !params.has("start")) {
    throw new Error('Project-link field "time" requires a starting video.');
  }
  if (hasPlaylist && (params.has("name") || params.has("author"))) {
    throw new Error("Custom name and author fields are only valid for a custom queue.");
  }
  const positions = params.getAll("place").map(value => {
    const match = /^(\d+):(\d+)$/.exec(value);
    if (!match) throw new Error(`Invalid queue-position override "${value}".`);
    const sourceIndex = Number(match[1]);
    const queuePosition = Number(match[2]);
    if (sourceIndex < 1 || sourceIndex > ids.length || queuePosition < 1 || queuePosition > ids.length) {
      throw new Error(`Queue-position override "${value}" is outside the playlist.`);
    }
    return { sourceIndex: sourceIndex - 1, queuePosition: queuePosition - 1 };
  });
  if (new Set(positions.map(item => item.sourceIndex)).size !== positions.length ||
      new Set(positions.map(item => item.queuePosition)).size !== positions.length) {
    throw new Error("Queue-position overrides must use unique source and destination positions.");
  }
  if (positions.length && params.get("shuffle") !== "1") {
    throw new Error("Queue-position overrides require Shuffle to be enabled.");
  }
  return {
    custom: hasIds,
    ids,
    playlist,
    start,
    occurrence,
    positions,
    name: params.get("name") || "",
    author: params.get("author") || "",
    settings
  };
}
