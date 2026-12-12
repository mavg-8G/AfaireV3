"use client";

import { useState } from "react";
import { saveHabitHistory } from "@/app/actions/habits";
import { useI18n } from "@/components/LocaleProvider";

type Props = {
  habitId: string;
  day: string;
  version: string;
  results: { value: string; label: string }[];
  initialResult: string;
  time: string;
  minutes: number | null;
};

export function HabitHistoryForm({ habitId, day, version, results, initialResult, time, minutes }: Props) {
  const { t } = useI18n();
  const [result, setResult] = useState(initialResult);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const completed = result === "FULL" || result === "MINIMAL";

  return <form className="mt-4 grid gap-3" aria-busy={pending} onSubmit={async event => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setPending(true);
    setMessage("");
    setError("");
    try {
      const response = await saveHabitHistory(habitId, day, version, data);
      if (response.error) setError(t(response.error));
      else setMessage(t("Sesión guardada."));
    } catch {
      setError(t("No se pudo guardar."));
    } finally {
      setPending(false);
    }
  }}>
    <fieldset disabled={pending} className="grid gap-3 sm:grid-cols-3">
      <label className="text-sm">{t("Resultado")}
        <select className="field" name="result" value={result} onChange={event => setResult(event.target.value)}>
          {results.map(option => <option key={option.value} value={option.value}>{t(option.label)}</option>)}
        </select>
      </label>
      <label className="text-sm" hidden={!completed}>{t("Hora real de inicio")}
        <input className="field" type="time" name="time" defaultValue={time} disabled={!completed} />
      </label>
      <label className="text-sm" hidden={!completed}>{t("Minutos reales")}
        <input className="field" type="number" name="minutes" min={1} max={480} defaultValue={minutes ?? ""} disabled={!completed} />
      </label>
      <div className="flex flex-wrap items-center gap-3 sm:col-span-3">
        <button type="submit" className="btn btn-primary">{t(pending ? "Guardando…" : "Guardar sesión")}</button>
        {completed && <span className="text-xs text-muted">{t("La hora y los minutos son opcionales.")}</span>}
      </div>
    </fieldset>
    {error && <p role="alert" className="text-sm text-terracotta">{error}</p>}
    {message && <p role="status" className="text-sm text-sage">{message}</p>}
  </form>;
}
