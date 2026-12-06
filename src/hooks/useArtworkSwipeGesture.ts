import {
  type CSSProperties,
  type DragEvent,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type WheelEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  clampRubberBandDrag,
  createWheelGestureState,
  resolvePointerSwipeTrackSwitch,
  resolveWheelTrackSwitch,
  type TrackSwitchDirection,
} from "../utils/artwork-gesture";

interface DragOrigin {
  pointerId: number;
  startX: number;
  startY: number;
  startedAtMs: number;
  committed: boolean;
}

export interface ArtworkSwipeGestureResult {
  isDragging: boolean;
  dragOffsetX: number;
  switchNudgeX: number;
  pendingDirection: TrackSwitchDirection | null;
  triggerTrackSwitch: (direction: TrackSwitchDirection) => void;
  containerStyle: CSSProperties;
  handlers: {
    onKeyDown: (e: KeyboardEvent<HTMLElement>) => void;
    onWheel: (e: WheelEvent<HTMLElement>) => void;
    onPointerDown: (e: PointerEvent<HTMLElement>) => void;
    onPointerMove: (e: PointerEvent<HTMLElement>) => void;
    onPointerUp: (e: PointerEvent<HTMLElement>) => void;
    onPointerCancel: (e: PointerEvent<HTMLElement>) => void;
    onClickCapture: (e: MouseEvent<HTMLElement>) => void;
    onDragStart: (e: DragEvent<HTMLElement>) => void;
  };
}

/**
 * Provides horizontal pointer-drag/swipe, trackpad/Shift+Wheel scroll, and
 * keyboard Left/Right switching for album artwork showcases without image ghost-drags.
 */
export function useArtworkSwipeGesture(
  onSwitch: (direction: TrackSwitchDirection) => void,
): ArtworkSwipeGestureResult {
  const [dragOffsetX, setDragOffsetX] = useState(0);
  const [isDragging, setIsDragging] = useState(false);
  const [switchNudgeX, setSwitchNudgeX] = useState(0);
  const [pendingDirection, setPendingDirection] =
    useState<TrackSwitchDirection | null>(null);

  const dragOriginRef = useRef<DragOrigin | null>(null);
  const suppressClickUntilRef = useRef(0);
  const wheelStateRef = useRef(createWheelGestureState());
  const nudgeTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (nudgeTimerRef.current !== null) {
        window.clearTimeout(nudgeTimerRef.current);
      }
    };
  }, []);

  const triggerTrackSwitch = useCallback(
    (direction: TrackSwitchDirection) => {
      if (nudgeTimerRef.current !== null) {
        window.clearTimeout(nudgeTimerRef.current);
      }
      setSwitchNudgeX(direction === "next" ? -34 : 34);
      onSwitch(direction);
      nudgeTimerRef.current = window.setTimeout(() => {
        setSwitchNudgeX(0);
        nudgeTimerRef.current = null;
      }, 180);
    },
    [onSwitch],
  );

  const onWheel = useCallback(
    (e: WheelEvent<HTMLElement>) => {
      const dir = resolveWheelTrackSwitch(
        wheelStateRef.current,
        e.deltaX,
        e.deltaY,
        e.shiftKey,
        performance.now(),
      );
      if (dir) {
        triggerTrackSwitch(dir);
      }
    },
    [triggerTrackSwitch],
  );

  const onPointerDown = useCallback((e: PointerEvent<HTMLElement>) => {
    if (e.button !== 0 && e.pointerType === "mouse") return;
    if ((e.target as HTMLElement).closest("[data-no-swipe='true']")) return;
    dragOriginRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      startedAtMs: performance.now(),
      committed: false,
    };
  }, []);

  const onPointerMove = useCallback((e: PointerEvent<HTMLElement>) => {
    const origin = dragOriginRef.current;
    if (!origin || origin.pointerId !== e.pointerId) return;
    const dx = e.clientX - origin.startX;
    const dy = e.clientY - origin.startY;
    if (!origin.committed) {
      if (Math.abs(dy) > Math.abs(dx) && Math.abs(dy) > 8) {
        dragOriginRef.current = null;
        return;
      }
      if (Math.abs(dx) < 6) return;
      origin.committed = true;
      setIsDragging(true);
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // Ignore if pointer capture is unavailable
      }
    }
    setDragOffsetX(clampRubberBandDrag(dx));
    const elapsed = Math.max(1, performance.now() - origin.startedAtMs);
    setPendingDirection(resolvePointerSwipeTrackSwitch(dx, dy, dx / elapsed));
  }, []);

  const finishDrag = useCallback(
    (e: PointerEvent<HTMLElement>, cancelled: boolean) => {
      const origin = dragOriginRef.current;
      if (!origin || origin.pointerId !== e.pointerId) return;
      dragOriginRef.current = null;
      if (origin.committed) {
        suppressClickUntilRef.current = performance.now() + 260;
        try {
          if (e.currentTarget.hasPointerCapture(e.pointerId)) {
            e.currentTarget.releasePointerCapture(e.pointerId);
          }
        } catch {
          // Ignore pointer capture release errors
        }
      }
      const dx = e.clientX - origin.startX;
      const dy = e.clientY - origin.startY;
      const elapsed = Math.max(1, performance.now() - origin.startedAtMs);
      const dir =
        !cancelled && origin.committed
          ? resolvePointerSwipeTrackSwitch(dx, dy, dx / elapsed)
          : null;
      setIsDragging(false);
      setDragOffsetX(0);
      setPendingDirection(null);
      if (dir) {
        triggerTrackSwitch(dir);
      }
    },
    [triggerTrackSwitch],
  );

  const onPointerUp = useCallback(
    (e: PointerEvent<HTMLElement>) => finishDrag(e, false),
    [finishDrag],
  );

  const onPointerCancel = useCallback(
    (e: PointerEvent<HTMLElement>) => finishDrag(e, true),
    [finishDrag],
  );

  const onClickCapture = useCallback((e: MouseEvent<HTMLElement>) => {
    if (performance.now() < suppressClickUntilRef.current) {
      e.preventDefault();
      e.stopPropagation();
    }
  }, []);

  const onKeyDown = useCallback(
    (e: KeyboardEvent<HTMLElement>) => {
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        e.stopPropagation();
        triggerTrackSwitch("previous");
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        e.stopPropagation();
        triggerTrackSwitch("next");
      }
    },
    [triggerTrackSwitch],
  );

  const onDragStart = useCallback((e: DragEvent<HTMLElement>) => {
    e.preventDefault();
  }, []);

  const effectiveTranslateX = isDragging ? dragOffsetX : switchNudgeX;
  const containerStyle: CSSProperties = {
    transform: `translate3d(${effectiveTranslateX}px, 0, 0) rotate(${(effectiveTranslateX * 0.032).toFixed(2)}deg) scale(${switchNudgeX !== 0 ? 0.97 : 1})`,
    opacity: isDragging
      ? Math.max(0.72, 1 - Math.abs(dragOffsetX) / 360)
      : switchNudgeX !== 0
        ? 0.78
        : 1,
    transition: isDragging
      ? "none"
      : "transform 260ms cubic-bezier(0.22, 1, 0.36, 1), opacity 220ms ease",
    touchAction: "pan-y",
  };

  return {
    isDragging,
    dragOffsetX,
    switchNudgeX,
    pendingDirection,
    triggerTrackSwitch,
    containerStyle,
    handlers: {
      onKeyDown,
      onWheel,
      onPointerDown,
      onPointerMove,
      onPointerUp,
      onPointerCancel,
      onClickCapture,
      onDragStart,
    },
  };
}
