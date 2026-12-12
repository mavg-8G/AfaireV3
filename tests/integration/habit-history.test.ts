import "dotenv/config";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { moveEventTo } from "../../src/lib/calendar";
import { habitHistoryVersion, saveHabitSession } from "../../src/lib/habit-history";
import { generateDay } from "../../src/lib/planner";
import { prisma } from "../../src/lib/prisma";
import { dateOnly } from "../../src/lib/time";
import { withUserLock } from "../../src/lib/transaction";

const accounts: string[] = [];
const day = "2030-04-15";
const now = new Date(`${day}T18:00:00Z`);

async function account() {
  const user = await prisma.user.create({ data: {
    name: "Habit history", email: `${randomUUID()}@test.invalid`, passwordHash: "unused", timezone: "UTC", bufferMinutes: 0,
  } });
  accounts.push(user.id);
  return user;
}

function session(result: string, time = "", minutes = "") {
  const form = new FormData();
  form.set("result", result);
  form.set("time", time);
  form.set("minutes", minutes);
  return form;
}

after(async () => {
  await prisma.event.deleteMany({ where: { userId: { in: accounts } } });
  await prisma.habitOccurrence.deleteMany({ where: { userId: { in: accounts } } });
  await prisma.user.deleteMany({ where: { id: { in: accounts } } });
  await prisma.$disconnect();
});

test("records and corrects an unplanned habit without creating a calendar block", async () => {
  const user = await account();
  const other = await account();
  const habit = await prisma.habit.create({ data: {
    userId: user.id, title: "Walk", daysOfWeek: [1], durationMinutes: 20, minimumVersion: "Walk outside", createdAt: dateOnly(day),
  } });
  const save = (userId: string, date: string, version: string, form: FormData) =>
    withUserLock(userId, tx => saveHabitSession(tx, userId, "UTC", habit.id, date, version, form, now));
  const read = () => prisma.habitOccurrence.findUniqueOrThrow({ where: { habitId_date: { habitId: habit.id, date: dateOnly(day) } }, include: { event: true } });
  await assert.rejects(save(other.id, day, "", session("FULL")), /Hábito no encontrado/);
  await assert.rejects(save(user.id, "2030-04-16", "", session("FULL")), /Revisa la fecha/);
  await assert.rejects(save(user.id, day, "", session("FULL", "17:59", "20")), /futuro/);
  const outcomes = await Promise.allSettled([
    save(user.id, day, "", session("MINIMAL", "07:00", "5")),
    save(user.id, day, "", session("MINIMAL", "07:00", "5")),
  ]);
  assert.equal(outcomes.filter(item => item.status === "fulfilled").length, 1);
  const original = await read();
  assert.equal(original.status, "DONE");
  assert.equal(original.minimal, true);
  assert.equal(original.actualStartedAt?.toISOString(), `${day}T07:00:00.000Z`);
  assert.equal(original.actualMinutes, 5);
  assert.equal(original.event, null);
  await save(user.id, day, habitHistoryVersion(original), session("FULL", "07:15", "20"));
  const corrected = await read();
  assert.equal(corrected.minimal, false);
  assert.equal(corrected.actualStartedAt?.toISOString(), `${day}T07:15:00.000Z`);
  await save(user.id, day, habitHistoryVersion(corrected), session("PENDING"));
  const reopened = await read();
  assert.equal(reopened.status, "PENDING");
  assert.equal(reopened.actualStartedAt, null);
  assert.equal(reopened.actualMinutes, null);
});

test("keeps the original planned time after replanning, moving and correcting a session", async () => {
  const user = await account();
  const habit = await prisma.habit.create({ data: { userId: user.id, title: "Read", daysOfWeek: [1], durationMinutes: 20, createdAt: dateOnly(day) } });
  const planningOptions = { now: new Date(`${day}T06:00:00Z`) };
  await generateDay(user.id, day, planningOptions);
  const read = () => prisma.habitOccurrence.findUniqueOrThrow({ where: { habitId_date: { habitId: habit.id, date: dateOnly(day) } }, include: { event: true } });
  const planned = await read();
  assert.ok(planned.originalPlannedStartsAt);
  assert.equal(planned.originalPlannedStartsAt.getTime(), planned.event?.startsAt.getTime());
  await prisma.habit.update({ where: { id: habit.id }, data: { preferredWindow: "AFTERNOON" } });
  await generateDay(user.id, day, planningOptions);
  const replanned = await read();
  assert.notEqual(replanned.event?.startsAt.getTime(), planned.event?.startsAt.getTime());
  assert.equal(replanned.originalPlannedStartsAt?.getTime(), planned.originalPlannedStartsAt.getTime());
  await withUserLock(user.id, tx => moveEventTo(tx, user.id, "UTC", replanned.event!.id, day, "11:00"));
  await assert.rejects(withUserLock(user.id, tx => saveHabitSession(tx, user.id, "UTC", habit.id, day, habitHistoryVersion(replanned), session("FULL"), now)), /La sesión cambió/);
  const moved = await read();
  await withUserLock(user.id, tx => saveHabitSession(tx, user.id, "UTC", habit.id, day, habitHistoryVersion(moved), session("FULL", "11:30", "18"), now));
  const saved = await read();
  assert.equal(saved.status, "DONE");
  assert.equal(saved.originalPlannedStartsAt?.getTime(), planned.originalPlannedStartsAt.getTime());
  assert.equal(saved.event?.startsAt.toISOString(), `${day}T11:00:00.000Z`);
  assert.equal(saved.event?.startedAt?.toISOString(), `${day}T11:30:00.000Z`);
  assert.equal(saved.event?.actualMinutes, 18);
  assert.equal(saved.event?.status, "DONE");
});
