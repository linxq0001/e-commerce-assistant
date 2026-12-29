"use client";

import { useEffect } from "react";
import type { ForwarderDirectory } from "@/lib/product-selection-types";
import type { ManagedStore } from "@/lib/store-service-client";
import type { AutoSelectionWorkspaceState } from "./use-auto-selection-workspace";
import { TaskLauncherPanel } from "./task-launcher-panel";

export function TaskLauncherDrawer({
  forwarders,
  stores,
  state,
}: {
  forwarders: ForwarderDirectory | null;
  stores: ManagedStore[];
  state: AutoSelectionWorkspaceState;
}) {
  const { showLauncher, setShowLauncher } = state;

  useEffect(() => {
    if (!showLauncher) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setShowLauncher(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [showLauncher, setShowLauncher]);

  if (!showLauncher) return null;

  return (
    <div className="fixed inset-0 z-50 flex justify-end" role="dialog" aria-modal="true" aria-label="新建自动选品任务">
      <button
        type="button"
        aria-label="关闭新建任务抽屉"
        onClick={() => setShowLauncher(false)}
        className="fixed inset-0 bg-black/35 cursor-default"
      />
      <div className="relative z-10 w-full max-w-2xl h-full overflow-y-auto border-l border-[var(--border)] bg-[var(--bg-card)] shadow-2xl p-4 sm:p-5">
        <TaskLauncherPanel forwarders={forwarders} stores={stores} state={state} />
      </div>
    </div>
  );
}
