import { prisma8 } from "@/lib/prisma8";
import { heartbeatHealthy, HEARTBEAT_MAX_AGE_MS } from "@/lib/operations";
export const dynamic = "force-dynamic";
export async function GET() {
  const headers = { "Cache-Control": "no-store" };
  try {
    const heartbeat = await prisma8.orm.public.WorkerHeartbeat.whereUnique({ id: "daily-planner" }).first();
    const healthy = heartbeatHealthy(heartbeat);
    return Response.json({ status: healthy ? "ok" : "stale", worker: "daily-planner", updatedAt: heartbeat?.updatedAt ?? null, maxAgeMs: HEARTBEAT_MAX_AGE_MS }, { status: healthy ? 200 : 503, headers });
  } catch { return Response.json({ status: "unavailable" }, { status: 503, headers }); }
}
