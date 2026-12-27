import { prisma8 } from "./prisma8";

export const HEARTBEAT_MAX_AGE_MS = 5 * 60_000;
export function heartbeatHealthy(heartbeat: { updatedAt: Date } | null, now = new Date()) {
  return Boolean(heartbeat && now.getTime() - heartbeat.updatedAt.getTime() <= HEARTBEAT_MAX_AGE_MS);
}
export async function operationMetrics(userId: string, now = new Date()) {
  const since = new Date(now.getTime() - 30 * 86400_000);
  const plans = prisma8.orm.public.DayPlan.where({ userId }).where((plan) => plan.generatedAt.gte(since));
  const [daysResult, blockedDaysResult, generations, push] = await Promise.all([
    plans.where((plan) => plan.generationCount.gt(0)).aggregate((agg) => ({ count: agg.count() })),
    plans.where((plan) => plan.generationCount.gt(0)).where((plan) => plan.unscheduledTaskCount.gt(0)).aggregate((agg) => ({ count: agg.count() })),
    plans.aggregate((agg) => ({ count: agg.sum("generationCount"), totalMs: agg.sum("generationTotalMs") })),
    prisma8.orm.public.WorkerRun.where({ userId, kind: "PUSH" }).where((run) => run.attemptedAt.gte(since))
      .aggregate((agg) => ({ sent: agg.sum("pushSent"), failed: agg.sum("pushFailed"), expired: agg.sum("pushExpired") })),
  ]);
  const days = daysResult.count;
  const blockedDays = blockedDaysResult.count;
  const generationCount = generations.count ?? 0;
  const pushFailed = (push.failed ?? 0) + (push.expired ?? 0);
  const pushAttempts = (push.sent ?? 0) + pushFailed;
  return { days, blockedDays, blockedDaysPercent: days ? blockedDays / days * 100 : null, generationCount, averageGenerationMs: generationCount ? (generations.totalMs ?? 0) / generationCount : null, pushAttempts, pushFailed, pushFailurePercent: pushAttempts ? pushFailed / pushAttempts * 100 : null };
}
