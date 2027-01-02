declare const __PAXMASTER_BUILD_ID__: string | undefined;

/**
 * Returns the build ID stamped at Vite build time (identical to SW_BUILD_ID in dist/sw.js),
 * falling back to 'dev' in unbundled/test runtimes.
 */
export function getAppBuildId(): string {
  try {
    if (typeof __PAXMASTER_BUILD_ID__ === 'string' && __PAXMASTER_BUILD_ID__.trim()) {
      return __PAXMASTER_BUILD_ID__.trim();
    }
  } catch {
    // ReferenceError when running outside Vite define replacement
  }
  return 'dev';
}
