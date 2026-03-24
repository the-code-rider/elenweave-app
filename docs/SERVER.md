# Local App Server

This app includes a lightweight Node.js server that hosts the UI and exposes a project-scoped board API.

For Codex repository assistant details (architecture, thread tracking, diagnostics, tuning/env vars), see `docs/CODEX_INTEGRATION.md`.

## Where it lives

`server/index.js`

## Running it

From repo root:

```bash
npm run server
```

Or via CLI (works well with `npx`):

```bash
npx elenweave-app
```

Open:

```text
http://127.0.0.1:8787/
```

Optional overrides:

```bash
HOST=0.0.0.0 PORT=8080 npm run server
ELENWEAVE_DATA_DIR=/path/to/shared-store npm run server
OPENAI_API_KEY=... GEMINI_API_KEY=... npm run server
ELENWEAVE_EXPERIMENTAL_HAND_CONTROLS=off npm run server
ELENWEAVE_PUBLIC_CATALOG_URL=https://example.com/catalog.json npm run server
ELENWEAVE_ATOMIC_WRITE_RENAME_RETRIES=8 ELENWEAVE_ATOMIC_WRITE_RENAME_RETRY_MS=40 npm run server
ELENWEAVE_LOCK_TIMEOUT_MS=5000 ELENWEAVE_LOCK_RETRY_MS=50 ELENWEAVE_LOCK_STALE_MS=120000 npm run server
```

CLI equivalents:

```bash
npx elenweave-app --mode server --host 0.0.0.0 --port 8080 --data-dir /path/to/shared-store
npx elenweave-app --hand-controls off --hand-model-base-url https://example.com/mediapipe
```

Client-only runtime (browser IndexedDB, API routes disabled):

```bash
npx elenweave-app --mode client
```

AI key config file options:

- `ELENWEAVE_CONFIG=/path/to/config.json` (explicit path)
- `ELENWEAVE_AI_CONFIG=/path/to/config.json` (legacy explicit path)
- `~/.elenweave/config.json` (default location)
- `./config.json` (repo root, auto-detected)
- `./server/config.json` (auto-detected)

Supported `config.json` keys (flat):

- Default provider: `defaultProvider` (`openai` or `gemini`)
- OpenAI key: `openaiApiKey`
- Gemini key: `geminiApiKey`
- OpenAI default model: `openaiModel`
- Gemini default model: `geminiModel`
- OpenAI task models: `openaiModels` (object with `general`, `appGen`, `codeExplain`)
- Gemini task models: `geminiModels` (object with `general`, `appGen`, `codeExplain`)

Model env overrides (still supported):

- `ELENWEAVE_OPENAI_MODEL` (alias: `ELENWEAVE_OPENAI_DEFAULT_MODEL`)
- `ELENWEAVE_GEMINI_MODEL` (alias: `ELENWEAVE_GEMINI_DEFAULT_MODEL`)

Atomic write retry tuning (useful on Windows file-lock contention):

- `ELENWEAVE_ATOMIC_WRITE_RENAME_RETRIES` (default: `8`)
- `ELENWEAVE_ATOMIC_WRITE_RENAME_RETRY_MS` (default: `40`)

Lock file tuning (board/project lock acquisition):

- `ELENWEAVE_LOCK_TIMEOUT_MS` (default: `5000`)
- `ELENWEAVE_LOCK_RETRY_MS` (default: `50`)
- `ELENWEAVE_LOCK_STALE_MS` (default: `max(LOCK_TIMEOUT_MS * 6, 120000)`)

## Storage location

Default data root is shared per user:

- Windows: `%USERPROFILE%\\.elenweave`
- macOS/Linux: `~/.elenweave`

Override with `ELENWEAVE_DATA_DIR`.

Layout:

```text
<root>/
  index.json
  locks/
  projects/
    <projectId>/
      project.json
      assets.json
      boards/
        <boardId>.json
      assets/
        <assetId>.<ext>
```

## Seeded hosted data (projects + boards + assets)

Use prepackaged data as startup seed.

### Native snapshot seed (recommended)

Point to a folder that already matches server storage layout:

```bash
ELENWEAVE_SEED_DIR=/path/to/seed npm run server
```

or

```bash
npx elenweave-app --mode server --seed-dir /path/to/seed
```

### Portable JSON seed

```bash
ELENWEAVE_SEED_JSON=/path/to/seed.json npm run server
```

or

```bash
npx elenweave-app --mode server --seed-json /path/to/seed.json
```

### Seed application policy

- `ELENWEAVE_SEED_POLICY=first-run` (default): apply only when data root is empty.
- `ELENWEAVE_SEED_POLICY=always`: replace current data on every startup.
- `ELENWEAVE_SEED_POLICY=versioned`: apply when `ELENWEAVE_SEED_VERSION` changes.

### Read-only seeded content

- `ELENWEAVE_SEED_READONLY=off|all|projects`
- `ELENWEAVE_READONLY_FORK=off|local`

When read-only mode is active and fork mode is `local`, browser edits switch to local IndexedDB fork mode while hosted seed data remains immutable.

Native seed folders may include optional `seed.config.json` with read-only defaults and version metadata.

## API reference

### Projects

- `GET /api/projects`
- `POST /api/projects`
- `GET /api/projects/:projectId`
- `PATCH /api/projects/:projectId`
- `DELETE /api/projects/:projectId`

`POST /api/projects` accepts optional repository bootstrap fields:

```json
{
  "name": "Project name",
  "repositoryUrl": "https://github.com/owner/repo",
  "createBoards": true
}
```

When `repositoryUrl` is provided, the server records repository metadata for the project and queues clone/index jobs under `<data-root>/repos/<projectId>`.

For local-directory mode, use:

```json
{
  "name": "Project name",
  "repositoryMode": "local",
  "localDirectoryPath": "C:\\\\path\\\\to\\\\repo",
  "createBoards": true
}
```

`PATCH /api/projects/:projectId` supports rename and post-create repository linking/relinking:

```json
{
  "name": "Renamed project",
  "repositoryUrl": "https://github.com/owner/repo",
  "createBoards": true
}
```

Local-directory patch example:

```json
{
  "repositoryMode": "local",
  "localDirectoryPath": "C:\\\\path\\\\to\\\\repo",
  "createBoards": true
}
```

Notes:

- Existing rename-only payloads (`{ "name": "..." }`) are still supported.
- `repositoryMode` supports `github` and `local`.
- `repositoryUrl` replaces any existing linked repository and resets Codex thread state for the new repository.
- `localDirectoryPath` links an existing local folder; Codex runs in that directory directly.
- Linking/relinking queues repository sync immediately; when `createBoards` is true, indexing/guide board generation is queued.

### Repository assistant (project scoped)

- `POST /api/projects/:projectId/repository/query` (JSON body: `question`)
- `POST /api/projects/:projectId/repository/resync`
- `POST /api/projects/:projectId/repository/rebuild-guide`
- `GET /api/projects/:projectId/repository/health`
- `GET /api/debug/jobs` (global worker diagnostics)
- `GET /api/debug/logs` (structured debug log tail)

Notes:

- `repository/query` is SDK-backed via `server/codex_client.js` and persists `codexThreadId` on the project for multi-turn continuity.
- `repository/health` returns clone/git checks, Codex runtime readiness, active thread presence, and effective Codex tuning values used for thread creation.
- `repository/resync` reclones/pulls repository metadata (sync worker) and re-queues Codex indexing when project requests guide generation.
- `repository/rebuild-guide` queues a dedicated Codex indexing job to regenerate repository docs + guide boards.
- `api/debug/jobs` returns queue/worker state for repository sync jobs, Codex indexing jobs, and search indexing jobs.
- `api/debug/logs` returns structured debug logs (memory and optional JSONL file tail) for local diagnosis.

### Boards (project scoped)

- `GET /api/projects/:projectId/boards`
- `POST /api/projects/:projectId/boards`
- `GET /api/projects/:projectId/boards/:boardId`
- `PATCH /api/projects/:projectId/boards/:boardId`
- `PUT /api/projects/:projectId/boards/:boardId`
- `DELETE /api/projects/:projectId/boards/:boardId`
- `POST /api/projects/:projectId/boards/:boardId/nodes`

### Assets (project scoped)

- `POST /api/projects/:projectId/assets` (JSON body: `filename`, `mimeType`, `base64`, optional `category`)
- `GET /api/projects/:projectId/assets/:assetId`
- `DELETE /api/projects/:projectId/assets/:assetId`

### Search

- `GET /api/search?q=<query>&limit=<n>&projectId=<projectId>&boardId=<boardId>`
  - `projectId` is optional
  - `boardId` is optional, but only valid when `projectId` is also provided

Detailed indexing and payload contract: `docs/SEARCH.md`

### Public projects (download/import)

- `POST /api/public-projects/import` (server mode only)

Body:

```json
{
  "manifestUrl": "https://example.com/project-manifest.json",
  "catalogId": "catalog-project-id",
  "rename": "Optional display name",
  "baseProjectId": "Optional local project id to supersede"
}
```

Notes:

- Remote downloads require HTTPS URLs (except `http://localhost` and `http://127.0.0.1` for local dev).
- Files are size-limited (manifest 2 MB, boards 8 MB, assets 50 MB).
- Imported assets are copied into the local project store and remapped in node payloads.

## Public catalog + manifest schema

Catalog JSON example:

```json
{
  "projects": [
    {
      "id": "catalog-project-id",
      "name": "Project name",
      "description": "Short description",
      "publisher": "Publisher name",
      "publishedAt": "2026-01-01T00:00:00Z",
      "updatedAt": "2026-01-10T00:00:00Z",
      "version": "1.0.0",
      "coverUrl": "https://example.com/cover.png",
      "tags": ["tag-a", "tag-b"],
      "manifestUrl": "https://example.com/project-manifest.json"
    }
  ]
}
```

Manifest JSON example:

```json
{
  "id": "catalog-project-id",
  "name": "Project name",
  "description": "Short description",
  "publisher": "Publisher name",
  "publishedAt": "2026-01-01T00:00:00Z",
  "updatedAt": "2026-01-10T00:00:00Z",
  "version": "1.0.0",
  "coverUrl": "https://example.com/cover.png",
  "tags": ["tag-a", "tag-b"],
  "assets": [
    { "id": "asset-1", "name": "logo", "mimeType": "image/png", "file": "assets/logo.png" }
  ],
  "boards": [
    { "name": "Intro board", "file": "boards/intro.json" }
  ]
}
```

Boards can be inlined:

```json
{
  "name": "Intro board",
  "payload": { "nodes": [], "edges": [], "nodeOrder": [], "notifications": [] }
}
```

### Local AI proxy (server-side keys)

- `GET /api/ai/providers`
- `POST /api/ai/openai/responses`
- `POST /api/ai/openai/transcriptions`
- `POST /api/ai/gemini/generateContent`

`GET /api/ai/providers` returns provider availability and server-default model hints:

```json
{
  "providers": ["openai", "gemini"],
  "defaultModels": {
    "openai": "gpt-5-mini",
    "gemini": "gemini-3-flash-preview"
  }
}
```

## Codex tuning (server environment)

Repository assistant queries use Codex SDK and read tuning from server env:

- `ELENWEAVE_CODEX_MODEL` (optional model override)
- `ELENWEAVE_CODEX_SANDBOX_MODE` (alias `ELENWEAVE_CODEX_SANDBOX`)
  - values: `read-only`, `workspace-write`, `danger-full-access`
  - default: `read-only`
- `ELENWEAVE_CODEX_APPROVAL_POLICY` (alias `ELENWEAVE_CODEX_APPROVAL`)
  - values: `never`, `on-request`, `on-failure`, `untrusted`
  - default: `never`
- `ELENWEAVE_CODEX_REASONING`
  - values: `minimal`, `low`, `medium`, `high`, `xhigh`
  - default: `medium`
- `ELENWEAVE_CODEX_WEB_SEARCH_MODE`
  - values: `disabled`, `cached`, `live`
  - default: `disabled`
- `ELENWEAVE_CODEX_NETWORK_ACCESS`
  - values: `1|true|yes|on` enable network; anything else disables
  - default: disabled
- `ELENWEAVE_COMPONENT_GUIDE_PATH`
  - optional path override for the component guide injected into Codex indexing and repository Q&A prompts
  - default: `server/component-guide.md`
  - Codex indexing fails fast if the guide is unavailable

Debug log env vars:

- `ELENWEAVE_DEBUG_LOGS` (`on|off`) enable JSONL debug log file
- `ELENWEAVE_DEBUG_LOG_FILE` override JSONL path (default: `<data-root>/logs/dev-debug.jsonl`)
- `ELENWEAVE_DEBUG_LOG_PREVIEW_CHARS` truncate long text in logs
- `ELENWEAVE_DEBUG_LOG_MAX_FILE_MB` single file rotation threshold
- `ELENWEAVE_DEBUG_LOG_MAX_FILES` number of rotated log files to keep
- `ELENWEAVE_CODEX_EVENT_LOGS` (`on|off`) include streamed Codex turn events (`item.*`, `turn.*`) in `codex-index` debug logs

If `ELENWEAVE_CODEX_MODEL` is unset, model resolution falls back to OpenAI server defaults (`ELENWEAVE_OPENAI_MODEL`, `ELENWEAVE_OPENAI_DEFAULT_MODEL`, configured default model).

## Notes

- When serving `app/index.html`, the server injects runtime config with `storageMode` from `ELENWEAVE_RUNTIME_MODE` (`server` by default).
- Hand controls runtime flags:
  - `ELENWEAVE_EXPERIMENTAL_HAND_CONTROLS=on|off`
  - `ELENWEAVE_HAND_CONTROLS_MODEL_BASE_URL=<url>` (base URL containing `hand_landmarker.task`)
- Board and project IDs use 16-character URL-safe IDs.
- The server uses lock files + atomic writes for multi-process safety.
- In server mode, boards and assets are file-backed source-of-truth.
- If OpenAI/Gemini keys are configured on the server, browser AI requests can be proxied through local `/api/ai/*` routes instead of calling provider APIs directly from the browser.
