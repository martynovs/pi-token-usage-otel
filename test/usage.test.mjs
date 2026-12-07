// The extension against a stand-in for Pi and a receiver of its own: what it posts, and when it says nothing.

import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";

import extension from "../src/index.mjs";

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** A receiver that keeps what is posted to it. */
async function receiver(t) {
  const posts = [];
  const server = http.createServer((request, response) => {
    let text = "";
    request.on("data", (chunk) => (text += chunk));
    request.on("end", () => {
      posts.push({ url: request.url, type: request.headers["content-type"], body: JSON.parse(text) });
      response.end("{}");
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  return { posts, url: `http://127.0.0.1:${server.address().port}` };
}

/** The part of Pi an extension is given: its handlers, and the event bus when `events` is true. */
function pi(events = true) {
  const handlers = {};
  const channels = {};
  const stand = { handlers, channels, on: (name, handler) => (handlers[name] = handler) };
  if (events) stand.events = { on: (name, handler) => (channels[name] = handler) };
  return stand;
}

/** Load the extension as Pi does, with the given environment. */
function load(stand, environment) {
  const kept = {};
  for (const [name, value] of Object.entries(environment)) {
    kept[name] = process.env[name];
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  try {
    extension(stand);
  } finally {
    for (const [name, value] of Object.entries(kept)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

const exporting = (url, attributes = "run.id=w1") => ({
  OTEL_EXPORTER_OTLP_ENDPOINT: url,
  OTEL_RESOURCE_ATTRIBUTES: attributes,
});
const call = (usage = {}) => ({
  role: "assistant",
  model: "gpt-6.2-sol",
  usage: { input: 135, output: 5, cacheRead: 1024, cacheWrite: 0, ...usage },
});
const attributes = (record) => Object.fromEntries(record.attributes.map((a) => [a.key, Object.values(a.value)[0]]));
const record = (post) => post.body.resourceLogs[0].scopeLogs[0].logRecords[0];

async function posts(receiving, count) {
  for (let i = 0; i < 100 && receiving.posts.length < count; i++) await pause(20);
  await pause(60);
  return receiving.posts;
}

test("it does nothing without an endpoint", () => {
  const stand = pi();
  load(stand, { OTEL_EXPORTER_OTLP_ENDPOINT: undefined, OTEL_RESOURCE_ATTRIBUTES: "run.id=w1" });
  assert.deepEqual(Object.keys(stand.handlers), []);
  assert.deepEqual(Object.keys(stand.channels), []);
});

test("a model call is posted as an api_request log, with the resource attributes of the environment", async (t) => {
  const receiving = await receiver(t);
  const stand = pi();
  load(stand, exporting(receiving.url, "run.id=w1, service.name = pi ,malformed,=x"));
  stand.handlers.message_end({ message: call() });
  const [post] = await posts(receiving, 1);

  assert.equal(post.url, "/v1/logs");
  assert.equal(post.type, "application/json");
  const resource = Object.fromEntries(post.body.resourceLogs[0].resource.attributes.map((a) => [a.key, a.value.stringValue]));
  assert.deepEqual(resource, { "run.id": "w1", "service.name": "pi" });
  assert.deepEqual(attributes(record(post)), {
    "event.name": "api_request",
    model: "gpt-6.2-sol",
    input_tokens: "135",
    output_tokens: "5",
    cache_read_tokens: "1024",
    cache_creation_tokens: "0",
  });
});

test("resource attribute values are percent-decoded, and one that is not valid is kept as it is", async (t) => {
  const receiving = await receiver(t);
  const stand = pi();
  load(stand, exporting(receiving.url, "team=a%2Cb%3Dc,path=%E0%A4%A,run.id=w%201"));
  stand.handlers.message_end({ message: call() });
  const [post] = await posts(receiving, 1);
  const resource = Object.fromEntries(post.body.resourceLogs[0].resource.attributes.map((a) => [a.key, a.value.stringValue]));
  assert.deepEqual(resource, { team: "a,b=c", path: "%E0%A4%A", "run.id": "w 1" });
});

test("a message that names no model is still counted, under the model unknown", async (t) => {
  const receiving = await receiver(t);
  const stand = pi();
  load(stand, exporting(receiving.url));
  stand.handlers.message_end({ message: { ...call(), model: undefined } });
  const [post] = await posts(receiving, 1);
  assert.equal(attributes(record(post)).model, "unknown");
});

test("an endpoint with a trailing slash is posted to once, at /v1/logs", async (t) => {
  const receiving = await receiver(t);
  const stand = pi();
  load(stand, exporting(`${receiving.url}/`, ""));
  stand.handlers.message_end({ message: call() });
  const [post] = await posts(receiving, 1);
  assert.equal(post.url, "/v1/logs");
  assert.deepEqual(post.body.resourceLogs[0].resource.attributes, []);
});

test("counts are whole, never negative, and none that Pi did not say is none", async (t) => {
  const receiving = await receiver(t);
  const stand = pi();
  load(stand, exporting(receiving.url));
  stand.handlers.message_end({ message: call({ input: 10.6, output: -3, cacheRead: undefined, cacheWrite: 7 }) });
  const [post] = await posts(receiving, 1);
  const sent = attributes(record(post));
  assert.deepEqual(
    [sent.input_tokens, sent.output_tokens, sent.cache_read_tokens, sent.cache_creation_tokens],
    ["11", "0", "0", "7"],
  );
});

test("only an assistant message with usage is a model call", async (t) => {
  const receiving = await receiver(t);
  const stand = pi();
  load(stand, exporting(receiving.url));
  stand.handlers.message_end({ message: { role: "user", content: "hi" } });
  stand.handlers.message_end({ message: { role: "toolResult", usage: { input: 1, output: 1 } } });
  stand.handlers.message_end({ message: { role: "assistant", model: "m" } });
  stand.handlers.message_end({});
  await pause(200);
  assert.equal(receiving.posts.length, 0);
});

test("a subagent's model call arrives on the event bus and is counted; a change of it is not a call", async (t) => {
  const receiving = await receiver(t);
  const stand = pi();
  load(stand, exporting(receiving.url));
  const child = { id: "c1", generation: 1 };
  stand.channels["delegation:registry"]({ type: "sdk", child, event: { type: "message_end", message: call({ input: 1915, output: 5 }) } });
  stand.channels["delegation:registry"]({ type: "changed", child });
  stand.channels["delegation:registry"]({ type: "sdk", child, event: { type: "tool_execution_start" } });
  stand.channels["delegation:registry"]({ type: "sdk", child, event: { type: "message_end", message: { role: "user" } } });
  stand.channels["delegation:registry"](undefined);
  const found = await posts(receiving, 1);
  assert.equal(found.length, 1);
  assert.equal(attributes(record(found[0])).input_tokens, "1915");
});

test("a Pi with no event bus still counts its own calls", async (t) => {
  const receiving = await receiver(t);
  const stand = pi(false);
  load(stand, exporting(receiving.url));
  assert.deepEqual(Object.keys(stand.handlers), ["message_end"]);
  stand.handlers.message_end({ message: call() });
  assert.equal((await posts(receiving, 1)).length, 1);
});

test("an endpoint that is not there costs the agent nothing", async (t) => {
  const stand = pi();
  load(stand, exporting("http://127.0.0.1:1"));
  assert.doesNotThrow(() => stand.handlers.message_end({ message: call() }));
  await pause(100);
});
