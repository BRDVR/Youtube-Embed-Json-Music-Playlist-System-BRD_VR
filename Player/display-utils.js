export function formatTime(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const totalSeconds = Math.floor(seconds);
  const minutes = Math.floor(totalSeconds / 60);
  const remainingSeconds = totalSeconds % 60;
  const hours = Math.floor(minutes / 60);
  if (hours) return hours + ":" + String(minutes % 60).padStart(2, "0") + ":" + String(remainingSeconds).padStart(2, "0");
  return minutes + ":" + String(remainingSeconds).padStart(2, "0");
}

export function thumbnailUrl(videoId) {
  return "https://i.ytimg.com/vi/" + videoId + "/hqdefault.jpg";
}
