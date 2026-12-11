function rgbToHsl(r, g, b) {
  r /= 255;
  g /= 255;
  b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), delta = max - min;
  const lightness = (max + min) / 2;
  let hue = 0, saturation = 0;
  if (delta) {
    saturation = delta / (1 - Math.abs(2 * lightness - 1));
    if (max === r) hue = ((g - b) / delta) % 6;
    else if (max === g) hue = (b - r) / delta + 2;
    else hue = (r - g) / delta + 4;
    hue = (hue * 60 + 360) % 360;
  }
  return { hue, saturation, lightness };
}

function hslToHex(hue, saturation, lightness) {
  const chroma = (1 - Math.abs(2 * lightness - 1)) * saturation;
  const section = hue / 60;
  const secondary = chroma * (1 - Math.abs(section % 2 - 1));
  let r = 0, g = 0, b = 0;
  if (section < 1) [r, g] = [chroma, secondary];
  else if (section < 2) [r, g] = [secondary, chroma];
  else if (section < 3) [g, b] = [chroma, secondary];
  else if (section < 4) [g, b] = [secondary, chroma];
  else if (section < 5) [r, b] = [secondary, chroma];
  else [r, b] = [chroma, secondary];
  const offset = lightness - chroma / 2;
  return "#" + [r, g, b].map(channel =>
    Math.round((channel + offset) * 255).toString(16).padStart(2, "0")
  ).join("");
}

export function controlTextColor(hex) {
  const channels = hex.slice(1).match(/.{2}/g).map(value => parseInt(value, 16) / 255);
  const linear = channels.map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
  const luminance = 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
  return luminance > 0.2 ? "#10151c" : "#eef2f6";
}

export function paletteFromArtwork(imageData, fallbackPalette) {
  const bins = new Map(), pixels = imageData.data;
  for (let index = 0; index < pixels.length; index += 16) {
    if (pixels[index + 3] < 128) continue;
    const key = [pixels[index] >> 4, pixels[index + 1] >> 4, pixels[index + 2] >> 4].join(",");
    bins.set(key, (bins.get(key) || 0) + 1);
  }
  const colors = [...bins.entries()].map(([key, count]) => {
    const [r, g, b] = key.split(",").map(value => Number(value) * 17);
    return { hsl: rgbToHsl(r, g, b), count };
  });
  if (!colors.length) return fallbackPalette;

  const vibrantColors = colors.filter(color => color.hsl.saturation > 0.12);
  const vibrant = (vibrantColors.length ? vibrantColors : colors).sort((a, b) =>
    (b.hsl.saturation * (1 - Math.abs(b.hsl.lightness - 0.5) * 0.5) * Math.sqrt(b.count)) -
    (a.hsl.saturation * (1 - Math.abs(a.hsl.lightness - 0.5) * 0.5) * Math.sqrt(a.count))
  )[0];
  const hueDistance = (a, b) => {
    const distance = Math.abs(a - b);
    return Math.min(distance, 360 - distance);
  };
  const chooseRole = (targetLightness, isDark) => {
    const candidates = colors.filter(color =>
      isDark ? color.hsl.lightness < 0.58 : color.hsl.lightness > 0.42
    );
    if (!candidates.length) return vibrant;
    return candidates.sort((a, b) => {
      const score = color => {
        const saturationWeight = 0.45 + color.hsl.saturation * 0.55;
        const lightnessFit = 1 - Math.abs(color.hsl.lightness - targetLightness) * 0.65;
        const hueVariety = color.hsl.saturation < 0.12 || vibrant.hsl.saturation < 0.12
          ? 1
          : 0.85 + hueDistance(color.hsl.hue, vibrant.hsl.hue) / 180 * 0.3;
        return Math.sqrt(color.count) * saturationWeight * lightnessFit * hueVariety;
      };
      return score(b) - score(a);
    })[0];
  };
  const fitRole = (color, minLightness, maxLightness, boostColor) => {
    const lightness = Math.max(minLightness, Math.min(maxLightness, color.hsl.lightness));
    const saturation = boostColor && color.hsl.saturation > 0.12
      ? Math.max(0.3, Math.min(0.9, color.hsl.saturation))
      : Math.min(0.9, color.hsl.saturation);
    return hslToHex(color.hsl.hue, saturation, lightness);
  };
  const dark = chooseRole(0.34, true);
  const light = chooseRole(0.72, false);
  return {
    vibrant: fitRole(vibrant, 0.42, 0.7, true),
    dark: fitRole(dark, 0.22, 0.4, false),
    light: fitRole(light, 0.64, 0.82, false)
  };
}
