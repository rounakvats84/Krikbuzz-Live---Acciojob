import type { ConnectionStatus, WsFrame } from '../types';
import { buildMatchWsUrl } from '../utils/wsUrl';
import { getWsBaseUrl } from './client';

export { buildMatchWsUrl };

export interface MatchWsManagerOptions {
  matchId: string;
  getLastSeq: () => number;
  onStatusChange: (status: ConnectionStatus) => void;
  onFrame: (frame: WsFrame, meta: { isReconnectReplay: boolean }) => void;
  onReconnectedSyncComplete?: (syncedCount: number) => void;
  onConnected?: () => void;
}

/**
 * Raw WebSocket auto-reconnect manager with:
 * - Immediate browser `offline` / `online` event handling (avoids 30s half-open TCP hangs)
 * - Exponential backoff with jitter
 * - `since=${lastSeq}` catch-up replay & "Back online · X balls synced" reporting
 */
export class MatchWsManager {
  private ws: WebSocket | null = null;
  private closedByClient = false;
  private reconnectAttempt = 0;
  private reconnectTimer: number | null = null;
  private syncQuietTimer: number | null = null;
  private syncExpireTimer: number | null = null;
  private hasConnectedBefore = false;
  private isReconnectSession = false;
  private replayedBallCount = 0;
  private options: MatchWsManagerOptions;

  private readonly handleBrowserOffline = () => {
    if (this.closedByClient) return;
    this.options.onStatusChange('reconnecting');
    this.clearTimers();
    this.teardownSocket();
  };

  private readonly handleBrowserOnline = () => {
    if (this.closedByClient) return;
    this.reconnectAttempt = 0;
    this.clearTimers();
    this.teardownSocket();
    this.openSocket();
  };

  constructor(options: MatchWsManagerOptions) {
    this.options = options;
  }

  connect(): void {
    this.closedByClient = false;
    window.addEventListener('offline', this.handleBrowserOffline);
    window.addEventListener('online', this.handleBrowserOnline);
    this.openSocket();
  }

  disconnect(): void {
    this.closedByClient = true;
    window.removeEventListener('offline', this.handleBrowserOffline);
    window.removeEventListener('online', this.handleBrowserOnline);
    this.clearTimers();
    this.teardownSocket();
    this.options.onStatusChange('disconnected');
  }

  private clearTimers(): void {
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.syncQuietTimer !== null) {
      window.clearTimeout(this.syncQuietTimer);
      this.syncQuietTimer = null;
    }
    if (this.syncExpireTimer !== null) {
      window.clearTimeout(this.syncExpireTimer);
      this.syncExpireTimer = null;
    }
  }

  private teardownSocket(): void {
    if (this.ws) {
      const s = this.ws;
      this.ws = null;
      s.onopen = null;
      s.onmessage = null;
      s.onclose = null;
      s.onerror = null;
      try {
        s.close(1000, 'Client reconnect');
      } catch {
        // ignore close errors on dead socket
      }
    }
  }

  private scheduleReconnect(): void {
    if (this.closedByClient) return;
    if (this.reconnectTimer !== null) return;

    this.options.onStatusChange('reconnecting');
    const baseDelay = Math.min(500 * Math.pow(2, this.reconnectAttempt), 8000);
    const jitter = Math.floor(Math.random() * 250);
    this.reconnectAttempt += 1;

    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      this.openSocket();
    }, baseDelay + jitter);
  }

  private openSocket(): void {
    if (this.closedByClient) return;

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      this.options.onStatusChange('reconnecting');
      return;
    }

    this.teardownSocket();

    const since = this.options.getLastSeq();
    const wsUrl = buildMatchWsUrl(getWsBaseUrl(), this.options.matchId, since);
    this.options.onStatusChange(this.hasConnectedBefore ? 'reconnecting' : 'connecting');

    let socket: WebSocket;
    try {
      socket = new WebSocket(wsUrl);
    } catch {
      this.scheduleReconnect();
      return;
    }
    this.ws = socket;

    socket.onopen = () => {
      if (this.closedByClient || this.ws !== socket) {
        socket.close();
        return;
      }
      this.isReconnectSession = this.hasConnectedBefore;
      this.hasConnectedBefore = true;
      this.reconnectAttempt = 0;
      this.replayedBallCount = 0;
      this.options.onStatusChange('live');
      this.options.onConnected?.();

      // If 0 missed balls arrive within 1.2s after reconnect, exit reconnect-burst mode
      if (this.isReconnectSession) {
        this.syncExpireTimer = window.setTimeout(() => {
          if (this.isReconnectSession && this.replayedBallCount === 0) {
            this.isReconnectSession = false;
          }
          this.syncExpireTimer = null;
        }, 1200);
      }
    };

    socket.onmessage = (event) => {
      if (this.ws !== socket) return;
      try {
        const frame = JSON.parse(String(event.data)) as WsFrame;
        if (this.isReconnectSession && frame.type === 'ball') {
          this.replayedBallCount += 1;
          if (this.syncQuietTimer !== null) {
            window.clearTimeout(this.syncQuietTimer);
          }
          // After rapid catch-up burst settles (~250ms), notify UI with synced pill
          this.syncQuietTimer = window.setTimeout(() => {
            if (this.isReconnectSession && this.replayedBallCount > 0) {
              this.options.onReconnectedSyncComplete?.(this.replayedBallCount);
            }
            this.isReconnectSession = false;
            this.replayedBallCount = 0;
            this.syncQuietTimer = null;
          }, 250);
        }

        this.options.onFrame(frame, { isReconnectReplay: this.isReconnectSession });
      } catch {
        // Ignore malformed frame
      }
    };

    socket.onerror = () => {
      // onclose handles reconnect cleanly
    };

    socket.onclose = () => {
      if (this.closedByClient || this.ws !== socket) return;
      this.ws = null;
      this.scheduleReconnect();
    };
  }
}
