/**
 * Pure WebSocket URL derivation helpers (zero DOM/Vite globals so unit tests can import directly).
 * Converts:
 *   http://localhost:4000         -> ws://localhost:4000/ws?matchId=...&since=...
 *   https://krikbuzz.up.railway.app -> wss://krikbuzz.up.railway.app/ws?matchId=...&since=...
 */
export function deriveWsBaseUrl(apiBaseUrl: string): string {
  const normalized = apiBaseUrl.trim().replace(/\/+$/, '');
  if (normalized.startsWith('https://')) {
    return normalized.replace(/^https:\/\//, 'wss://');
  }
  if (normalized.startsWith('http://')) {
    return normalized.replace(/^http:\/\//, 'ws://');
  }
  return normalized;
}

export function buildMatchWsUrl(apiBaseUrl: string, matchId: string, since: number): string {
  const wsBase = deriveWsBaseUrl(apiBaseUrl);
  const safeSince = Number.isFinite(since) && since > 0 ? Math.floor(since) : 0;
  return `${wsBase}/ws?matchId=${encodeURIComponent(matchId)}&since=${safeSince}`;
}
