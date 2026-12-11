function configObject(value, name) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`config.json: "${name}" must be an object.`);
  }
  return value;
}

function validatePlaylistFiles(value) {
  if (!Array.isArray(value) || !value.length) {
    throw new Error('config.json: "playlists" must be a non-empty array.');
  }
  const names = new Set();
  const files = new Set();
  return value.map((entry, index) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry) ||
        typeof entry.name !== "string" || !entry.name.trim() ||
        typeof entry.file !== "string" || !entry.file.startsWith("Playlists/") ||
        !entry.file.endsWith(".json") || entry.file.includes("..")) {
      throw new Error(`config.json: playlists[${index}] must have a name and a JSON file under Playlists/.`);
    }
    if (names.has(entry.name) || files.has(entry.file)) {
      throw new Error(`config.json: duplicate playlist name or file in playlists[${index}].`);
    }
    names.add(entry.name);
    files.add(entry.file);
    return { name: entry.name, file: entry.file };
  });
}

function validatePageText(value) {
  const source = configObject(value, "pageText");
  const textValue = (name, optional = false) => {
    if (typeof source[name] !== "string" || (!optional && !source[name].trim())) {
      throw new Error(`config.json: "pageText.${name}" must be a string${optional ? "" : " with text"}.`);
    }
    return source[name].trim();
  };
  return {
    title: textValue("title"),
    version: textValue("version"),
    updateDate: textValue("updateDate", true),
    updateText: textValue("updateText", true)
  };
}

function configNumber(value, name, min, max) {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`config.json: "${name}" must be a whole number from ${min} to ${max}.`);
  }
  return value;
}

function validatePlayerConfig(raw) {
  const source = configObject(raw, "root");
  const responsive = configObject(source.responsive, "responsive");
  const layout = configObject(source.layout, "layout");
  const appearance = configObject(source.appearance, "appearance");
  const controls = configObject(source.controls, "controls");
  const queue = configObject(source.queue, "queue");
  const fallbackPalette = configObject(appearance.fallbackPalette, "appearance.fallbackPalette");
  const booleanSetting = (value, name) => {
    if (typeof value !== "boolean") throw new Error(`config.json: "${name}" must be true or false.`);
    return value;
  };
  const paletteColor = (value, name) => {
    if (typeof value !== "string" || !/^#[\da-f]{6}$/i.test(value)) {
      throw new Error(`config.json: "${name}" must be a six-digit hex color.`);
    }
    return value;
  };
  if (appearance.defaultTheme !== "classic" && appearance.defaultTheme !== "modern") {
    throw new Error('config.json: "appearance.defaultTheme" must be "classic" or "modern".');
  }
  const validated = {
    responsive: {
      stackBelowWidthPx: configNumber(responsive.stackBelowWidthPx, "responsive.stackBelowWidthPx", 360, 1400),
      compactBelowWidthPx: configNumber(responsive.compactBelowWidthPx, "responsive.compactBelowWidthPx", 500, 2000),
      shortBelowHeightPx: configNumber(responsive.shortBelowHeightPx, "responsive.shortBelowHeightPx", 300, 1200),
      queueWidthPx: configNumber(responsive.queueWidthPx, "responsive.queueWidthPx", 240, 600),
      compactQueueWidthPx: configNumber(responsive.compactQueueWidthPx, "responsive.compactQueueWidthPx", 220, 500),
      stackedPlayerMinHeightPx: configNumber(responsive.stackedPlayerMinHeightPx, "responsive.stackedPlayerMinHeightPx", 160, 600),
      stackedQueueMinHeightPx: configNumber(responsive.stackedQueueMinHeightPx, "responsive.stackedQueueMinHeightPx", 180, 700)
    },
    layout: {
      flipHorizontally: booleanSetting(layout.flipHorizontally, "layout.flipHorizontally"),
      flipVertically: booleanSetting(layout.flipVertically, "layout.flipVertically")
    },
    appearance: {
      defaultTheme: appearance.defaultTheme,
      adaptiveArtworkColors: booleanSetting(appearance.adaptiveArtworkColors, "appearance.adaptiveArtworkColors"),
      colorTransitionMs: configNumber(appearance.colorTransitionMs, "appearance.colorTransitionMs", 0, 3000),
      fallbackPalette: {
        vibrant: paletteColor(fallbackPalette.vibrant, "appearance.fallbackPalette.vibrant"),
        dark: paletteColor(fallbackPalette.dark, "appearance.fallbackPalette.dark"),
        light: paletteColor(fallbackPalette.light, "appearance.fallbackPalette.light")
      }
    },
    controls: {
      keyboardShortcuts: booleanSetting(controls.keyboardShortcuts, "controls.keyboardShortcuts"),
      useVolumeCurve: booleanSetting(controls.useVolumeCurve, "controls.useVolumeCurve"),
      seekSeconds: configNumber(controls.seekSeconds, "controls.seekSeconds", 1, 120),
      volumeStepPercent: configNumber(controls.volumeStepPercent, "controls.volumeStepPercent", 1, 25),
      initialVolumePercent: configNumber(controls.initialVolumePercent, "controls.initialVolumePercent", 0, 100),
      showSpeedControl: booleanSetting(controls.showSpeedControl, "controls.showSpeedControl")
    },
    queue: {
      showThumbnails: booleanSetting(queue.showThumbnails, "queue.showThumbnails"),
      hideThumbnailsBelowWidthPx: configNumber(queue.hideThumbnailsBelowWidthPx, "queue.hideThumbnailsBelowWidthPx", 0, 2000),
      autoScrollToCurrentTrack: booleanSetting(queue.autoScrollToCurrentTrack, "queue.autoScrollToCurrentTrack"),
      confirmBeforeRemoving: booleanSetting(queue.confirmBeforeRemoving, "queue.confirmBeforeRemoving")
    }
  };
  if (validated.responsive.compactBelowWidthPx <= validated.responsive.stackBelowWidthPx) {
    throw new Error("config.json: compactBelowWidthPx must be greater than stackBelowWidthPx.");
  }
  if (validated.responsive.compactQueueWidthPx > validated.responsive.queueWidthPx) {
    throw new Error("config.json: compactQueueWidthPx cannot exceed queueWidthPx.");
  }
  return validated;
}

export async function loadPlayerConfig(baseURI) {
  const response = await fetch(new URL("config.json", baseURI));
  if (!response.ok) throw new Error(`Could not load config.json: HTTP ${response.status}`);
  const raw = await response.json();
  const playlistFiles = validatePlaylistFiles(raw.playlists);
  const pageText = validatePageText(raw.pageText);
  if (typeof raw.defaultPlaylist !== "string" ||
      !playlistFiles.some(playlist => playlist.name === raw.defaultPlaylist)) {
    throw new Error('config.json: "defaultPlaylist" must match a configured playlist name.');
  }
  return {
    playerConfig: validatePlayerConfig(raw),
    playlistFiles,
    pageText,
    defaultPlaylist: raw.defaultPlaylist
  };
}
