import { z } from "zod";
import type { EventStatus, HabitOccurrence, Prisma } from "../generated/prisma/client";
import { setEventStatus } from "./calendar";
import { DateSchema, TimeSchema } from "./definitions";
import { combineLocalDateTime, dateOnly, formatTime, ymdInZone } from "./time";
import { DomainError } from "./transaction";

export const habitHistoryResults = {
  FULL: "Sesión completa",
  MINIMAL: "Sesión mínima",
  SKIPPED: "Omitida",
  PENDING: "Sin completar",
} as const;

const historyInput = z.object({
  result: z.enum(["FULL", "MINIMAL", "SKIPPED", "PENDING"]),
  time: z.union([z.literal(""), TimeSchema]),
  minutes: z.union([z.literal("").transform(() => null), z.string().regex(/^\d{1,3}$/).transform(Number).pipe(z.number().int().min(1).max(480))]),
});

export function habitHistoryVersion(occurrence: (Pick<HabitOccurrence, "id" | "status" | "historyUpdatedAt"> & { event: { id: string; updatedAt: Date } | null }) | null) {
  return occurrence ? [occurrence.id, occurrence.status, occurrence.historyUpdatedAt?.getTime(), occurrence.event?.id, occurrence.event?.updatedAt.getTime()].join("/") : "";
}

export async function saveHabitSession(
  tx: Prisma.TransactionClient,
  userId: string,
  timezone: string,
  habitId: string,
  day: string,
  version: string,
  formData: FormData,
  now = new Date(),
) {
  const parsed = historyInput.safeParse({ result: formData.get("result"), time: formData.get("time") ?? "", minutes: formData.get("minutes") ?? "" });
  if (!parsed.success || !DateSchema.safeParse(day).success || day > ymdInZone(now, timezone)) {
    throw new DomainError("Revisa la fecha, la hora y los minutos de la sesión.");
  }
  const habit = await tx.habit.findFirst({ where: { id: habitId, userId } });
  if (!habit) throw new DomainError("Hábito no encontrado.");
  if (day < ymdInZone(habit.createdAt, timezone)) throw new DomainError("Elige una fecha a partir de la creación del hábito.");
  const date = dateOnly(day);
  const occurrence = await tx.habitOccurrence.findUnique({
    where: { habitId_date: { habitId, date } },
    include: { event: true },
  });
  if (habitHistoryVersion(occurrence) !== version) throw new DomainError("La sesión cambió. Actualiza el historial antes de guardar.");
  if (habit.archived && !occurrence) throw new DomainError("Hábito no encontrado.");

  const { result, time, minutes } = parsed.data;
  const event = occurrence?.event;
  const minimal = result === "MINIMAL";
  if (minimal && !habit.minimumVersion && !(event?.minimal ?? occurrence?.minimal)) throw new DomainError("Este hábito no tiene una versión mínima.");
  const status: EventStatus = result === "FULL" || minimal ? "DONE" : result;
  const actualMinutes = status === "DONE" ? minutes : null;
  let actualStart: Date | null = null;
  if (status === "DONE" && time) {
    const previousStart = event?.startedAt ?? occurrence?.actualStartedAt;
    try {
      actualStart = previousStart && formatTime(previousStart, timezone) === time
        ? previousStart
        : combineLocalDateTime(previousStart ? ymdInZone(previousStart, timezone) : day, time, timezone);
    } catch (error) {
      throw new DomainError(error instanceof Error ? error.message : "Horario inválido.");
    }
    if (actualStart.getTime() + (actualMinutes ?? 0) * 60_000 > now.getTime()) {
      throw new DomainError("La sesión no puede terminar en el futuro.");
    }
  }
  if (!occurrence && status === "PENDING") return;
  if (event) {
    if (event.status !== status) await setEventStatus(tx, userId, event.id, status, { now });
    await tx.event.update({ where: { id: event.id }, data: { startedAt: actualStart, actualMinutes, minimal } });
  }
  // Sessions without a calendar block live only in the habit history.
  const data = {
    status,
    actualStartedAt: event ? null : actualStart,
    actualMinutes: event ? null : actualMinutes,
    minimal: event ? false : minimal,
    historyUpdatedAt: new Date(Math.max(now.getTime(), (occurrence?.historyUpdatedAt?.getTime() ?? 0) + 1)),
  };
  await tx.habitOccurrence.upsert({
    where: { habitId_date: { habitId, date } },
    create: { userId, habitId, date, ...data },
    update: data,
  });
}
