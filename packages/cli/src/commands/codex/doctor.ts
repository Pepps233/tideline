/**
 * Best-effort check that the Tideline proxy is reachable at the configured
 * base URL. This is a lightweight liveness probe, not a hard requirement —
 * the proxy is typically started separately (`tideline-proxy`), so `doctor`
 * treats an unreachable proxy as a warning rather than a failure.
 */
export async function checkProxyReachable(
  baseUrl: string,
): Promise<{ ok: boolean; detail: string }> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 1500);

  try {
    const response = await fetch(baseUrl, {
      method: "GET",
      signal: controller.signal,
    });

    return {
      detail: `${baseUrl} responded with HTTP ${response.status}`,
      ok: true,
    };
  } catch (error) {
    return {
      detail: `${baseUrl} is not reachable (${
        error instanceof Error ? error.message : String(error)
      }). Start it with \`tideline-proxy\`.`,
      ok: false,
    };
  } finally {
    clearTimeout(timeout);
  }
}
