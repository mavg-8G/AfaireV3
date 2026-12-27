import "dotenv/config";
import test from "node:test";
import assert from "node:assert/strict";
import { Client } from "pg";

test("database migrations preserve application checks and calendar exclusion rules", async () => {
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    const constraints = await client.query<{ name: string }>(`
      SELECT conname AS name
      FROM pg_constraint
      JOIN pg_class ON pg_class.oid = pg_constraint.conrelid
      JOIN pg_namespace ON pg_namespace.oid = pg_class.relnamespace
      WHERE pg_namespace.nspname = 'public' AND contype IN ('c', 'x')
    `);
    const names = new Set(constraints.rows.map((row) => row.name));
    for (const name of [
      "Availability_valid", "CategoryBudget_valid", "DayCheckIn_valid", "DayOverride_valid",
      "DeviceSession_times", "Event_actual", "Event_chunk_identity", "Event_no_overlap",
      "Event_one_source", "Event_positive_interval", "Event_recovery", "Event_series_identity",
      "Event_travel", "EventSeries_rule", "Habit_duration", "Habit_frequency", "Habit_priority",
      "NotificationSettings_valid", "PlanFeedback_source", "PlanFeedback_valid", "Task_duration",
      "Task_energy", "Task_learning_match_check", "Task_min_chunk", "Task_period",
      "Task_postponements_valid", "Task_priority", "TaskSeries_min_chunk", "TaskSeries_valid",
      "UsageSample_valid_bucket", "User_buffer", "User_capacity", "User_focus",
      "User_regional_preferences", "User_urgency_days",
    ]) {
      assert.ok(names.has(name), `Missing PostgreSQL constraint: ${name}`);
    }

    const indexes = await client.query<{ predicate: string | null }>(`
      SELECT pg_get_expr(indpred, indrelid) AS predicate
      FROM pg_index
      JOIN pg_class ON pg_class.oid = pg_index.indexrelid
      JOIN pg_namespace ON pg_namespace.oid = pg_class.relnamespace
      WHERE pg_namespace.nspname = 'public' AND pg_class.relname = 'Event_one_active_task_chunk'
    `);
    assert.ok(indexes.rows[0]?.predicate, "Missing partial index for active task chunks");
  } finally {
    await client.end();
  }
});
