/**
 * In-process keyed mutex lock manager for Mac local browser profiles and store sessions.
 * Ensures only one job touches a given Chromium user-data-dir or Ziniao store at a time.
 */
export class KeyedMutex {
  private readonly tails = new Map<string, Promise<void>>();

  async runExclusive<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const normalizedKey = key.trim() || "default";
    const previous = this.tails.get(normalizedKey) ?? Promise.resolve();

    let releaseCurrent!: () => void;
    const current = new Promise<void>((resolve) => {
      releaseCurrent = resolve;
    });

    const tail = previous.then(() => current);
    this.tails.set(normalizedKey, tail);

    await previous;
    try {
      return await fn();
    } finally {
      releaseCurrent();
      if (this.tails.get(normalizedKey) === tail) {
        this.tails.delete(normalizedKey);
      }
    }
  }

  isLocked(key: string): boolean {
    const normalizedKey = key.trim() || "default";
    return this.tails.has(normalizedKey);
  }

  activeKeys(): string[] {
    return Array.from(this.tails.keys());
  }
}
