import { prisma8 } from "@/lib/prisma8";
export const dynamic = "force-dynamic";
export async function GET() {
  const headers = { "Cache-Control": "no-store" };
  try {
    await prisma8.query(prisma8.raw.sql`SELECT 1 AS ok`.returnsRow({ ok: "pg/int4@1" }).build());
    return Response.json({ status: "ok" }, { headers });
  } catch {
    return Response.json({ status: "unavailable" }, { status: 503, headers });
  }
}
