import Link from "next/link";
import { notFound } from "next/navigation";
import { HabitHistoryForm } from "@/components/HabitHistoryForm";
import { requireUser } from "@/lib/dal";
import { DateSchema } from "@/lib/definitions";
import { habitHistoryResults, habitHistoryVersion } from "@/lib/habit-history";
import { displayDateTime, displayTime, translator } from "@/lib/locale";
import { prisma } from "@/lib/prisma";
import { getRequestPreferences } from "@/lib/request-preferences";
import { addLocalDays, dateOnly, formatTime, startOfLocalWeek, ymdInZone } from "@/lib/time";

export default async function HabitHistoryPage({ searchParams }: PageProps<"/habits/history">) {
  const [user, preferences, params] = await Promise.all([requireUser(), getRequestPreferences(), searchParams]);
  const t = translator(preferences.locale);
  if (typeof params.habit !== "string" || params.habit.length > 100) notFound();
  const habit = await prisma.habit.findFirst({ where: { userId: user.id, id: params.habit } });
  if (!habit) notFound();
  const today = ymdInZone(new Date(), user.timezone);
  const created = ymdInZone(habit.createdAt, user.timezone);
  const parsedDate = DateSchema.safeParse(params.date);
  const day = parsedDate.success && parsedDate.data >= created && parsedDate.data <= today ? parsedDate.data : today;
  const start = startOfLocalWeek(day, user.weekStartsOn);
  const end = addLocalDays(start, 6);
  const occurrences = await prisma.habitOccurrence.findMany({
    where: { userId: user.id, habitId: habit.id, date: { gte: dateOnly(start), lte: dateOnly(end < today ? end : today) } },
    include: { event: true },
    orderBy: { date: "desc" },
  });
  const dateLabel = new Intl.DateTimeFormat(preferences.locale, { dateStyle: "long", timeZone: "UTC" });
  const href = (date: string) => `/habits/history?${new URLSearchParams({ habit: habit.id, date })}`;
  const resultFor = (row: (typeof occurrences)[number]): keyof typeof habitHistoryResults => {
    if (row.status === "DONE") return (row.event?.minimal ?? row.minimal) ? "MINIMAL" : "FULL";
    return row.status === "SKIPPED" || row.status === "CANCELLED" ? "SKIPPED" : "PENDING";
  };
  const selected = occurrences.find(row => row.date.getTime() === dateOnly(day).getTime());
  const planned = selected?.originalPlannedStartsAt ?? selected?.event?.startsAt;
  const actualStart = selected?.event?.startedAt ?? selected?.actualStartedAt;
  const minutes = selected?.event?.actualMinutes ?? selected?.actualMinutes ?? null;
  const initialResult = selected ? resultFor(selected) : "FULL";
  const results = Object.entries(habitHistoryResults)
    .filter(([value]) => (value !== "MINIMAL" || habit.minimumVersion || initialResult === "MINIMAL") && (value !== "PENDING" || selected))
    .map(([value, label]) => ({ value, label }));
  const nextWeek = addLocalDays(start, 7);
  const previousWeek = addLocalDays(start, -7);

  return <div className="mx-auto max-w-3xl space-y-6">
    <Link href="/habits" className="text-sm text-sage hover:underline">{t("Volver a hábitos")}</Link>
    <div>
      <h1 className="text-[2.5rem] sm:text-5xl">{t("Historial del hábito")}</h1>
      <p className="mt-2 text-lg text-muted">{habit.title}</p>
    </div>
    <section className="space-y-4 rounded-3xl border border-line bg-card p-5 shadow-md">
      <h2 className="text-2xl">{dateLabel.formatRange(dateOnly(start), dateOnly(end))}</h2>
      <nav aria-label={t("Semanas")} className="flex flex-wrap gap-2">
        {start > created && <Link className="btn" href={href(previousWeek < created ? created : previousWeek)}>{t("← Semana anterior")}</Link>}
        {nextWeek <= today && <Link className="btn" href={href(nextWeek)}>{t("Semana siguiente →")}</Link>}
        {day !== today && <Link className="btn" href={href(today)}>{t("Hoy")}</Link>}
      </nav>
      {occurrences.length ? <ul className="divide-y divide-line">
        {occurrences.map(row => {
          const date = row.date.toISOString().slice(0, 10);
          const start = row.originalPlannedStartsAt ?? row.event?.startsAt;
          const actual = row.event?.startedAt ?? row.actualStartedAt;
          return <li key={row.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
            <div className="text-sm">
              <p className="font-medium">{dateLabel.format(row.date)} · {t(row.status === "IN_PROGRESS" ? "En curso" : habitHistoryResults[resultFor(row)])}</p>
              <p className="mt-1 text-xs text-muted">
                {start ? `${t("Hora prevista original")} ${displayTime(start, user.timezone, preferences)}` : t("Sin bloque previsto")}
                {actual && ` · ${t("Hora real de inicio")} ${displayTime(actual, user.timezone, preferences)}`}
              </p>
            </div>
            <Link className="btn" href={href(date) + "#session"} aria-current={date === day ? "true" : undefined} aria-label={t(`Corregir sesión del ${dateLabel.format(row.date)}`)}>{t("Corregir sesión")}</Link>
          </li>;
        })}
      </ul> : <p className="text-sm text-muted">{t("No hay sesiones en esta semana.")}</p>}
    </section>
    <section id="session" className="scroll-mt-24 rounded-3xl border border-line bg-card p-5 shadow-md">
      <h2 className="text-2xl">{t(selected ? "Corregir sesión" : "Lo hice antes")}</h2>
      <form method="get" action="/habits/history#session" className="mt-3 flex flex-wrap items-end gap-3" key={day}>
        <input type="hidden" name="habit" value={habit.id} />
        <label className="text-sm">{t("Fecha de la sesión")}<input className="field" type="date" name="date" min={created} max={today} defaultValue={day} required /></label>
        <button type="submit" className="btn">{t("Ver fecha")}</button>
      </form>
      {planned && <p className="mt-3 text-sm text-muted">{t("Hora prevista original")} {displayDateTime(planned, user.timezone, preferences)}</p>}
      {habit.archived && !selected ? <p className="mt-3 text-sm text-muted">{t("Elige una fecha con una sesión registrada para corregirla.")}</p> :
        <HabitHistoryForm key={day} habitId={habit.id} day={day} version={habitHistoryVersion(selected ?? null)} results={results}
          initialResult={initialResult} time={actualStart ? formatTime(actualStart, user.timezone) : ""} minutes={minutes} />}
    </section>
  </div>;
}
