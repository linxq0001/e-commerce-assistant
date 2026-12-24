"use client";

import { useSyncExternalStore } from "react";

let pendingCount = 0;
const listeners = new Set<() => void>();

export function notifyNavigationPending(delta: 1 | -1) {
  pendingCount = Math.max(0, pendingCount + delta);
  for (const listener of listeners) {
    listener();
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function RouteTransitionBar() {
  const active = useSyncExternalStore(
    subscribe,
    () => pendingCount > 0,
    () => false,
  );

  if (!active) return null;

  return (
    <div
      aria-hidden="true"
      className="pointer-events-none fixed inset-x-0 top-12 z-50 h-0.5 overflow-hidden bg-transparent"
    >
      <div className="animate-nav-progress h-full w-1/2 rounded-r-full bg-[var(--accent-primary)] shadow-[0_0_8px_var(--accent-primary)]" />
    </div>
  );
}
