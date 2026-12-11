import { MAX_PROJECT_LINK_LENGTH, isYouTubeVideoId, parseProjectLink } from "./project-links.js";
import { currentPlaylistUrl, playlistUrlFromData, youtubeUrl } from "./playlist-links.js";
import { controlTextColor, paletteFromArtwork } from "./artwork.js";
import { loadPlayerConfig } from "./config.js";
import { createPlayerStorage } from "./storage.js";
import { expandPlaylist, normalizeVideos } from "./playlist-data.js";
import { formatTime, thumbnailUrl } from "./display-utils.js";

    let pageText = null;
    let defaultPlaylist = "";
    let playlistFiles = [];

    const state = {
      videos: [], queue: [], queuePos: 0,
      shuffle: true, loopCurrent: false,
      volume: 0, lastVolume: 0, muted: false, playbackRate: 1,
      currentTime: 0, duration: 0, playing: false,
      player: null, playerReady: false, seeking: false, search: "",
      unavailable: {}, warnDismissed: false,
      playlistName: "", playlistAuthor: "", playlistUrl: "", customPlaylist: false, playlists: {},
      theme: null, titleCache: {}, fetchingTitles: false,
      artworkPaletteId: "", artworkPaletteToken: 0
    };
    const {
      loadStore,
      persist,
      loadTitleCache,
      saveTitleCache,
      cacheVideoSource,
      cacheVideoMetadata,
      applyTitleCache
    } = createPlayerStorage(state);

    let ytApiReady = false, pendingVideoId = null, pendingPlay = false;
    let saveTimer = null, tickTimer = null, ytPlaylistSig = "";
    let locateHighlightTimer = null;
    let sessionAudio = null, toastTimer = null, mediaSessionTimer = null;
    let lastAutoScrolledQueueTarget = "";
    let titleFetchController = null, titleFetchGeneration = 0;

    function $(id) { return document.getElementById(id); }
    function applyPageText() {
      if (!pageText) return;
      const pageTitle = `${pageText.title} - ${pageText.version}`;
      const updateDetails = [pageText.updateDate, pageText.updateText && `-> ${pageText.updateText}`]
        .filter(Boolean)
        .join(" | ");
      document.title = pageTitle;
      $("page-title").textContent = updateDetails ? `${pageTitle} | ${updateDetails}` : pageTitle;
    }
    let playerConfig = null;
    function configureResponsiveLayout() {
      const { responsive } = playerConfig;
      const width = window.innerWidth;
      document.body.classList.toggle("is-stacked", width < responsive.stackBelowWidthPx);
      document.body.classList.toggle("is-compact-width", width >= responsive.stackBelowWidthPx && width < responsive.compactBelowWidthPx);
      document.body.classList.toggle("is-short-viewport", window.innerHeight < responsive.shortBelowHeightPx);
      document.body.classList.toggle("is-flipped", playerConfig.layout.flipHorizontally);
      document.body.classList.toggle("is-flipped-vertically", playerConfig.layout.flipVertically);
      document.body.classList.toggle(
        "queue-thumbnails-hidden",
        !playerConfig.queue.showThumbnails ||
          (playerConfig.queue.hideThumbnailsBelowWidthPx > 0 && width < playerConfig.queue.hideThumbnailsBelowWidthPx)
      );
      document.body.classList.add("responsive-ready");
    }
    function applyPlayerConfig() {
      const root = document.documentElement;
      const { responsive, appearance, queue } = playerConfig;
      root.style.setProperty("--queue-width", `${responsive.queueWidthPx}px`);
      root.style.setProperty("--compact-queue-width", `${responsive.compactQueueWidthPx}px`);
      root.style.setProperty("--stacked-player-min-height", `${responsive.stackedPlayerMinHeightPx}px`);
      root.style.setProperty("--stacked-queue-min-height", `${responsive.stackedQueueMinHeightPx}px`);
      root.style.setProperty("--color-transition-duration", `${appearance.colorTransitionMs}ms`);
      $("speed-control").hidden = !playerConfig.controls.showSpeedControl;
      document.body.classList.toggle("hide-queue-thumbnails", !queue.showThumbnails);
      state.theme = appearance.defaultTheme;
      state.volume = playerConfig.controls.initialVolumePercent;
      state.lastVolume = state.volume || 30;
      configureResponsiveLayout();
      updateArtworkPalette(currentVideo()?.video_id || "");
    }
    function showToast(msg) {
      const el = $("toast"); el.textContent = msg; el.classList.add("visible");
      clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.remove("visible"), 2800);
    }

    function schedulePersist() { clearTimeout(saveTimer); saveTimer = setTimeout(persist, 250); }

    async function fetchOEmbed(vid, signal) {
      const ctrl = new AbortController(); const t = setTimeout(() => ctrl.abort(), 8000);
      const abort = () => ctrl.abort();
      if (signal?.aborted) abort();
      else signal?.addEventListener("abort", abort, { once: true });
      try {
        const r = await fetch("https://www.youtube.com/oembed?url=" + encodeURIComponent("https://www.youtube.com/watch?v=" + vid) + "&format=json", { signal: ctrl.signal });
        if (!r.ok) return null; const d = await r.json();
        return { title: d.title || "", author: d.author_name || "" };
      } catch (_) { return null; }
      finally {
        clearTimeout(t);
        signal?.removeEventListener("abort", abort);
      }
    }
    async function fetchMissingTitles() {
      titleFetchController?.abort();
      const request = new AbortController();
      titleFetchController = request;
      const generation = ++titleFetchGeneration;
      if (!state.videos.length) {
        state.fetchingTitles = false;
        titleFetchController = null;
        updateStatus();
        return;
      }
      const toFetch = [];
      for (let i = 0; i < state.videos.length; i++) {
        const v = state.videos[i]; if (!v.video_id) continue;
        const cached = state.titleCache[v.video_id];
        if (cached?.title && cached?.author) continue;
        toFetch.push({ index: i, videoId: v.video_id });
      }
      if (!toFetch.length) {
        state.fetchingTitles = false;
        titleFetchController = null;
        updateStatus();
        return;
      }
      state.fetchingTitles = true; updateStatus();
      for (let i = 0; i < toFetch.length; i += 3) {
        await Promise.allSettled(toFetch.slice(i, i + 3).map(async ({ index, videoId }) => {
          const r = await fetchOEmbed(videoId, request.signal);
          if (generation !== titleFetchGeneration || state.videos[index]?.video_id !== videoId) return;
          const v = state.videos[index];
          if (r && r.title && r.title.trim().length > 2) {
            v.title = r.title.trim(); if (r.author) v.author = r.author.trim();
            cacheVideoMetadata(v, { title: v.title, author: v.author });
            cacheVideoSource(v.video_id, state.customPlaylist ? "custom" : "builtin", state.playlistName);
          }
        }));
        if (generation !== titleFetchGeneration) break;
        schedulePersist();
        if (i % 9 === 0 || i + 3 >= toFetch.length) saveTitleCache();
        renderQueue(); renderNowPlaying();
        if (i + 3 < toFetch.length) await new Promise(r => setTimeout(r, 300));
      }
      if (generation === titleFetchGeneration) {
        state.fetchingTitles = false;
        titleFetchController = null;
        updateStatus();
      }
    }

    /* ── Built-in playlist helpers ───────────────────────── */
    function videosFromBlock(blk) {
      const ids = blk.ids || [];
      const titles = blk.titles || {};
      const authors = blk.authors || {};
      return ids.map(id => ({ video_id: id, title: titles[id] || "", author: authors[id] || "", url: "" })).filter(v => v.video_id);
    }

    function restoreBlock(blk) {
      state.videos = videosFromBlock(blk);
      state.playlistName = blk.name || "Playlist";
      state.playlistAuthor = blk.author || "";
      state.customPlaylist = blk.custom === true;
      state.playlistUrl = state.customPlaylist ? "" : blk.url || "";
      state.unavailable = blk.unavailable || {};
      state.queue = [];
      state.queuePos = 0;
      state.warnDismissed = false;
      $("warn-banner").classList.remove("visible");
      for (const [id, title] of Object.entries(blk.titles || {})) {
        if (!state.titleCache[id]) state.titleCache[id] = { title, author: "" };
        else if (title) state.titleCache[id].title = title;
      }
      for (const [id, author] of Object.entries(blk.authors || {})) {
        if (!state.titleCache[id]) state.titleCache[id] = { title: "", author };
        else if (author) state.titleCache[id].author = author;
      }
      for (const video of state.videos) cacheVideoSource(video.video_id, state.customPlaylist ? "custom" : "builtin", state.playlistName);
      saveTitleCache();
    }

    async function seedBuiltinPlaylists() {
      const entries = await Promise.all(playlistFiles.map(async ({ name, file }) => {
        const fileUrl = new URL(file, new URL("config.json", document.baseURI));
        const response = await fetch(fileUrl);
        if (!response.ok) throw new Error(`Could not load ${file}: HTTP ${response.status}`);
        const playlist = await response.json();
        if (playlist.name !== name || !Array.isArray(playlist.videos) ||
            (playlist.custom !== undefined && typeof playlist.custom !== "boolean") ||
            (!playlist.videos.length && playlist.custom !== true)) {
          throw new Error(`Invalid playlist data in ${file}`);
        }
        for (const row of playlist.videos) {
          if (!Array.isArray(row) || !isYouTubeVideoId(row[1])) {
            throw new Error(`Invalid video row in ${file}`);
          }
        }
        return [name, expandPlaylist(playlist)];
      }));
      state.playlists = Object.fromEntries(entries);
    }

    function savedCustomQueue() {
      const saved = state._savedCustomQueue;
      if (!saved) return null;
      if (!Array.isArray(saved.ids) || saved.ids.length > 1000 ||
          saved.ids.some(id => !isYouTubeVideoId(id))) {
        console.warn("Could not restore custom queue: its saved video IDs are invalid.");
        return null;
      }
      return {
        ids: saved.ids.slice(),
        name: typeof saved.name === "string" && saved.name.trim() ? saved.name.trim() : "Saved Custom Queue",
        author: typeof saved.author === "string" ? saved.author : ""
      };
    }

    async function startList() {
      await seedBuiltinPlaylists();
      const custom = savedCustomQueue();
      const savedName = state.playlistName;
      const name = Object.hasOwn(state.playlists, savedName) ? savedName : defaultPlaylist;
      const blk = state.playlists[name];
      const savedQueue = state._savedQueueIds || [];
      const savedPos = state._savedQueuePos || 0;
      const savedTime = state._savedTime || 0;
      const savedCurrentId = state._savedCurrentVideoId || savedQueue[savedPos] || "";
      const savedCurrentOccurrence = Number.isInteger(state._savedCurrentVideoOccurrence)
        ? state._savedCurrentVideoOccurrence
        : savedQueue.slice(0, savedPos).filter(id => id === savedCurrentId).length;
      if (custom) {
        state.videos = custom.ids.map(id => {
          const cached = state.titleCache[id] || {};
          return { video_id: id, title: cached.title || "", author: cached.author || "", url: "" };
        });
        state.playlistName = custom.name;
        state.playlistAuthor = custom.author;
        state.customPlaylist = true;
        state.playlistUrl = "";
        state.unavailable = {};
        for (const id of custom.ids) cacheVideoSource(id, "custom", custom.name);
        saveTitleCache();
      } else {
        restoreBlock(blk);
        state.playlistName = name;
      }
      if (Array.isArray(state._savedUnavailable)) {
        for (const id of state._savedUnavailable) {
          if (state.videos.some(v => v.video_id === id)) state.unavailable[id] = "previously unavailable";
        }
      }
      if (savedQueue.length) {
        const remaining = state.videos.map((v, i) => ({ index: i, id: v.video_id }));
        const queue = [];
        for (const id of savedQueue) {
          const pos = remaining.findIndex(item => item.id === id);
          if (pos >= 0) {
            queue.push(remaining[pos].index);
            remaining.splice(pos, 1);
          }
        }
        for (const item of remaining) queue.push(item.index);
        const restoredQueue = queue.length ? queue : state.videos.map((_, i) => i);
        const findRestoredPosition = (videoId, targetOccurrence) => {
          let occurrence = 0;
          for (let i = 0; i < restoredQueue.length; i++) {
            if (state.videos[restoredQueue[i]]?.video_id !== videoId) continue;
            if (occurrence++ === targetOccurrence) return i;
          }
          return -1;
        };
        let currentQueueIndex = findRestoredPosition(savedCurrentId, savedCurrentOccurrence);
        state.queue = restoredQueue.filter(i => !state.unavailable[state.videos[i]?.video_id]);
        if (!state.queue.length) state.queue = restoredQueue;
        let resumeIndex = currentQueueIndex;
        if (resumeIndex < 0 || state.unavailable[savedCurrentId]) {
          resumeIndex = -1;
          for (let offset = 1; offset <= savedQueue.length; offset++) {
            const savedIndex = (savedPos + offset) % savedQueue.length;
            const videoId = savedQueue[savedIndex];
            const occurrence = savedQueue.slice(0, savedIndex).filter(id => id === videoId).length;
            const candidate = findRestoredPosition(videoId, occurrence);
            if (candidate >= 0 && !state.unavailable[state.videos[restoredQueue[candidate]]?.video_id]) {
              resumeIndex = candidate;
              break;
            }
          }
          if (resumeIndex < 0) {
            resumeIndex = restoredQueue.findIndex(i => !state.unavailable[state.videos[i]?.video_id]);
          }
        }
        const resumeItem = resumeIndex >= 0 ? restoredQueue[resumeIndex] : undefined;
        const resumePosition = state.queue.indexOf(resumeItem);
        state.queuePos = resumePosition >= 0 ? resumePosition : Math.max(0, Math.min(savedPos, state.queue.length - 1));
        state.currentTime = state.videos[resumeItem]?.video_id === savedCurrentId &&
          !state.unavailable[savedCurrentId] ? savedTime : 0;
      } else {
        createQueue();
        state.queuePos = 0;
        state.currentTime = 0;
      }
    }

    function applyProjectLink(link) {
      if (link.custom) {
        state.videos = link.ids.map(id => {
          const cached = state.titleCache[id] || {};
          return { video_id: id, title: cached.title || "", author: cached.author || "", url: "" };
        });
        state.playlistName = link.name || "Shared Queue";
        state.playlistAuthor = link.author;
        state.playlistUrl = "";
        state.customPlaylist = true;
        state.unavailable = {};
        for (const id of link.ids) cacheVideoSource(id, "custom", state.playlistName);
      } else {
        restoreBlock(state.playlists[link.playlist]);
        state.customPlaylist = false;
      }
      const settings = link.settings;
      if (settings.shuffle !== undefined) state.shuffle = settings.shuffle;
      if (settings.loop !== undefined) state.loopCurrent = settings.loop;
      if (settings.speed !== undefined) state.playbackRate = settings.speed;
      if (settings.theme !== undefined) state.theme = settings.theme;
      if (settings.volume !== undefined) {
        state.volume = settings.volume;
        if (settings.volume > 0) state.lastVolume = settings.volume;
      }
      if (settings.muted !== undefined) {
        if (settings.muted) {
          if (state.volume > 0) state.lastVolume = state.volume;
          state.volume = 0;
          state.muted = true;
        } else {
          if (settings.volume === undefined && state.volume === 0 && state.lastVolume > 0) state.volume = state.lastVolume;
          state.muted = false;
        }
      } else if (settings.volume !== undefined) {
        state.muted = settings.volume === 0;
      }
      createQueue();
      if (state.shuffle && link.positions.length) {
        const reordered = Array(state.queue.length).fill(null);
        const fixedIndexes = new Set(link.positions.map(item => item.sourceIndex));
        for (const { sourceIndex, queuePosition } of link.positions) reordered[queuePosition] = sourceIndex;
        const remaining = state.queue.filter(index => !fixedIndexes.has(index));
        let next = 0;
        for (let i = 0; i < reordered.length; i++) {
          if (reordered[i] === null) reordered[i] = remaining[next++];
        }
        state.queue = reordered;
      }
      state.queuePos = 0;
      if (link.start) {
        let occurrence = 0;
        const sourceIndex = state.videos.findIndex(video =>
          video.video_id === link.start && ++occurrence === link.occurrence
        );
        state.queuePos = Math.max(0, state.queue.indexOf(sourceIndex));
      }
      state.currentTime = link.settings.time || 0;
      state.search = "";
      $("search").value = "";
      saveTitleCache();
      applyChrome();
      renderPlaylistSelect();
      updateStatus();
      renderQueue();
      renderNowPlaying();
      schedulePersist();
    }
    function showProjectLinkDialog(value, message) {
      $("project-link-input").value = value || "";
      $("project-link-message").textContent = message;
      if (!$("project-link-dialog").open) $("project-link-dialog").showModal();
    }
    function loadProjectLinkFromLocation() {
      const params = new URLSearchParams(location.search);
      if (!["v", "playlist", "ids", "sig"].some(key => params.has(key))) return false;
      if (location.href.length > MAX_PROJECT_LINK_LENGTH) {
        showProjectLinkDialog(location.href, "This link is over 1,800 characters. Paste the complete link to load it.");
        return false;
      }
      try {
        const link = parseProjectLink(location.href, state.playlists);
        applyProjectLink(link);
        return true;
      } catch (error) {
        showProjectLinkDialog(location.href, error.message);
        return false;
      }
    }

    /* ── Utilities ───────────────────────────────────────── */
    const artworkCanvas = document.createElement("canvas");
    artworkCanvas.width = artworkCanvas.height = 64;
    const artworkContext = artworkCanvas.getContext("2d", { willReadFrequently: true });
    function applyArtworkPalette(palette) {
      const root = document.documentElement;
      const rgba = (hex, alpha) => {
        const [r, g, b] = hex.slice(1).match(/.{2}/g).map(value => parseInt(value, 16));
        return `rgba(${r}, ${g}, ${b}, ${alpha})`;
      };
      root.style.setProperty("--teal", palette.vibrant);
      root.style.setProperty("--teal-dark", palette.dark);
      root.style.setProperty("--teal-soft", rgba(palette.vibrant, 0.16));
      root.style.setProperty("--teal-border", rgba(palette.vibrant, 0.45));
      root.style.setProperty("--teal-focus", rgba(palette.vibrant, 0.32));
      root.style.setProperty("--teal-glow", rgba(palette.vibrant, 0.32));
      root.style.setProperty("--control-ink", controlTextColor(palette.vibrant));
      root.style.setProperty("--next", palette.light);
      root.style.setProperty("--next-soft", rgba(palette.light, 0.14));
      root.style.setProperty("--next-border", rgba(palette.light, 0.22));
    }
    function updateArtworkPalette(videoId) {
      if (!playerConfig.appearance.adaptiveArtworkColors) {
        state.artworkPaletteId = videoId;
        state.artworkPaletteToken += 1;
        applyArtworkPalette(playerConfig.appearance.fallbackPalette);
        return;
      }
      if (!videoId) {
        state.artworkPaletteId = "";
        state.artworkPaletteToken += 1;
        applyArtworkPalette(playerConfig.appearance.fallbackPalette);
        return;
      }
      if (state.artworkPaletteId === videoId) return;
      state.artworkPaletteId = videoId;
      const token = ++state.artworkPaletteToken;
      const image = new Image();
      image.crossOrigin = "anonymous";
      image.onload = () => {
        if (token !== state.artworkPaletteToken) return;
        try {
          if (!artworkContext) throw new Error("Artwork color sampling is unavailable.");
          artworkContext.clearRect(0, 0, artworkCanvas.width, artworkCanvas.height);
          artworkContext.drawImage(image, 0, 0, artworkCanvas.width, artworkCanvas.height);
          applyArtworkPalette(paletteFromArtwork(
            artworkContext.getImageData(0, 0, artworkCanvas.width, artworkCanvas.height),
            playerConfig.appearance.fallbackPalette
          ));
        } catch (error) {
          console.warn("Could not read YouTube thumbnail colors; using the configured fallback palette.", error);
          applyArtworkPalette(playerConfig.appearance.fallbackPalette);
        }
      };
      image.onerror = () => {
        if (token === state.artworkPaletteToken) applyArtworkPalette(playerConfig.appearance.fallbackPalette);
      };
      image.src = thumbnailUrl(videoId);
    }
    function restoreProgressUi() {
      $("time-cur").textContent = formatTime(state.currentTime);
      $("time-dur").textContent = formatTime(state.duration);
      if (state.duration > 0) $("progress").value = String(Math.round((state.currentTime / state.duration) * 1000));
      $("progress").style.setProperty("--progress", `${Number($("progress").value) / 10}%`);
    }

    /* ── YouTube API ─────────────────────────────────────── */
    function loadYouTubeApi() {
      if (ytApiReady || window.YT?.Player) { ytApiReady = true; return; }
      if (document.getElementById("yt-iframe-api")) return;
      const tag = document.createElement("script"); tag.id = "yt-iframe-api"; tag.src = "https://www.youtube.com/iframe_api"; document.head.appendChild(tag);
    }
    /* ── Queue ───────────────────────────────────────────── */
    function visibleQueue() {
      return state.queue
        .map((orig, step) => ({ orig, step }))
        .filter(item => !state.unavailable[state.videos[item.orig]?.video_id]);
    }
    function markUnavailable(videoId, reason) {
      if (!videoId) return;
      const currentIndex = currentOrigIndex();
      const currentPosition = state.queuePos;
      const currentWasUnavailable = state.videos[currentIndex]?.video_id === videoId;
      const removedBeforeCurrent = state.queue
        .slice(0, currentPosition)
        .filter(index => state.videos[index]?.video_id === videoId).length;
      const originalQueueLength = state.queue.length;
      state.unavailable[videoId] = reason || "unavailable";
      state.queue = state.queue.filter(index => state.videos[index]?.video_id !== videoId);
      if (!state.queue.length) {
        state.queuePos = 0;
      } else if (currentWasUnavailable) {
        state.queuePos = currentPosition - removedBeforeCurrent;
        if (state.queuePos >= state.queue.length) state.queuePos = 0;
      } else {
        const preservedPosition = state.queue.indexOf(currentIndex);
        state.queuePos = preservedPosition >= 0
          ? preservedPosition
          : Math.min(currentPosition, state.queue.length - 1);
      }
      if (state.queue.length !== originalQueueLength) ytPlaylistSig = "";
      schedulePersist();
      showGoneWarning();
      renderQueue();
      updateStatus();
    }
    function showGoneWarning() { if (state.warnDismissed) return; const n = Object.keys(state.unavailable).length; if (!n) return; $("warn-text").textContent = n + " video" + (n === 1 ? "" : "s") + " unavailable or deleted. Hidden from the queue."; $("warn-banner").classList.add("visible"); }
    function shuffleArray(arr) { const r = [...arr]; for (let i = r.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [r[i], r[j]] = [r[j], r[i]]; } return r; }
    function usableIndexes() { return state.videos.map((v, i) => i).filter(i => !state.unavailable[state.videos[i].video_id]); }
    function queueIds() { return state.queue.map(i => state.videos[i]?.video_id).filter(Boolean); }
    function createQueue(preferIndex) {
      const indexes = usableIndexes();
      if (!indexes.length) { state.queue = state.videos.map((_, i) => i); state.queuePos = 0; return; }
      if (state.shuffle) { const rest = indexes.filter(i => i !== preferIndex); state.queue = preferIndex != null && indexes.includes(preferIndex) ? [preferIndex, ...shuffleArray(rest)] : shuffleArray(indexes); }
      else state.queue = indexes;
      state.queuePos = preferIndex != null ? Math.max(0, state.queue.indexOf(preferIndex)) : 0;
      ytPlaylistSig = "";
    }
    function currentOrigIndex() { return state.queue[state.queuePos]; }
    function currentVideo() { return state.videos[currentOrigIndex()]; }
    function nextQueuePos() { if (!state.queue.length) return -1; if (state.loopCurrent) return state.queuePos; return (state.queuePos + 1) % state.queue.length; }
    function moveQueueItem(from, to) { if (from === to || from < 0 || to < 0) return; const cur = currentOrigIndex(); const [item] = state.queue.splice(from, 1); state.queue.splice(to, 0, item); state.queuePos = Math.max(0, state.queue.indexOf(cur)); ytPlaylistSig = ""; schedulePersist(); renderQueue(); renderNowPlaying(); }
    function removeQueueItem(step) {
      if (step < 0 || step >= state.queue.length) return;
      if (playerConfig.queue.confirmBeforeRemoving) {
        const video = state.videos[state.queue[step]];
        const title = video?.title || video?.video_id || "this video";
        if (!window.confirm(`Remove "${title}" from the queue?`)) return;
      }
      const was = step === state.queuePos; state.queue.splice(step, 1);
      if (!state.queue.length) { state.queuePos = 0; renderQueue(); renderNowPlaying(); schedulePersist(); return; }
      if (step < state.queuePos) state.queuePos -= 1; else if (state.queuePos >= state.queue.length) state.queuePos = 0;
      ytPlaylistSig = ""; schedulePersist(); if (was) { state.currentTime = 0; playCurrent(true); } else { renderQueue(); renderNowPlaying(); }
    }
    function jumpToStep(step) { if (step < 0 || step >= state.queue.length) return; state.queuePos = step; state.currentTime = 0; playCurrent(true); }
    function locateQueueStep(step, originalIndex) {
      if (step < 0 || step >= state.queue.length || state.queue[step] !== originalIndex) return;
      state.search = "";
      $("search").value = "";
      renderQueue();
      const target = [...$("queue-list").querySelectorAll(".q-item")]
        .find(row => Number(row.dataset.step) === step && Number(row.dataset.orig) === originalIndex);
      if (!target) return;
      target.scrollIntoView({
        block: "center",
        behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth"
      });
      $("queue-list").querySelectorAll(".q-item.locate-highlight")
        .forEach(row => row.classList.remove("locate-highlight"));
      target.classList.add("locate-highlight");
      clearTimeout(locateHighlightTimer);
      locateHighlightTimer = setTimeout(() => {
        if (target.isConnected) target.classList.remove("locate-highlight");
      }, 2400);
    }

    /* ── Render ───────────────────────────────────────────── */
    function updateStatus() {
      const total = state.videos.length, gone = Object.keys(state.unavailable).length;
      let text = total ? total + " videos" + (gone ? " · " + gone + " hidden" : "") + " · " + state.playlistName
        : state.customPlaylist ? "0 videos · " + state.playlistName : "No playlist loaded";
      if (state.fetchingTitles) text += " · fetching titles…";
      $("status").textContent = text;
    }
    function renderPlaylistSelect() {
      const sel = $("playlist-select"); const names = Object.keys(state.playlists); sel.innerHTML = "";
      const cur = document.createElement("option"); cur.value = "__current"; cur.textContent = state.playlistName || "Current"; sel.appendChild(cur);
      names.forEach(name => { if (name === state.playlistName) return; const o = document.createElement("option"); o.value = name; o.textContent = name; sel.appendChild(o); });
      sel.value = "__current";
      $("btn-open-playlist").disabled = !currentPlaylistUrl(state);
    }
    function renderNowPlaying() {
      const video = currentVideo();
      if (!video) { updateArtworkPalette(""); $("now-title").textContent = "Nothing playing"; $("now-sub").textContent = "Load a playlist to start"; $("now-art").removeAttribute("src"); $("btn-open-yt").disabled = true; return; }
      const orig = currentOrigIndex();
      updateArtworkPalette(video.video_id);
      $("now-title").textContent = video.title || "Video " + video.video_id;
      $("now-sub").textContent = "Step " + (state.queuePos + 1) + " / " + state.queue.length + " · #" + (orig + 1) + (video.author ? " · " + video.author : "");
      $("now-art").src = thumbnailUrl(video.video_id); $("btn-open-yt").disabled = false; updateMediaSession(video);
    }
    function renderQueue() {
      const list = $("queue-list"), q = visibleQueue(), filter = state.search.trim().toLowerCase();
      const matchesFilter = item => {
        const video = state.videos[item.orig];
        return (video?.title || "").toLowerCase().includes(filter) ||
          (video?.author || "").toLowerCase().includes(filter) ||
          (video?.video_id || "").toLowerCase().includes(filter) ||
          String(item.orig + 1).includes(filter) ||
          String(item.step + 1).includes(filter);
      };
      const matchingVideoIds = filter
        ? new Set(q.filter(matchesFilter).map(item => state.videos[item.orig]?.video_id).filter(Boolean))
        : null;
      const shown = filter
        ? q.filter(item => matchesFilter(item) || matchingVideoIds.has(state.videos[item.orig]?.video_id))
        : q;
      $("queue-count").textContent = state.queue.length ? "Step " + (state.queuePos + 1) + " / " + state.queue.length + (state.videos.length !== state.queue.length ? " (" + state.videos.length + " loaded)" : "") : "Empty";
      if (!state.videos.length) {
        list.innerHTML = state.customPlaylist
          ? '<div class="empty-queue"><strong>Custom playlist is empty</strong>Add video rows to its JSON file to use this playlist.</div>'
          : '<div class="empty-queue"><strong>No playlist yet</strong>Use Save to keep a copy, or pick a playlist from the list.</div>';
        return;
      }
      if (!shown.length) { list.innerHTML = '<div class="empty-queue">' + (filter ? "No matches" : "Queue is empty") + "</div>"; return; }
      const nextPos = nextQueuePos(); list.innerHTML = "";
      shown.forEach(item => {
        const v = state.videos[item.orig]; if (!v) return; const gone = !!state.unavailable[v.video_id];
        const row = document.createElement("div"); row.className = "q-item"; row.draggable = true;
        row.dataset.orig = String(item.orig); row.dataset.step = String(item.step);
        if (item.step === state.queuePos) row.classList.add("playing");
        else if (item.step === nextPos && !state.loopCurrent) row.classList.add("next-up");
        if (gone) row.classList.add("gone");
        const step = document.createElement("div");
        step.className = "q-step";
        step.textContent = String(item.step + 1).padStart(2, "0");
        const thumbnail = document.createElement("img");
        thumbnail.src = thumbnailUrl(v.video_id);
        thumbnail.alt = "";
        const details = document.createElement("div");
        const title = document.createElement("div");
        title.className = "q-title";
        title.textContent = v.title || v.video_id;
        const original = document.createElement("div");
        original.className = "q-orig";
        let originalText = (gone ? "Unavailable · " : "") + "#" + (item.orig + 1);
        details.className = "q-details";
        details.append(title);
        if (filter) {
          const sameIdMatches = q.filter(match => state.videos[match.orig]?.video_id === v.video_id);
          if (sameIdMatches.length > 1) {
            originalText += item.step === state.queuePos
              ? " · Currently playing"
              : item.step < state.queuePos
                ? ` · Current is ${state.queuePos - item.step} place${state.queuePos - item.step === 1 ? "" : "s"} ahead`
                : ` · Current is ${item.step - state.queuePos} place${item.step - state.queuePos === 1 ? "" : "s"} behind`;
          }
        }
        original.textContent = originalText;
        details.append(original);
        if (filter) {
          const locate = document.createElement("button");
          locate.className = "q-locate";
          locate.type = "button";
          locate.textContent = "Locate";
          locate.title = "Clear search and locate this queue occurrence";
          locate.addEventListener("click", ev => {
            ev.stopPropagation();
            locateQueueStep(item.step, item.orig);
          });
          details.appendChild(locate);
        }
        const remove = document.createElement("button");
        remove.className = "q-remove";
        remove.type = "button";
        remove.title = "Remove from queue";
        remove.textContent = "×";
        row.append(step, thumbnail, details, remove);
        row.addEventListener("click", ev => { if (ev.target.closest(".q-remove")) return; jumpToStep(item.step); });
        row.querySelector(".q-remove").addEventListener("click", ev => { ev.stopPropagation(); removeQueueItem(item.step); });
        row.addEventListener("dragstart", ev => { row.classList.add("dragging"); ev.dataTransfer.setData("text/plain", String(item.step)); });
        row.addEventListener("dragend", () => row.classList.remove("dragging"));
        row.addEventListener("dragover", ev => ev.preventDefault());
        row.addEventListener("drop", ev => { ev.preventDefault(); moveQueueItem(Number(ev.dataTransfer.getData("text/plain")), item.step); });
        list.appendChild(row);
      });
      if (playerConfig.queue.autoScrollToCurrentTrack) {
        const video = currentVideo();
        const target = video ? `${state.playlistName}:${video.video_id}` : "";
        const playingRow = list.querySelector(".q-item.playing");
        if (target && target !== lastAutoScrolledQueueTarget && playingRow) {
          playingRow.scrollIntoView({
            block: "nearest",
            behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth"
          });
          lastAutoScrolledQueueTarget = target;
        }
      }
    }

    /* ── Volume ──────────────────────────────────────────── */
    function sliderToVolume(pos) {
      const t = Math.max(0, Math.min(1000, Number(pos))) / 1000;
      if (!playerConfig.controls.useVolumeCurve) return Math.round(t * 100);
      return Math.round(t <= 0.75 ? (t / 0.75) * 50 : 50 + ((t - 0.75) / 0.25) * 50);
    }
    function volumeToSlider(vol) {
      const v = Math.max(0, Math.min(100, Number(vol)));
      if (!playerConfig.controls.useVolumeCurve) return Math.round(v * 10);
      return Math.round((v <= 50 ? (v / 50) * 0.75 : 0.75 + ((v - 50) / 50) * 0.25) * 1000);
    }
    function setVolume(vol, fromMute) {
      state.volume = Math.max(0, Math.min(100, Number(vol)));
      if (!fromMute) { state.muted = state.volume === 0; if (state.volume > 0) state.lastVolume = state.volume; }
      $("vol-label").textContent = Math.round(state.volume) + "%";
      if (state.playerReady && state.player) { state.player.setVolume(state.volume); if (state.volume === 0) state.player.mute(); else state.player.unMute(); }
      applyChrome(); schedulePersist();
    }
    function toggleMute() { if (state.muted || state.volume === 0) { state.muted = false; setVolume(state.lastVolume || 80, true); } else { state.lastVolume = state.volume || 80; state.muted = true; setVolume(0, true); } }

    /* ── Player ──────────────────────────────────────────── */
    function lockPlayerFocus() { const ifr = $("player-frame")?.querySelector("iframe"); if (ifr) { ifr.setAttribute("tabindex", "-1"); ifr.style.pointerEvents = "auto"; } window.focus(); }
    function seekBy(s) { if (!state.playerReady || !state.player) return; const t = Math.max(0, (state.currentTime || 0) + s); state.player.seekTo(t, true); state.currentTime = t; }
    function applyPlaybackRate() { if (state.playerReady && state.player?.setPlaybackRate) try { state.player.setPlaybackRate(state.playbackRate); } catch (_) {} }

    /* ── Media Session ──────────────────────────────────── */
    function bindMediaSession() {
      if (!("mediaSession" in navigator)) return;
      const set = (a, fn) => { try { navigator.mediaSession.setActionHandler(a, fn); } catch (_) {} };
      set("play", () => { if (state.playerReady && state.player) state.player.playVideo(); });
      set("pause", () => { if (state.playerReady && state.player) state.player.pauseVideo(); });
      set("previoustrack", () => playPrev()); set("nexttrack", () => playNext());
      set("seekbackward", d => seekBy(-(d?.seekOffset || playerConfig.controls.seekSeconds)));
      set("seekforward", d => seekBy(d?.seekOffset || playerConfig.controls.seekSeconds));
      set("seekto", d => { if (d?.seekTime == null || !state.playerReady) return; state.player.seekTo(d.seekTime, true); state.currentTime = d.seekTime; });
      const v = currentVideo(); if (v) updateMediaSession(v); updatePositionState();
    }
    function ensureSessionAudio() { if (sessionAudio) return sessionAudio; sessionAudio = new Audio(); sessionAudio.src = "data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA"; sessionAudio.loop = true; sessionAudio.volume = 0.01; sessionAudio.setAttribute("playsinline", "true"); return sessionAudio; }
    function syncSessionAudio() { const a = ensureSessionAudio(); if (state.playing) a.play().catch(() => {}); else a.pause(); }
    function startMediaSessionKeeper() { bindMediaSession(); syncSessionAudio(); clearInterval(mediaSessionTimer); mediaSessionTimer = setInterval(() => { bindMediaSession(); syncSessionAudio(); }, 400); }
    function updateMediaSession(video) {
      if (!("mediaSession" in navigator) || !video) return;
      try { navigator.mediaSession.metadata = new MediaMetadata({ title: video.title || video.video_id, artist: video.author || state.playlistName || "Playlist", artwork: [{ src: thumbnailUrl(video.video_id), sizes: "480x360", type: "image/jpeg" }] }); navigator.mediaSession.playbackState = state.playing ? "playing" : "paused"; } catch (_) {}
    }
    function updatePositionState() { if (!("mediaSession" in navigator) || !state.duration) return; try { navigator.mediaSession.setPositionState({ duration: state.duration, playbackRate: state.playbackRate || 1, position: Math.min(Math.max(0, state.currentTime), state.duration) }); } catch (_) {} }

    /* ── Theme ───────────────────────────────────────────── */
    function applyTheme() { const t = state.theme === "classic" ? "classic" : "modern"; document.documentElement.setAttribute("data-theme", t); const b = $("btn-theme"); if (b) b.textContent = t === "classic" ? "Modern" : "Classic"; }
    function toggleTheme() { state.theme = state.theme === "classic" ? "modern" : "classic"; applyTheme(); schedulePersist(); }
    function applyChrome() {
      applyTheme();
      $("btn-shuffle").classList.toggle("active", state.shuffle);
      $("btn-loop").classList.toggle("active", state.loopCurrent);
      $("btn-mute").classList.toggle("active", state.muted || state.volume === 0);
      $("btn-mute").textContent = (state.muted || state.volume === 0) ? "Unmute" : "Mute";
      $("volume").value = String(volumeToSlider(state.volume));
      $("volume").style.setProperty("--volume-progress", `${Number($("volume").value) / 10}%`);
      $("vol-label").textContent = Math.round(state.volume) + "%";
      $("speed").value = String(state.playbackRate);
      $("btn-play").textContent = state.playing ? "Pause" : "Play";
      if ("mediaSession" in navigator) navigator.mediaSession.playbackState = state.playing ? "playing" : "paused";
    }

    /* ── Playback ────────────────────────────────────────── */
    function cueCurrent() { loadCurrentVideo(false); }
    function playCurrent(forceLoad) { loadCurrentVideo(true, forceLoad); }
    function loadCurrentVideo(shouldPlay, forceLoad) {
      const video = currentVideo(); if (!video) return;
      pendingPlay = !!shouldPlay; pendingVideoId = video.video_id;
      renderNowPlaying(); renderQueue(); updateStatus(); applyChrome(); schedulePersist();
      if (!ytApiReady) { loadYouTubeApi(); return; }
      if (!state.player) { createPlayer(video.video_id, shouldPlay); return; }
      if (!state.playerReady) return;
      state.player.setVolume(state.volume); applyPlaybackRate();
      if (shouldPlay) { if (forceLoad !== false) syncQueueToYouTube(state.currentTime || 0); else state.player.playVideo(); return; }
      ytPlaylistSig = video.video_id; state.player.cueVideoById({ videoId: video.video_id, startSeconds: state.currentTime || 0 });
    }
    function syncQueueToYouTube(startSeconds) {
      if (startSeconds === undefined) startSeconds = 0;
      if (!state.playerReady || !state.player) return;
      const video = currentVideo(); if (!video?.video_id) return;
      const sig = video.video_id;
      if (ytPlaylistSig !== sig) { ytPlaylistSig = sig; state.player.loadVideoById({ videoId: video.video_id, startSeconds: startSeconds || 0 }); return; }
      state.player.seekTo(startSeconds || 0, true); state.player.playVideo();
    }
    function createPlayer(videoId, shouldPlay) {
      state.player = new YT.Player("player", {
        width: "100%", height: "100%", videoId,
        playerVars: { autoplay: 1, rel: 0, modestbranding: 1, playsinline: 1, disablekb: 1, start: Math.floor(state.currentTime || 0) },
        events: {
          onReady: event => {
            state.playerReady = true; lockPlayerFocus(); startMediaSessionKeeper();
            event.target.setVolume(state.volume); applyPlaybackRate();
            const video = currentVideo(); ytPlaylistSig = video?.video_id || videoId || "";
            if (pendingPlay || shouldPlay) syncQueueToYouTube(state.currentTime || 0);
            else if (video?.video_id) event.target.cueVideoById({ videoId: video.video_id, startSeconds: state.currentTime || 0 });
          },
          onStateChange: event => {
            if (event.data === YT.PlayerState.ENDED) { if (state.loopCurrent) { event.target.seekTo(0, true); event.target.playVideo(); } else handleTrackEnded(); }
            if (event.data === YT.PlayerState.PLAYING) { state.playing = true; applyPlaybackRate(); applyChrome(); startTicker(); startMediaSessionKeeper(); capturePlayerMeta(); }
            if (event.data === YT.PlayerState.PAUSED) { state.playing = false; applyChrome(); syncSessionAudio(); }
          },
          onError: event => {
            const videoId = currentVideo()?.video_id;
            markUnavailable(videoId, "error " + event.data);
            state.currentTime = 0;
            if (state.queue.length) playCurrent(true);
            else {
              state.playing = false;
              renderNowPlaying();
              applyChrome();
              syncSessionAudio();
            }
          }
        }
      });
    }
    function startTicker() {
      clearInterval(tickTimer);
      tickTimer = setInterval(() => {
        if (!state.playerReady || !state.player || state.seeking) return;
        try { const t = state.player.getCurrentTime() || 0, d = state.player.getDuration() || 0; state.currentTime = t; state.duration = d; $("time-cur").textContent = formatTime(t); $("time-dur").textContent = formatTime(d); if (d > 0) $("progress").value = String(Math.round((t / d) * 1000)); $("progress").style.setProperty("--progress", `${Number($("progress").value) / 10}%`); updatePositionState(); capturePlayerMeta(); } catch (_) {}
      }, 250);
    }
    function handleTrackEnded() { if (state.queuePos >= state.queue.length - 1) { createQueue(); state.queuePos = 0; state.currentTime = 0; playCurrent(true); return; } playNext(); }
    function togglePlay() { if (!state.playerReady || !state.player) { playCurrent(true); return; } const st = state.player.getPlayerState(); if (st === YT.PlayerState.PLAYING) state.player.pauseVideo(); else state.player.playVideo(); }
    function playNext() {
      if (!state.queue.length) return;
      if (state.loopCurrent) { state.currentTime = 0; playCurrent(true); return; }
      state.queuePos += 1; if (state.queuePos >= state.queue.length) { createQueue(); state.queuePos = 0; }
      state.currentTime = 0; playCurrent(true);
    }
    function playPrev() {
      if (!state.queue.length) return;
      if (state.currentTime > 3 && state.playerReady) { state.player.seekTo(0, true); state.currentTime = 0; return; }
      state.queuePos -= 1; if (state.queuePos < 0) state.queuePos = state.queue.length - 1;
      state.currentTime = 0; playCurrent(true);
    }
    function toggleShuffle() { state.shuffle = !state.shuffle; createQueue(currentOrigIndex()); applyChrome(); renderQueue(); renderNowPlaying(); schedulePersist(); showToast(state.shuffle ? "Shuffle on" : "Playing in playlist order"); }
    function capturePlayerMeta() {
      if (!state.playerReady || !state.player?.getVideoData) return; const video = currentVideo(); if (!video) return;
      let info = null; try { info = state.player.getVideoData(); } catch (_) { return; }
      if (!info?.video_id || info.video_id !== video.video_id) return;
      const title = String(info.title || "").trim(), author = String(info.author || "").trim();
      let changed = false;
      if (title && video.title !== title) { video.title = title; changed = true; }
      if (author && video.author !== author) { video.author = author; changed = true; }
      if (!changed) return;
      if (video.video_id) { cacheVideoMetadata(video, { title: video.title || "", author: video.author || "" }); saveTitleCache(); }
      schedulePersist(); renderNowPlaying(); renderQueue(); updateMediaSession(video);
    }

    /* ── Playlist loading ────────────────────────────────── */
    function applyPlaylist(data, name, restoreQueue) {
      const videos = normalizeVideos(data);
      const custom = data?.custom === true;
      if (!videos.length && !custom) { showToast("That file did not contain any videos."); return false; }
      state.videos = videos; state.playlistName = name || "Playlist";
      state.playlistAuthor = typeof data?.author === "string" ? data.author : "";
      state.customPlaylist = custom;
      state.playlistUrl = custom ? "" : playlistUrlFromData(data, name) || playlistUrlFromData(videos, name) || "";
      state.unavailable = {}; state.warnDismissed = false; $("warn-banner").classList.remove("visible");
      if (!restoreQueue || !state.queue.length) createQueue();
      state.queue = state.queue.filter(i => i >= 0 && i < state.videos.length);
      if (!state.queue.length) createQueue();
      if (state.queuePos >= state.queue.length) state.queuePos = 0;
      applyTitleCache(); updateStatus(); renderPlaylistSelect(); renderQueue(); renderNowPlaying(); schedulePersist();
      for (const video of state.videos) cacheVideoSource(video.video_id, custom ? "custom" : "builtin", state.playlistName);
      saveTitleCache();
      return true;
    }

    function loadNamedPlaylist(name) {
      const blk = state.playlists[name];
      if (!blk || (!(blk.ids || []).length && blk.custom !== true)) { showToast("That playlist is not built in."); return; }
      restoreBlock(blk);
      state.playlistName = name;
      createQueue();
      state.queuePos = 0;
      state.currentTime = 0;
      state.search = "";
      $("search").value = "";
      renderPlaylistSelect();
      updateStatus();
      renderQueue();
      renderNowPlaying();
      schedulePersist();
      playCurrent(true);
      fetchMissingTitles();
    }

    /* ── UI bindings ─────────────────────────────────────── */
    function bindUi() {
      window.addEventListener("resize", configureResponsiveLayout, { passive: true });
      $("btn-prev").onclick = playPrev; $("btn-next").onclick = playNext; $("btn-play").onclick = togglePlay;
      $("btn-shuffle").onclick = toggleShuffle;
      $("btn-loop").onclick = () => { state.loopCurrent = !state.loopCurrent; applyChrome(); renderQueue(); schedulePersist(); };
      $("btn-fullscreen").onclick = () => { const el = $("player-frame"); if (!document.fullscreenElement) el.requestFullscreen?.(); else document.exitFullscreen?.(); };
      $("btn-mute").onclick = toggleMute;
      $("btn-open-yt").onclick = () => { const v = currentVideo(); if (v) window.open(youtubeUrl(v.video_id), "_blank", "noopener"); };
      $("btn-open-playlist").onclick = () => {
        const url = currentPlaylistUrl(state);
        if (!url) { showToast("This playlist does not have a YouTube link."); return; }
        $("playlist-url").value = url;
        $("playlist-link-dialog").showModal();
      };
      $("btn-copy-playlist-url").onclick = async () => {
        const input = $("playlist-url");
        try {
          if (!navigator.clipboard?.writeText) throw new Error("Clipboard API unavailable");
          await navigator.clipboard.writeText(input.value);
        } catch (error) {
          input.focus();
          input.select();
          try {
            if (!document.execCommand("copy")) throw new Error("Copy command was rejected");
          } catch (fallbackError) {
            console.error("Could not copy playlist link", error, fallbackError);
            showToast("Could not copy the link. Select it and copy it manually.");
            return;
          }
        }
        showToast("Playlist link copied.");
      };
      $("btn-close-playlist-link").onclick = () => $("playlist-link-dialog").close();
      const checkButton = $("btn-check-live");
      if (checkButton) {
        checkButton.onclick = () => { window.location.href = "Dashboard/Links.html"; };
      }
      $("btn-apply-project-link").onclick = () => {
        try {
          const link = parseProjectLink($("project-link-input").value, state.playlists, true);
          applyProjectLink(link);
          $("project-link-dialog").close();
          showToast("Project link loaded.");
          fetchMissingTitles();
        } catch (error) {
          $("project-link-message").textContent = error.message;
        }
      };
      $("btn-close-project-link").onclick = () => $("project-link-dialog").close();
      $("btn-theme").onclick = toggleTheme;
      $("btn-project").onclick = () => { window.location.href = "https://github.com/BRDVR/Youtube-Embed-Json-Music-Playlist-System-BRD_VR"; };
      $("speed").onchange = ev => { state.playbackRate = Number(ev.target.value) || 1; applyPlaybackRate(); schedulePersist(); };
      $("volume").oninput = ev => setVolume(sliderToVolume(ev.target.value));
      $("progress").onpointerdown = () => { state.seeking = true; };
      $("progress").onpointerup = () => { state.seeking = false; };
      $("progress").onpointercancel = () => { state.seeking = false; };
      $("progress").onlostpointercapture = () => { state.seeking = false; };
      $("progress").oninput = ev => ev.target.style.setProperty("--progress", `${Number(ev.target.value) / 10}%`);
      $("progress").onchange = ev => { state.seeking = false; if (!state.duration) return; const t = (Number(ev.target.value) / 1000) * state.duration; state.currentTime = t; if (state.playerReady) state.player.seekTo(t, true); schedulePersist(); };
      $("search").oninput = ev => { state.search = ev.target.value; renderQueue(); };
      $("warn-dismiss").onclick = () => { state.warnDismissed = true; $("warn-banner").classList.remove("visible"); };
      $("warn-clear").onclick = () => {
        state.unavailable = {};
        state.warnDismissed = false;
        $("warn-banner").classList.remove("visible");
        createQueue(currentOrigIndex());
        renderQueue();
        renderNowPlaying();
        updateStatus();
        schedulePersist();
        showToast("Previously hidden videos are back in the queue.");
      };
      $("playlist-select").onchange = ev => { if (ev.target.value !== "__current") loadNamedPlaylist(ev.target.value); };

      document.addEventListener("keydown", ev => {
        if (!playerConfig.controls.keyboardShortcuts) return;
        const tag = ev.target.tagName; if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA" || ev.target.isContentEditable) return;
        const prev = ev.key === "F7" || ev.code === "F7" || ev.key === "MediaTrackPrevious";
        const next = ev.key === "F9" || ev.code === "F9" || ev.key === "MediaTrackNext";
        const play = ev.key === "F8" || ev.code === "F8" || ev.key === "MediaPlayPause" || ev.code === "Space";
        if (prev || next || play) { ev.preventDefault(); ev.stopPropagation(); lockPlayerFocus(); if (prev) playPrev(); if (next) playNext(); if (play) togglePlay(); return; }
        if (ev.key === "ArrowLeft") { ev.preventDefault(); seekBy(-playerConfig.controls.seekSeconds); }
        if (ev.key === "ArrowRight") { ev.preventDefault(); seekBy(playerConfig.controls.seekSeconds); }
        if (ev.key === "ArrowUp") { ev.preventDefault(); setVolume(state.volume + playerConfig.controls.volumeStepPercent); }
        if (ev.key === "ArrowDown") { ev.preventDefault(); setVolume(state.volume - playerConfig.controls.volumeStepPercent); }
        if (ev.key === "m" || ev.key === "M") { ev.preventDefault(); toggleMute(); }
        if (ev.key === "l" || ev.key === "L") { state.loopCurrent = !state.loopCurrent; applyChrome(); renderQueue(); schedulePersist(); }
        if (ev.key === "s" || ev.key === "S") toggleShuffle();
        if (ev.key === "/") { ev.preventDefault(); $("search").focus(); }
      }, true);
      window.addEventListener("beforeunload", persist);
    }

    window.onYouTubeIframeAPIReady = function () { ytApiReady = true; if (pendingVideoId || currentVideo()) playCurrent(true); };
    async function init() {
      try {
        const config = await loadPlayerConfig(document.baseURI);
        playerConfig = config.playerConfig;
        playlistFiles = config.playlistFiles;
        pageText = config.pageText;
        defaultPlaylist = config.defaultPlaylist;
      } catch (error) {
        console.error("Could not load configuration.", error);
        $("status").textContent = "Configuration loading failed";
        showToast("Could not load configuration. Check config.json.");
        return;
      }
      applyPageText();
      applyPlayerConfig();
      loadStore();
      loadTitleCache();
      bindUi();
      applyChrome();
      try {
        await startList();
      } catch (error) {
        console.error("Could not load playlist files", error);
        showToast("Could not load playlists. Open this page from a web server.");
        $("status").textContent = "Playlist loading failed";
        return;
      }
      loadProjectLinkFromLocation();
      renderPlaylistSelect();
      restoreProgressUi();
      loadYouTubeApi();
      applyTitleCache();
      updateStatus();
      renderQueue();
      renderNowPlaying();
      showGoneWarning();
      playCurrent(true);
      fetchMissingTitles();
    }
    init();
