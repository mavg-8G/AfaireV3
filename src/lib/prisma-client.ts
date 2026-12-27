import { PrismaClient } from "../generated/prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";

export function createPrismaClient() {
  return new PrismaClient({
    adapter: new PrismaPg({
      connectionString: process.env.DATABASE_URL,
      connectionTimeoutMillis: 5_000,
      // Prisma 7's adapter reads timestamptz values as if the session used UTC.
      onConnect: async (connection) => {
        await connection.query("SET TIME ZONE 'UTC'");
      },
    }),
  });
}
