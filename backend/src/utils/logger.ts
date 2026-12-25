const events = new Set([
  "startup", "shutdown", "shutdown_timeout", "cleanup_failed", "database_connected", "server_error",
  "startup_failed", "http_failure", "internal_error", "call_history_failed", "session_prune_failed",
  "presence_failed", "chat_notification_failed", "storage_cleanup_retry", "push_settlement_retry",
  "push_worker_retry", "push_schema_missing", "scheduled_delivery_retry", "message_expiration_retry",
  "message_maintenance_retry", "push_configuration_invalid", "push_enqueue_failed"
]);
const methods = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]);

export function logEvent(level: "info" | "warn" | "error", event: string, fields: Record<string, unknown> = {}) {
  // Never serialize arbitrary errors, URLs, headers, external strings or request bodies.
  const safe: Record<string, unknown> = {};
  for (const key of ["port", "status", "durationMs", "exitCode"]) {
    const value = fields[key];
    if (typeof value === "number" && Number.isFinite(value)) safe[key] = value;
  }
  if (typeof fields.method === "string" && methods.has(fields.method)) safe.method = fields.method;
  if (typeof fields.environment === "string" && ["production", "development", "test"].includes(fields.environment)) safe.environment = fields.environment;
  if (typeof fields.reason === "string" && ["SIGINT", "SIGTERM", "Startup failure", "HTTP server failure"].includes(fields.reason)) safe.reason = fields.reason;
  if (typeof fields.component === "string" && ["Message maintenance", "Push worker", "Active calls", "Socket.IO", "Presence", "Database"].includes(fields.component)) safe.component = fields.component;
  const record = JSON.stringify({ time: new Date().toISOString(), level, event: events.has(event) ? event : "unknown", ...safe });
  if (level === "error") console.error(record);
  else if (level === "warn") console.warn(record);
  else console.log(record);
}
