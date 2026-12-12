import Link from "next/link";
import { CategoryProgress } from "@/components/CategoryProgress";
import { ProcrastinationPrompt } from "@/components/ProcrastinationPrompt";
import { getRequestPreferences } from "@/lib/request-preferences";
import { translator } from "@/lib/locale";
import { taskDurationSuggestions } from "@/lib/duration-suggestions";
import { CapacityWarnings } from "@/components/CapacityWarnings";
import { requireUser } from "@/lib/dal";
import { prisma } from "@/lib/prisma";
import { FlexibleTasks } from "@/components/FlexibleTasks";
import { addLocalDays, dateOnly, ymdInZone } from "@/lib/time";
import { TaskForm } from "@/components/TaskForm";
import { FormSheet } from "@/components/FormSheet";
import { ActionButton } from "@/components/ActionButton";
import { completeTask, deleteTask, returnTaskToInbox, acceptDurationSuggestion } from "@/app/actions/tasks";
import { PRIORITY_LABELS, WINDOW_LABELS } from "@/lib/definitions";
import type { Prisma } from "../../../generated/prisma/client";

const states = {
  pending: "Pendientes",
  inbox: "Sin hora",
  scheduled: "Programadas",
  done: "Completadas",
  delegated: "Delegadas",
} as const;
const deadlines = {
  all: "Cualquier vencimiento",
  overdue: "Vencidas",
  week: "Próximos 7 días",
  none: "Sin fecha límite",
} as const;
const pageSize = 25;

export default async function InboxPage({ searchParams }: PageProps<"/inbox">) {
  const preferences = await getRequestPreferences(); const t = translator(preferences.locale);
  const user = await requireUser(); const today = ymdInZone(new Date(), user.timezone);
  const params = await searchParams;
  const query = typeof params.q === "string" ? params.q.trim().slice(0, 160) : "";
  const state = typeof params.status === "string" && Object.hasOwn(states, params.status) ? params.status as keyof typeof states : "pending";
  const deadline = typeof params.due === "string" && Object.hasOwn(deadlines, params.due) ? params.due as keyof typeof deadlines : "all";
  const requestedPage = typeof params.page === "string" && /^\d{1,6}$/.test(params.page) ? Math.max(1, Number(params.page)) : 1;
  const [categories, series, templates] = await Promise.all([
    prisma.categoryBudget.findMany({ where: { userId: user.id }, orderBy: { name: "asc" } }),
    prisma.taskSeries.findMany({ where: { userId: user.id, active: true }, orderBy: { title: "asc" } }),
    prisma.task.findMany({ where: { userId: user.id, learningMatch: "TEMPLATE", learningKey: { not: null } }, distinct: ["learningKey"], select: { learningKey: true }, orderBy: { learningKey: "asc" } }),
  ]);
  const category = categories.find(item => item.id === params.category)?.id ?? "";
  const learningTemplates = templates.map(row => row.learningKey!);
  const statusFilters: Record<keyof typeof states, Prisma.TaskWhereInput> = {
    pending: { OR: [{ status: "INBOX", OR: [{ availableFrom: null }, { availableFrom: { lte: dateOnly(today) } }] }, { status: "SCHEDULED" }] },
    inbox: { status: "INBOX", OR: [{ availableFrom: null }, { availableFrom: { lte: dateOnly(today) } }] },
    scheduled: { status: "SCHEDULED" },
    done: { status: "DONE" },
    delegated: { status: "CANCELLED", delegatedTo: { not: null } },
  };
  const deadlineFilters: Record<keyof typeof deadlines, Prisma.TaskWhereInput> = {
    all: {},
    overdue: { dueDate: { lt: dateOnly(today) } },
    week: { dueDate: { gte: dateOnly(today), lt: dateOnly(addLocalDays(today, 7)) } },
    none: { dueDate: null },
  };
  const where: Prisma.TaskWhereInput = {
    userId: user.id,
    archived: false,
    ...statusFilters[state],
    ...deadlineFilters[deadline],
    ...(category && { categoryId: category }),
    ...(query && { title: { contains: query.replace(/[\\%_]/g, "\\$&"), mode: "insensitive" } }),
  };
  const [count, durationSuggestions] = await Promise.all([
    prisma.task.count({ where }),
    state === "pending" || state === "inbox" ? taskDurationSuggestions(prisma, user.id) : [],
  ]);
  const lastPage = Math.max(1, Math.ceil(count / pageSize));
  const page = Math.min(requestedPage, lastPage);
  const tasks = await prisma.task.findMany({
    where, skip: (page - 1) * pageSize, take: pageSize,
    orderBy: state === "done" ? [{ updatedAt: "desc" }, { id: "desc" }] : [{ status: "asc" }, { priority: "asc" }, { createdAt: "asc" }, { id: "asc" }],
    include: { events: { where: { status: { in: ["PENDING", "IN_PROGRESS"] } }, orderBy: { startsAt: "asc" }, take: 1 } },
  });
  const suggestions = new Map(durationSuggestions.map(suggestion => [suggestion.taskId, suggestion]));
  const href = (nextState: keyof typeof states, nextPage = 1) => {
    const filters = new URLSearchParams({ status: nextState });
    if (query) filters.set("q", query);
    if (category) filters.set("category", category);
    if (deadline !== "all") filters.set("due", deadline);
    if (nextPage !== 1) filters.set("page", String(nextPage));
    return `/inbox?${filters}`;
  };
  return <div className="grid items-start gap-8 xl:grid-cols-[minmax(0,1fr)_460px]"><section className="space-y-5"><div><p className="eyebrow">{t("Un lugar para tus pendientes")}</p><h1 className="mt-2 text-[2.5rem] sm:text-5xl">{t("Bandeja")}</h1><p className="mt-3 text-sm leading-relaxed text-muted">{t("Guarda lo que necesitas hacer. El plan buscará un hueco sin mover tus citas.")}</p></div>
    <nav aria-label={t("Vistas de tareas")} className="flex flex-wrap gap-2">
      <Link href={href("pending")} className={state === "pending" ? "btn btn-primary" : "btn"} aria-current={state === "pending" ? "page" : undefined}>{t("Pendientes")}</Link>
      <Link href={href("done")} className={state === "done" ? "btn btn-primary" : "btn"} aria-current={state === "done" ? "page" : undefined}>{t("Historial de completadas")}</Link>
    </nav>
    <form action="/inbox" method="get" role="search" className="grid gap-3 rounded-3xl border border-line bg-card p-5 sm:grid-cols-2 2xl:grid-cols-3">
      <label className="col-span-full text-sm">{t("Buscar tareas")}<input className="field" type="search" name="q" maxLength={160} defaultValue={query} /></label>
      <label className="text-sm">{t("Estado")}<select className="field" name="status" defaultValue={state}>{Object.entries(states).map(([value, label]) => <option key={value} value={value}>{t(label)}</option>)}</select></label>
      <label className="text-sm">{t("Categoría")}<select className="field" name="category" defaultValue={category}><option value="">{t("Todas las categorías")}</option>{categories.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
      <label className="col-span-full text-sm 2xl:col-span-1">{t("Vencimiento")}<select className="field" name="due" defaultValue={deadline}>{Object.entries(deadlines).map(([value, label]) => <option key={value} value={value}>{t(label)}</option>)}</select></label>
      <div className="col-span-full flex flex-wrap gap-2">
        <button className="btn btn-primary" type="submit">{t("Aplicar filtros")}</button>
        {(query || category || deadline !== "all" || !["pending", "done"].includes(state)) && <Link className="btn" href={state === "done" ? "/inbox?status=done" : "/inbox"}>{t("Limpiar filtros")}</Link>}
      </div>
    </form>
    {state === "pending" && !query && !category && deadline === "all" && <><CapacityWarnings userId={user.id} day={today} /><CategoryProgress userId={user.id} day={today} /></>}
    {!tasks.length && <p className="rounded-3xl border border-dashed border-line p-8 text-sm text-muted">{t("No hay tareas en esta vista.")}</p>}
    {tasks.map(task => <article key={task.id} className={`rounded-3xl border border-line bg-card p-5 shadow-md ${task.status === "DONE" ? "opacity-65" : ""}`}><p className="text-xs text-muted">{task.status === "INBOX" ? t("Sin hora") : task.status === "SCHEDULED" ? t("Programada") : task.delegatedTo ? t(`Delegada a ${task.delegatedTo}`) : task.status === "CANCELLED" ? t("Retirada") : t("Completada")} · {task.durationMinutes} {t(" min · prioridad ")}{PRIORITY_LABELS[task.priority]} · {WINDOW_LABELS[task.preferredWindow]} · {task.energy === "DEEP" ? t("Profunda") : t("Ligera")}</p><h2 className={`mt-2 text-2xl ${task.status === "DONE" ? "line-through" : ""}`}>{task.title}</h2>
      {suggestions.has(task.id) && <div className="mt-3 rounded-xl bg-sage/10 p-3 text-sm"><p>{t("Duración sugerida: ")}{suggestions.get(task.id)!.suggested} {t(" min en lugar de ")}{task.durationMinutes} min.</p><p className="mt-1 text-xs text-muted">{t("Basado en ")}{suggestions.get(task.id)!.samples}{t(" mediciones, mediana ")}{suggestions.get(task.id)!.median} min. {t(task.learningMatch === "CATEGORY" ? "Misma categoría" : task.learningMatch === "TEMPLATE" ? "Plantilla de aprendizaje" : "Mismo título")}{task.learningKey && `: ${task.learningKey}`}. {t("Ajuste limitado al 25 %; se usará en próximos planes.")}</p><div className="mt-2"><ActionButton action={acceptDurationSuggestion.bind(null, task.id)}>{t("Aplicar estimación sugerida")}</ActionButton></div></div>}
      {task.seriesId && <p className="mt-2 text-xs text-sage">{t("Repetición flexible · ventana desde ")}{task.availableFrom?.toISOString().slice(0,10)}</p>}
      {task.dueDate && <p className={`mt-2 text-xs ${task.dueDate.toISOString().slice(0, 10) < today && task.status !== "DONE" ? "text-terracotta" : "text-muted"}`}>{t("Fecha límite: ")}{task.dueDate.toISOString().slice(0, 10)}</p>}
      {task.events[0] && <p className="mt-2 text-xs text-sage">{t("En agenda el ")}{ymdInZone(task.events[0].startsAt, user.timezone)}</p>}
      <div className="mt-4 flex flex-wrap gap-2">{task.status !== "DONE" && <ActionButton action={completeTask.bind(null, task.id)}>{t("Completar ✓")}</ActionButton>}{(task.status === "SCHEDULED" || Boolean(task.delegatedTo)) && <ActionButton action={returnTaskToInbox.bind(null, task.id)}>{t("Desagendar")}</ActionButton>}<ActionButton action={deleteTask.bind(null, task.id)} confirm={t("¿Eliminar esta tarea y retirar sus bloques pendientes?")} className="text-terracotta">{t("Eliminar")}</ActionButton></div>
      {task.status === "INBOX" && <details className="mt-4"><summary className="cursor-pointer text-sm text-muted">{t("Editar tarea")}</summary><div className="mt-3"><TaskForm task={task} learningTemplates={learningTemplates} categories={categories} /></div></details>}
      {task.categoryId && <p className="mt-2 text-xs text-sage">{categories.find(c=>c.id===task.categoryId)?.name}</p>}
      <ProcrastinationPrompt task={task} />
    </article>)}
    {lastPage > 1 && <nav aria-label={t("Páginas de tareas")} className="flex flex-wrap items-center gap-3">
      {page > 1 && <Link className="btn" href={href(state, page - 1)}>{t("Anterior")}</Link>}
      <span className="text-sm text-muted">{t(`Página ${page} de ${lastPage}`)}</span>
      {page < lastPage && <Link className="btn" href={href(state, page + 1)}>{t("Siguiente")}</Link>}
    </nav>}
  </section><aside className="space-y-5"><FormSheet label="Nueva tarea"><TaskForm learningTemplates={learningTemplates} categories={categories} today={today} timezone={user.timezone} /></FormSheet><FlexibleTasks today={today} series={series} /></aside></div>;
}
