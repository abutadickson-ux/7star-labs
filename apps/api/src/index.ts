import { createApp } from './app.ts';
import type { AppEnv } from './env.ts';
import { processDueBroadcastDispatches, runDueBroadcastAutomations } from './services/broadcastService.ts';
import { runHealthWatchdog } from './services/healthWatchdogService.ts';
import { processDueOutboxEvents } from './services/outboxWorker.ts';
import { runScheduledDailyOwnerMoneyPulses } from './services/revenueVisibilityService.ts';
import { processDueWhatsAppIngressQueue } from './services/whatsappEdgeIngressService.ts';

const app = createApp();

export default {
  fetch(request: Request, env: AppEnv, ctx: ExecutionContext): Promise<Response> | Response {
    return app.fetch(request, env, ctx);
  },

  scheduled(_controller: ScheduledController, env: AppEnv, ctx: ExecutionContext): void {
    ctx.waitUntil(
      Promise.allSettled([
        processDueOutboxEvents(env, { limit: 60 }),
        processDueWhatsAppIngressQueue(env, { limit: 60 }),
        processDueBroadcastDispatches(env, { limit: 40 }),
        runDueBroadcastAutomations(env),
        runHealthWatchdog(env),
        runScheduledDailyOwnerMoneyPulses(env),
      ])
    );
  },
};
