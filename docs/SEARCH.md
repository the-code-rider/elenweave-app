# Search Implementation

This document describes how search is implemented in Elenweave, including indexing, query execution, API contract, and UI integration.

## Overview

Search is server-backed and available in `server` runtime mode.  
It supports full-text search across:

- Board-level content (aggregate text from all nodes in a board)
- Node-level content (individual node hits)

The index is persisted locally in SQLite at:

- `<DATA_ROOT>/search.db`

`DATA_ROOT` defaults to `~/.elenweave` and can be overridden with `ELENWEAVE_DATA_DIR`.

## Files Involved

- `server/index.js`
  - SQLite schema creation
  - background indexing queue
  - `/api/search` endpoint
- `app/app.js`
  - search modal behavior
  - debounced query calls to `/api/search`
  - navigation to project/board/node from result click
- `app/index.html`
  - search button and modal markup
- `package.json`
  - `better-sqlite3` dependency

## Index Storage (SQLite + FTS5)

Search uses `better-sqlite3` with FTS5 virtual tables.

Tables:

- `board_meta(project_id, board_id, name, updated_at)`
- `board_fts(project_id, board_id, content)` via `fts5`
- `node_meta(project_id, board_id, node_id, title, updated_at)`
- `node_fts(project_id, board_id, node_id, content)` via `fts5`

SQLite settings used:

- `journal_mode = WAL`
- `synchronous = NORMAL`

## How Indexing Works

### 1) Startup bootstrap

On server start, if the search index is empty, a rebuild job is enqueued.  
The rebuild scans all projects and boards from filesystem storage and reindexes them.

### 2) Incremental updates

Any board write path calls `saveBoardPayload(...)`, which enqueues an `upsert` indexing job.
This covers:

- board creation
- board rename/save/update
- node additions via board update flows
- imports/seed materialization (because they also write boards)

Board deletions enqueue `remove` jobs.  
Project deletion enqueues `remove` jobs for each board in that project.

### 3) Background queue worker

Indexing runs asynchronously in a background queue:

- queue key: `<projectId>::<boardId>` for deduping per board
- `remove` overrides pending `upsert` for the same board
- `rebuild` uses a reserved key `__rebuild__`
- worker runs one job at a time
- default schedule delay: `300ms`
- retry delay on failure: `5000ms`

This keeps write APIs responsive and makes indexing eventually consistent.

### 4) What text is indexed

For each node, text is extracted from:

- `node.text`
- `node.data.text`
- `node.data.markdown`
- `node.data.value`
- `node.data.title`
- `node.props.title`
- `node.props.label`

Board-level searchable content is the concatenation of all indexed node text in that board.

Node titles shown in results are resolved from:

- `node.props.title`, `node.data.title`, `node.props.label`, then `node.text`

and truncated to 160 chars for metadata storage.

## Search Query Execution

Input query is normalized as:

1. lowercased
2. split on non-alphanumeric characters
3. empty tokens removed
4. each token converted to prefix match (`token*`)
5. tokens joined into an FTS query string

Example:

- input: `release note`
- FTS query: `release* note*`

Both board and node FTS tables are queried independently with `bm25(...)` ranking, then merged and sorted by:

1. score (best first)
2. `updatedAt` (newer first) as tie-breaker

## API Endpoint

### Route

- `GET /api/search`

### Query Params

- `q` (required): search text
- `limit` (optional): max results to return
  - default: `25`
  - min: `1`
  - max: `100`
- `projectId` (optional): restrict results to a single project id
- `boardId` (optional): restrict results to a single board id
  - requires `projectId`

### Request Example

```http
GET /api/search?q=agent%20canvas&limit=50&projectId=mMTX8fHwfJpl-rYv&boardId=rArko8S_oqWxz5gB
```

### Success Response (200)

```json
{
  "query": "agent canvas",
  "filters": {
    "projectId": "mMTX8fHwfJpl-rYv",
    "boardId": "rArko8S_oqWxz5gB"
  },
  "count": 2,
  "results": [
    {
      "type": "board",
      "projectId": "mMTX8fHwfJpl-rYv",
      "boardId": "rArko8S_oqWxz5gB",
      "name": "Architecture",
      "updatedAt": 1772476000000,
      "score": 0.42
    },
    {
      "type": "node",
      "projectId": "mMTX8fHwfJpl-rYv",
      "boardId": "rArko8S_oqWxz5gB",
      "nodeId": "n_abc123",
      "boardName": "Architecture",
      "nodeTitle": "Canvas event loop",
      "updatedAt": 1772476000000,
      "score": 0.39
    }
  ]
}
```

### Error Responses

- `400 InvalidRequest`
  - missing `q`
  - normalized query becomes empty
  - invalid FTS query input
  - invalid `projectId` or `boardId`
  - `boardId` provided without `projectId`
- `503 SearchUnavailable`
  - search DB could not be initialized

Example:

```json
{
  "error": "InvalidRequest",
  "message": "Missing search query."
}
```

## App UI Behavior

The app search modal is opened from the Search button in the board action row.

Client behavior in `app/app.js`:

- input is debounced by `280ms`
- request sent to `/api/search` with `limit=50`
- query supports inline scope tokens:
  - `project:<id>`
  - `board:<id>` (must be paired with `project:<id>`)
- search panel scope toggles:
  - `Current project`
  - `Current board` (implies current project)
- scope toggles override inline tokens when both are present
- results render as clickable board/node items
- clicking a result:
  - activates target project
  - activates target board
  - if node hit: focuses/selects the node after board activation settles

Search UI is disabled in client-only mode and enabled in server mode.

## Operational Notes

- Search index persistence is local filesystem SQLite, same storage root as project data.
- Indexing is asynchronous and queue-driven, so new content may appear with a small delay.
- Existing boards are indexed automatically at startup when index is empty.
