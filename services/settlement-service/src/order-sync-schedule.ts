const dayMs = 24 * 60 * 60_000;

// 北京时间 03:00 对应前一天 19:00 UTC。
export function latestOrderSyncSlot(now: Date): number {
  const slot = new Date(now).setUTCHours(19, 0, 0, 0);
  return slot > now.getTime() ? slot - dayMs : slot;
}

export function nextOrderSyncAt(now: Date): string {
  return new Date(latestOrderSyncSlot(now) + dayMs).toISOString();
}
