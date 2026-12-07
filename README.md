# pi-token-usage-otel

A [Pi](https://github.com/earendil-works/pi) extension that posts the token usage of every model call to an OpenTelemetry endpoint, as an OTLP/HTTP JSON log record. It is small on purpose: one record per call, as it happens, with the counts and nothing else of the conversation.

The record has the shape of the `api_request` event that Claude Code exports (`input_tokens`, `output_tokens`, `cache_read_tokens`, `cache_creation_tokens`, `model`), so one receiver can read both agents.

## Install

```sh
pi install npm:@martynovs/pi-token-usage-otel
```

## Configure

It reads two of the standard OpenTelemetry variables, and does nothing unless an endpoint is set. It ignores the others (`OTEL_EXPORTER_OTLP_LOGS_ENDPOINT`, `OTEL_EXPORTER_OTLP_HEADERS`, `OTEL_EXPORTER_OTLP_PROTOCOL`, `OTEL_SDK_DISABLED`), so an `OTEL_EXPORTER_OTLP_ENDPOINT` that is already set for other tools receives the model names and token counts of every Pi run, without headers, as JSON:

| variable | meaning |
|---|---|
| `OTEL_EXPORTER_OTLP_ENDPOINT` | The base URL of the receiver. Records go to `<endpoint>/v1/logs`. Without it the extension is inert. |
| `OTEL_RESOURCE_ATTRIBUTES` | `key=value,key=value`: the resource attributes of every record, to tell runs apart (a worker, an issue). Values are percent-decoded, as in the OpenTelemetry SDKs. |

```sh
OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:4318 \
OTEL_RESOURCE_ATTRIBUTES=worker=w1,issue=42 \
pi
```

## What it posts

For each assistant message Pi ends that has usage, one request to `<endpoint>/v1/logs` with `Content-Type: application/json`:

| attribute | from |
|---|---|
| `event.name` | `api_request` |
| `model` | the message's `model`, or `unknown` when it names none |
| `input_tokens`, `output_tokens`, `cache_read_tokens`, `cache_creation_tokens` | `usage.input`, `usage.output`, `usage.cacheRead`, `usage.cacheWrite`, as whole numbers of at least 0, sent as text integers as OTLP's JSON mapping says |

The counts follow Pi: the cache counts are apart from the input count.

A post that fails or takes longer than a second is dropped, and the agent is never slowed or stopped by it. Nothing of the prompts, replies or tools is sent.

## Subagents

The subagents of [`@howarewoo/pi-subagents`](https://www.npmjs.com/package/@howarewoo/pi-subagents) are sessions of their own that load no extensions, so their model calls are not this session's. The package says each one on Pi's event bus as `delegation:registry`, and this extension counts them with the same resource attributes as the run that started them. Without that package nothing changes.

## Test

```sh
npm test
```

Uses Node's own test runner (Node 20 or later), a stand-in for Pi and a local receiver.

## License

MIT
