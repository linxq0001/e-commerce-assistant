"use client";

import { useEffect, useRef } from "react";
import { useQuery, type QueryKey } from "@tanstack/react-query";

export interface UseActiveTaskQueryOptions<TData> {
  queryKey: QueryKey;
  queryFn: () => Promise<TData>;
  /** Return `true` while the task/resource is still active and needs polling. */
  isActive: (data: TData | undefined) => boolean;
  /** Polling interval in ms while `isActive` returns `true`. Default: 3000ms. */
  intervalMs?: number;
  /** Enable/disable polling externally (e.g. when no active task exists). */
  enabled?: boolean;
  /** Fired exactly once when `isActive` transitions from `true` -> `false`. */
  onTerminalTransition?: (data: TData) => void;
}

/**
 * Polls lightweight JSON status via TanStack Query ONLY while active and
 * tab is visible (`refetchIntervalInBackground: false`), firing
 * `onTerminalTransition` once upon reaching a terminal state.
 */
export function useActiveTaskQuery<TData>({
  queryKey,
  queryFn,
  isActive,
  intervalMs = 3_000,
  enabled = true,
  onTerminalTransition,
}: UseActiveTaskQueryOptions<TData>) {
  const wasActiveRef = useRef(false);
  const onTransitionRef = useRef(onTerminalTransition);

  useEffect(() => {
    onTransitionRef.current = onTerminalTransition;
  }, [onTerminalTransition]);

  const query = useQuery({
    queryKey,
    queryFn,
    enabled,
    refetchInterval: (q) => (isActive(q.state.data) ? intervalMs : false),
    refetchIntervalInBackground: false,
  });

  const activeNow = isActive(query.data);

  useEffect(() => {
    if (activeNow) {
      wasActiveRef.current = true;
      return;
    }
    if (wasActiveRef.current && query.data !== undefined) {
      wasActiveRef.current = false;
      onTransitionRef.current?.(query.data);
    }
  }, [activeNow, query.data]);

  return query;
}
