// Posts the token usage of each model call of a Pi run to an OpenTelemetry endpoint, as an OTLP/HTTP JSON log record shaped like the
// `api_request` event that Claude Code exports, so one receiver reads both. It reads where to post from OTEL_EXPORTER_OTLP_ENDPOINT and
// the resource attributes of the records from OTEL_RESOURCE_ATTRIBUTES, as every OpenTelemetry exporter does, and does nothing without
// an endpoint. A failed post is dropped: an agent is never slowed or stopped for it.

export default function (pi) {
  const endpoint = process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
  if (!endpoint) return;
  // The values are percent-encoded, as in every OpenTelemetry SDK: one that is not valid is taken as it is.
  const decode = (text) => {
    try {
      return decodeURIComponent(text);
    } catch {
      return text;
    }
  };
  const resource = (process.env.OTEL_RESOURCE_ATTRIBUTES ?? "").split(",").flatMap((pair) => {
    const at = pair.indexOf("=");
    return at > 0 ? [{ key: decode(pair.slice(0, at).trim()), value: { stringValue: decode(pair.slice(at + 1).trim()) } }] : [];
  });
  const count = (key, value) => ({ key, value: { intValue: String(Math.max(0, Math.round(value ?? 0))) } });
  const send = (message) => {
    if (message?.role !== "assistant" || !message.usage) return;
    const usage = message.usage;
    const record = { attributes: [
      { key: "event.name", value: { stringValue: "api_request" } },
      { key: "model", value: { stringValue: String(message.model ?? "unknown") } },
      count("input_tokens", usage.input),
      count("output_tokens", usage.output),
      count("cache_read_tokens", usage.cacheRead),
      count("cache_creation_tokens", usage.cacheWrite),
    ] };
    fetch(`${endpoint.replace(/\/+$/, "")}/v1/logs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ resourceLogs: [{ resource: { attributes: resource }, scopeLogs: [{ logRecords: [record] }] }] }),
      signal: AbortSignal.timeout(1000),
    }).catch(() => {});
  };
  pi.on("message_end", (event) => send(event.message));
  // A subagent of the pi-subagents package is a session of its own, so its model calls are not this session's `message_end`: the package
  // says them on the event bus as `{type: "sdk", child, event}`, and they are counted with this run's.
  if (typeof pi.events?.on === "function") {
    pi.events.on("delegation:registry", (change) => {
      if (change?.type === "sdk" && change.event?.type === "message_end") send(change.event.message);
    });
  }
}
