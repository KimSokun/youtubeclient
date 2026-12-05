import { type RefObject, useEffect } from "react";

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(",");

/**
 * Provides full modal keyboard accessibility (WCAG 2.2 SC 2.1.1 / 2.4.3 & Apple HIG):
 * moves focus into the dialog on open, traps Tab / Shift+Tab inside the container,
 * optionally closes on Escape, and restores focus to the prior trigger on unmount.
 */
export function useDialogA11y(
  containerRef: RefObject<HTMLElement | null>,
  onEscape?: () => void,
  escapeDisabled = false,
  enabled = true,
): void {
  useEffect(() => {
    if (!enabled) return;
    const container = containerRef.current;
    const rootNode = container?.getRootNode();
    const shadowActive =
      rootNode instanceof ShadowRoot ? rootNode.activeElement : null;
    const previousFocused =
      shadowActive instanceof HTMLElement
        ? shadowActive
        : document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null;

    if (container) {
      const firstFocusable =
        container.querySelector<HTMLElement>(FOCUSABLE_SELECTOR);
      const target = firstFocusable ?? container;
      window.requestAnimationFrame(() => {
        target.focus({ preventScroll: true });
      });
    }

    return () => {
      if (previousFocused && previousFocused.isConnected) {
        previousFocused.focus({ preventScroll: true });
      }
    };
  }, [containerRef, enabled]);

  useEffect(() => {
    if (!enabled) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const container = containerRef.current;
      if (!container) return;

      if (e.key === "Escape" && !escapeDisabled && onEscape) {
        e.preventDefault();
        e.stopPropagation();
        onEscape();
        return;
      }

      if (e.key !== "Tab") return;
      const focusables = Array.from(
        container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
      ).filter(
        (el) => el.getClientRects().length > 0 || el === document.activeElement,
      );

      if (focusables.length === 0) {
        e.preventDefault();
        container.focus();
        return;
      }

      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      // Support Shadow DOM activeElement lookup
      const rootNode = container.getRootNode();
      const active =
        rootNode instanceof ShadowRoot
          ? rootNode.activeElement
          : document.activeElement;

      if (e.shiftKey) {
        if (!active || active === first || !container.contains(active)) {
          e.preventDefault();
          last?.focus();
        }
      } else if (!active || active === last || !container.contains(active)) {
        e.preventDefault();
        first?.focus();
      }
    };

    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [containerRef, onEscape, escapeDisabled, enabled]);
}
