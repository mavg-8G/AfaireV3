import { createHash } from "node:crypto";
import { prisma8 } from "./prisma8";
import { isIP } from "node:net";

export async function allowClientAttempt(address: string | undefined, kind: "login" | "signup" | "password") {
  if (process.env.TRUST_PROXY !== "true") return true;
  // Only the supplied reverse proxy may set this header; it overwrites client input.
  if (!address || !isIP(address)) return false;
  return allowAttempt(`client:${kind}:${address}`, kind === "login" ? 40 : 10);
}

export async function allowAttempt(identity: string, limit = 10) {
  const key = createHash("sha256").update(identity).digest("hex");
  const now = new Date();
  const timestamp = now.toISOString();
  const expiresAt = new Date(now.getTime() + 15 * 60_000).toISOString();
  const rows = await prisma8.query(prisma8.raw.sql`
    INSERT INTO "AccessAttempt" (key, count, "expiresAt") VALUES (${key}, 1, ${expiresAt}::timestamptz)
    ON CONFLICT (key) DO UPDATE SET count = CASE WHEN "AccessAttempt"."expiresAt" < ${timestamp}::timestamptz THEN 1 ELSE "AccessAttempt".count + 1 END,
    "expiresAt" = CASE WHEN "AccessAttempt"."expiresAt" < ${timestamp}::timestamptz THEN EXCLUDED."expiresAt" ELSE "AccessAttempt"."expiresAt" END
    RETURNING count`.returnsRow({ count: "pg/int4@1" }).build());
  return rows[0].count <= limit;
}
