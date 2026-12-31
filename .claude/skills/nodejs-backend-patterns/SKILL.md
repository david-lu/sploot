---
name: nodejs-backend-patterns
description: Use when implementing or reviewing Node.js and TypeScript backend services, serverless functions, HTTP handlers, middleware, authentication, rate limits or database access. Excludes WebGL and WebGPU rendering backends.
license: MIT
---

# Build a Node.js service

Sploot currently ships a static [Vite site](../../../vercel.json) and a browser library. Check the target runtime and existing handlers first. Keep server-only modules and credentials outside the client import graph. Anything exposed through `VITE_*` can reach the browser.

## Follow a request

1. **HTTP handler.** Check the method and content type, cap the body size before buffering, then validate path, query and body. Pass the parsed values to the service. A TypeScript assertion alone accepts arbitrary input.
2. **Access.** Identify the caller with the platform's verified identity or an established auth library. Check access to the requested resource on each operation. For cookie sessions, protect writes against cross-site requests. Limit browser origins to those required.
3. **Service.** Keep business rules independent of the HTTP framework. Pass storage and network clients in so tests can simulate timeouts and conflicts. Small handlers can do this with functions.
4. **Storage.** Parameterize queries and scope reads and writes to the caller. Let constraints resolve concurrent creates. Return only the fields the caller needs.
5. **Response.** Map known failures to the agreed status and error code. Log unexpected failures with a request ID and send a generic error. Mark private responses `Cache-Control: private, no-store`.

For example, a read handler for a saved view can take the authenticated owner and a validated view ID separately. The storage query must constrain both IDs.

```ts
type FindView = (ownerId: string, id: string) =>
  Promise<{ id: string; title: string } | null>

export async function readView(ownerId: string, id: string, find: FindView) {
  const view = await find(ownerId, id)
  const headers = { 'Cache-Control': 'private, no-store' }
  if (!view) {
    return Response.json(
      { error: { code: 'VIEW_NOT_FOUND', message: 'View unavailable' } },
      { status: 404, headers },
    )
  }
  return Response.json({ id: view.id, title: view.title }, { headers })
}
```

## Bound the work

- Give outbound requests deadlines within the handler's time budget. Propagate cancellation and bound concurrent work. Retry only safe operations with backoff, jitter and a limit.
- Keep large scene transfers off the request path when possible. If the server needs remote metadata, resolve a supported provider and scene ID to a known host. Enforce redirect, byte and time limits. Browser URL support in [open-scene.ts](../../../demo/open-scene.ts) is broader than a server should accept.
- Rate limit expensive operations per caller. Use a shared limiter across instances and report `429` with a retry delay.
- Reuse a bounded connection pool per warm process and release checked-out clients in `finally`. For a long-running server, stop accepting work, drain requests against a deadline and close the pool on shutdown. For a hosted function, use the platform's handler lifecycle.

## Verify

Exercise the real handler with valid and malformed requests, an unauthenticated request and a second user's resource. Simulate a slow dependency and a storage failure. Check for bounded completion, released resources, consistent error responses and no private data in logs or cached responses.
