// Fullscreen helpers shared by the menu and the HUD (with the webkit prefix for older iOS).

export const isFullscreen = () => !!(document.fullscreenElement || document.webkitFullscreenElement);

/** Enter fullscreen and ask for landscape. Must be called from a user gesture. */
export async function enterFullscreen() {
  const root = document.documentElement;
  try {
    await (root.requestFullscreen || root.webkitRequestFullscreen)?.call(root);
    await screen.orientation?.lock?.('landscape');
  } catch {
    // Not supported or refused: the game still works windowed.
  }
}

export async function toggleFullscreen() {
  if (!isFullscreen()) return enterFullscreen();
  try {
    await (document.exitFullscreen || document.webkitExitFullscreen)?.call(document);
  } catch {
    // ignore
  }
}

/** Call `callback` whenever fullscreen turns on or off. Returns an unsubscribe function. */
export function onFullscreenChange(callback) {
  document.addEventListener('fullscreenchange', callback);
  document.addEventListener('webkitfullscreenchange', callback);
  return () => {
    document.removeEventListener('fullscreenchange', callback);
    document.removeEventListener('webkitfullscreenchange', callback);
  };
}
