# Codex Integration Guide

This document explains how Codex is integrated in Elenweave, how repository Q&A works end-to-end, and which configs/env vars control behavior.

## Scope

Codex is integrated for project-linked repository assistance (not the generic canvas AI planning flow).

- Server adapter: `server/codex_client.js`
- Server route orchestration: `server/index.js`
- App UI surface: repository assistant modal in `app/index.html` + `app/app.js`

## High-level flow

1. User creates a project and can link/relink a GitHub repository either at create time or later via project update.
2. Server stores repository metadata on the project and queues a repository sync worker job.
3. Repository is cloned to local data root under `repos/<projectId>`.
4. If `createBoards` was requested, server queues a dedicated Codex indexing worker job.
5. Codex indexing generates deep documentation + guide boards and persists index metadata.
6. User opens Repository Assistant and asks a question.
7. Server runs Codex query turn against the linked working directory (GitHub clone or local directory), with thread continuity.
8. Server returns answer + citations and persists updated query thread id.
9. UI also calls the health endpoint to show diagnostics and effective tuning.

## Data model (project.repository)

Repository metadata is persisted inside each project record and includes:

- `mode` (`github|local`)
- `provider`, `owner`, `repo`, `url`, `cloneUrl`
- `clonePath`, `workingDirectory`, `localDirectoryPath`, `defaultBranch`
- `status` (`pending|cloning|ready|error`)
- `guideStatus` (`idle|queued|generating|ready|error`)
- `guideBoardIds`
- `indexStatus` (`idle|queued|generating|ready|error`)
- `indexBoardIds`
- `indexDocPath`, `indexDocVersion`
- `indexLastStartedAt`, `indexLastCompletedAt`, `indexLastError`
- `createBoardsRequested`
- `lastClonedAt`, `lastIndexedAt`, `lastError`
- `codexThreadId` (thread continuity anchor)
- `codexIndexThreadId` (indexing thread continuity anchor)
- `codexWorkThreadId` (work-mode thread continuity anchor)
- `codexPolicy` (optional per-project Codex tuning override)

`codexThreadId` is updated after successful query turns and reused on later turns.
`codexIndexThreadId` is updated after successful indexing turns and reused for later rebuilds.

## Clone location

GitHub-mode repository clones live under:

- `<DATA_ROOT>/repos/<projectId>`

Local mode uses the linked absolute `localDirectoryPath` directly (no clone step).

`DATA_ROOT` resolution:

- `ELENWEAVE_DATA_DIR` if set
- otherwise `~/.elenweave`

## API endpoints used by Codex integration

Project bootstrap:

- `POST /api/projects`
  - optional body fields:
    - `repositoryUrl` (GitHub URL)
    - `repositoryMode` (`github|local`)
    - `localDirectoryPath` (absolute local path when `repositoryMode=local`)
    - `createBoards` (boolean)
    - `codexPolicy` (optional per-project tuning override)
- `PATCH /api/projects/:projectId`
  - supports rename (`name`) and post-create repository link/relink (`repositoryUrl` or `localDirectoryPath`, `repositoryMode`, `createBoards`, `codexPolicy`)
  - link/relink replaces existing repository metadata for the project, resets Codex thread ids, and queues sync/index pipeline

Repository assistant:

- `POST /api/projects/:projectId/repository/query`
  - body: `{ "question": "..." }`
  - returns: `{ answer, citations, threadId, responseMode, warning, repository }`
- `GET /api/projects/:projectId/repository/health`
  - returns diagnostics payload (see below)
- `POST /api/projects/:projectId/repository/resync`
- `POST /api/projects/:projectId/repository/rebuild-guide`

## Codex adapter behavior (`server/codex_client.js`)

### Prompting

Each query is turned into a repository-scoped prompt that includes:

- project name
- repository URL
- user question
- instruction to answer only from local checkout files
- full content of `server/component-guide.md` (or env override path) so node/component constraints are always in context

Initial indexing uses a separate forensic prompt that instructs Codex to deeply analyze:

- architecture and module boundaries
- runtime/data flow
- storage and persistence mechanics
- API contracts
- operational risks
- concrete next actions
- component/node guidance from `component-guide.md` for rich board composition
- dynamic board strategy (Codex chooses board names/content/structure per repository)

### Structured output contract

Codex is run with structured output schemas:

- `answer: string`
- `citations: [{ file, line?, snippet? }]`
- indexing adds deep-dive fields plus `boards[]` where each board includes:
  - `boardKey` (stable identity)
  - `name`, `objective`
  - `nodes[]`, `edges[]`
  - board-level `citations[]`

Adapter post-processing:

- extracts JSON from plain or fenced output
- normalizes citations (`\` -> `/`)
- deduplicates citations
- caps citations to 16 entries
- caps snippet length to 320 chars
- normalizes dynamic board payloads and applies safety limits

### Thread continuity

If `codexThreadId` exists:

- adapter tries `resumeThread(threadId, threadOptions)`

If resume fails with thread/session-not-found style error:

- adapter starts a fresh thread and continues

If no thread id exists:

- adapter starts a new thread

Returned thread id is persisted back to project repository metadata.

### Live event stream (indexing)

Repository indexing uses Codex SDK streamed turns (`runStreamed`) and emits intermediate events into debug logs in real time.  
You can tail these through:

- `GET /api/debug/logs?scope=codex-index&projectId=<id>`

This includes phases like:

- `set-status-generating`
- `codex-turn`
- `parse-guide`
- `write-guide-doc`
- `build-guide-boards`
- `upsert-guide-boards`
- `persist-index-meta`
- `board-upsert`
- `board-archive-stale`
- `board-warnings`

### Runtime diagnostics

`getCodexRuntimeDiagnostics()` reports:

- SDK available flag
- API key presence
- client constructor initialization status
- whether thread id was provided
- effective tuning snapshot
- readiness and issue list

Diagnostics intentionally do constructor-level validation only; it does not force a full network turn.

## Indexing path behavior (`server/index.js`)

Repository processing is split into two in-process worker queues:

- `repository` worker: clone/pull sync only
- `codexIndex` worker: Codex deep analysis, Markdown guide artifact write, board upsert

The Codex indexing worker writes:

- versioned docs under `<project>/repository/guide-<timestamp>.md`
- latest doc at `<project>/repository/guide.md`
- guide boards (project scoped), dynamically selected by Codex
- stale prior generated boards are archived (not deleted) when absent from latest run

## Query path behavior (`server/index.js`)

Before Codex is invoked, server validates:

- repository is linked
- repository status is `ready`
- working directory exists on disk
- OpenAI key is available on server

Then it runs Codex with:

- `workingDirectory = repository.workingDirectory`
- `threadId = repository.codexThreadId`
- resolved model (see precedence below)

Fallback behavior:

- If Codex answer/citations are missing, server falls back to local repository search helpers and synthesizes fallback answer/citations.
- If Codex returns a policy-blocked response, server falls back to local repository search and returns:
  - `responseMode: "fallback"`
  - `warning` describing the fallback reason.

On success:

- updates `repository.codexThreadId`
- updates `repository.lastIndexedAt`
- clears `repository.lastError`

On query failure:

- writes error text into `repository.lastError`

## Health endpoint payload

`GET /api/projects/:projectId/repository/health` returns:

- `ready` (overall boolean gate for assistant query UI)
- `repositoryStatus`, `guideStatus`
- `indexStatus`
- `threadId`
- `indexThreadId`
- `clone`:
  - `path`
  - `exists`
  - `gitRepo`
- `codex` diagnostics object:
  - `sdkInstalled`
  - `hasApiKey`
  - `clientInitialized`
  - `threadIdProvided`
  - `tuning`
  - `ready`
  - `issues[]`
- `codexIndex` diagnostics object (same shape, index-thread context)
- `effectiveCodexPolicy` (resolved per-project + env effective tuning snapshot)
- top-level `issues[]` (clone/status/codex combined concerns)

## Environment variables and config

### 1) OpenAI key/model sources used by Codex

Codex queries rely on OpenAI credentials resolved by server provider logic.

OpenAI API key precedence:

1. `ELENWEAVE_OPENAI_API_KEY`
2. `OPENAI_API_KEY`
3. `openaiApiKey` in loaded `config.json`

OpenAI model fallback chain used by repository query path:

1. `ELENWEAVE_CODEX_MODEL` (Codex-specific override)
2. `ELENWEAVE_OPENAI_MODEL`
3. `ELENWEAVE_OPENAI_DEFAULT_MODEL`
4. `openaiModel` from loaded `config.json` (via provider default resolver)

### 2) Codex tuning env vars

These are read in `server/codex_client.js` and mapped into Codex thread options.

- `ELENWEAVE_CODEX_MODEL`
  - optional model override

- `ELENWEAVE_CODEX_SANDBOX_MODE`
  - alias: `ELENWEAVE_CODEX_SANDBOX`
  - allowed: `read-only`, `workspace-write`, `danger-full-access`
  - default: `read-only`

- `ELENWEAVE_CODEX_APPROVAL_POLICY`
  - alias: `ELENWEAVE_CODEX_APPROVAL`
  - allowed: `never`, `on-request`, `on-failure`, `untrusted`
  - default: `never`

- `ELENWEAVE_CODEX_REASONING`
  - allowed: `minimal`, `low`, `medium`, `high`, `xhigh`
  - default: `medium`

- `ELENWEAVE_CODEX_WEB_SEARCH_MODE`
  - allowed: `disabled`, `cached`, `live`
  - default: `disabled`

- `ELENWEAVE_CODEX_NETWORK_ACCESS`
  - truthy: `1`, `true`, `yes`, `on`
  - default: disabled

- `ELENWEAVE_COMPONENT_GUIDE_PATH`
  - optional override for component guide file path injected into Codex prompts
  - default: `server/component-guide.md`
  - indexing requires component guide content; index run fails if unavailable

- `ELENWEAVE_DEBUG_LOGS`
- `ELENWEAVE_DEBUG_LOG_FILE`
- `ELENWEAVE_DEBUG_LOG_PREVIEW_CHARS`
- `ELENWEAVE_DEBUG_LOG_MAX_FILE_MB`
- `ELENWEAVE_DEBUG_LOG_MAX_FILES`
- `ELENWEAVE_CODEX_EVENT_LOGS`
  - enable/disable streamed Codex event entries in debug logs
  - default: enabled

Invalid values are normalized to defaults.

### 2b) Per-project policy override (`repository.codexPolicy`)

Project repository metadata can override Codex tuning per project:

- `model`
- `sandboxMode`
- `approvalPolicy`
- `modelReasoningEffort`
- `webSearchMode`
- `networkAccessEnabled`

Precedence for runtime tuning:

1. `repository.codexPolicy` (project override)
2. server-resolved model argument (`ELENWEAVE_CODEX_MODEL` / provider defaults)
3. Codex env defaults (`ELENWEAVE_CODEX_*`)

### 3) Config file lookup (for `openaiApiKey` / `openaiModel`)

Server checks config paths in this order:

1. `ELENWEAVE_CONFIG` (explicit path)
2. `ELENWEAVE_AI_CONFIG` (legacy explicit path)
3. `~/.elenweave/config.json`
4. `./config.json` (repo root)
5. `./server/config.json`

## Effective Codex thread options

Adapter builds thread options as:

- `workingDirectory`: linked repository working directory (clone path for GitHub mode, localDirectoryPath for local mode)
- `skipGitRepoCheck`: `true` for local mode, `false` for GitHub mode
- `sandboxMode`: from normalized tuning
- `approvalPolicy`: from normalized tuning
- `modelReasoningEffort`: from normalized tuning
- `webSearchMode`: from normalized tuning
- `networkAccessEnabled`: from normalized tuning
- `model`: included when resolved

Values are resolved from env defaults, then overridden by `repository.codexPolicy` when present.

## UI behavior

Repository Assistant modal:

- asks question via `/repository/query`
- polls `/repository/health`
- shows:
  - repository status
  - diagnostics summary
  - effective Codex tuning snapshot
  - health issues

Query input/button are enabled only when repository + diagnostics report ready.

## Minimal example env setup

```bash
OPENAI_API_KEY=sk-...
ELENWEAVE_CODEX_MODEL=gpt-5.2
ELENWEAVE_CODEX_SANDBOX_MODE=read-only
ELENWEAVE_CODEX_APPROVAL_POLICY=never
ELENWEAVE_CODEX_REASONING=medium
ELENWEAVE_CODEX_WEB_SEARCH_MODE=disabled
ELENWEAVE_CODEX_NETWORK_ACCESS=off
```

## Troubleshooting

- Health says `Missing OpenAI API key for Codex SDK.`
  - set `ELENWEAVE_OPENAI_API_KEY` or `OPENAI_API_KEY`, or `openaiApiKey` in config.

- Health says clone path missing / not a git repo.
  - trigger `POST /repository/resync` and wait until repository status becomes `ready`.

- Queries fail after thread reuse.
  - adapter automatically retries by starting a fresh thread when resume errors indicate stale/missing thread.

- Health not ready but repo status is `ready`.
  - inspect `health.codex.issues` and top-level `health.issues` for key/runtime/tuning problems.

## Debugging jobs in real time

Use these to see whether work is queued, running, or failing.

- Repository health per project:
  - `GET /api/projects/:projectId/repository/health`
  - includes `worker` block with:
    - `workerActive`
    - `queueDepth`
    - `projectQueued`
    - `projectRunning`
    - `currentJob`
    - `queuedJob`
    - `lastRun`

- Global worker snapshot:
- `GET /api/debug/jobs`
  - returns repository sync worker, codex-index worker, and search-index worker state, queue entries, and last run status.
- `GET /api/debug/logs`
  - returns structured debug log tail; supports `limit`, `scope`, `projectId`, `level`, `since`.

- Verbose server logs:
  - set `ELENWEAVE_DEBUG_JOBS=1`
  - logs enqueue/start/finish/fail events for repository sync, codex-index, and search workers with queue depth.

Example:

```bash
ELENWEAVE_DEBUG_JOBS=1 npm run server
curl http://127.0.0.1:8787/api/debug/jobs
```
