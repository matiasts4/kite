# `kite-remote/v1` Wire Protocol Specification

`kite-remote/v1` is the versioned HTTP + WebSocket remote control contract connecting **Kite Code Desktop** (`src-tauri/src/remote/`) and mobile/remote clients such as **`kite-mobile`** (Android / iOS).

---

## 1. Transport, Ports & Pairing URI

- **Default Port**: `17420` (configurable via `remote_gateway_configure`).
- **Bind Modes**:
  - `"loopback"` (`127.0.0.1:<port>`): Local testing / SSH / Tailscale Serve-only loopback proxy.
  - `"lan"` (`0.0.0.0:<port>`): Accepts connections on local Wi-Fi/LAN and private overlay networks (e.g. Tailscale `100.64.0.0/10`).
- **External Access (Kite Relay & Domain `tunnel.kitecode.dev`, Custom Public URL & Optional Tailscale)**:
  - **Primary (Kite Relay)**: When Desktop connects to a Kite Hub exposing `"relay"` capability (for example `https://tunnel.kitecode.dev`), it maintains an authenticated outbound multiplexed binary tunnel (`wss://<hub>/ws/relay?nodeId=<peerSlug>`) so mobile clients reach Desktop directly over `https://tunnel.kitecode.dev/r/<peerSlug>` (HTTP + WebSocket + `Range 206` streaming) without Tailscale bandwidth bottlenecks.
  - **Optional (Tailscale / Custom Public URL)**: Desktop can also configure a fixed `publicUrl` or optional Tailscale Serve/Funnel (`tailscale serve --bg --https=443 http://127.0.0.1:<port>` / `tailscale funnel --bg --https=443 http://127.0.0.1:<port>`). When `tailscaleMode == "off"`, Desktop omits `*.ts.net` and `100.64.0.0/10` candidates.
  - Portless `https://` / `wss://` candidate URLs (including `/r/<peerSlug>` path-prefixed relay URLs) use TLS port `443` (never `:17420`).
- **QR Pairing URI**:
  ```text
  kite-remote://pair?v=1&host=<primaryHost>&port=<port>&hosts=<csvPercentEncodedCandidates>&code=<6digits>&secret=<hexSecret>&name=<urlEncodedHostName>
  ```
  - `primaryHost`: Primary reachable candidate (Kite Relay `https://tunnel.kitecode.dev/r/<peerSlug>`, fixed `publicUrl`, or LAN IPv4).
  - `hosts`: Comma-separated ordered candidate entries (percent-encoded `https://` relay/public URLs, LAN IPv4s, and optional Tailscale entries when enabled). Encoded by Desktop's SVG QR generator up to ISO/IEC 18004 Level M Version 15 (`412` UTF-8 bytes).
  - `code`: 6-digit numeric one-time code (failed `POST /api/v1/pair` `401`/`410` responses include a 250ms rate-limit backoff).
  - `secret`: 32-char lowercase hex secret (16 random bytes).
  - `ttl`: 300 seconds (`expiresAtUnixMs`), single-use.

---

## 2. HTTP Endpoints (`http://<host>:<port>`)

CORS headers (`Access-Control-Allow-Origin: <validatedOrigin>`, `Vary: Origin`, `Access-Control-Allow-Headers: Content-Type, Authorization, Range, If-Range, If-Match`, `Access-Control-Allow-Methods: GET, HEAD, POST, OPTIONS`) are returned only when the request `Origin` matches `is_allowed_cors_origin` (loopback, Tauri localhost, `kitecode.dev` / `*.kitecode.dev`, Tailscale `.ts.net` / `100.64.0.0/10`, or configured `publicUrl`), and `OPTIONS /*` returns `204 No Content`.

### `GET /ws/relay?nodeId=<slug>` & `/r/<slug>/*` (Binary Multiplexed Reverse Relay)
- **`GET /ws/relay?nodeId=<slug>`**: Authenticated (`Authorization: Bearer <deviceToken>` or `?ticket=<wsTicket>`, requires `steer` or `admin` scope). Registers a persistent binary multiplexed tunnel bound to `(slug, deviceId)` with 9-byte big-endian frames (`Open`, `Data`, `Close`, `Reset`, `WindowUpdate`, `Ping`, `Pong`), `64 KiB` chunks, `2 MiB` per-stream credit window, and `MAX_RELAY_STREAMS = 32`. Prevents tunnel hijack by other devices while permitting same-device reconnect.
- **`/r/<slug>` & `/r/<slug>/*`**: Public reverse-proxy path prefix on the Hub (e.g. `https://tunnel.kitecode.dev/r/peer-pc/*`). Rewrites only the HTTP request target to strip `/r/<slug>`, preserves WebSocket upgrades and loopback `X-Forwarded-Proto: https`, streams bidirectional TCP bytes through the peer tunnel (end-to-end authenticated by Desktop's own `AuthStore`), and returns HTTP `503` JSON (`{"error":"Desktop node is offline","code":"relay_peer_offline"}`) immediately when `<slug>` is offline.

### `GET /api/v1/health`
Returns `200 OK`:
```json
{
  "ok": true,
  "protocol": "kite-remote/v1",
  "appVersion": "0.1.89",
  "hostName": "WORKSTATION",
  "pairingActive": true
}
```

### `GET /api/v1/session`
Validates a paired device token via `Authorization: Bearer <deviceToken>` (or single-use `?ticket=<wsTicket>`).
- `200 OK`: `{ "ok": true, "deviceId": "uuid-v4" }`
- `401 Unauthorized`: `{ "error": "unauthorized" }` (used by native WebSocket clients to distinguish revoked tokens from transient LAN errors).

### `POST /api/v1/ws-ticket`
Authenticated (`Authorization: Bearer <deviceToken>`). Issues a short-lived (60s), single-use WebSocket upgrade ticket so browser clients do not pass long-lived device tokens in URLs.
- `200 OK`: `{ "ticket": "<hex-ticket>", "expiresAtUnixMs": 1791770286543 }`
- `401 Unauthorized`: Missing, invalid, or revoked device token.

### `POST /api/v1/pair`
Maximum request body: `64 KiB` (`413 Payload Too Large` if exceeded).

Request JSON:
```json
{
  "code": "482910",
  "secret": "a1b2c3d4e5f6...",
  "deviceName": "Pixel 9",
  "platform": "android"
}
```
(`platform` is `"android" | "ios" | "web"`).

Responses:
- `200 OK`:
  ```json
  {
    "deviceId": "uuid-v4",
    "deviceToken": "64-hex-char-token",
    "hostName": "WORKSTATION",
    "protocol": "kite-remote/v1",
    "wsPath": "/ws"
  }
  ```
- `400 Bad Request`: Malformed JSON, empty `deviceName`, or unsupported `platform`.
- `401 Unauthorized`: Invalid `code` or `secret` (constant-time comparison).
- `410 Gone`: No active pairing session, expired TTL, or pairing code already consumed.

### `GET /api/v1/mobile/update`
Authenticated (`Authorization: Bearer <deviceToken>` or `?ticket=<wsTicket>`, requires `observe` scope). Optional query `?currentVersionCode=<u32>`.
Returns `200 OK` with `{ "available": boolean, "updateAvailable": boolean, "currentVersionCode": number | null, "downloadPath": "/api/v1/mobile/update/apk", "manifest": MobileUpdateManifest | null, "latest": MobileUpdateManifest | null }`.

### `GET | HEAD /api/v1/mobile/update/apk`
Authenticated (`Authorization: Bearer <deviceToken>` or `?ticket=<wsTicket>`, requires `observe` scope). Streams the published APK binary with `Content-Type: application/vnd.android.package-archive`, `Accept-Ranges: bytes`, `ETag: "<sha256>"`, `X-Kite-Apk-Sha256: <sha256>`, `Content-Disposition: attachment; filename="<filename>"`, and `Cache-Control: no-store`.
- **`If-Match` (optional, RFC 9110)**: Evaluated before `Range`. If present and neither `*` nor matching the current APK `ETag` (quoted `"<sha256>"` or unquoted `<sha256>`), returns `412 Precondition Failed` with current `ETag` and `X-Kite-Apk-Sha256` headers.
- **`Range` + `If-Range` (optional, RFC 9110)**: When `Range` is present without `If-Range`, or when `If-Range` matches the current APK `ETag` (strong match against `"<sha256>"` or unquoted `<sha256>`), returns `206 Partial Content` with `Content-Range: bytes <start>-<end>/<total>`. When `If-Range` does not match, `Range` is ignored and the full APK is returned with `200 OK`, fresh `ETag`, and `X-Kite-Apk-Sha256`.
- **`416 Range Not Satisfiable`**: Returned for unsatisfiable byte ranges when `Range` is evaluated, including `Content-Range: bytes */<total>`, `Accept-Ranges: bytes`, `ETag: "<sha256>"`, and `X-Kite-Apk-Sha256: <sha256>`.
- **`404 Not Found`**: No published mobile APK manifest or binary is available.

### `GET /api/v1/workspace/file/preview` & `GET | HEAD /api/v1/workspace/file/raw`
Authenticated (`Authorization: Bearer <deviceToken>` or `?ticket=<wsTicket>`, requires `observe` scope). Query: `?path=<encodedPath>[&workspaceId=<id>][&relativeTo=<encodedPath>]`.
- Resolves Markdown (`.md`, `.markdown`, `.mdx`, up to 1 MiB) and raster images (`.png`, `.jpg`, `.jpeg`, `.webp`, `.gif`, `.bmp`, up to `15 MiB`) inside registered workspace roots and allowed Kite directories.
- Raster images stored in thread-scoped `chat-attachments/<threadId>/<resourceId>/` and Kite QA/browser screenshot artifact directories (`%TEMP%/kite-android-qa`, `kite-browser-qa`, `kite-qa`, `screenshots`, `browser-screenshots`, `qa-artifacts`) resolve with strict canonical path containment and are strictly **image-only** (non-image files inside attachment/artifact directories return `415 Unsupported Media Type`; path traversal returns `400 Bad Request`; > `15 MiB` returns `413 Payload Too Large`).
- Raw streams return `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'`, `Accept-Ranges: bytes`, and `Cache-Control: private, max-age=30`.

### `GET /api/v1/campaigns/evidence` (and `HEAD`)
Authenticated (`Authorization: Bearer <deviceToken>` or `?ticket=<wsTicket>`, requires `observe` scope). Query: `?sliceId=<sliceId>&artifactIndex=<n>`.
- Streams a verified campaign slice evidence artifact (PNG screenshot, video, log, or diff) strictly path-jailed to `<repo>/.kite/campaigns/<campaignId>/slices/<sliceId>/evidence/`.
- Returns `401 Unauthorized` when unauthenticated, `400 Bad Request` for missing/invalid query parameters, and `404 Not Found` when the slice or artifact index does not exist.

### `POST /api/v1/threads/:id/attachments`
Authenticated (`Authorization: Bearer <deviceToken>` or `?ticket=<wsTicket>`, requires `steer` scope). Maximum JSON request body: `15 MiB` (decoded binary cap: `10 MiB`).
- `:id` must match `[A-Za-z0-9_-]{1,80}` (`400 Bad Request` otherwise).
- Request JSON:
  ```json
  {
    "displayName": "capture.png",
    "mimeType": "image/png",
    "dataBase64": "<raw-base64-or-data-url>"
  }
  ```
- Supported MIME types: `image/png`, `image/jpeg`, `image/webp`, `image/gif`, `image/bmp`, `text/plain` (`415 Unsupported Media Type` otherwise).
- Responses:
  - `200 OK`:
    ```json
    {
      "ok": true,
      "attachment": {
        "resourceId": "uuid-v4",
        "displayName": "capture.png",
        "isDirectory": false,
        "byteSize": 48210,
        "mimeType": "image/png",
        "path": "C:\\Users\\...\\chat-attachments\\<threadId>\\<resourceId>\\capture.png"
      }
    }
    ```
  - `400 Bad Request`: Invalid `threadId`, malformed JSON, or invalid base64.
  - `401 Unauthorized`: Missing, invalid, or revoked device token.
  - `413 Payload Too Large`: JSON or decoded payload exceeds the `10 MiB` binary limit.
  - `415 Unsupported Media Type`: Disallowed MIME type.

### `GET /__kite_preview__/open?session=<previewSessionToken>` & Authenticated Root Reverse Proxy (`/*`)
Supports live local web preview over LAN and Tailscale without exposing the session token in visible URLs:
- `GET /__kite_preview__/open?session=<token>`: validates an active, device-bound 64-hex preview session token (30m TTL).
  - Valid token -> `302 Found` with `Location: /`, `Set-Cookie: kite_preview_session=<token>; Path=/; HttpOnly; SameSite=Lax`, and `Cache-Control: no-store`.
  - Missing/invalid/expired/revoked token -> `401 Unauthorized` with `Cache-Control: no-store`.
- Any HTTP request (`GET`, `HEAD`, `POST`, `PUT`, `PATCH`, `DELETE`, `OPTIONS`, body cap `16 MiB`) whose path is **not** a reserved Kite Remote control endpoint AND carries a valid `Cookie: kite_preview_session=<token>` is reverse-proxied strictly to `http://127.0.0.1:<validatedPort><path><query>`:
  - **Reserved control routes (never proxied)**: `/__kite_preview__/*`, `/ws`, `/ws/*`, `/api/v1/health`, `/api/v1/session`, `/api/v1/pair`, `/api/v1/mobile/*`, `/api/v1/workspace/*`, `/api/v1/threads/*` (enforced after percent-decoding and lexical normalization).
  - **Security guardrails**: target strictly `127.0.0.1:<validatedPort>` (zero SSRF), strips hop-by-hop headers, rewrites `Host: 127.0.0.1:<port>`, strips `kite_preview_session` from forwarded upstream `Cookie` headers, blocks upstream `Set-Cookie` from overwriting `kite_preview_session`, and rewrites upstream loopback `Location` redirects (`http://localhost:<port>/...`, `http://127.0.0.1:<port>/...`, `http://[::1]:<port>/...`) back to relative `/...`.
  - Requests without a valid `kite_preview_session` cookie are never proxied (`401 Unauthorized` for invalid/expired cookie, `404 Not Found` when absent).

---

## 3. WebSocket Endpoint (`/ws`)

- URL: `ws://<host>:<port>/ws?ticket=<wsTicket>` (obtained via `POST /api/v1/ws-ticket`) OR `Authorization: Bearer <deviceToken>` header. Query `?token=<deviceToken>` is always rejected with `401 Unauthorized`.
- **Optional Wire Compression (`?compress=gzip`)**: Clients advertising `?compress=gzip` (alongside `?ticket=<wsTicket>` or `Authorization: Bearer`) opt in to RFC 1952 gzip compression for outbound server JSON frames `>= 2 KiB` (`WS_COMPRESS_THRESHOLD_BYTES = 2048`), delivered as WebSocket `Binary` frames (`0x1f 0x8b...`) whenever compressed size is smaller than raw UTF-8. Smaller control/delta frames stay plain UTF-8 `Text` frames, and clients omitting `compress=gzip` always receive plain `Text` frames. Servers supporting this advertise `"wsGzip"` in `bootstrap.capabilities`.
- Authentication and `Origin` validation (`is_allowed_cors_origin` when an `Origin` header is present) happen during the HTTP upgrade handshake. Invalid, missing, or revoked credentials are rejected with `401 Unauthorized`, and disallowed `Origin` headers are rejected with `403 Forbidden` before upgrading.
- Revoking a device via `remote_gateway_revoke_device` removes the stored token hash and immediately closes active WebSocket connections owned by that `deviceId`.

### Frame Envelope (UTF-8 JSON Text Frames / Optional Gzip Binary Frames)

1. **Client -> Host Request**:
   ```json
   { "type": "req", "id": "req-uuid", "method": "thread.list", "params": { "workspaceId": "..." } }
   ```
2. **Host -> Client Response**:
   - Success:
     ```json
     { "type": "res", "id": "req-uuid", "ok": true, "result": { ... } }
     ```
   - Error:
     ```json
     { "type": "res", "id": "req-uuid", "ok": false, "error": { "code": "invalid_params", "message": "..." } }
     ```
3. **Host -> Client Push Event**:
   ```json
   { "type": "event", "event": "thread.delta", "seq": 12, "ts": 1791770226543, "payload": { ... } }
   ```
4. **Heartbeat**:
   - Client/Host sends `{ "type": "ping", "ts": 1791770226543 }`
   - Peer replies `{ "type": "pong", "ts": 1791770226543 }`

---

## 4. RPC Methods (`kite-remote/v1`)

### System & Workspaces
- **`system.ping`** `{}` -> `{ "ok": true, "serverTimeMs": number, "connectedClients": number }`
- **`system.bootstrap`** `{}` ->
  ```json
  {
    "protocol": "kite-remote/v1",
    "locale": "en",
    "hostName": "string",
    "appVersion": "string",
    "hostProfile": {
      "os": "windows | linux | macos | unknown",
      "arch": "x86_64 | aarch64",
      "defaultShell": "powershell | bash | zsh",
      "guiCapable": true,
      "toolchains": ["git", "cargo", "node"],
      "providers": ["antigravity", "codex", "claude"],
      "mcpServers": ["context7", "kite-memory"],
      "hostName": "string",
      "appVersion": "string",
      "detectedAtUnixMs": 1791770226543
    },
    "latestEventSeq": 42,
    "candidateUrls": ["https://tunnel.kitecode.dev/r/peer-pc", "http://192.168.1.42:17420"],
    "relay": { "enabled": true, "baseUrl": "https://tunnel.kitecode.dev", "activeTunnels": ["peer-pc"] },
    "workspaces": [Workspace],
    "agents": [AgentProfile],
    "providerModels": { "<providerId>": [ProviderModelOption] },
    "liveRuns": [LiveChatRun],
    "pendingApprovals": [{ "threadId": "string", "title": "string", "profileId": "string|null", "approval": {} }],
    "protocolVersion": 3,
    "capabilities": ["v2", "v3", "argosChief", "remoteNodes", "appearanceSync", "marketplace", "actionLedgerUndo", "hostProfile", "crossOsPorting", "eventReplay", "contextMirror"],
    "voiceCapabilities": {
      "cloudSttConfigured": true,
      "offlineSttReady": false,
      "elevenLabsTtsConfigured": false,
      "realtimeConfigured": false,
      "realtimeProviders": ["xai", "openai", "gemini_live", "elevenlabs"],
      "sttStreaming": true,
      "voiceModeV2": true,
      "proactiveRadar": true
    }
  }
  ```
- **`system.set_locale`** `{ "locale": "es" | "en" }` -> `{ "ok": true, "locale": "es" | "en" }` (updates Rust mirrored locale state, emits Desktop `remote:locale-changed`, and publishes WS `system.locale_changed`)
- **`context.summary`** `{ "workspaceId"?: string, "maxTokens"?: number }` -> `{ "workspaceId": string | null, "pulse": ProjectPulse | null, "ledger": { "totalRequests": number, "totalTokensSaved": number, "rawTokens": number, "compressedTokens": number, "savingsPercent": number, "cacheHits": number, "cacheHitRate": number, "estimatedUsdSaved": number, "activeCcrCount": number, "activeToolCacheCount": number, "sharedEntries": number, "readRecords": number, "savedTokens30d": number, "proEquivalentPct": number, "tier5xPct": number, "tier20xPct": number } }` (lightweight SQLite ledger totals + workspace pulse; never invokes host scans)
- **`roadmap.snapshot`** `{ "workspaceId"?: string, "cwd"?: string, "includeOdds"?: boolean }` -> `ProjectRoadmapSnapshotDto` + `"includeOdds": boolean` (when `includeOdds` is omitted or `false`, `modules[*].linkedOdds` is returned empty `[]` while keeping all module/ODD counts and progress stats)
- **`project_memory.context`** `{ "workspaceId"?: string, "cwd"?: string, "projectKey"?: string, "maxChars"?: number }` -> `{ "projectKey": string, "markdown": string, "entryCount": number, "needsReviewCount": number, "charCount": number, "stats": ProjectMemoryStats }` (`maxChars` defaults to `2000`, capped at `16000`)
- **`project_memory.search`** `{ "workspaceId"?: string, "cwd"?: string, "projectKey"?: string, "query"?: string, "obsType"?: string, "status"?: string, "includeSuperseded"?: boolean, "limit"?: number }` -> `{ "projectKey": string, "count": number, "observations": [Observation], "stats": ProjectMemoryStats }` (`limit` clamped `1..50`)
- **`workspace.list`** `{}` -> `{ "workspaces": [Workspace] }`
- **`workspace.branches`** `{ "workspaceId": string }` -> `{ "current": string | null, "branches": string[] }`
- **`workspace.changes`** `{ "workspaceId": string }` -> `WorkspaceChanges` (includes optional additive `"headSha": string` when the workspace is a Git repository with a resolved `HEAD`)
- **`workspace.file_diff`** `{ "workspaceId": string, "path": string, "untracked"?: boolean }` -> `WorkspaceFileDiff`
- **`workspace.git_checkout_branch`** `{ "workspaceId": string, "branch": string, "createIfMissing"?: boolean, "createWorktree"?: boolean }` (`steer` scope) -> Validates `branch`, rejects dirty working trees unless `createWorktree: true` (in which case it provisions an isolated `.kite/worktrees/port-*` worktree), and returns `{ "ok": true, "workspaceId": string, "branch": string, "worktreeCreated": boolean, ... }`.
- **`workspace.git_clone`** `{ "gitUrl": string, "directoryName"?: string, "branch"?: string }` (`steer` scope) -> Strictly validates `gitUrl` (`https://`, `ssh://`, or `git@`; rejects `file://`, whitespace, control chars, leading `-`, `..`) and `directoryName` (`[A-Za-z0-9._-]+`), clones into `<parent_of_first_workspace_or_home>/kite-workspaces/<dir>` using the node's own Git credentials, registers the cloned repository in `persist`, and returns `{ "ok": true, "workspace": Workspace, "gitRemoteUrl": string | null, "gitBranch": string | null }`.

### Providers & Models
- **`provider.models`** `{ "provider": string, "forceRefresh"?: boolean, "connectionId"?: string }` -> `{ "provider": string, "models": [ProviderModelOption], "cached": boolean, "catalogState": "ready" | "missing-binary" | "signed-out" }`

### Threads & Approvals
- **`thread.list`** `{ "workspaceId"?: string, "agentId"?: string, "allAgents"?: boolean, "includeArchived"?: boolean }` -> `{ "summaries": [ThreadSummary], "liveRuns": [LiveChatRun] }`
  - When `allAgents: true` (and `agentId` is omitted), returns all agent profile threads and their live runs in a single RPC call without N+1 per-agent fan-out.
  - Each `ThreadSummary` includes `revision` (`string | number | null`), `itemCount` (`number`), and `changedFilesSummary` (`SubagentChangedFilesSummary | null`, aggregated across `items` and `subagentRuns`) so remote clients can detect transcript changes and review diffs without reloading full payloads.
- **`thread.load`** `{ "threadId": string, "agentId"?: string, "subscribe"?: boolean, "knownRevision"?: string | number, "tailItems"?: number, "includeSubagentFiles"?: boolean }` -> Full projected `ExtendedChatThread` JSON (with additive `"truncated": boolean`, `"totalItems": number`, and `"receipt"?: UsageReceipt` when usage metrics are present), OR `{ "notModified": true, "threadId": string, "revision": string | number }` when `knownRevision` matches the thread's current revision (auto-subscribes caller to live updates if active or when `subscribe: true` in both cases). When `tailItems > 0` and `totalItems > tailItems`, `items` is sliced to the last `tailItems` entries and `"truncated": true`. When `includeSubagentFiles: false`, per-file arrays inside `subagentRuns[*].changedFilesSummary.files` are stripped while keeping counts.
- **`thread.rename`** `{ "threadId": string, "title": string }` (`steer` scope) -> Validates non-empty title without control characters (`<= 200` chars), persists title update, refreshes `thread_index`, publishes `thread.summary_updated`, and returns `{ "ok": true, "threadId": string, "title": string }`.
- **`thread.export_portable`** `{ "threadId": string, "includeDirty"?: boolean }` (`steer` scope) -> Exports a secret/path-scrubbed `PortableThreadBundle` (schema v2) including `sourceHost` (`HostProfile`), git metadata, and optional bounded `dirtyPatch`; returns `{ "ok": true, "bundle": PortableThreadBundle }`.
- **`thread.import_portable`** `{ "bundle": PortableThreadBundle, "workspaceId": string, "targetThreadId"?: string, "sourceNodeId"?: string, "createWorktree"?: boolean, "worktreeBranch"?: string, "applyDirtyPatch"?: boolean, "portMode"?: "auto" | "raw", "kickoffPrompt"?: string, "titleOverride"?: string, "autoKickoff"?: boolean }` (`steer` scope) -> Imports a `PortableThreadBundle`, optionally provisions an isolated port worktree (`createWorktree` defaults to `true`) and applies `dirtyPatch` (`applyDirtyPatch` defaults to `true`), computes a cross-OS `PortCompatibilityReport` (`portMode` defaults to `"auto"`), persists `remoteTransfer` provenance, publishes `thread.summary_updated`, optionally starts a turn when `kickoffPrompt` is non-empty or `autoKickoff: true` in `"auto"` mode, and returns `ImportPortableThreadResult` + `"ok": true` + optional `"startedRunId"`.
- **`thread.mark_read`** `{ "threadId": string }` -> `{ "ok": true, "threadId": string, "unread": false, "changed": boolean, "summary": ThreadSummary | null }` (marks thread & matching notifications read and emits `thread.summary_updated`)
- **`thread.create`** `{ "kind": "general" | "agent", "workspaceId"?: string, "provider"?: string, "agentId"?: string, "model"?: string, "mode"?: string, "plan"?: boolean }` -> Created `ExtendedChatThread` JSON
- **`thread.send`** `{ "threadId": string, "prompt"?: string, "attachments"?: StagedAttachmentPayload[], "attachmentIds"?: string[], "agentId"?: string, "provider"?: string, "model"?: string, "mode"?: string, "plan"?: boolean, "clientMessageId"?: string }` -> Starts turn via `start_chat_turn` / `start_agent_chat_turn`, auto-subscribes caller to `threadId`, returns `{ "schemaVersion": 1, "runId": string, "thread": ExtendedChatThread, "clientMessageId"?: string }`. `prompt` may be empty (`""`) when `attachments` or `attachmentIds` is non-empty; staged attachments appear on the resulting user `ChatItem.attachments`.
- **`thread.cancel`** `{ "threadId": string, "agentId"?: string }` -> `{ "ok": true, "threadId": string }`
- **`thread.configure`** `{ "threadId": string, "provider"?: string, "model"?: string, "mode"?: string, "plan"?: boolean, "effort"?: string }` -> Updated `ExtendedChatThread` JSON
- **`thread.approve`** `{ "threadId": string, "approvalId"?: string, "requestId"?: string, "decision": "allowOnce" | "allowForSession" | "alwaysAllow" | "deny" | "denyAndStop" }` -> Updated `ExtendedChatThread` JSON
- **`thread.respond_input`** `{ "threadId": string, "requestId"?: string, "answers": object }` -> Updated `ExtendedChatThread` JSON
- **`thread.subscribe`** `{ "threadId": string }` -> `{ "ok": true, "threadId": string }`
- **`thread.unsubscribe`** `{ "threadId": string }` -> `{ "ok": true, "threadId": string }`

### Agents, Playbooks, Subagents & Swarms
- **`agent.list`** `{}` -> `{ "agents": [AgentProfile], "availability": object }`
- **`agent.playbooks.list`** `{ "agentId"?: string }` -> `{ "playbooks": [...], "runs": [...] }`
- **`agent.playbooks.run`** `{ "playbookId": string, "workspaceId"?: string, "prompt"?: string }` -> `{ "ok": true, "run": PlaybookRunRecord }`
- **`agent.suggestions.list`** `{ "agentId"?: string, "status"?: string }` -> `{ "suggestions": [...], "pendingCount": number }`
- **`agent.suggestions.accept`** `{ "agentId": string, "suggestionId": string }` -> `{ "ok": true, ... }`
- **`agent.suggestions.dismiss`** `{ "agentId": string, "suggestionId": string, "reason"?: string }` -> `{ "ok": true, ... }`
- **`agent.items.list`** `{ "agentId"?: string, "status"?: string }` -> `{ "items": [...] }`
- **`agent.items.answer`** `{ "agentId": string, "itemId": string, "answer": string, "resumeThread"?: boolean }` -> `{ "ok": true, "item": AgentWorkItem }`

### Evolution Campaigns (Mobile HITL)
- **`campaign.list`** `{ "agentId"?: string }` -> `{ "campaigns": [EvolutionCampaign] }`
- **`campaign.digest`** `{ "campaignId"?: string }` -> `{ "digest": CampaignReviewDigest }`
- **`campaign.start`** `{ "campaignId": string }` -> `{ "campaign": EvolutionCampaign }`
- **`campaign.pause`** `{ "campaignId": string }` -> `{ "campaign": EvolutionCampaign }`
- **`campaign.resume`** `{ "campaignId": string, "addQuotaBudgetPercent"?: number }` -> `{ "campaign": EvolutionCampaign }`
- **`campaign.proposal.approve`** `{ "sliceId": string, "autoStart"?: boolean }` -> `{ "slice": CampaignSlice }`
- **`campaign.slice.accept`** `{ "sliceId": string }` -> `{ "slice": CampaignSlice }`
- **`campaign.slice.reject`** `{ "sliceId": string, "reason"?: string }` -> `{ "slice": CampaignSlice }`
- **`subagent.list`** `{ "threadId"?: string, "workspaceId"?: string, "limit"?: number }` -> `{ "runs": [...] }` (or `{ "detail": ... }` when `threadId` + `subagentId` provided, or filtered list by `threadId`)
- **`subagent.run`** `{ "workspaceId": string, "task"?: string, "tasks"?: string[], "n"?: number, "role"?: string, "provider"?: string, "model"?: string, "effort"?: string, "workspace"?: "inherit" | "share" | "branch", "overrideStack"?: boolean, "parentThreadId"?: string, "wait"?: boolean, "timeoutMs"?: number }` (`steer` scope) -> Dispatches local subagent thread(s) on this node and returns `{ "ok": true, "status": "submitted" | "settled" | "timed_out", "threadId": string, "address": string, "addresses": string[], "workspaceId": string, "settled": boolean, "timedOut": boolean, "text": string, "results"?: [...], "receipt"?: UsageReceipt }`.
- **`subagent.wait`** `{ "threadId"?: string, "threadIds"?: string[], "timeoutMs"?: number }` (`observe` scope) -> Waits up to `timeoutMs` for subagent thread(s) to settle and returns `{ "ok": true, "settled": boolean, "timedOut": boolean, "threadId": string, "state": string, "text": string, "results": [{ "threadId", "settled", "state", "text", "receipt"?: UsageReceipt }], "receipt"?: UsageReceipt }`.
- **`subagent.send`** `{ "threadId": string, "subagentId"?: string, "message": string }` -> `{ "ok": boolean, "run"?: object, "error"?: string }`
- **`subagent.stop`** `{ "threadId": string, "subagentId"?: string }` -> `{ "ok": boolean, "run"?: object, "error"?: string }`
- **`swarm.state`** `{ "threadId": string }` -> `SwarmState` JSON
- **`swarm.post`** `{ "threadId": string, "message": string, "to"?: string }` -> `{ "ok": boolean, "result"?: object, "swarmState"?: object, "error"?: string }`
- **`swarm.kill`** `{ "threadId": string, "memberName": string }` -> `{ "ok": boolean, "result"?: object, "swarmState"?: object, "error"?: string }`

### Voice Dictation, Argos Voice Mode & Realtime Audio
- **`voice.transcribe`** `{ "audioBase64": string, "mimeType"?: string, "language"?: string }` -> `{ "text": string, "backend": "cloud_stt" | "offline_stt", "durationMs": number }`
  - Max decoded audio size: `15 MiB`.
- **`voice.argos.turn`** `{ "transcript"?: string, "audioBase64"?: string, "mimeType"?: string, "language"?: string, "mode"?: string, "workspaceId"?: string, "history"?: Array<{ "role": "user"|"assistant", "content": string }>, "requestTts"?: boolean }` ->
  ```json
  {
    "turnId": "string",
    "transcript": "string",
    "reply": "string",
    "receipts": [],
    "proposal": null,
    "strategy": "string",
    "durationMs": 420,
    "ttsAudioBase64": "optional-base64-mp3",
    "ttsMimeType": "audio/mpeg"
  }
  ```
- **`voice.proactive.resolve`** `{ "operation": "answer_needs_you" | "accept_suggestion" | "dismiss_suggestion" | "approve_campaign_proposal", "itemId"?: string, "suggestionId"?: string, "sliceId"?: string, "answer"?: string, "optionId"?: string, "confirmed"?: boolean, "query"?: string }` -> `{ "ok": boolean, "receipt"?: ActionReceipt, ... }` (`accept_campaign_slice` is strictly forbidden)
- **`voice.realtime.start`** `{ "provider"?: "xai" | "openai" | "gemini_live" | "elevenlabs", "voice"?: string, "workspaceId"?: string, "instructions"?: string, "tools"?: [object], "language"?: string, "turnDetection"?: { "prefixPaddingMs"?: number, "silenceDurationMs"?: number } }` -> `{ "ok": boolean, "status": RealtimeStatus, "error"?: string }`
- **`voice.realtime.audio`** `{ "pcm16Base64": string, "sampleRate": number }` -> `{ "ok": boolean }`
- **`voice.realtime.truncate`** `{ "itemId": string, "audioEndMs": number }` -> `{ "ok": boolean }`
- **`voice.realtime.tool_result`** `{ "callId": string, "outputJson"?: string, "output"?: any, "toolName"?: string }` -> `{ "ok": boolean, "callId"?: string, "error"?: string }`
- **`voice.realtime.send_text`** `{ "text": string, "role"?: "user" | "system" | "proactive", "respond"?: boolean }` -> `{ "ok": boolean, "provider"?: string, "sentEvents"?: number, "error"?: string }`
- **`voice.realtime.stop`** `{}` -> `{ "ok": boolean }`

### Local Web Preview
- **`preview.servers`** `{ "extraPorts"?: number[] }` -> `{ "servers": Array<{ "url": string, "host": string, "port": number, "source": string, "frameworkHint": string | null, "titleHint": string | null, "reachable": boolean }> }`
  - Discovers active loopback HTTP dev servers across `COMMON_DEV_PORTS`, open Desktop browser surfaces, and optional `extraPorts` (excluding privileged ports `< 1024`, non-HTTP ports, and Kite Remote's own gateway port).
- **`preview.start`** `{ "port": number, "workspaceId"?: string }` ->
  ```json
  {
    "sessionId": "uuid-v4",
    "token": "64-hex-char-token",
    "port": 5173,
    "frameworkHint": "Vite",
    "titleHint": "My App",
    "bootstrapPath": "/__kite_preview__/open?session=<token>",
    "cookieName": "kite_preview_session",
    "expiresAtUnixMs": 1791772000000
  }
  ```
  - Validates that `port` is an active discovered loopback HTTP server (`>= 1024`, not Kite Remote's own port). Bounded to 8 active sessions per gateway, 30-minute TTL, bound to the calling `deviceId`, and auto-revoked on `preview.stop` or device revocation.
- **`preview.stop`** `{ "sessionId": string }` -> `{ "ok": true, "sessionId": string, "stopped": boolean }`

### Portable Config Sync
- **`config.snapshot`** `{}` -> `PortableConfigSnapshot`
  ```json
  {
    "schemaVersion": 1,
    "exportedAtUnixMs": 1791772000000,
    "sourceHostName": "WORKSTATION",
    "agents": [PortableAgentProfile],
    "playbooks": [PlaybookDefinition],
    "campaigns": [EvolutionCampaign],
    "preferences": {
      "locale": "en",
      "subagentSettings": {}
    }
  }
  ```
  - Exports portable Agent profiles (including SOULs, autonomy policies, and linked skill refs), Playbooks, Evolution Campaigns & Focus Charters, and portable preferences (`locale`, `subagentSettings`).
  - Strictly strips sensitive fields (`token`, `secret`, `password`, `apiKey`, `credential`, `oauth`, `refresh_token`, `access_token`, `private_key`, `deviceToken`, `runToken`, `activeThreadId`) and machine-local filesystem paths (`authorizedRoots`, `repoRoot`, `workspacePath`, `cwd`, `worktreePath`, `baseDir`, `homeDir`, `C:\...`, `/home/...`, `/Users/...`, `/root/...`).
- **`config.apply`** `{ "snapshot": PortableConfigSnapshot, "mode"?: "merge" | "replace", "dryRun"?: boolean }` ->
  ```json
  {
    "applied": true,
    "dryRun": false,
    "counts": {
      "agentsAdded": 1,
      "agentsUpdated": 0,
      "playbooksAdded": 1,
      "playbooksUpdated": 0,
      "campaignsAdded": 1,
      "campaignsUpdated": 0,
      "preferencesUpdated": 1
    },
    "skippedSensitiveCount": 0,
    "warnings": []
  }
  ```
  - Validates `schemaVersion == 1` and `mode` in `"merge" | "replace"` (defaults to `"merge"`, `dryRun: false`).
  - Defensively scrubs incoming snapshots before persistence, preserves existing local `authorizedRoots` / local workspace paths when updating an existing agent ID, forces newly imported campaigns to `"paused"` so they never auto-fire unexpectedly on the target node, and supports non-mutating `dryRun: true` previews.

### Event Replay, Receipts & Budgets
- **`events.replay`** `{ "afterSeq": number, "threadId"?: string, "limit"?: number }` (`observe` scope) -> Replays buffered/persisted push events strictly after `afterSeq` (clamped `limit` `1..500`, default `200`, optional `threadId` filter including global events), returning `EventReplayPage`: `{ "events": [EventFrame], "latestSeq": number, "oldestAvailableSeq": number | null, "resyncRequired": boolean, "truncated": boolean }`.
- **`receipts.summary`** `{ "sinceUnixMs"?: number, "nodeId"?: string, "limit"?: number }` (`observe` scope) -> Returns `{ "summaries": [NodeReceiptSummary], "recent": [RemoteExecutionReceipt] }` from the shared remote execution receipt ledger (`limit` default `50`, capped at `500`).
- **`budgets.status`** `{}` (`observe` scope) -> Returns `{ "scopes": [BudgetScopeState] }` from the shared unattended budget and circuit-breaker guard store.

### Context Mirror (Model A)
- **`context_mirror.push`** `{ "payload": ArgosContextMirrorPayload }` or top-level `ArgosContextMirrorPayload` (`steer` scope) -> Validates `schemaVersion == 1` and `<= 256 KiB` serialized byte limit; short-circuits as no-op (`"skippedNoOp": true`) when the incoming `checksum` matches the current mirror; atomically persists `primary-context-mirror.json` plus dedicated mirror overlays (`mirror-user.md`, `mirror-memory.md`, `mirror-learned.json`) and upserts `projectMemoryDigest` entries tagged `source: "primary_mirror"`. Emits `context_mirror.updated` when updated and returns `{ "ok": true, "updated": boolean, "skippedNoOp": boolean, ...ContextMirrorStatusSnapshot }`.
- **`context_mirror.status`** `{}` (`observe` scope) -> Returns `ContextMirrorStatusSnapshot`: `{ "synced": boolean, "checksum": string | null, "syncedAtUnixMs": number | null, "sourceHostName": string | null, "sourceOs": string | null, "workstreamCount": number, "repoCount": number, "projectMemoryCount": number, "pendingRemoteProposalsCount": number }`.
- **`context_mirror.drain_proposals`** `{}` (`steer` scope) -> Drains bounded remote-side `RemoteContextProposal` items (`<= 50`) so the primary Desktop host can review and consolidate remote outcomes, returning `{ "ok": true, "proposals": [RemoteContextProposal], "count": number }`.

---

## 5. Push Events (`Host -> Client`)

- **`thread.delta`**: `{ "threadId": string, "runId": string, "events": [TurnUpdateEvent], "nextSequence": number }`
- **`thread.snapshot`**: `{ "threadId": string, "thread": ExtendedChatThread }`
- **`thread.approval_required`**: `{ "threadId": string, "title": string, "profileId"?: string | null, "approval": object }` (broadcast to all connected devices so background notifications fire even when the thread is not open)
- **`thread.finished`**: `{ "threadId": string, "runId": string, "status": "idle" | "error" | "cancelled" | "waiting", "title"?: string, "profileId"?: string | null }` (broadcast to all connected devices so background notifications fire for desktop-started runs)
- **`voice.argos_status`**: `{ "turnId": string, "phase": "transcribing" | "thinking" | "speaking" | "done" | "error", "detail"?: string }`
- **`voice.realtime_event`**: `{ "eventType": string, "payload": object }`
- **`gateway.devices_changed`**: `{ "count": number }`
- **`gateway.endpoints_changed`**: `{ "candidateUrls": string[] }` (pushes updated reachable URLs whenever desktop Tailscale or gateway configuration changes so paired clients auto-sync without re-pairing).
- **`campaign.updated`**: `{ "campaignId": string, ... }` (bridged from `kite:agent-campaigns-changed`)
- **`campaign.proposal_ready`**: `{ "campaignId": string, "sliceId": string, "title": string }`
- **`campaign.slice_ready`**: `{ "campaignId": string, "sliceId": string, "title": string }`
- **`campaign.needs_you`**: `{ "campaignId": string, "sliceId": string, "title": string }`
- **`campaign.quota_alert`**: `{ "campaignId": string, "level": "warning" | "paused", "deltaPercent": number }`
- **`agent.suggestions_updated`**: `{ "agentId": string, "pendingCount": number }` (bridged from `kite:agent-suggestions-changed`)
- **`agent.items_updated`**: `{ "agentId": string, ... }` (bridged from `kite:agent-items-changed`)
- **`system.locale_changed`**: `{ "locale": "es" | "en", "source": "desktop" | "remote" }`
- **`context.updated`**: `{ "workspaceId"?: string, "threadId"?: string, "reason"?: string }` (throttled per workspace/global scope)
- **`thread.summary_updated`**: `{ "threadId": string, "summary": ThreadSummary }`
- **`voice.proactive_event`**: `{ "turnId": string, "threadId": string, "reply": string, "receipts": [ActionReceipt], "strategy"?: string, "overallSuccess"?: boolean, "createdAt"?: number, "completedAt"?: number }`
- **`voice.stt_partial`**: `{ "sessionId": string, "text": string, "isFinal": boolean }` (emitted during live streaming `voice.stt.*` sessions)
- **`context_mirror.updated`**: `ContextMirrorStatusSnapshot` (emitted when `context_mirror.push` applies a new mirror checksum)

---

## 6. Additive `kite-remote/v2` Mobile Parity Extensions

The `kite-remote/v2` feature set (`odd/tasks/kite-remote-v2-mobile-parity.md`, implemented in `src-tauri/src/remote/{rpc,events,voice,mod}.rs`) is **100% additive and backwards-compatible** over `kite-remote/v1`. The wire protocol identifier remains `"kite-remote/v1"` so existing v1 clients continue operating unchanged while v2 clients (such as Kite Mobile `v0.5.0`) negotiate capabilities via `system.bootstrap`.

| Area | RPCs / Payload Fields | Push Events & Compatibility Notes |
| :--- | :--- | :--- |
| **Bilingual Locale Sync (`es` / `en`)** | `system.bootstrap.locale`, `system.set_locale` `{ locale }` | Emits `system.locale_changed` `{ locale, source: "desktop" \| "remote" }` and mirrors Desktop locale changes into Rust (`remote_set_app_locale`). |
| **Lightweight `kite-ctx` Summary** | `context.summary` `{ workspaceId?, maxTokens? }` | Reuses `project_pulse_in_root` + SQLite `SavingsLedger` totals inside `spawn_blocking` (never invokes host scans). Emits throttled `context.updated`. |
| **Read-Only Roadmap & Project Memory** | `roadmap.snapshot` `{ workspaceId?, cwd?, includeOdds? }`, `project_memory.context` `{ workspaceId?, cwd?, projectKey?, maxChars? }`, `project_memory.search` `{ workspaceId?, cwd?, projectKey?, query?, obsType?, status?, includeSuperseded?, limit? }` | `roadmap.snapshot` defaults `includeOdds: false` (returns empty `modules[*].linkedOdds` while keeping counts). `project_memory.context` defaults `maxChars: 2000` (clamped `1..16000`). `project_memory.search` clamps `limit` `1..50`. Registered-workspace confinement enforced on `cwd`. |
| **Fast Thread Loading, Read State & Diffs** | `thread.mark_read` `{ threadId }`, `thread.load` additive `{ tailItems?, includeSubagentFiles? }` -> additive `{ truncated, totalItems }`, `thread.list` `ThreadSummary.changedFilesSummary` | `thread.mark_read` marks thread and matching notifications read and emits `thread.summary_updated`. `changedFilesSummary` aggregates edits across thread `items` and `subagentRuns`. Omitting `tailItems` / `includeSubagentFiles` preserves full v1 payloads. |
| **Structured `workItemAnswer` Metadata** | `agent.items.answer` `{ agentId, itemId, answer, resumeThread? }` -> persists `ChatItem.workItemAnswer` (`{ itemId, title, decisionLabel }`) | Delivered on user transcript items returned by `thread.load`, `thread.snapshot`, and `thread.delta` so clients render localized synthetic answer chips instead of raw expanded prompts. |
| **Voice Mode v2, Streaming STT & Argos** | `system.bootstrap.voiceCapabilities.{sttStreaming, voiceModeV2, proactiveRadar}`; `voice.stt.start` `{ sttProvider?, sampleRate?, language?, clientId?, replaceSessionId? }`, `voice.stt.chunk` `{ sessionId, pcm16Base64 }`, `voice.stt.stop` `{ sessionId, cancel? }`, `voice.tts` `{ text, ttsProvider? }`; `voice.argos.turn` (`mode?`, `sttProvider?`, `ttsProvider?`, `agentId?`, `threadId?`); `voice.realtime.start` (`tools?`, `language?`, `turnDetection?`), `voice.realtime.tool_result`, `voice.realtime.send_text`; `voice.proactive.resolve` | Streaming STT emits `voice.stt_partial` and compacts finalized PCM buffers for 3+ minute dictation sessions. Proactive voice reports bridge to `voice.proactive_event`. `voice.proactive.resolve` strictly forbids `accept_campaign_slice` and requires `confirmed: true` for `approve_campaign_proposal`. When Desktop GUI is detached (headless daemon/VPS), `voice.argos.turn` transcribes audio and dispatches directly to the resolved `threadId` / `agentId` session (`headless: true`). |

---

## 7. Additive Wearable Companion Extensions (`kite-watch-digest/v1`)

Designed for constrained Bluetooth RTOS smartwatches (such as Xiaomi Watch S4 `M2425W1`) proxied through Kite Mobile:

- **`watch.digest`** RPC (`observe` scope) and **`GET /api/v1/watch/digest`** HTTP endpoint (Bearer token, `observe` scope):
  - Returns a compact `<= 4096`-byte JSON digest containing:
    - `roster[]` (capped at 6 entries: Argos primary + pinned agents sorted by urgency then `order`), each with `{ agentId, name, figureId, liveState, activeThreadId, machine, lastSnippet, recentMessages, unreadCount }`.
    - `recentMessages[]` carries up to 4 chronological multi-line assistant/user messages (`<= 240` chars each, progressively trimmed if needed to preserve the `<= 4096`-byte ceiling) so the smartwatch renders a live scrollable conversation feed.
    - `figureId` maps deterministically to bundled Pack sprites (`argos | alpha | tracker | hunter | sentinel | scout | watcher | coordinator`) paired with `liveState` (`working | waiting | needs_you | done | issue | retired`), avoiding runtime image transfers over Bluetooth.
    - `pendingApprovals[]` (capped at 8 entries) with `{ approvalId, threadId, agentId, riskTier: "low" | "high" | "critical", summary (<= 40 chars), machine, createdAtUnixMs }`.
    - `estopActive`, `runningCount`, `latestSeq`, `generatedAtMs`.
- **Voice Targeting & Headless Dispatch (`voice.argos.turn`)**:
  - Optional `agentId`, `threadId`, and `allowHeadlessFallback` route wrist voice dictation directly to a synced agent's active thread on Desktop or headless daemon/VPS nodes. Untargeted `voice.argos.turn` calls without an attached Desktop GUI continue returning `argos_unavailable` fail-closed.
- **Out-of-Band Push Expansion**:
  - `dispatch_oob_push_for_event` also emits zero-content alerts for `agent_items_changed` / `agent.items_updated` (when `needsYouCount > 0`), `campaign.needs_you`, and `estop_changed` (`active: true`).

---

## 7. Additive `kite-remote/v3` Mobile Sync, Argos Chief, Remote Nodes & Gallery Extensions

The `kite-remote/v3` extension set (`odd/tasks/kite-remote-v3-mobile-sync-and-gallery.md`) remains **100% additive and backwards-compatible** over `kite-remote/v1`, negotiated via `system.bootstrap.capabilities`:

```json
"protocolVersion": 3,
"capabilities": [
  "v2",
  "v3",
  "argosChief",
  "remoteNodes",
  "appearanceSync",
  "marketplace",
  "actionLedgerUndo"
]
```

| Area | RPCs / HTTP Endpoints | Push Events & Security Notes |
| :--- | :--- | :--- |
| **Argos Chief Briefs, Reminders & Mandates** | `argos.brief.get`, `argos.brief.batch_answer`, `argos.reminders.{list,create,cancel,evaluate}`; `mandates.{list,create,approve,reject,update_status,record_spend,classify,free_budget.get,free_budget.set}` | Reuses Desktop's `argos_brief` and `mandates` engines directly over WS. |
| **S9 Autonomous Action Ledger & Undo** | `thread.action_ledger` `{ threadId }`, `thread.undo_action` `{ threadId, entryId?, checkpointRef? }`, additive `actionLedger` array on `thread.load` | On `"restored": true`, broadcasts refreshed `thread.summary_updated` and `thread.snapshot`. |
| **Remote Nodes (VPS) Discovery & Config Sync** | `remote_nodes.list` `{}`, `remote_nodes.sync_config` `{ nodeId, direction?: "push" \| "pull" \| "merge", dryRun?: boolean }` | Strictly redacts all node device tokens (`hasToken: boolean` only). |
| **Bidirectional Appearance Sync** | `system.bootstrap.appearance`, `system.appearance.get`, `system.appearance.set` `{ appearanceMode?, darkThemeId?, lightThemeId?, wallpaperId?, translucentGlass?, pixelPreset?, pixelFxBudget? }` | Emits Desktop `remote:appearance-changed` and broadcasts `system.appearance_changed` `{ appearance, source: "desktop" \| "remote" }` without feedback loops. |
| **On-Demand Marketplace (Characters + Wallpapers)** | `marketplace.characters.{catalog,install,uninstall}`, `marketplace.wallpapers.{catalog,install,uninstall}`; authenticated HTTP `GET \| HEAD /api/v1/marketplace/{wallpapers/preview,wallpapers/asset,characters/preview,characters/sprite}` | Reserved from `/__kite_preview__` reverse proxy. Enforces Bearer/`?ticket=` auth (`observe` scope), canonical path containment, safe filename allowlists, magic-byte MIME verification (`image/png`, `image/jpeg`, `image/webp`), `nosniff`, and `Content-Security-Policy: default-src 'none'`. |

---

## 8. Host Targeting, Cross-OS Porting, Event Replay & Cost Extensions

Additive capabilities advertised in `system.bootstrap.capabilities` (`"hostProfile"`, `"crossOsPorting"`, `"eventReplay"`, `"contextMirror"`):

| Area | RPCs / Payload Fields | Behavior & Security Notes |
| :--- | :--- | :--- |
| **Host Capability Profile** | `system.bootstrap.hostProfile` | Reports `os` (`windows \| linux \| macos \| unknown`), `arch`, `defaultShell`, `guiCapable`, `toolchains`, `providers`, `mcpServers`, `hostName`, and `appVersion` without console popups or blocking network calls. |
| **Git Workspace Checkout & Clone** | `workspace.git_checkout_branch`, `workspace.git_clone` | `git_checkout_branch` rejects dirty trees unless `createWorktree: true`. `git_clone` enforces `https://` / `ssh://` / `git@` allowlists, blocks `file://` / path traversal / flag injection, clones into `kite-workspaces/<dir>` using node credentials, and registers the workspace. |
| **Cross-OS Thread Porting & Rename** | `thread.rename`, `thread.export_portable`, `thread.import_portable` | Scrubs secrets and machine-local paths (`providerSessionId: null`), transfers optional bounded `dirtyPatch`, computes `<host_port_manifest>` + `PortCompatibilityReport`, optionally creates an isolated worktree and kicks off a continuation turn, and emits `thread.summary_updated`. |
| **Cursored Event Replay** | `system.bootstrap.latestEventSeq`, `events.replay` | Allows reconnecting clients to catch up from `afterSeq` without a full state resync unless `resyncRequired: true` signals cursor eviction. |
| **Standardized Cost Receipts & Budgets** | `receipts.summary`, `budgets.status`, additive `receipt` on `thread.load`, `subagent.run`, `subagent.wait` | Attaches `{ nodeId, threadId, runId, provider, model, inputTokens, outputTokens, totalTokens, costUsd, wallMs }` when usage exists and exposes per-node summaries plus unattended budget/circuit-breaker scope snapshots. |
| **Argos Context Mirror (Model A)** | `context_mirror.push`, `context_mirror.status`, `context_mirror.drain_proposals`, `workspace.changes.headSha`, event `context_mirror.updated` | One-way primary-to-node mirror (`<= 256 KiB`, `schemaVersion == 1`, checksum-deduped) with dedicated overlay files (`mirror-user.md`, `mirror-memory.md`, `mirror-learned.json`) and bounded remote proposal drain (`<= 50`). |
| **Always-On Hub Peer Presence** | `hub.peer_checkin`, `hub.peer_offline`, `hub.snapshot` (`candidateUrls` per node), `GET /api/v1/health` (`isHub`, `hostOs`), `system.bootstrap` (`hubStatus`, `"hub"` capability) | Allows Desktop peers connected outbound to a Linux VPS Hub (`kite-code --server --hub` / `KITE_HUB_MODE=1`) to report sanitized candidate URLs, bounded active threads (`<= 20`), pending approvals (`<= 20`), and clean-shutdown offline transitions. Hub persists last-known peer summaries in `hub-state.json` and automatically marks peers stale/offline after `120s` without check-in, enabling resilient mobile multi-host failover and unified cross-node urgency triage. |
