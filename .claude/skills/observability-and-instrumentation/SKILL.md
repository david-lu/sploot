---
name: observability-and-instrumentation
description: Use for service and infrastructure observability, structured logs, metrics, distributed traces, production alerts and runbooks. Covers HTTP handlers, workers and external dependencies.
license: MIT
---

# Make service failures diagnosable

Start with a question an operator needs to answer. For example, did the latest release slow down a scene metadata lookup, did the upstream host slow down, or did callers start retrying?

## Pick a signal

| Question | Measure | Check |
| --- | --- | --- |
| How many requests fail? | Request counts by route template, method and status class | Compare failures with total traffic over the same interval. |
| Which step got slower? | Duration histograms and trace spans for the handler, pool wait, query and outbound call | Compare p50, p95 and p99 before and after the release. |
| Are workers falling behind? | Queue age, depth, throughput, retries and worker utilization | Separate new jobs from retry attempts. |
| What happened to a single request? | Structured logs correlated with a trace or request ID | Follow it from entry to the terminal outcome. |

## Preserve context and privacy

Generate a request ID at ingress or use one from a trusted gateway. Include the entry point when a worker accepts both scheduled and manual runs. Carry context across internal calls and queue messages. Record each retry separately from the final result.

For example, a service that loads scene metadata might emit this event.

```json
{
  "event": "scene_metadata_lookup",
  "entryPoint": "http",
  "requestId": "example-42",
  "provider": "supersplat",
  "outcome": "timeout",
  "attempt": 2,
  "durationMs": 1500
}
```

Allowlist fields. Keep request IDs in logs and traces. Use a small fixed set of metric labels such as provider and outcome. Map unknown hosts to `other`. Omit local file names, raw URLs, query strings, tokens, cookies and request bodies. Check automatically collected span attributes and exception messages for the same data.

Use the service's existing telemetry stack. With OpenTelemetry, initialize instrumentation before loading instrumented libraries. Sample high-volume traces and check that slow or failed requests remain diagnosable. Avoid adding browser tracking when the question can be answered on the server.

## Test the signal

1. In an isolated environment, send a success, a simulated upstream timeout and a successful retry. Confirm the counters distinguish attempts from requests.
2. Follow one request through its spans and logs. Confirm a synthetic private URL or token never appears in exported data. Check that changing IDs leaves the number of metric series stable.
3. Alert on a sustained user-visible symptom using a service objective or measured baseline. Document what the alert means, the first query to run and who can act. For slow lookups, compare provider duration with total request duration before investigating the database.
4. Evaluate the alert against test data and verify recovery as well as firing. Use a test destination for notification checks.
