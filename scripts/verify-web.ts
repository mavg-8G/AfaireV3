import "dotenv/config";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import bcrypt from "bcryptjs";
import { ymdInZone, addLocalDays, dateOnly } from "../src/lib/time";
import { createPrismaClient } from "../src/lib/prisma-client";
import { authReference } from "../src/lib/auth-audit";
const base = new URL(process.env.TEST_BASE_URL ?? "http://127.0.0.1:3000");
if (!["127.0.0.1", "localhost", "[::1]"].includes(base.hostname)) throw new Error("Esta comprobación crea cuentas temporales y solo admite un servidor local de pruebas.");
const prisma = createPrismaClient(); const ids: string[] = []; let checks = 0;
const auditRefs: string[] = [], auditRequests: string[] = [];
function check(message: string, assertion: () => void) { assertion(); checks++; console.log(`✓ ${message}`); }
function collectCookies(response: Response, jar: Map<string, string>) {
  for (const cookie of response.headers.getSetCookie()) { const pair = cookie.split(";")[0]; const split = pair.indexOf("="); jar.set(pair.slice(0, split), pair.slice(split + 1)); }
}
const cookieHeader = (jar: Map<string, string>) => [...jar].map(([key, value]) => `${key}=${value}`).join("; ");
async function login(email: string, password: string) {
  const jar = new Map<string, string>();
  const csrf = await fetch(new URL("/api/auth/csrf", base)); collectCookies(csrf, jar);
  const { csrfToken } = await csrf.json() as { csrfToken: string };
  const response = await fetch(new URL("/api/auth/callback/credentials", base), {
    method: "POST", headers: { origin: base.origin, cookie: cookieHeader(jar) },
    body: new URLSearchParams({ email, password, csrfToken, json: "true", callbackUrl: base.origin }), redirect: "manual",
  });
  collectCookies(response, jar);
  const requestId = response.headers.get("x-afaire-request-id");
  if (requestId) auditRequests.push(requestId);
  assert.ok(response.ok, `Login HTTP ${response.status}`);
  const sessionCookie = response.headers.getSetCookie().find(cookie => /(?:__Secure-)?next-auth\.session-token=/.test(cookie));
  assert.ok(sessionCookie, "No se creó una sesión.");
  check("Cookie de sesión HttpOnly y SameSite=Lax", () => { assert.match(sessionCookie, /HttpOnly/i); assert.match(sessionCookie, /SameSite=Lax/i); });
  return { jar, csrfToken };
}

async function main() {
try {
  const [health, workerHealth] = await Promise.all([
    fetch(new URL("/api/health", base)),
    fetch(new URL("/api/health/worker", base)),
  ]);
  const healthBody = await health.json();
  const workerHealthBody = await workerHealth.json();
  check("Las rutas de salud consultan PostgreSQL y evitan la caché", () => {
    assert.equal(health.status, 200);
    assert.equal(healthBody.status, "ok");
    assert.ok(workerHealthBody.status === "ok" || workerHealthBody.status === "stale");
    assert.equal(workerHealth.status, workerHealthBody.status === "ok" ? 200 : 503);
    assert.equal(workerHealthBody.worker, "daily-planner");
    for (const response of [health, workerHealth]) {
      assert.match(response.headers.get("cache-control") ?? "", /no-store/);
    }
  });
  const first = await fetch(new URL("/login", base)); const html = await first.text();
  assert.equal(first.status, 200);
  const policy = first.headers.get("content-security-policy") ?? "";
  const nonce = /'nonce-([^']+)'/.exec(policy)?.[1]; assert.ok(nonce);
  check("Cabeceras de seguridad y caché privada", () => {
    assert.equal(first.headers.get("x-frame-options"), "DENY"); assert.equal(first.headers.get("x-content-type-options"), "nosniff");
    assert.equal(first.headers.get("cross-origin-opener-policy"), "same-origin"); assert.ok(first.headers.get("permissions-policy"));
    assert.match(first.headers.get("cache-control") ?? "", /no-store/); assert.equal(first.headers.get("x-powered-by"), null);
  });
  check("Todos los scripts de producción reciben el nonce de la CSP", () => {
    assert.doesNotMatch(policy, /unsafe-inline|unsafe-eval/);
    const scripts = [...html.matchAll(/<script\b([^>]*)>/g)]; assert.ok(scripts.length);
    for (const script of scripts) assert.ok(script[1].includes(`nonce="${nonce}"`), "Script sin nonce");
  });
  const englishLogin = await fetch(new URL("/login", base), { headers: { cookie: "afaire-locale=en; afaire-theme=dark" } }); const englishHtml = await englishLogin.text();
  check("Login en inglés, tema oscuro y nombre accesible del idioma", () => { assert.match(englishHtml, /lang="en"/); assert.match(englishHtml, /data-theme="dark"/); assert.match(englishHtml, /Your planner awaits/); assert.match(englishHtml, /aria-label="Language"/); });
  const second = await fetch(new URL("/login", base));
  check("Nonce distinto en cada documento", () => assert.notEqual(second.headers.get("content-security-policy"), policy));
  const manifestResponse = await fetch(new URL("/manifest.webmanifest", base));
  const manifest = await manifestResponse.json() as { display: string; icons: { src: string }[] };
  check("Manifiesto instalable y público", () => { assert.equal(manifestResponse.status, 200); assert.equal(manifest.display, "standalone"); });
  for (const icon of manifest.icons) assert.equal((await fetch(new URL(icon.src, base))).status, 200);
  const worker = await fetch(new URL("/sw.js", base));
  check("Service worker sin caché HTTP y con CSP restringida", () => {
    assert.equal(worker.status, 200); assert.match(worker.headers.get("cache-control") ?? "", /no-store/);
    assert.equal(worker.headers.get("service-worker-allowed"), "/"); assert.match(worker.headers.get("content-security-policy") ?? "", /script-src 'self'/);
  });
  const anonymous = await fetch(new URL("/inbox", base), { redirect: "manual" });
  check("Agenda inaccesible sin sesión", () => { assert.equal(anonymous.status, 307); assert.match(anonymous.headers.get("location") ?? "", /\/login$/); });
  const stamp = randomBytes(10).toString("hex"); const password = randomBytes(24).toString("hex");
  const emailA = `http-a-${stamp}@example.invalid`; const emailB = `http-b-${stamp}@example.invalid`;
  auditRefs.push(authReference("account", emailA), authReference("account", emailB));
  const titleA = `Privado A ${stamp}`; const titleB = `<img src=x onerror=alert('${stamp}')>`;
  for (const [email, title] of [[emailA, titleA], [emailB, titleB]]) {
    const user = await prisma.user.create({ data: { name: "Prueba HTTP", email, passwordHash: await bcrypt.hash(password, 12), onboardingCompleted: true, events: { create: { title, startsAt: new Date(), endsAt: new Date(Date.now() + 30 * 60_000) } }, tasks: { create: { title, durationMinutes: 30 } } } });
    ids.push(user.id);
  }
  const measuredTask = await prisma.task.create({ data: { userId: ids[0], title: `Medición ${stamp}`, durationMinutes: 40 } });
  for (let i = 1; i <= 3; i++) await prisma.event.create({ data: { userId: ids[0], taskId: measuredTask.id, title: measuredTask.title, source: "AUTO", status: "DONE", actualMinutes: 60, estimatedMinutes: 40, startsAt: new Date(Date.now() - i * 86400_000), endsAt: new Date(Date.now() - i * 86400_000 + 40 * 60000) } });
  await prisma.workerRun.create({ data: { userId: ids[0], date: new Date("2030-04-15T00:00Z"), kind: "PUSH", status: "FAILED", message: "Proveedor push: HTTP 503" } });
  await prisma.task.create({ data: { userId: ids[0], title: "Plazo en riesgo", durationMinutes: 480, dueDate: dateOnly(addLocalDays(ymdInZone(new Date(), "America/Guayaquil"), -1)) } });
  const authA = await login(emailA, password); const authB = await login(emailB, password);
  const loginAudit = await prisma.authAuditEvent.findFirst({ where: { accountRef: auditRefs[0], reason: "LOGIN_SUCCESS" } });
  check("Login exitoso persistido y correlacionado con la petición HTTP", () => { assert.ok(loginAudit); assert.ok(auditRequests.includes(loginAudit.requestId)); });
  const badLogin = await fetch(new URL("/api/auth/callback/credentials", base), {
    method: "POST", headers: { origin: base.origin, cookie: cookieHeader(authA.jar) },
    body: new URLSearchParams({ email: emailA, password: "wrong-password", csrfToken: authA.csrfToken, json: "true", callbackUrl: base.origin }), redirect: "manual",
  });
  const badRequestId = badLogin.headers.get("x-afaire-request-id");
  if (badRequestId) auditRequests.push(badRequestId);
  const badAudit = await prisma.authAuditEvent.findFirst({ where: { requestId: badRequestId ?? "missing" } });
  check("Login fallido persiste la causa sin exponerla ni filtrar credenciales", () => {
    assert.equal(badAudit?.reason, "PASSWORD_MISMATCH");
    assert.equal(badLogin.status, 401);
    assert.doesNotMatch(JSON.stringify(badAudit), /wrong-password/);
    assert.ok(!badLogin.headers.getSetCookie().some(cookie => /next-auth\.session-token=/.test(cookie)));
  });
  const inboxA = await fetch(new URL("/inbox", base), { headers: { cookie: cookieHeader(authA.jar) } }); const bodyA = await inboxA.text();
  const inboxB = await fetch(new URL("/inbox", base), { headers: { cookie: cookieHeader(authB.jar) } }); const bodyB = await inboxB.text();
  check("Aislamiento entre cuentas y escape de contenido HTML", () => {
    assert.equal(inboxA.status, 200); assert.equal(inboxB.status, 200);
    assert.ok(bodyA.includes(titleA)); assert.ok(!bodyB.includes(titleA)); assert.ok(!bodyA.includes(stamp + "')"));
    assert.ok(bodyB.includes("&lt;img")); assert.ok(!bodyB.includes(titleB));
  });
  check("Bandeja muestra energía y estimación sugerida con evidencia", () => { assert.match(bodyA, /Ligera/); assert.match(bodyA, /Duración sugerida/); assert.match(bodyA, /Aplicar estimación sugerida/); assert.match(bodyA, /Tareas recurrentes flexibles/); assert.match(bodyA, /Plantillas de tareas/); assert.match(bodyA, /Ver cómo cambiaría el plan/); assert.match(bodyA, /name="categoryId"/); });
  check("Aprendizaje muestra mediciones, mediana y vinculación explícita", () => { assert.match(bodyA, /Basado en/); assert.match(bodyA, /mediciones, mediana/); assert.match(bodyA, /name="learningMatch"/); assert.match(bodyA, /Plantilla de aprendizaje/); assert.match(bodyA, /Misma categoría/); });
  const offlineAnonymous = await fetch(new URL("/api/offline-today", base));
  check("Copia offline requiere sesión", () => assert.equal(offlineAnonymous.status, 401));
  const offlineA = await fetch(new URL("/api/offline-today", base), { headers: { cookie: cookieHeader(authA.jar) } });
  const snapshotA = await offlineA.json() as { owner: string; deviceSessionId: string; sessionVersion: number; timezone: string; expiresAt: string; events: { id: string; title: string; updatedAt: string; startTime: string; endDate: string }[] };
  check("Copia del día privada, con caducidad y aislada por cuenta", () => { assert.equal(offlineA.status, 200); assert.match(offlineA.headers.get("cache-control") ?? "", /no-store/); assert.equal(snapshotA.owner, ids[0]); assert.ok(Date.parse(snapshotA.expiresAt) > Date.now()); assert.ok(snapshotA.events.some(e => e.title === titleA)); assert.ok(!snapshotA.events.some(e => e.title === titleB)); });
  check("Copia offline incluye sesión y versiones para editar", () => { assert.ok(snapshotA.deviceSessionId); assert.equal(snapshotA.sessionVersion, 0); for (const event of snapshotA.events) { assert.ok(event.id); assert.ok(Number.isFinite(Date.parse(event.updatedAt))); assert.match(event.startTime, /^\d{2}:\d{2}$/); assert.match(event.endDate, /^\d{4}-\d{2}-\d{2}$/); } });
  const offlineChange = { id: randomUUID(), owner: snapshotA.owner, deviceSessionId: snapshotA.deviceSessionId, sessionVersion: snapshotA.sessionVersion, timezone: snapshotA.timezone, eventId: snapshotA.events.find(e => e.title === titleA)!.id, expectedUpdatedAt: snapshotA.events.find(e => e.title === titleA)!.updatedAt, recordedAt: new Date().toISOString(), kind: "STATUS", status: "IN_PROGRESS" };
  const sendOffline = (change: unknown, cookie?: string) => fetch(new URL("/api/offline-changes", base), { method: "POST", headers: { origin: base.origin, "Content-Type": "application/json", ...(cookie ? { cookie } : {}) }, body: JSON.stringify(change) });
  const anonymousOfflineWrite = await sendOffline(offlineChange);
  check("Escritura offline requiere sesión", () => assert.equal(anonymousOfflineWrite.status, 401));
  const appliedOffline = await sendOffline(offlineChange, cookieHeader(authA.jar)); const appliedResult = await appliedOffline.json() as { ok: boolean; duplicate: boolean; updatedAt: string };
  check("Cambio offline autenticado aplicado con versión nueva", () => { assert.equal(appliedOffline.status, 200, JSON.stringify(appliedResult)); assert.equal(appliedResult.ok, true); assert.equal(appliedResult.duplicate, false); assert.match(appliedOffline.headers.get("cache-control") ?? "", /no-store/); assert.notEqual(appliedResult.updatedAt, offlineChange.expectedUpdatedAt); });
  const repeatedOffline = await sendOffline(offlineChange, cookieHeader(authA.jar));
  check("Reintento HTTP offline es idempotente", () => assert.equal(repeatedOffline.status, 200));
  assert.equal((await repeatedOffline.json()).duplicate, true);
  const staleOffline = await sendOffline({ ...offlineChange, id: randomUUID(), status: "DONE" }, cookieHeader(authA.jar));
  check("Versión offline desactualizada produce conflicto", () => assert.equal(staleOffline.status, 409));
  const otherOwnerOffline = await sendOffline(offlineChange, cookieHeader(authB.jar));
  check("Otro propietario no puede aplicar la cola", () => assert.equal(otherOwnerOffline.status, 403));
  const inboxCategory = await prisma.categoryBudget.create({ data: { userId: ids[0], name: "Prueba de filtros", weeklyMinutes: 60 } });
  const today = ymdInZone(new Date(), "America/Guayaquil");
  await prisma.task.createMany({ data: [
    { userId: ids[0], title: "Revisar 50% del informe", categoryId: inboxCategory.id, dueDate: dateOnly(today) },
    { userId: ids[0], title: "Revisar 50 páginas", categoryId: inboxCategory.id, dueDate: dateOnly(today) },
    { userId: ids[0], title: "Informe completado de prueba", status: "DONE" },
  ] });
  const fetchPage = async (path: string) => {
    const response = await fetch(new URL(path, base), { headers: { cookie: cookieHeader(authA.jar) } });
    assert.equal(response.status, 200);
    return response.text();
  };
  const filters = new URLSearchParams({ q: "revisar 50%", category: inboxCategory.id, status: "inbox", due: "week" });
  const [filteredInbox, doneInbox, defaultInbox] = await Promise.all([
    fetchPage(`/inbox?${filters}`), fetchPage("/inbox?status=done"), fetchPage("/inbox"),
  ]);
  check("Bandeja combina búsqueda literal, categoría, estado y vencimiento", () => {
    assert.match(filteredInbox, /Revisar 50% del informe/);
    assert.doesNotMatch(filteredInbox, /Revisar 50 páginas/);
  });
  check("Bandeja separa las tareas completadas de las pendientes", () => {
    assert.match(doneInbox, /Informe completado de prueba/);
    assert.doesNotMatch(defaultInbox, /Informe completado de prueba/);
  });
  const habit = await prisma.habit.create({ data: {
    userId: ids[0], title: "Lectura de prueba", daysOfWeek: [1], durationMinutes: 20, minimumVersion: "Leer una página",
    occurrences: { create: { date: dateOnly(today), status: "DONE", minimal: true } },
  } });
  const [habitHistory, habitReview] = await Promise.all([fetchPage(`/habits/history?habit=${habit.id}`), fetchPage("/review")]);
  check("Historial permite corregir una sesión mínima y la revisión la distingue", () => {
    assert.match(habitHistory, /Lectura de prueba/);
    assert.match(habitHistory, /Corregir sesión/);
    assert.match(habitHistory, /Sesión mínima/);
    assert.match(habitReview, /Sesiones completas: 0 · mínimas: 1/);
  });
  for (const path of ["/", "/habits", "/review", "/settings", "/week", "/check-in"]) {
    const page = await fetch(new URL(path, base), { headers: { cookie: cookieHeader(authA.jar) } });
    check("Página autenticada disponible: " + path, () => assert.equal(page.status, 200));
    let content = await page.text();
    // Settings is split into tabs and sessions live on their own page; checks read them together.
    if (path === "/settings") for (const extra of ["/settings?tab=categories", "/settings?tab=special-days", "/settings?tab=notifications", "/settings?tab=general", "/sessions"]) {
      const tabPage = await fetch(new URL(extra, base), { headers: { cookie: cookieHeader(authA.jar) } });
      check("Página autenticada disponible: " + extra, () => assert.equal(tabPage.status, 200));
      content += await tabPage.text();
    }
    if (path === "/settings") check("Métricas de planificación y push visibles", () => { assert.match(content, /Métricas de operación/); assert.match(content, /Días con tareas sin espacio/); assert.match(content, /Tiempo medio de generación/); assert.match(content, /Tasa de fallos push/); });
    if (path === "/settings") check("Silencio y observabilidad push visibles", () => { assert.match(content, /Horas de silencio/); assert.match(content, /name="quietStart"/); assert.match(content, /Proveedor push: HTTP 503/); assert.match(content, /Vacaciones y días especiales/); assert.match(content, /name="slackPercent"/); assert.match(content, /Plantilla de semana/); });
    if (path === "/settings") check("Header compacto y activación push coherente con el servidor", () => {
      const header = /<header[^>]*>([\s\S]*?)<\/header>/.exec(content)?.[1] ?? "";
      assert.match(header, /aria-label="Cuenta de Prueba HTTP"/); assert.match(header, /<details/);
      assert.match(header, /href="\/sessions"/); assert.match(header, /Cambiar contraseña/); assert.match(content, /id="sessions"/);
      assert.doesNotMatch(header, /UN DÍA A LA VEZ/);
      const configured = Boolean(process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY && process.env.VAPID_SUBJECT);
      if (configured) { assert.match(content, /Activa este dispositivo y acepta el permiso/); assert.doesNotMatch(content, /Los avisos aún no están habilitados/); }
      else assert.match(content, /Los avisos aún no están habilitados/);
      if (process.env.VAPID_PRIVATE_KEY) assert.ok(!content.includes(process.env.VAPID_PRIVATE_KEY));
    });
    if (path === "/") check("Explicación, capacidad y riesgo visibles", () => { assert.match(content, /¿Por qué este bloque está aquí/); assert.match(content, /Día difícil/); assert.match(content, /Carga y fechas en riesgo/); });
    if (path === "/check-in") check("Chequeo de fin de día accesible y privado", () => { assert.match(content, /Qué pasó hoy/); assert.match(content, /Guardar chequeo del día/); assert.match(content, /name="mood"/); assert.match(page.headers.get("cache-control") ?? "", /no-store/); });
    if (path === "/settings") check("Objetivos por categoría configurables", () => { assert.match(content, /Presupuesto de tiempo por categoría/); assert.match(content, /name="weeklyHours"/); });
    if (path === "/") check("Chequeo y feedback disponibles desde la agenda", () => { assert.match(content, /href="\/check-in\?date=/); assert.match(content, /Este plan no me sirvió/); });
    if (path === "/habits") {
      check("Frecuencia semanal disponible", () => assert.match(content, /name="frequencyMode"/));
      check("Versión mínima y plan si-entonces disponibles", () => {
        assert.match(content, /name="minimumVersion"/);
        assert.match(content, /name="plan"/);
      });
    }
  }
  for (const origin of ["https://evil.invalid", null]) {
    const headers: Record<string, string> = { cookie: cookieHeader(authA.jar) }; if (origin) headers.origin = origin;
    const response = await fetch(new URL("/api/activity", base), { method: "POST", headers });
    check(`Mutación ${origin ? "de origen externo" : "sin origen"} rechazada`, () => assert.equal(response.status, 403));
  }
  const activity = await fetch(new URL("/api/activity", base), { method: "POST", headers: { origin: base.origin, cookie: cookieHeader(authA.jar) } });
  check("Actividad autenticada y del mismo origen aceptada", () => assert.equal(activity.status, 204));
  const missingCsrf = await fetch(new URL("/api/auth/callback/credentials", base), {
    method: "POST", headers: { origin: base.origin }, body: new URLSearchParams({ email: emailA, password, json: "true" }), redirect: "manual",
  });
  check("Login sin token CSRF no emite sesión", () => assert.ok(!missingCsrf.headers.getSetCookie().some(cookie => /next-auth\.session-token=/.test(cookie))));
  const csrfRequestId = missingCsrf.headers.get("x-afaire-request-id");
  if (csrfRequestId) auditRequests.push(csrfRequestId);
  const csrfAudit = await prisma.authAuditEvent.findFirst({ where: { requestId: csrfRequestId ?? "missing" } });
  check("Rechazo CSRF registrado aunque no se compruebe la contraseña", () => assert.equal(csrfAudit?.reason, "CSRF_REJECTED"));
  const foreignLogin = await fetch(new URL("/api/auth/callback/credentials", base), {
    method: "POST", headers: { origin: "https://foreign.invalid" }, body: new URLSearchParams({ email: emailA, password, json: "true" }),
  });
  const originRequestId = foreignLogin.headers.get("x-afaire-request-id");
  if (originRequestId) auditRequests.push(originRequestId);
  const originAudit = await prisma.authAuditEvent.findFirst({ where: { requestId: originRequestId ?? "missing" } });
  check("Rechazo de origen registrado desde el proxy sin permitir el acceso", () => { assert.equal(foreignLogin.status, 403); assert.equal(originAudit?.reason, "ORIGIN_REJECTED"); });
  const secondA = await login(emailA, password);
  const currentA = await prisma.deviceSession.findFirstOrThrow({ where: { userId: ids[0] }, orderBy: { createdAt: "asc" } });
  const otherA = await prisma.deviceSession.findFirstOrThrow({ where: { userId: ids[0], id: { not: currentA.id } } });
  await prisma.user.update({ where: { id: ids[0] }, data: { locale: "en", hourFormat: "12", weekStartsOn: 0 } });
  const englishAgenda = await fetch(new URL("/", base), { headers: { cookie: cookieHeader(authA.jar) } }); const englishAgendaHtml = await englishAgenda.text();
  check("Preferencias de cuenta prevalecen sobre cookies y formatos de inputs se conservan", () => { assert.match(englishAgendaHtml, /lang="en"/); assert.match(englishAgendaHtml, /Difficult day/); assert.match(englishAgendaHtml, /Skip to content/); assert.match(englishAgendaHtml, /id="main-content"/); assert.match(englishAgendaHtml, /[AP]M/); const inputs = [...englishAgendaHtml.matchAll(/<input[^>]*type="time"[^>]*>/g)]; assert.ok(inputs.length); for (const [input] of inputs) { const value = /value="([^"]*)"/.exec(input)?.[1]; if (value) assert.match(value, /^\d{2}:\d{2}$/); } });
  const englishSettingsHtml = (await Promise.all(["/sessions", "/settings?tab=general"].map(async path => (await fetch(new URL(path, base), { headers: { cookie: cookieHeader(secondA.jar) } })).text()))).join("");
  check("Sesiones y preferencias visibles en el segundo dispositivo", () => { assert.match(englishSettingsHtml, /Active sessions/); assert.match(englishSettingsHtml, /Sign out other devices/); assert.match(englishSettingsHtml, /First day of the week/); });
  await prisma.deviceSession.update({ where: { id: otherA.id }, data: { revokedAt: new Date() } });
  const revoked = await fetch(new URL("/inbox", base), { headers: { cookie: cookieHeader(secondA.jar) }, redirect: "manual" });
  const revokedOffline = await fetch(new URL("/api/offline-today", base), { headers: { cookie: cookieHeader(secondA.jar) } });
  check("Cookie revocada no permite leer agenda ni copia privada", () => { assert.equal(revoked.status, 307); assert.equal(revokedOffline.status, 401); });
  const cookieBeforeLogout = cookieHeader(authA.jar);
  const signout = await fetch(new URL("/api/auth/signout", base), {
    method: "POST", headers: { origin: base.origin, cookie: cookieHeader(authA.jar) }, body: new URLSearchParams({ csrfToken: authA.csrfToken, json: "true", callbackUrl: base.origin }),
  });
  collectCookies(signout, authA.jar);
  check("Logout elimina la sesión y vuelve a proteger la agenda", () => assert.ok(signout.headers.getSetCookie().some(cookie => /next-auth\.session-token=;/.test(cookie))));
  const afterLogout = await fetch(new URL("/inbox", base), { headers: { cookie: cookieHeader(authA.jar) }, redirect: "manual" });
  assert.equal(afterLogout.status, 307);
  const replayLogout = await fetch(new URL("/inbox", base), { headers: { cookie: cookieBeforeLogout }, redirect: "manual" });
  check("La cookie copiada antes de salir tampoco permite recuperar la sesión", () => assert.equal(replayLogout.status, 307));
  console.log(`${checks} comprobaciones HTTP correctas.`);
} finally {
  await prisma.authAuditEvent.deleteMany({ where: { OR: [{ accountRef: { in: auditRefs } }, { requestId: { in: auditRequests } }] } });
  if (ids.length) {
    await prisma.habitOccurrence.deleteMany({ where: { userId: { in: ids } } });
    await prisma.user.deleteMany({ where: { id: { in: ids } } });
  }
  await prisma.$disconnect();
}
}
main().catch(error => { console.error(error); process.exitCode = 1; });
