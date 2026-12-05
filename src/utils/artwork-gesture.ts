export type TrackSwitchDirection = "previous" | "next";

export const SWIPE_COMMIT_PX = 48;
export const WHEEL_COMMIT_PX = 40;
export const GESTURE_COOLDOWN_MS = 520;
export const WHEEL_RESET_GAP_MS = 180;

/**
 * Applies smooth rubber-band resistance beyond `maxSoft` px during an active drag
 * so over-pulling feels responsive without pushing the cover off-screen.
 */
export function clampRubberBandDrag(dx: number, maxSoft = 100): number {
  const sign = dx < 0 ? -1 : 1;
  const abs = Math.abs(dx);
  if (abs <= maxSoft) return dx;
  return sign * (maxSoft + (abs - maxSoft) * 0.28);
}

/**
 * Resolves a completed horizontal swipe on the artwork showcase:
 * - Dragging left (`dx < 0`) switches to `"next"`.
 * - Dragging right (`dx > 0`) switches to `"previous"`.
 */
export function resolvePointerSwipeTrackSwitch(
  dx: number,
  dy: number,
  velocityPxPerMs = 0,
): TrackSwitchDirection | null {
  if (Math.abs(dx) < Math.abs(dy) * 1.1) {
    return null;
  }
  const fastFlick = Math.abs(dx) >= 24 && Math.abs(velocityPxPerMs) >= 0.45;
  if (dx <= -SWIPE_COMMIT_PX || (fastFlick && dx < 0)) {
    return "next";
  }
  if (dx >= SWIPE_COMMIT_PX || (fastFlick && dx > 0)) {
    return "previous";
  }
  return null;
}

export interface WheelGestureState {
  accumX: number;
  lastEventAtMs: number;
  cooldownUntilMs: number;
}

export function createWheelGestureState(): WheelGestureState {
  return { accumX: 0, lastEventAtMs: 0, cooldownUntilMs: 0 };
}

/**
 * Evaluates a `wheel` event on the artwork surface with inertia cooldown gating
 * so a single horizontal trackpad flick or `Shift + Wheel` switches only one song.
 */
export function resolveWheelTrackSwitch(
  state: WheelGestureState,
  deltaX: number,
  deltaY: number,
  shiftKey: boolean,
  nowMs: number,
): TrackSwitchDirection | null {
  if (nowMs < state.cooldownUntilMs) {
    return null;
  }

  const horizontalDelta =
    shiftKey && Math.abs(deltaY) > Math.abs(deltaX)
      ? deltaY
      : Math.abs(deltaX) >= Math.abs(deltaY) * 0.85
        ? deltaX
        : 0;

  if (Math.abs(horizontalDelta) < 1) {
    return null;
  }

  if (nowMs - state.lastEventAtMs > WHEEL_RESET_GAP_MS) {
    state.accumX = 0;
  }
  state.lastEventAtMs = nowMs;
  state.accumX += horizontalDelta;

  if (state.accumX >= WHEEL_COMMIT_PX) {
    state.accumX = 0;
    state.cooldownUntilMs = nowMs + GESTURE_COOLDOWN_MS;
    return "next";
  }
  if (state.accumX <= -WHEEL_COMMIT_PX) {
    state.accumX = 0;
    state.cooldownUntilMs = nowMs + GESTURE_COOLDOWN_MS;
    return "previous";
  }
  return null;
}
