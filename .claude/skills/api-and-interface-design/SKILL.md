---
name: api-and-interface-design
description: Use when designing or reviewing an HTTP API, a client/server TypeScript contract, pagination, error responses, backwards compatibility or safe retries for writes.
license: MIT
---

# Design the API from the caller's side

Start with the caller and the data it needs. Sploot currently opens files and scene URLs in the browser. Check [open-scene.ts](../../../demo/open-scene.ts) and [links.ts](../../../demo/links.ts) before changing that path. Local files should stay local unless the user chooses to upload one.

## Write the contract first

Show a request, a successful response and a failure. Specify who can call the endpoint, which fields they can supply, what the server owns and which values may be absent or null. Keep wire types separate from database rows and browser objects such as `File`.

For example, a hypothetical saved view could use these types. The server derives the owner from the authenticated request.

```ts
type CreateView = { sceneId: string; title: string }
type SavedView = CreateView & { id: string; createdAt: string }
type ViewPage = { items: SavedView[]; nextCursor: string | null }
type ApiError = { error: { code: string; message: string } }
```

| Operation | Contract |
| --- | --- |
| `POST /api/views` | Accept `CreateView`. Return `201` with a `SavedView` and a UTC timestamp in ISO 8601 format. |
| `GET /api/views?limit=20` | Return `200` with a `ViewPage` scoped to the caller. Bound the limit and order by creation time and ID, newest first. |
| `PATCH /api/views/:id` | Accept only editable fields. An omitted field stays unchanged. Reject `null` for required values. |

Validate untrusted JSON at runtime on each boundary, including responses from third parties. Return a stable error code that callers can branch on. Use `400` for malformed input, `401` for missing authentication, `403` for denied access or `404` to conceal a private resource, and `409` for conflicts. Keep internal exceptions out of responses.

## Make retries predictable

For a retriable create, generate one idempotency key per user action and reuse it across attempts. Document which writes are unsafe to retry.

1. Claim the key atomically with a unique constraint scoped to the caller and operation. Store a fingerprint of the validated input.
2. Reject reuse with different input. For an identical request, replay the stored result after checking access. While work is pending, return a documented conflict or a status URL.
3. Commit the local write and its result together. If an external service times out, reconcile the outcome before repeating the effect. Keep keys for the full retry window.

## Check compatibility

Prefer optional additions. Check old clients against the new response and new clients against older responses during rollout. Test invalid input, another user's ID, a page boundary with tied timestamps, simultaneous retries and a retry after a lost response. Check shared links still open in both Sploot and Monet when their format changes.
