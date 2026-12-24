import { env } from '../config/env.js';
import { redis } from '../config/redis.js';
import type { WsHub } from '../ws/wsHub.js';
import { processDelivery } from './ballProcessor.js';

const LEADER_KEY = 'krikbuzz:leader:demo-simulator';

const RENEW_OR_ACQUIRE_LEADER_LUA = `
local current = redis.call('GET', KEYS[1])
if (not current) or (current == ARGV[1]) then
  redis.call('SET', KEYS[1], ARGV[1], 'PX', ARGV[2])
  return 1
end
return 0
`;

export class DemoSimulator {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private ticking = false;
  private wsHub: WsHub;
  private tickMs: number;
  private instanceId: string;

  constructor(params: { wsHub: WsHub; tickMs?: number; instanceId?: string }) {
    this.wsHub = params.wsHub;
    this.tickMs = params.tickMs ?? env.DEMO_TICK_MS;
    this.instanceId = params.instanceId ?? env.INSTANCE_ID;
  }

  isRunning(): boolean {
    return this.running;
  }

  start(): void {
    if (this.running) return;
    this.running = true;

    const scheduleNext = (delayMs: number) => {
      if (!this.running) return;
      this.timer = setTimeout(async () => {
        const startedAt = Date.now();
        await this.tickOnce();
        const elapsed = Date.now() - startedAt;
        scheduleNext(Math.max(50, this.tickMs - elapsed));
      }, delayMs);
      this.timer.unref?.();
    };

    // Kick off drift-compensated 3-second cadence
    scheduleNext(this.tickMs);
  }

  async stop(): Promise<void> {
    this.running = false;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    try {
      const current = await redis.get(LEADER_KEY);
      if (current === this.instanceId) {
        await redis.del(LEADER_KEY);
      }
    } catch {
      // ignore on shutdown
    }
  }

  private async tryAcquireLeaderLease(): Promise<boolean> {
    try {
      const leaseMs = Math.max(this.tickMs * 2 + 1000, 7000);
      const granted = await redis.eval(
        RENEW_OR_ACQUIRE_LEADER_LUA,
        1,
        LEADER_KEY,
        this.instanceId,
        String(leaseMs)
      );
      return Number(granted) === 1;
    } catch {
      // If Redis is temporarily unreachable, let configured primary instance keep ticking
      return true;
    }
  }

  async tickOnce(): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      const isLeader = await this.tryAcquireLeaderLease();
      if (!isLeader) return;

      await processDelivery({
        matchId: 'demo',
        wsHub: this.wsHub,
      });
    } catch (err) {
      console.error('[demo-simulator] Tick error:', (err as Error).message);
    } finally {
      this.ticking = false;
    }
  }
}
