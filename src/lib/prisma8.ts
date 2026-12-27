import postgres from "@prisma/orm-postgres/runtime";
import { contractFromJson } from "@prisma/orm-postgres/static";
import type { Contract } from "../generated/prisma8/contract";
import contractJson from "../generated/prisma8/contract.json";

function createPrisma8Client() {
  return postgres({
    contract: contractFromJson<Contract>(contractJson),
    url: process.env.DATABASE_URL,
    poolOptions: { connectionTimeoutMillis: 5_000 },
  });
}

const globalForPrisma = globalThis as typeof globalThis & {
  prisma8?: ReturnType<typeof createPrisma8Client>;
};

export const prisma8 = globalForPrisma.prisma8 ?? createPrisma8Client();

if (process.env.NODE_ENV !== "production") {
  globalForPrisma.prisma8 = prisma8;
}
