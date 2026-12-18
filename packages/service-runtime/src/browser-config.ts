export const DEFAULT_PINNED_CHROMIUM_VERSION = "145.0.7632.109.2";

/**
 * Returns the pinned CloakBrowser Chromium version, allowing override via
 * CLOAK_BROWSER_VERSION without changing code across multiple services.
 */
export function resolvePinnedChromiumVersion(
  environment: NodeJS.ProcessEnv = process.env,
): string {
  const configured = environment.CLOAK_BROWSER_VERSION?.trim();
  return configured ? configured : DEFAULT_PINNED_CHROMIUM_VERSION;
}
