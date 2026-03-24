import http from 'node:http';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { randomBytes, createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import { execFile as execFileCb } from 'node:child_process';
import { promisify } from 'node:util';
import Database from 'better-sqlite3';
import { getCodexRuntimeDiagnostics, runRepositoryCodexIndexTurn, runRepositoryCodexTurn, runRepositoryCodexWorkTurn } from './codex_client.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(__dirname, '..');
const PAGES_DIR = APP_DIR;
const DATA_ROOT = resolveDataRoot();
const PROJECTS_DIR = path.join(DATA_ROOT, 'projects');
const REPOS_DIR = path.join(DATA_ROOT, 'repos');
const LOCKS_DIR = path.join(DATA_ROOT, 'locks');
const INDEX_FILE = path.join(DATA_ROOT, 'index.json');
const SEARCH_DB_PATH = path.join(DATA_ROOT, 'search.db');
const SEED_STATE_FILE = path.join(DATA_ROOT, '.seed-state.json');
const HOST = process.env.HOST || '127.0.0.1';
const PORT = Number.parseInt(process.env.PORT || '8787', 10);
const PUBLIC_CATALOG_URL = String(process.env.ELENWEAVE_PUBLIC_CATALOG_URL || '').trim();
const RUNTIME_MODE_VALUES = new Set(['server', 'client']);
const RUNTIME_STORAGE_MODE = (() => {
  const raw = String(
    process.env.ELENWEAVE_RUNTIME_MODE
    || process.env.ELENWEAVE_STORAGE_MODE
    || 'server'
  ).trim().toLowerCase();
  return RUNTIME_MODE_VALUES.has(raw) ? raw : 'server';
})();
const IS_SERVER_RUNTIME = RUNTIME_STORAGE_MODE === 'server';
const MAX_BODY_BYTES = 12 * 1024 * 1024;
const LOCK_TIMEOUT_MS = Number.parseInt(process.env.ELENWEAVE_LOCK_TIMEOUT_MS || '5000', 10);
const LOCK_RETRY_MS = Number.parseInt(process.env.ELENWEAVE_LOCK_RETRY_MS || '50', 10);
const LOCK_STALE_MS = (() => {
  const raw = Number.parseInt(process.env.ELENWEAVE_LOCK_STALE_MS || '', 10);
  if (Number.isFinite(raw) && raw > 0) return raw;
  return Math.max(LOCK_TIMEOUT_MS * 6, 120000);
})();
const ATOMIC_WRITE_RENAME_RETRIES = Number.parseInt(process.env.ELENWEAVE_ATOMIC_WRITE_RENAME_RETRIES || '8', 10);
const ATOMIC_WRITE_RENAME_RETRY_MS = Number.parseInt(process.env.ELENWEAVE_ATOMIC_WRITE_RENAME_RETRY_MS || '40', 10);
const ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;
const NANOID_ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ-_';

const MIME_TYPES = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.js', 'application/javascript; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'],
  ['.svg', 'image/svg+xml'],
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.webp', 'image/webp'],
  ['.gif', 'image/gif'],
  ['.ico', 'image/x-icon'],
  ['.woff', 'font/woff'],
  ['.woff2', 'font/woff2'],
  ['.ttf', 'font/ttf'],
  ['.mp3', 'audio/mpeg'],
  ['.wav', 'audio/wav'],
  ['.m4a', 'audio/mp4'],
  ['.webm', 'video/webm']
]);
const MIME_TO_EXT = new Map([
  ['image/png', 'png'],
  ['image/jpeg', 'jpg'],
  ['image/webp', 'webp'],
  ['image/gif', 'gif'],
  ['image/svg+xml', 'svg'],
  ['audio/mpeg', 'mp3'],
  ['audio/wav', 'wav'],
  ['audio/mp4', 'm4a'],
  ['audio/webm', 'webm'],
  ['video/webm', 'webm'],
  ['application/json', 'json'],
  ['text/plain', 'txt'],
  ['text/markdown', 'md'],
  ['text/html', 'html'],
  ['text/css', 'css'],
  ['application/javascript', 'js']
]);
const RUNTIME_CONFIG_SCRIPT_PATTERN = /<script id="elenweave-runtime-config">[\s\S]*?<\/script>/;
const SEED_POLICY_VALUES = new Set(['first-run', 'always', 'versioned']);
const SEED_READONLY_VALUES = new Set(['off', 'all', 'projects']);
const READONLY_FORK_VALUES = new Set(['off', 'local']);
const CONFIG_PATHS = (() => {
  const explicit = firstNonEmptyString(
    process.env.ELENWEAVE_CONFIG,
    process.env.ELENWEAVE_AI_CONFIG
  );
  const defaultHomeConfig = path.join(os.homedir(), '.elenweave', 'config.json');
  const paths = [];
  if (explicit) {
    paths.push(path.resolve(explicit));
  }
  paths.push(defaultHomeConfig);
  paths.push(
    path.join(APP_DIR, 'config.json'),
    path.join(APP_DIR, 'server', 'config.json')
  );
  return Array.from(new Set(paths));
})();
const SEED_OPTIONS = parseSeedOptions();
const READ_ONLY_CONFIG = {
  mode: 'off',
  projectIds: new Set(),
  fork: SEED_OPTIONS.readOnlyFork
};

const MAX_PUBLIC_MANIFEST_BYTES = 2 * 1024 * 1024;
const MAX_PUBLIC_BOARD_BYTES = 8 * 1024 * 1024;
const MAX_PUBLIC_ASSET_BYTES = 50 * 1024 * 1024;
const SEARCH_QUEUE_DELAY_MS = 300;
const SEARCH_RETRY_DELAY_MS = 5000;
const SEARCH_MAX_LIMIT = 100;
const REPO_QUEUE_DELAY_MS = 300;
const REPO_INDEX_MAX_FILES = 2200;
const REPO_QUERY_MAX_FILES = 1400;
const REPO_MAX_FILE_BYTES = 128 * 1024;
const REPO_MAX_MATCHES = 8;
const REPO_TEXT_EXTENSIONS = new Set([
  '.js', '.jsx', '.ts', '.tsx', '.mjs', '.cjs',
  '.json', '.md', '.txt', '.html', '.css',
  '.py', '.go', '.rs', '.java', '.kt',
  '.rb', '.php', '.c', '.cpp', '.h', '.hpp',
  '.sh', '.yml', '.yaml', '.toml', '.ini', '.env',
  '.sql'
]);
const REPO_IGNORED_DIRS = new Set([
  '.git',
  'node_modules',
  '.next',
  '.nuxt',
  '.cache',
  'dist',
  'build',
  'out',
  'coverage',
  '.venv',
  'venv',
  '__pycache__',
  '.idea',
  '.vscode'
]);
const REPOSITORY_STATUS_VALUES = new Set(['pending', 'cloning', 'ready', 'error']);
const GUIDE_STATUS_VALUES = new Set(['idle', 'queued', 'generating', 'ready', 'error']);
const REPOSITORY_INDEX_STATUS_VALUES = new Set(['idle', 'queued', 'generating', 'ready', 'error']);
const CODEX_SANDBOX_VALUES = new Set(['read-only', 'workspace-write', 'danger-full-access']);
const CODEX_APPROVAL_VALUES = new Set(['never', 'on-request', 'on-failure', 'untrusted']);
const CODEX_REASONING_VALUES = new Set(['minimal', 'low', 'medium', 'high', 'xhigh']);
const CODEX_WEB_SEARCH_VALUES = new Set(['disabled', 'cached', 'live']);
const STOP_WORDS = new Set([
  'the', 'a', 'an', 'to', 'for', 'from', 'with', 'without', 'in', 'on', 'at', 'of', 'is', 'are', 'be',
  'as', 'by', 'or', 'and', 'not', 'it', 'this', 'that', 'these', 'those', 'how', 'what', 'where', 'when',
  'which', 'why', 'who', 'does', 'do', 'did', 'can', 'could', 'should', 'would', 'about', 'into', 'over',
  'under', 'if', 'else', 'than', 'then', 'there', 'their', 'its', 'your', 'our', 'my', 'we', 'you', 'they'
]);
const execFile = promisify(execFileCb);
const DEBUG_JOBS = normalizeBooleanEnvFlag(process.env.ELENWEAVE_DEBUG_JOBS);
const DEBUG_LOGS = normalizeBooleanEnvFlag(process.env.ELENWEAVE_DEBUG_LOGS);
const CODEX_EVENT_LOGS = (() => {
  const raw = String(process.env.ELENWEAVE_CODEX_EVENT_LOGS || '').trim();
  if (!raw) return true;
  return normalizeBooleanEnvFlag(raw);
})();
const DEBUG_LOG_PREVIEW_CHARS = (() => {
  const raw = Number.parseInt(process.env.ELENWEAVE_DEBUG_LOG_PREVIEW_CHARS || '', 10);
  if (Number.isFinite(raw) && raw > 0) return raw;
  return 600;
})();
const DEBUG_LOG_MAX_FILE_MB = (() => {
  const raw = Number.parseInt(process.env.ELENWEAVE_DEBUG_LOG_MAX_FILE_MB || '', 10);
  if (Number.isFinite(raw) && raw > 0) return raw;
  return 20;
})();
const DEBUG_LOG_MAX_FILES = (() => {
  const raw = Number.parseInt(process.env.ELENWEAVE_DEBUG_LOG_MAX_FILES || '', 10);
  if (Number.isFinite(raw) && raw > 0) return raw;
  return 5;
})();
const DEBUG_LOG_MAX_FILE_BYTES = Math.max(1024 * 1024, DEBUG_LOG_MAX_FILE_MB * 1024 * 1024);
const DEBUG_LOG_FILE = path.resolve(String(
  process.env.ELENWEAVE_DEBUG_LOG_FILE
  || path.join(DATA_ROOT, 'logs', 'dev-debug.jsonl')
).trim());
const COMPONENT_GUIDE_PATH = path.resolve(String(
  process.env.ELENWEAVE_COMPONENT_GUIDE_PATH
  || path.join(APP_DIR, 'server', 'component-guide.md')
).trim());

let searchDb = null;
let searchQueue = new Map();
let searchWorkerTimer = null;
let searchWorkerActive = false;
let repoQueue = new Map();
let repoWorkerTimer = null;
let repoWorkerActive = false;
let codexIndexQueue = new Map();
let codexIndexWorkerTimer = null;
let codexIndexWorkerActive = false;
let searchWorkerCurrentJob = null;
let repoWorkerCurrentJob = null;
let codexIndexWorkerCurrentJob = null;
let searchWorkerLastRun = {
  startedAt: null,
  finishedAt: null,
  status: 'idle',
  error: ''
};
let repoWorkerLastRun = {
  startedAt: null,
  finishedAt: null,
  status: 'idle',
  error: ''
};
let codexIndexWorkerLastRun = {
  startedAt: null,
  finishedAt: null,
  status: 'idle',
  error: ''
};
let debugLogSeq = 0;
let debugLogBuffer = [];
let debugLogWriteChain = Promise.resolve();
let componentGuideState = {
  path: COMPONENT_GUIDE_PATH,
  available: false,
  loadedAt: null,
  mtimeMs: 0,
  bytes: 0,
  hash: '',
  content: '',
  error: ''
};
let codexIndexLiveState = {
  active: false,
  projectId: '',
  startedAt: null,
  phase: '',
  phaseStartedAt: null,
  eventCount: 0,
  lastEventAt: null,
  lastEventType: '',
  lastError: ''
};

function resolveDataRoot() {
  const fromEnv = String(process.env.ELENWEAVE_DATA_DIR || '').trim();
  if (fromEnv) return path.resolve(fromEnv);
  return path.join(os.homedir(), '.elenweave');
}

function normalizeBooleanEnvFlag(value) {
  const text = String(value || '').trim().toLowerCase();
  return text === '1' || text === 'true' || text === 'yes' || text === 'on';
}

function truncateDebugText(value, max = DEBUG_LOG_PREVIEW_CHARS) {
  const text = String(value || '');
  if (!max || text.length <= max) return text;
  return `${text.slice(0, max)}...<truncated:${text.length - max}>`;
}

function normalizeDebugValue(value, depth = 0) {
  if (value == null) return value;
  if (typeof value === 'string') return truncateDebugText(value);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value === 'bigint') return String(value);
  if (depth >= 3) return '[depth-limit]';
  if (Array.isArray(value)) {
    return value.slice(0, 20).map((entry) => normalizeDebugValue(entry, depth + 1));
  }
  if (typeof value === 'object') {
    const out = {};
    const entries = Object.entries(value).slice(0, 40);
    entries.forEach(([key, row]) => {
      out[key] = normalizeDebugValue(row, depth + 1);
    });
    return out;
  }
  return truncateDebugText(String(value));
}

function snapshotComponentGuideState() {
  return {
    path: componentGuideState.path,
    available: Boolean(componentGuideState.available),
    loadedAt: componentGuideState.loadedAt || null,
    mtimeMs: componentGuideState.mtimeMs || 0,
    bytes: componentGuideState.bytes || 0,
    hash: componentGuideState.hash || '',
    error: componentGuideState.error || ''
  };
}

function snapshotCodexIndexLiveState() {
  return {
    active: Boolean(codexIndexLiveState.active),
    projectId: codexIndexLiveState.projectId || '',
    startedAt: codexIndexLiveState.startedAt || null,
    phase: codexIndexLiveState.phase || '',
    phaseStartedAt: codexIndexLiveState.phaseStartedAt || null,
    eventCount: Number(codexIndexLiveState.eventCount || 0),
    lastEventAt: codexIndexLiveState.lastEventAt || null,
    lastEventType: codexIndexLiveState.lastEventType || '',
    lastError: codexIndexLiveState.lastError || ''
  };
}

function updateCodexIndexLiveState(patch = {}) {
  if (!patch || typeof patch !== 'object') return snapshotCodexIndexLiveState();
  codexIndexLiveState = {
    ...codexIndexLiveState,
    ...patch
  };
  return snapshotCodexIndexLiveState();
}

function setCodexIndexPhase(projectId, phase, details = {}) {
  updateCodexIndexLiveState({
    active: true,
    projectId: String(projectId || codexIndexLiveState.projectId || '').trim(),
    phase: String(phase || '').trim(),
    phaseStartedAt: nowTs(),
    lastEventAt: nowTs()
  });
  logDebugEvent('info', 'codex-index', 'phase', {
    projectId: String(projectId || '').trim(),
    phase: String(phase || '').trim(),
    ...(details && typeof details === 'object' ? details : {})
  });
}

function codexErrorDebugPayload(err) {
  const stack = String(err?.stack || '').trim();
  return {
    error: trimErrorMessage(err),
    errorName: String(err?.name || '').trim(),
    errorStack: stack ? truncateDebugText(stack, 6000) : ''
  };
}

function pushDebugLogEntry(entry) {
  debugLogBuffer.push(entry);
  if (debugLogBuffer.length > 4000) {
    debugLogBuffer = debugLogBuffer.slice(debugLogBuffer.length - 4000);
  }
}

async function rotateDebugLogFilesIfNeeded() {
  if (!DEBUG_LOGS) return;
  const stat = await fs.stat(DEBUG_LOG_FILE).catch(() => null);
  if (!stat || !stat.isFile()) return;
  if (stat.size < DEBUG_LOG_MAX_FILE_BYTES) return;

  const maxFiles = Math.max(1, DEBUG_LOG_MAX_FILES);
  for (let idx = maxFiles; idx >= 1; idx -= 1) {
    const from = `${DEBUG_LOG_FILE}.${idx}`;
    const to = `${DEBUG_LOG_FILE}.${idx + 1}`;
    if (idx === maxFiles) {
      await fs.rm(from, { force: true }).catch(() => {});
      continue;
    }
    const hasFrom = await fs.stat(from).catch(() => null);
    if (!hasFrom) continue;
    await fs.rename(from, to).catch(() => {});
  }
  await fs.rename(DEBUG_LOG_FILE, `${DEBUG_LOG_FILE}.1`).catch(() => {});
}

function persistDebugLogEntry(entry) {
  if (!DEBUG_LOGS) return;
  const row = `${JSON.stringify(entry)}\n`;
  debugLogWriteChain = debugLogWriteChain.then(async () => {
    await fs.mkdir(path.dirname(DEBUG_LOG_FILE), { recursive: true });
    await rotateDebugLogFilesIfNeeded();
    await fs.appendFile(DEBUG_LOG_FILE, row, 'utf8');
  }).catch((err) => {
    if (DEBUG_JOBS) {
      console.warn('[debug-log] persist-failed', trimErrorMessage(err));
    }
  });
}

function logDebugEvent(level, scope, event, details = {}) {
  const normalizedLevel = String(level || 'debug').trim().toLowerCase() || 'debug';
  const normalizedScope = String(scope || 'app').trim() || 'app';
  const normalizedEvent = String(event || 'event').trim() || 'event';
  const payload = details && typeof details === 'object' ? details : { value: details };
  const entry = {
    seq: ++debugLogSeq,
    ts: nowTs(),
    iso: new Date().toISOString(),
    level: normalizedLevel,
    scope: normalizedScope,
    event: normalizedEvent,
    details: normalizeDebugValue(payload)
  };
  pushDebugLogEntry(entry);
  persistDebugLogEntry(entry);

  if (DEBUG_JOBS || normalizedLevel === 'warn' || normalizedLevel === 'error') {
    if (normalizedLevel === 'warn') {
      console.warn(`[debug-log] ${normalizedScope} ${normalizedEvent}`, entry.details);
    } else if (normalizedLevel === 'error') {
      console.error(`[debug-log] ${normalizedScope} ${normalizedEvent}`, entry.details);
    } else {
      console.log(`[debug-log] ${normalizedScope} ${normalizedEvent}`, entry.details);
    }
  }
}

function logJobDebug(scope, event, details = {}) {
  logDebugEvent('debug', scope, event, details);
}

function sanitizeWorkerJob(job) {
  if (!job || typeof job !== 'object') return null;
  const out = {};
  if (job.type) out.type = String(job.type);
  if (job.projectId) out.projectId = String(job.projectId);
  if (job.boardId) out.boardId = String(job.boardId);
  if (Object.prototype.hasOwnProperty.call(job, 'resync')) out.resync = Boolean(job.resync);
  if (Object.prototype.hasOwnProperty.call(job, 'buildGuide')) out.buildGuide = Boolean(job.buildGuide);
  if (Object.prototype.hasOwnProperty.call(job, 'force')) out.force = Boolean(job.force);
  if (job.reason) out.reason = String(job.reason);
  if (job.enqueuedAt) out.enqueuedAt = Number(job.enqueuedAt);
  if (job.startedAt) out.startedAt = Number(job.startedAt);
  return out;
}

function snapshotJobDebugState() {
  return {
    timestamp: nowTs(),
    componentGuide: snapshotComponentGuideState(),
    repository: {
      workerActive: repoWorkerActive,
      queueDepth: repoQueue.size,
      currentJob: sanitizeWorkerJob(repoWorkerCurrentJob),
      queuedJobs: Array.from(repoQueue.values()).slice(0, 50).map((entry) => sanitizeWorkerJob(entry)),
      lastRun: { ...repoWorkerLastRun }
    },
    codexIndex: {
      workerActive: codexIndexWorkerActive,
      queueDepth: codexIndexQueue.size,
      currentJob: sanitizeWorkerJob(codexIndexWorkerCurrentJob),
      queuedJobs: Array.from(codexIndexQueue.values()).slice(0, 50).map((entry) => sanitizeWorkerJob(entry)),
      lastRun: { ...codexIndexWorkerLastRun },
      live: snapshotCodexIndexLiveState()
    },
    search: {
      workerActive: searchWorkerActive,
      queueDepth: searchQueue.size,
      currentJob: sanitizeWorkerJob(searchWorkerCurrentJob),
      queuedJobs: Array.from(searchQueue.values()).slice(0, 50).map((entry) => sanitizeWorkerJob(entry)),
      lastRun: { ...searchWorkerLastRun }
    }
  };
}

function matchesDebugLogFilter(entry, filters = {}) {
  if (!entry || typeof entry !== 'object') return false;
  if (filters.since && Number(entry.ts || 0) < filters.since) return false;
  if (filters.scope) {
    const scope = String(entry.scope || '').trim().toLowerCase();
    if (scope !== filters.scope) return false;
  }
  if (filters.level) {
    const level = String(entry.level || '').trim().toLowerCase();
    if (level !== filters.level) return false;
  }
  if (filters.projectId) {
    const projectId = String(entry?.details?.projectId || '').trim();
    if (projectId !== filters.projectId) return false;
  }
  return true;
}

async function readDebugLogFileTail(maxRows = 200) {
  const safeRows = Math.max(1, Math.min(2000, Number(maxRows || 200)));
  const raw = await fs.readFile(DEBUG_LOG_FILE, 'utf8').catch(() => '');
  if (!raw) return [];
  const lines = raw.split(/\r?\n/g).filter(Boolean);
  const out = [];
  for (const line of lines.slice(Math.max(0, lines.length - (safeRows * 8)))) {
    try {
      const parsed = JSON.parse(line);
      if (parsed && typeof parsed === 'object') {
        out.push(parsed);
      }
    } catch {
      continue;
    }
  }
  return out.slice(Math.max(0, out.length - safeRows));
}

async function queryDebugLogs(filters = {}) {
  const limit = Math.max(1, Math.min(2000, Number(filters.limit || 200)));
  let source = [...debugLogBuffer];
  if (DEBUG_LOGS) {
    const fromFile = await readDebugLogFileTail(limit);
    if (fromFile.length) {
      source = fromFile;
    }
  }
  const filtered = source.filter((entry) => matchesDebugLogFilter(entry, filters));
  return filtered.slice(Math.max(0, filtered.length - limit));
}

function normalizeSeedPolicy(value) {
  const mode = String(value || '').trim().toLowerCase();
  return SEED_POLICY_VALUES.has(mode) ? mode : 'first-run';
}

function normalizeSeedReadOnly(value) {
  const mode = String(value || '').trim().toLowerCase();
  return SEED_READONLY_VALUES.has(mode) ? mode : 'off';
}

function normalizeReadOnlyFork(value) {
  const mode = String(value || '').trim().toLowerCase();
  return READONLY_FORK_VALUES.has(mode) ? mode : 'local';
}

function parseSeedOptions() {
  const seedDir = String(process.env.ELENWEAVE_SEED_DIR || '').trim();
  const seedJson = String(process.env.ELENWEAVE_SEED_JSON || '').trim();
  const readOnlyModeRaw = String(process.env.ELENWEAVE_SEED_READONLY || '').trim();
  const readOnlyForkRaw = String(process.env.ELENWEAVE_READONLY_FORK || '').trim();
  if (seedDir && seedJson) {
    throw new Error('Configure either ELENWEAVE_SEED_DIR or ELENWEAVE_SEED_JSON, not both.');
  }
  return {
    seedDir: seedDir ? path.resolve(seedDir) : '',
    seedJson: seedJson ? path.resolve(seedJson) : '',
    policy: normalizeSeedPolicy(process.env.ELENWEAVE_SEED_POLICY),
    version: String(process.env.ELENWEAVE_SEED_VERSION || '').trim(),
    readOnlyMode: normalizeSeedReadOnly(readOnlyModeRaw),
    readOnlyFork: normalizeReadOnlyFork(readOnlyForkRaw),
    hasReadOnlyModeOverride: Boolean(readOnlyModeRaw),
    hasReadOnlyForkOverride: Boolean(readOnlyForkRaw)
  };
}

async function refreshComponentGuideState(force = false) {
  const targetPath = COMPONENT_GUIDE_PATH;
  const stat = await fs.stat(targetPath).catch(() => null);
  if (!stat || !stat.isFile()) {
    componentGuideState = {
      ...componentGuideState,
      path: targetPath,
      available: false,
      loadedAt: nowTs(),
      mtimeMs: 0,
      bytes: 0,
      hash: '',
      content: '',
      error: `Component guide not found: ${targetPath}`
    };
    return componentGuideState;
  }

  const mtimeMs = Number(stat.mtimeMs || 0);
  if (!force && componentGuideState.available && componentGuideState.mtimeMs === mtimeMs) {
    return componentGuideState;
  }

  try {
    const raw = await fs.readFile(targetPath, 'utf8');
    const content = String(raw || '').replace(/\r\n/g, '\n');
    componentGuideState = {
      ...componentGuideState,
      path: targetPath,
      available: true,
      loadedAt: nowTs(),
      mtimeMs,
      bytes: Buffer.byteLength(content, 'utf8'),
      hash: createHash('sha1').update(content).digest('hex'),
      content,
      error: ''
    };
    logDebugEvent('debug', 'component-guide', 'loaded', {
      path: componentGuideState.path,
      bytes: componentGuideState.bytes,
      hash: componentGuideState.hash
    });
  } catch (err) {
    componentGuideState = {
      ...componentGuideState,
      path: targetPath,
      available: false,
      loadedAt: nowTs(),
      mtimeMs,
      bytes: 0,
      hash: '',
      content: '',
      error: trimErrorMessage(err) || `Failed reading ${targetPath}`
    };
    logDebugEvent('warn', 'component-guide', 'load-failed', {
      path: componentGuideState.path,
      error: componentGuideState.error
    });
  }
  return componentGuideState;
}

async function getComponentGuideText() {
  const state = await refreshComponentGuideState(false);
  return String(state?.content || '');
}

function sanitizeTagList(input) {
  if (!Array.isArray(input)) return [];
  return input.map((tag) => String(tag || '').trim()).filter(Boolean);
}

function sanitizeRemoteMeta(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const catalogId = String(raw.catalogId || '').trim();
  if (!catalogId) return null;
  const manifestUrl = String(raw.manifestUrl || '').trim();
  return {
    catalogId,
    manifestUrl,
    version: String(raw.version || '').trim(),
    updatedAt: raw.updatedAt || null,
    publishedAt: raw.publishedAt || null,
    description: String(raw.description || '').trim(),
    publisher: String(raw.publisher || '').trim(),
    coverUrl: String(raw.coverUrl || '').trim(),
    tags: sanitizeTagList(raw.tags),
    supersedesProjectId: String(raw.supersedesProjectId || '').trim() || null
  };
}

function reposDir() {
  return REPOS_DIR;
}

function repoCloneDir(projectId) {
  return path.join(reposDir(), String(projectId || '').trim());
}

function normalizeRepositoryStatus(value) {
  const status = String(value || '').trim().toLowerCase();
  return REPOSITORY_STATUS_VALUES.has(status) ? status : 'pending';
}

function normalizeGuideStatus(value) {
  const status = String(value || '').trim().toLowerCase();
  return GUIDE_STATUS_VALUES.has(status) ? status : 'idle';
}

function normalizeRepositoryIndexStatus(value) {
  const status = String(value || '').trim().toLowerCase();
  return REPOSITORY_INDEX_STATUS_VALUES.has(status) ? status : 'idle';
}

function normalizeGuideBoardIds(value) {
  if (!Array.isArray(value)) return [];
  return value.map((id) => String(id || '').trim()).filter((id) => isValidId(id));
}

function normalizeRepositoryMode(value) {
  return String(value || '').trim().toLowerCase() === 'local' ? 'local' : 'github';
}

function normalizeCodexSandboxMode(value) {
  const mode = String(value || '').trim().toLowerCase();
  return CODEX_SANDBOX_VALUES.has(mode) ? mode : '';
}

function normalizeCodexApprovalPolicy(value) {
  const mode = String(value || '').trim().toLowerCase();
  return CODEX_APPROVAL_VALUES.has(mode) ? mode : '';
}

function normalizeCodexReasoningEffort(value) {
  const mode = String(value || '').trim().toLowerCase();
  return CODEX_REASONING_VALUES.has(mode) ? mode : '';
}

function normalizeCodexWebSearchMode(value) {
  const mode = String(value || '').trim().toLowerCase();
  return CODEX_WEB_SEARCH_VALUES.has(mode) ? mode : '';
}

function parseOptionalBooleanValue(value) {
  if (typeof value === 'boolean') return value;
  const text = String(value || '').trim().toLowerCase();
  if (!text) return null;
  if (text === '1' || text === 'true' || text === 'yes' || text === 'on') return true;
  if (text === '0' || text === 'false' || text === 'no' || text === 'off') return false;
  return null;
}

function sanitizeRepositoryCodexPolicy(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const next = {};
  const model = String(raw.model || '').trim();
  if (model) next.model = model.slice(0, 180);

  const sandboxMode = normalizeCodexSandboxMode(raw.sandboxMode || raw.sandbox);
  if (sandboxMode) next.sandboxMode = sandboxMode;

  const approvalPolicy = normalizeCodexApprovalPolicy(raw.approvalPolicy || raw.approval);
  if (approvalPolicy) next.approvalPolicy = approvalPolicy;

  const reasoning = normalizeCodexReasoningEffort(
    raw.modelReasoningEffort || raw.reasoning || raw.reasoningEffort
  );
  if (reasoning) next.modelReasoningEffort = reasoning;

  const webSearchMode = normalizeCodexWebSearchMode(raw.webSearchMode || raw.webSearch);
  if (webSearchMode) next.webSearchMode = webSearchMode;

  const hasNetworkFlag = Object.prototype.hasOwnProperty.call(raw, 'networkAccessEnabled')
    || Object.prototype.hasOwnProperty.call(raw, 'networkAccess');
  if (hasNetworkFlag) {
    const network = parseOptionalBooleanValue(
      Object.prototype.hasOwnProperty.call(raw, 'networkAccessEnabled')
        ? raw.networkAccessEnabled
        : raw.networkAccess
    );
    if (network != null) {
      next.networkAccessEnabled = network;
    }
  }

  return Object.keys(next).length ? next : null;
}

function normalizeLocalDirectoryInput(input) {
  const raw = String(input || '').trim();
  if (!raw) return '';
  if (!path.isAbsolute(raw)) return '';
  return path.resolve(raw);
}

async function resolveValidatedLocalDirectoryPath(input) {
  const resolved = normalizeLocalDirectoryInput(input);
  if (!resolved) {
    throw new Error('Local directory path must be an absolute path.');
  }
  const stat = await fs.stat(resolved).catch(() => null);
  if (!stat || !stat.isDirectory()) {
    throw new Error('Local directory path must exist and be a directory.');
  }
  await fs.access(resolved);
  return resolved;
}

function isLocalRepositoryEntry(repository) {
  return normalizeRepositoryMode(repository?.mode || repository?.provider) === 'local';
}

function resolveRepositoryWorkingDirectory(repository, projectId = '') {
  if (!repository || typeof repository !== 'object') return '';
  if (isLocalRepositoryEntry(repository)) {
    return normalizeLocalDirectoryInput(
      repository.localDirectoryPath
      || repository.workingDirectory
      || repository.clonePath
      || ''
    );
  }
  const clonePathRaw = String(repository.clonePath || '').trim();
  if (clonePathRaw) return path.resolve(clonePathRaw);
  return projectId ? repoCloneDir(projectId) : '';
}

function formatRepositoryLocationLabel(repository, projectId = '') {
  if (!repository || typeof repository !== 'object') return '';
  if (isLocalRepositoryEntry(repository)) {
    return resolveRepositoryWorkingDirectory(repository, projectId) || '';
  }
  return String(repository.url || repository.cloneUrl || '').trim();
}

function normalizeGithubRepositoryInput(input) {
  const raw = String(input || '').trim();
  if (!raw) return null;

  const ssh = raw.match(/^git@github\.com:([^/\s]+)\/([^/\s]+?)(?:\.git)?$/i);
  if (ssh) {
    const owner = ssh[1];
    const repo = ssh[2];
    if (!/^[A-Za-z0-9_.-]+$/.test(owner) || !/^[A-Za-z0-9_.-]+$/.test(repo)) return null;
    return {
      provider: 'github',
      owner,
      repo,
      url: `https://github.com/${owner}/${repo}`,
      cloneUrl: `https://github.com/${owner}/${repo}.git`
    };
  }

  let target = null;
  try {
    target = new URL(raw);
  } catch {
    return null;
  }
  const host = target.hostname.toLowerCase();
  if (host !== 'github.com' && host !== 'www.github.com') return null;
  if (target.protocol !== 'https:') return null;
  const parts = target.pathname.replace(/^\/+|\/+$/g, '').split('/');
  if (parts.length < 2) return null;
  const owner = String(parts[0] || '').trim();
  const repoRaw = String(parts[1] || '').trim();
  const repo = repoRaw.replace(/\.git$/i, '');
  if (!owner || !repo) return null;
  if (!/^[A-Za-z0-9_.-]+$/.test(owner) || !/^[A-Za-z0-9_.-]+$/.test(repo)) return null;
  return {
    provider: 'github',
    owner,
    repo,
    url: `https://github.com/${owner}/${repo}`,
    cloneUrl: `https://github.com/${owner}/${repo}.git`
  };
}

function sanitizeRepositoryMeta(raw, projectId = '') {
  if (!raw || typeof raw !== 'object') return null;
  const mode = normalizeRepositoryMode(raw.mode || raw.provider);
  const safeProjectId = String(projectId || '').trim();
  const defaultBranch = String(raw.defaultBranch || '').trim();
  const lastError = String(raw.lastError || raw.indexLastError || '').trim();
  const indexStatus = normalizeRepositoryIndexStatus(raw.indexStatus || raw.guideStatus);
  const guideStatus = normalizeGuideStatus(raw.guideStatus || raw.indexStatus);
  const indexBoardIds = normalizeGuideBoardIds(raw.indexBoardIds || raw.guideBoardIds);
  const guideBoardIds = normalizeGuideBoardIds(raw.guideBoardIds || raw.indexBoardIds);
  const indexLastError = String(raw.indexLastError || raw.lastError || '').trim();
  const indexLastStartedAt = raw.indexLastStartedAt ? Number(raw.indexLastStartedAt) : null;
  const indexLastCompletedAt = raw.indexLastCompletedAt ? Number(raw.indexLastCompletedAt) : null;
  const lastIndexedAt = raw.lastIndexedAt ? Number(raw.lastIndexedAt) : indexLastCompletedAt;
  const codexPolicy = sanitizeRepositoryCodexPolicy(raw.codexPolicy);
  if (mode === 'local') {
    const localDirectoryPath = normalizeLocalDirectoryInput(
      raw.localDirectoryPath
      || raw.workingDirectory
      || raw.clonePath
      || ''
    );
    if (!localDirectoryPath) return null;
    const hasStatus = Object.prototype.hasOwnProperty.call(raw, 'status');
    const status = normalizeRepositoryStatus(hasStatus ? raw.status : 'ready');
    return {
      mode: 'local',
      provider: 'local',
      owner: '',
      repo: String(raw.repo || path.basename(localDirectoryPath) || '').trim(),
      url: '',
      cloneUrl: '',
      clonePath: localDirectoryPath,
      workingDirectory: localDirectoryPath,
      localDirectoryPath,
      defaultBranch: '',
      status,
      guideStatus,
      guideBoardIds,
      indexStatus,
      indexBoardIds,
      indexDocPath: String(raw.indexDocPath || '').trim(),
      indexDocVersion: String(raw.indexDocVersion || '').trim(),
      indexLastStartedAt,
      indexLastCompletedAt,
      indexLastError,
      createBoardsRequested: Boolean(raw.createBoardsRequested),
      lastClonedAt: raw.lastClonedAt ? Number(raw.lastClonedAt) : null,
      lastIndexedAt,
      lastError: lastError || '',
      codexThreadId: String(raw.codexThreadId || '').trim(),
      codexIndexThreadId: String(raw.codexIndexThreadId || '').trim(),
      codexWorkThreadId: String(raw.codexWorkThreadId || '').trim(),
      codexPolicy
    };
  }

  const normalized = normalizeGithubRepositoryInput(raw.url || raw.cloneUrl || '');
  if (!normalized) return null;
  const clonePathRaw = String(raw.clonePath || '').trim();
  const clonePath = clonePathRaw || (safeProjectId ? repoCloneDir(safeProjectId) : '');
  return {
    mode: 'github',
    provider: normalized.provider,
    owner: normalized.owner,
    repo: normalized.repo,
    url: normalized.url,
    cloneUrl: normalized.cloneUrl,
    clonePath,
    workingDirectory: clonePath,
    localDirectoryPath: '',
    defaultBranch,
    status: normalizeRepositoryStatus(raw.status),
    guideStatus,
    guideBoardIds,
    indexStatus,
    indexBoardIds,
    indexDocPath: String(raw.indexDocPath || '').trim(),
    indexDocVersion: String(raw.indexDocVersion || '').trim(),
    indexLastStartedAt,
    indexLastCompletedAt,
    indexLastError,
    createBoardsRequested: Boolean(raw.createBoardsRequested),
    lastClonedAt: raw.lastClonedAt ? Number(raw.lastClonedAt) : null,
    lastIndexedAt,
    lastError: lastError || '',
    codexThreadId: String(raw.codexThreadId || '').trim(),
    codexIndexThreadId: String(raw.codexIndexThreadId || '').trim(),
    codexWorkThreadId: String(raw.codexWorkThreadId || '').trim(),
    codexPolicy
  };
}

function buildInitialRepositoryMeta(projectId, normalizedRepository, options = {}) {
  const createBoardsRequested = Boolean(options?.createBoardsRequested);
  const codexPolicy = sanitizeRepositoryCodexPolicy(options?.codexPolicy);
  return sanitizeRepositoryMeta({
    mode: 'github',
    ...(normalizedRepository || {}),
    clonePath: repoCloneDir(projectId),
    status: 'pending',
    guideStatus: createBoardsRequested ? 'queued' : 'idle',
    guideBoardIds: [],
    indexStatus: createBoardsRequested ? 'queued' : 'idle',
    indexBoardIds: [],
    indexDocPath: '',
    indexDocVersion: '',
    indexLastStartedAt: null,
    indexLastCompletedAt: null,
    indexLastError: '',
    createBoardsRequested,
    lastClonedAt: null,
    lastIndexedAt: null,
    lastError: '',
    codexThreadId: '',
    codexIndexThreadId: '',
    codexWorkThreadId: '',
    codexPolicy
  }, projectId);
}

function buildInitialLocalRepositoryMeta(projectId, localDirectoryPath, options = {}) {
  const createBoardsRequested = Boolean(options?.createBoardsRequested);
  const codexPolicy = sanitizeRepositoryCodexPolicy(options?.codexPolicy);
  return sanitizeRepositoryMeta({
    mode: 'local',
    provider: 'local',
    localDirectoryPath,
    workingDirectory: localDirectoryPath,
    clonePath: localDirectoryPath,
    status: 'pending',
    guideStatus: createBoardsRequested ? 'queued' : 'idle',
    guideBoardIds: [],
    indexStatus: createBoardsRequested ? 'queued' : 'idle',
    indexBoardIds: [],
    indexDocPath: '',
    indexDocVersion: '',
    indexLastStartedAt: null,
    indexLastCompletedAt: null,
    indexLastError: '',
    createBoardsRequested,
    lastClonedAt: null,
    lastIndexedAt: null,
    lastError: '',
    codexThreadId: '',
    codexIndexThreadId: '',
    codexWorkThreadId: '',
    codexPolicy
  }, projectId);
}

function isAllowedRemoteUrl(value) {
  let target = null;
  try {
    target = new URL(value);
  } catch {
    return false;
  }
  if (target.protocol === 'https:') return true;
  if (target.protocol === 'http:' && (target.hostname === '127.0.0.1' || target.hostname === 'localhost')) {
    return true;
  }
  return false;
}

function resolveRemoteUrl(baseUrl, ref) {
  if (!ref) return '';
  try {
    return new URL(ref, baseUrl).toString();
  } catch {
    return '';
  }
}

async function fetchRemoteBuffer(url, limitBytes) {
  if (!isAllowedRemoteUrl(url)) {
    throw new Error('Remote URL must be https.');
  }
  const response = await fetch(url, { method: 'GET' });
  if (!response.ok) {
    throw new Error(`Failed to fetch ${url} (${response.status}).`);
  }
  const length = Number(response.headers.get('content-length') || 0);
  if (limitBytes && length && length > limitBytes) {
    throw new Error(`Remote file exceeds size limit (${length} bytes).`);
  }
  const buffer = Buffer.from(await response.arrayBuffer());
  if (limitBytes && buffer.length > limitBytes) {
    throw new Error(`Remote file exceeds size limit (${buffer.length} bytes).`);
  }
  return buffer;
}

async function fetchRemoteJson(url, limitBytes) {
  const buffer = await fetchRemoteBuffer(url, limitBytes);
  try {
    return JSON.parse(buffer.toString('utf8'));
  } catch {
    throw new Error('Invalid JSON from remote.');
  }
}

function fileExists(filePath) {
  return fs.access(filePath).then(() => true).catch(() => false);
}

async function readText(filePath) {
  return fs.readFile(filePath, 'utf8');
}

async function hashFileSha1(filePath) {
  const body = await fs.readFile(filePath);
  return createHash('sha1').update(body).digest('hex');
}

function firstNonEmptyString(...values) {
  for (const value of values) {
    const text = String(value || '').trim();
    if (text) return text;
  }
  return '';
}

function initSearchDb() {
  if (!IS_SERVER_RUNTIME) return null;
  if (searchDb) return searchDb;
  try {
    const db = new Database(SEARCH_DB_PATH);
    db.pragma('journal_mode = WAL');
    db.pragma('synchronous = NORMAL');
    db.exec(`
      CREATE TABLE IF NOT EXISTS board_meta (
        project_id TEXT NOT NULL,
        board_id TEXT NOT NULL,
        name TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (project_id, board_id)
      );
      CREATE VIRTUAL TABLE IF NOT EXISTS board_fts USING fts5(
        project_id,
        board_id,
        content,
        tokenize = 'unicode61'
      );
      CREATE TABLE IF NOT EXISTS node_meta (
        project_id TEXT NOT NULL,
        board_id TEXT NOT NULL,
        node_id TEXT NOT NULL,
        title TEXT,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (project_id, board_id, node_id)
      );
      CREATE VIRTUAL TABLE IF NOT EXISTS node_fts USING fts5(
        project_id,
        board_id,
        node_id,
        content,
        tokenize = 'unicode61'
      );
    `);
    searchDb = db;
    return db;
  } catch (err) {
    console.warn('Search DB init failed', err);
    return null;
  }
}

function normalizeNodeText(value) {
  if (value === null || value === undefined) return '';
  if (typeof value !== 'string') return '';
  return value.trim();
}

function extractNodeText(node) {
  if (!node || typeof node !== 'object') return '';
  const parts = [];
  const push = (value) => {
    const text = normalizeNodeText(value);
    if (text) parts.push(text);
  };
  push(node.text);
  const data = node.data && typeof node.data === 'object' ? node.data : null;
  if (data) {
    push(data.text);
    push(data.markdown);
    push(data.value);
    push(data.title);
  }
  const props = node.props && typeof node.props === 'object' ? node.props : null;
  if (props) {
    push(props.title);
    push(props.label);
  }
  return parts.join(' ');
}

function resolveNodeTitle(node) {
  return firstNonEmptyString(
    node?.props?.title,
    node?.data?.title,
    node?.props?.label,
    node?.text
  );
}

function extractBoardText(payload) {
  if (!payload || !Array.isArray(payload.nodes)) return '';
  const parts = [];
  payload.nodes.forEach((node) => {
    const text = extractNodeText(node);
    if (text) parts.push(text);
  });
  return parts.join(' ');
}

function indexBoardPayload(projectId, boardId, payload) {
  const db = initSearchDb();
  if (!db) return;
  const safeProjectId = String(projectId || '').trim();
  const safeBoardId = String(boardId || '').trim();
  if (!safeProjectId || !safeBoardId || !payload) return;
  const name = String(payload.name || 'Untitled');
  const updatedAt = Number(payload.updatedAt || nowTs());
  const boardContent = extractBoardText(payload);
  const nodes = Array.isArray(payload.nodes) ? payload.nodes : [];

  const tx = db.transaction(() => {
    db.prepare(`
      INSERT INTO board_meta (project_id, board_id, name, updated_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(project_id, board_id)
      DO UPDATE SET name = excluded.name, updated_at = excluded.updated_at
    `).run(safeProjectId, safeBoardId, name, updatedAt);

    db.prepare('DELETE FROM board_fts WHERE project_id = ? AND board_id = ?')
      .run(safeProjectId, safeBoardId);
    db.prepare('INSERT INTO board_fts (project_id, board_id, content) VALUES (?, ?, ?)')
      .run(safeProjectId, safeBoardId, boardContent);

    db.prepare('DELETE FROM node_meta WHERE project_id = ? AND board_id = ?')
      .run(safeProjectId, safeBoardId);
    db.prepare('DELETE FROM node_fts WHERE project_id = ? AND board_id = ?')
      .run(safeProjectId, safeBoardId);

    const nodeMetaStmt = db.prepare(`
      INSERT INTO node_meta (project_id, board_id, node_id, title, updated_at)
      VALUES (?, ?, ?, ?, ?)
    `);
    const nodeFtsStmt = db.prepare(`
      INSERT INTO node_fts (project_id, board_id, node_id, content)
      VALUES (?, ?, ?, ?)
    `);
    nodes.forEach((node) => {
      const nodeId = String(node?.id || '').trim();
      if (!nodeId) return;
      const content = extractNodeText(node);
      if (!content) return;
      const titleRaw = resolveNodeTitle(node);
      const title = titleRaw ? String(titleRaw).trim().slice(0, 160) : '';
      nodeMetaStmt.run(safeProjectId, safeBoardId, nodeId, title, updatedAt);
      nodeFtsStmt.run(safeProjectId, safeBoardId, nodeId, content);
    });
  });

  tx();
}

function removeBoardIndex(projectId, boardId) {
  const db = initSearchDb();
  if (!db) return;
  const safeProjectId = String(projectId || '').trim();
  const safeBoardId = String(boardId || '').trim();
  if (!safeProjectId || !safeBoardId) return;
  const tx = db.transaction(() => {
    db.prepare('DELETE FROM board_meta WHERE project_id = ? AND board_id = ?')
      .run(safeProjectId, safeBoardId);
    db.prepare('DELETE FROM board_fts WHERE project_id = ? AND board_id = ?')
      .run(safeProjectId, safeBoardId);
    db.prepare('DELETE FROM node_meta WHERE project_id = ? AND board_id = ?')
      .run(safeProjectId, safeBoardId);
    db.prepare('DELETE FROM node_fts WHERE project_id = ? AND board_id = ?')
      .run(safeProjectId, safeBoardId);
  });
  tx();
}

async function indexBoardById(projectId, boardId) {
  const payload = await loadBoard(projectId, boardId);
  if (!payload) {
    removeBoardIndex(projectId, boardId);
    return;
  }
  indexBoardPayload(projectId, boardId, payload);
}

async function rebuildSearchIndex() {
  const db = initSearchDb();
  if (!db) return;
  db.exec('DELETE FROM board_meta; DELETE FROM board_fts; DELETE FROM node_meta; DELETE FROM node_fts;');
  const index = await readIndex();
  const projects = Array.isArray(index?.projects) ? index.projects : [];
  for (const project of projects) {
    const projectId = project?.id;
    if (!projectId) continue;
    const meta = await loadProjectMeta(projectId);
    if (!meta) continue;
    const boards = Array.isArray(meta.boards) ? meta.boards : [];
    for (const board of boards) {
      const boardId = board?.id;
      if (!boardId) continue;
      const payload = await loadBoard(projectId, boardId);
      if (!payload) continue;
      indexBoardPayload(projectId, boardId, payload);
    }
  }
}

function scheduleSearchWorker(delay = SEARCH_QUEUE_DELAY_MS) {
  if (searchWorkerTimer || searchWorkerActive) return;
  searchWorkerTimer = setTimeout(() => {
    searchWorkerTimer = null;
    void runSearchWorker();
  }, delay);
}

function enqueueIndexJob(job) {
  if (!IS_SERVER_RUNTIME) return;
  const db = initSearchDb();
  if (!db) return;
  const projectId = String(job?.projectId || '').trim();
  const boardId = String(job?.boardId || '').trim();
  if (!projectId || !boardId) return;
  const key = `${projectId}::${boardId}`;
  if (job?.type === 'remove') {
    searchQueue.set(key, { type: 'remove', projectId, boardId, enqueuedAt: nowTs() });
  } else {
    const existing = searchQueue.get(key);
    if (existing?.type === 'remove') return;
    searchQueue.set(key, { type: 'upsert', projectId, boardId, enqueuedAt: nowTs() });
  }
  logJobDebug('search', 'enqueue', { type: job?.type === 'remove' ? 'remove' : 'upsert', projectId, boardId, queueDepth: searchQueue.size });
  scheduleSearchWorker(SEARCH_QUEUE_DELAY_MS);
}

function enqueueRebuildJob() {
  if (!IS_SERVER_RUNTIME) return;
  const db = initSearchDb();
  if (!db) return;
  searchQueue.set('__rebuild__', { type: 'rebuild', enqueuedAt: nowTs() });
  logJobDebug('search', 'enqueue', { type: 'rebuild', queueDepth: searchQueue.size });
  scheduleSearchWorker(SEARCH_QUEUE_DELAY_MS);
}

async function runSearchWorker() {
  if (searchWorkerActive) return;
  searchWorkerActive = true;
  let job = null;
  try {
    const db = initSearchDb();
    if (!db) return;
    const next = searchQueue.entries().next();
    if (next.done) return;
    const [key, entry] = next.value;
    searchQueue.delete(key);
    job = entry;
    searchWorkerCurrentJob = {
      ...sanitizeWorkerJob(job),
      startedAt: nowTs()
    };
    searchWorkerLastRun.startedAt = searchWorkerCurrentJob.startedAt;
    searchWorkerLastRun.status = 'running';
    searchWorkerLastRun.error = '';
    logJobDebug('search', 'start', { job: searchWorkerCurrentJob, queueDepth: searchQueue.size });
    if (job.type === 'rebuild') {
      await rebuildSearchIndex();
    } else if (job.type === 'remove') {
      removeBoardIndex(job.projectId, job.boardId);
    } else {
      await indexBoardById(job.projectId, job.boardId);
    }
    searchWorkerLastRun.finishedAt = nowTs();
    searchWorkerLastRun.status = 'completed';
    searchWorkerLastRun.error = '';
    logJobDebug('search', 'finish', { job: searchWorkerCurrentJob, queueDepth: searchQueue.size });
  } catch (err) {
    console.warn('Search index job failed', err);
    searchWorkerLastRun.finishedAt = nowTs();
    searchWorkerLastRun.status = 'failed';
    searchWorkerLastRun.error = trimErrorMessage(err);
    logJobDebug('search', 'fail', { job: searchWorkerCurrentJob, error: searchWorkerLastRun.error, queueDepth: searchQueue.size });
    if (job) {
      if (job.type === 'rebuild') {
        searchQueue.set('__rebuild__', job);
      } else {
        const key = `${job.projectId}::${job.boardId}`;
        searchQueue.set(key, job);
      }
      scheduleSearchWorker(SEARCH_RETRY_DELAY_MS);
      return;
    }
  } finally {
    searchWorkerCurrentJob = null;
    searchWorkerActive = false;
    if (searchQueue.size) scheduleSearchWorker(SEARCH_QUEUE_DELAY_MS);
  }
}

function buildSearchQuery(raw) {
  const tokens = String(raw || '')
    .toLowerCase()
    .split(/[^a-z0-9]+/g)
    .filter(Boolean);
  if (!tokens.length) return '';
  return tokens.map((token) => `${token}*`).join(' ');
}

function isSearchIndexEmpty() {
  const db = initSearchDb();
  if (!db) return true;
  try {
    const row = db.prepare('SELECT COUNT(1) AS count FROM board_meta').get();
    return !row || !row.count;
  } catch {
    return true;
  }
}

async function loadAiConfig() {
  for (const file of CONFIG_PATHS) {
    try {
      const raw = await fs.readFile(file, 'utf8');
      const parsed = JSON.parse(raw.replace(/^\uFEFF/, ''));
      if (parsed && typeof parsed === 'object') {
        return parsed;
      }
    } catch {
      continue;
    }
  }
  return {};
}

async function resolveAiProviderKey(provider) {
  const config = await loadAiConfig();
  if (provider === 'openai') {
    return firstNonEmptyString(
      process.env.ELENWEAVE_OPENAI_API_KEY,
      process.env.OPENAI_API_KEY,
      config.openaiApiKey
    );
  }
  if (provider === 'gemini') {
    return firstNonEmptyString(
      process.env.ELENWEAVE_GEMINI_API_KEY,
      process.env.GEMINI_API_KEY,
      process.env.GOOGLE_API_KEY,
      config.geminiApiKey
    );
  }
  return '';
}

async function resolveAiProviderDefaultModel(provider) {
  const config = await loadAiConfig();
  if (provider === 'openai') {
    return firstNonEmptyString(
      process.env.ELENWEAVE_OPENAI_MODEL,
      process.env.ELENWEAVE_OPENAI_DEFAULT_MODEL,
      config.openaiModel
    );
  }
  if (provider === 'gemini') {
    return firstNonEmptyString(
      process.env.ELENWEAVE_GEMINI_MODEL,
      process.env.ELENWEAVE_GEMINI_DEFAULT_MODEL,
      config.geminiModel
    );
  }
  return '';
}

async function resolveAiProviderTaskModels(provider) {
  const config = await loadAiConfig();
  let taskConfig = null;
  if (provider === 'openai') {
    taskConfig = config.openaiModels;
  } else if (provider === 'gemini') {
    taskConfig = config.geminiModels;
  }
  if (!taskConfig || typeof taskConfig !== 'object') return {};
  const general = firstNonEmptyString(taskConfig.general);
  const appGen = firstNonEmptyString(taskConfig.appGen);
  const codeExplain = firstNonEmptyString(taskConfig.codeExplain);
  const resolved = {};
  if (general) resolved.general = general;
  if (appGen) resolved.appGen = appGen;
  if (codeExplain) resolved.codeExplain = codeExplain;
  return resolved;
}

async function listAvailableAiProviders() {
  const providers = [];
  if (await resolveAiProviderKey('openai')) providers.push('openai');
  if (await resolveAiProviderKey('gemini')) providers.push('gemini');
  return providers;
}

function nowTs() {
  return Date.now();
}

function nanoid(size = 16) {
  const bytes = randomBytes(size);
  let id = '';
  for (let i = 0; i < size; i += 1) {
    id += NANOID_ALPHABET[bytes[i] % NANOID_ALPHABET.length];
  }
  return id;
}

function isValidId(value) {
  return typeof value === 'string' && ID_PATTERN.test(value);
}

function lockFilePath(lockKey) {
  const safe = String(lockKey || 'lock').replace(/[^a-zA-Z0-9_.-]/g, '_');
  return path.join(LOCKS_DIR, `${safe}.lock`);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isProcessAlive(pidValue) {
  const pid = Number.parseInt(String(pidValue || ''), 10);
  if (!Number.isFinite(pid) || pid <= 0) return null;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    if (err?.code === 'EPERM') return true;
    if (err?.code === 'ESRCH') return false;
    return null;
  }
}

async function tryReapStaleLock(lockKey, file) {
  let stats = null;
  try {
    stats = await fs.stat(file);
  } catch (err) {
    if (err?.code === 'ENOENT') return false;
    throw err;
  }

  let lockMeta = null;
  try {
    const raw = await fs.readFile(file, 'utf8');
    lockMeta = JSON.parse(raw.replace(/^\uFEFF/, ''));
  } catch (err) {
    if (err?.code === 'ENOENT') return false;
    lockMeta = null;
  }

  const now = nowTs();
  const statAgeMs = Number.isFinite(stats?.mtimeMs) ? Math.max(0, now - stats.mtimeMs) : 0;
  const lockTs = Number(lockMeta?.ts);
  const lockAgeMs = Number.isFinite(lockTs) && lockTs > 0 ? Math.max(0, now - lockTs) : statAgeMs;
  const staleByAge = Math.max(statAgeMs, lockAgeMs) >= LOCK_STALE_MS;
  const ownerPid = Number.parseInt(String(lockMeta?.pid || ''), 10);
  const ownerAlive = isProcessAlive(ownerPid);
  const staleByOwner = ownerAlive === false;
  if (!staleByAge && !staleByOwner) return false;

  try {
    await fs.unlink(file);
    logJobDebug('lock', 'reap-stale', {
      lockKey,
      staleByAge,
      staleByOwner,
      ageMs: Math.max(statAgeMs, lockAgeMs),
      ownerPid: Number.isFinite(ownerPid) ? ownerPid : null
    });
    return true;
  } catch (err) {
    if (err?.code === 'ENOENT') return false;
    return false;
  }
}

async function withLock(lockKey, fn) {
  const file = lockFilePath(lockKey);
  const start = Date.now();

  while (true) {
    let handle = null;
    try {
      handle = await fs.open(file, 'wx');
      await handle.writeFile(JSON.stringify({ pid: process.pid, ts: nowTs() }));
      await handle.close();
      handle = null;
      break;
    } catch (err) {
      if (handle) {
        await handle.close().catch(() => {});
      }
      if (err?.code !== 'EEXIST') throw err;
      try {
        const reaped = await tryReapStaleLock(lockKey, file);
        if (reaped) continue;
      } catch (reapErr) {
        logJobDebug('lock', 'reap-error', {
          lockKey,
          code: String(reapErr?.code || ''),
          message: String(reapErr?.message || '')
        });
      }
      if (Date.now() - start >= LOCK_TIMEOUT_MS) {
        const timeoutError = new Error(`Lock timeout for ${lockKey}`);
        timeoutError.code = 'LockTimeout';
        throw timeoutError;
      }
      await sleep(LOCK_RETRY_MS);
    }
  }

  try {
    return await fn();
  } finally {
    await fs.unlink(file).catch(() => {});
  }
}

async function withLocks(lockKeys, fn) {
  const keys = Array.from(new Set((lockKeys || []).filter(Boolean))).sort();
  const run = async (idx) => {
    if (idx >= keys.length) return fn();
    return withLock(keys[idx], () => run(idx + 1));
  };
  return run(0);
}

function sanitizeProjectList(projects) {
  if (!Array.isArray(projects)) return [];
  return projects.map((entry) => ({
    id: String(entry?.id || ''),
    name: String(entry?.name || 'Untitled Project'),
    createdAt: Number(entry?.createdAt || nowTs()),
    updatedAt: Number(entry?.updatedAt || nowTs()),
    description: String(entry?.description || ''),
    publisher: String(entry?.publisher || ''),
    publishedAt: entry?.publishedAt || null,
    version: String(entry?.version || ''),
    coverUrl: String(entry?.coverUrl || ''),
    tags: sanitizeTagList(entry?.tags),
    remote: sanitizeRemoteMeta(entry?.remote),
    repository: sanitizeRepositoryMeta(entry?.repository, String(entry?.id || ''))
  })).filter((entry) => isValidId(entry.id));
}

function sanitizeBoardList(boards) {
  if (!Array.isArray(boards)) return [];
  return boards.map((entry) => ({
    id: String(entry?.id || ''),
    name: String(entry?.name || 'Untitled'),
    createdAt: Number(entry?.createdAt || nowTs()),
    updatedAt: Number(entry?.updatedAt || nowTs())
  })).filter((entry) => isValidId(entry.id));
}

function normalizeAssetExt(value) {
  const ext = String(value || '').trim().toLowerCase().replace(/^\./, '');
  if (!ext) return 'bin';
  return /^[a-z0-9]{1,12}$/.test(ext) ? ext : 'bin';
}

function sanitizeAssetName(value) {
  const text = String(value || '').trim();
  if (!text) return 'asset';
  return text.replace(/[<>:"/\\|?*\x00-\x1F]/g, '_').slice(0, 240) || 'asset';
}

function extFromFilename(filename) {
  const base = path.basename(String(filename || ''));
  const idx = base.lastIndexOf('.');
  if (idx <= 0 || idx >= base.length - 1) return '';
  return normalizeAssetExt(base.slice(idx + 1));
}

function extFromMimeType(mimeType) {
  const normalized = String(mimeType || '').split(';')[0].trim().toLowerCase();
  return MIME_TO_EXT.get(normalized) || '';
}

function resolveAssetExt(filename, mimeType) {
  return extFromFilename(filename) || extFromMimeType(mimeType) || 'bin';
}

function sanitizeAssetList(assets) {
  if (!Array.isArray(assets)) return [];
  return assets.map((entry) => ({
    id: String(entry?.id || ''),
    name: sanitizeAssetName(entry?.name || 'asset'),
    type: String(entry?.type || 'application/octet-stream'),
    category: entry?.category ? String(entry.category) : null,
    ext: normalizeAssetExt(entry?.ext || 'bin'),
    fileName: String(entry?.fileName || ''),
    size: Number(entry?.size || 0),
    createdAt: Number(entry?.createdAt || nowTs()),
    updatedAt: Number(entry?.updatedAt || nowTs())
  })).filter((entry) => isValidId(entry.id) && entry.fileName && entry.size >= 0);
}

function projectDir(projectId) {
  return path.join(PROJECTS_DIR, projectId);
}

function projectMetaPath(projectId) {
  return path.join(projectDir(projectId), 'project.json');
}

function boardsDir(projectId) {
  return path.join(projectDir(projectId), 'boards');
}

function boardPath(projectId, boardId) {
  return path.join(boardsDir(projectId), `${boardId}.json`);
}

function assetsDir(projectId) {
  return path.join(projectDir(projectId), 'assets');
}

function projectAssetsPath(projectId) {
  return path.join(projectDir(projectId), 'assets.json');
}

function repositoryGuideDir(projectId) {
  return path.join(projectDir(projectId), 'repository');
}

function repositoryGuideLatestPath(projectId) {
  return path.join(repositoryGuideDir(projectId), 'guide.md');
}

function assetUrl(projectId, assetId) {
  return `/api/projects/${encodeURIComponent(projectId)}/assets/${encodeURIComponent(assetId)}`;
}

function assetFileName(assetId, ext) {
  return `${assetId}.${normalizeAssetExt(ext)}`;
}

function assetPath(projectId, fileName) {
  return path.join(assetsDir(projectId), fileName);
}

function isRetryableAtomicRenameError(err) {
  const code = String(err?.code || '').toUpperCase();
  return code === 'EPERM' || code === 'EACCES' || code === 'EBUSY' || code === 'ENOTEMPTY';
}

async function writeJsonAtomic(filePath, payload) {
  const body = JSON.stringify(payload, null, 2);
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  await fs.writeFile(tmp, body, 'utf8');
  const maxAttempts = Number.isFinite(ATOMIC_WRITE_RENAME_RETRIES)
    ? Math.max(0, Math.floor(ATOMIC_WRITE_RENAME_RETRIES))
    : 8;
  const retryDelayMs = Number.isFinite(ATOMIC_WRITE_RENAME_RETRY_MS)
    ? Math.max(5, Math.floor(ATOMIC_WRITE_RENAME_RETRY_MS))
    : 40;
  let lastError = null;
  try {
    for (let attempt = 0; attempt <= maxAttempts; attempt += 1) {
      try {
        await fs.rename(tmp, filePath);
        return;
      } catch (err) {
        lastError = err;
        if (!isRetryableAtomicRenameError(err) || attempt >= maxAttempts) {
          throw err;
        }
        logJobDebug('atomic-write', 'rename-retry', {
          filePath,
          attempt: attempt + 1,
          maxAttempts: maxAttempts + 1,
          code: String(err?.code || ''),
          message: String(err?.message || '')
        });
        await sleep(retryDelayMs * (attempt + 1));
      }
    }
  } finally {
    await fs.unlink(tmp).catch(() => {});
  }
  if (lastError) {
    throw lastError;
  }
}

async function readJson(filePath, fallbackValue) {
  try {
    const raw = await fs.readFile(filePath, 'utf8');
    return JSON.parse(raw.replace(/^\uFEFF/, ''));
  } catch {
    return fallbackValue;
  }
}

async function ensureStore() {
  await fs.mkdir(PROJECTS_DIR, { recursive: true });
  await fs.mkdir(REPOS_DIR, { recursive: true });
  await fs.mkdir(LOCKS_DIR, { recursive: true });
  try {
    await fs.access(INDEX_FILE);
  } catch {
    await writeJsonAtomic(INDEX_FILE, { projects: [] });
  }
}

async function readIndex() {
  const parsed = await readJson(INDEX_FILE, { projects: [] });
  return { projects: sanitizeProjectList(parsed?.projects) };
}

async function writeIndex(index) {
  await writeJsonAtomic(INDEX_FILE, {
    projects: sanitizeProjectList(index?.projects)
  });
}

async function loadProjectMeta(projectId) {
  if (!isValidId(projectId)) return null;
  const parsed = await readJson(projectMetaPath(projectId), null);
  if (!parsed || typeof parsed !== 'object') return null;
  return {
    id: String(parsed.id || projectId),
    name: String(parsed.name || 'Untitled Project'),
    createdAt: Number(parsed.createdAt || nowTs()),
    updatedAt: Number(parsed.updatedAt || nowTs()),
    description: String(parsed.description || ''),
    publisher: String(parsed.publisher || ''),
    publishedAt: parsed.publishedAt || null,
    version: String(parsed.version || ''),
    coverUrl: String(parsed.coverUrl || ''),
    tags: sanitizeTagList(parsed.tags),
    remote: sanitizeRemoteMeta(parsed.remote),
    repository: sanitizeRepositoryMeta(parsed.repository, projectId),
    boards: sanitizeBoardList(parsed.boards)
  };
}

async function saveProjectMeta(projectId, meta) {
  const payload = {
    id: String(meta?.id || projectId),
    name: String(meta?.name || 'Untitled Project'),
    createdAt: Number(meta?.createdAt || nowTs()),
    updatedAt: Number(meta?.updatedAt || nowTs()),
    description: String(meta?.description || ''),
    publisher: String(meta?.publisher || ''),
    publishedAt: meta?.publishedAt || null,
    version: String(meta?.version || ''),
    coverUrl: String(meta?.coverUrl || ''),
    tags: sanitizeTagList(meta?.tags),
    remote: sanitizeRemoteMeta(meta?.remote),
    repository: sanitizeRepositoryMeta(meta?.repository, projectId),
    boards: sanitizeBoardList(meta?.boards)
  };
  await writeJsonAtomic(projectMetaPath(projectId), payload);
  return payload;
}

async function loadProjectAssets(projectId) {
  if (!isValidId(projectId)) return { assets: [] };
  const parsed = await readJson(projectAssetsPath(projectId), { assets: [] });
  return { assets: sanitizeAssetList(parsed?.assets) };
}

async function saveProjectAssets(projectId, payload) {
  await writeJsonAtomic(projectAssetsPath(projectId), {
    assets: sanitizeAssetList(payload?.assets)
  });
}

function createEmptyBoard(id, name) {
  return {
    id,
    name: name || 'Untitled',
    createdAt: nowTs(),
    updatedAt: nowTs(),
    meta: null,
    nodeOrder: [],
    nodes: [],
    edges: [],
    notifications: []
  };
}

function normalizeBoardPayload(boardId, payload) {
  const next = {
    ...(payload || {}),
    id: boardId
  };
  if (!next.name) next.name = 'Untitled';
  if (!Array.isArray(next.nodes)) next.nodes = [];
  if (!Array.isArray(next.edges)) next.edges = [];
  if (!Array.isArray(next.notifications)) next.notifications = [];
  if (!Array.isArray(next.nodeOrder)) next.nodeOrder = [];
  if (typeof next.meta !== 'object') next.meta = next.meta || null;
  if (!next.createdAt) next.createdAt = nowTs();
  next.updatedAt = nowTs();
  return next;
}

async function loadBoard(projectId, boardId) {
  if (!isValidId(projectId) || !isValidId(boardId)) return null;
  const parsed = await readJson(boardPath(projectId, boardId), null);
  if (!parsed || typeof parsed !== 'object') return null;
  return normalizeBoardPayload(boardId, parsed);
}

async function saveBoardPayload(projectId, boardId, payload) {
  const next = normalizeBoardPayload(boardId, payload);
  await writeJsonAtomic(boardPath(projectId, boardId), next);
  enqueueIndexJob({ type: 'upsert', projectId, boardId });
  return next;
}

function sanitizeSeedProjectIds(ids) {
  if (!Array.isArray(ids)) return [];
  return ids.map((id) => String(id || '').trim()).filter((id) => isValidId(id));
}

function normalizeSeedManifest(raw = {}) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const readOnly = source.readOnly && typeof source.readOnly === 'object' ? source.readOnly : {};
  const readOnlyMode = normalizeSeedReadOnly(readOnly.mode || source.readOnlyMode || source.seedReadOnlyMode);
  const readOnlyProjectIds = sanitizeSeedProjectIds(readOnly.projectIds || source.readOnlyProjectIds || []);
  const seedVersion = String(
    source.seedVersion || source.version || source.seed?.version || ''
  ).trim();
  const readOnlyFork = normalizeReadOnlyFork(source.readOnlyFork || source.seedReadOnlyFork || SEED_OPTIONS.readOnlyFork);
  return {
    seedVersion,
    readOnlyMode,
    readOnlyProjectIds,
    readOnlyFork
  };
}

function applyReadOnlyConfig(manifest = {}, mappedProjectIds = []) {
  const normalizedManifest = normalizeSeedManifest(manifest);
  const mode = SEED_OPTIONS.hasReadOnlyModeOverride
    ? SEED_OPTIONS.readOnlyMode
    : normalizedManifest.readOnlyMode;
  const fork = SEED_OPTIONS.hasReadOnlyForkOverride
    ? SEED_OPTIONS.readOnlyFork
    : normalizedManifest.readOnlyFork;
  READ_ONLY_CONFIG.mode = mode;
  READ_ONLY_CONFIG.fork = fork;
  READ_ONLY_CONFIG.projectIds = new Set();
  if (mode === 'projects') {
    const fromManifest = sanitizeSeedProjectIds(normalizedManifest.readOnlyProjectIds);
    const fromMapped = sanitizeSeedProjectIds(mappedProjectIds);
    const chosen = fromMapped.length ? fromMapped : fromManifest;
    chosen.forEach((id) => READ_ONLY_CONFIG.projectIds.add(id));
  }
}

function isReadOnlyProject(projectId) {
  if (READ_ONLY_CONFIG.mode === 'all') return true;
  if (READ_ONLY_CONFIG.mode !== 'projects') return false;
  return Boolean(projectId && READ_ONLY_CONFIG.projectIds.has(projectId));
}

function sendReadOnlyError(res, projectId = '', boardId = '') {
  sendJson(res, 403, {
    error: 'ReadOnlySeed',
    message: 'Seeded data is read-only on this server.',
    projectId: projectId || undefined,
    boardId: boardId || undefined,
    forkHint: READ_ONLY_CONFIG.fork
  });
}

async function readSeedState() {
  const state = await readJson(SEED_STATE_FILE, null);
  if (!state || typeof state !== 'object') return null;
  return state;
}

async function writeSeedState(state) {
  await writeJsonAtomic(SEED_STATE_FILE, {
    sourceType: String(state?.sourceType || ''),
    sourcePath: String(state?.sourcePath || ''),
    appliedAt: Number(state?.appliedAt || nowTs()),
    seedVersion: String(state?.seedVersion || ''),
    contentHash: String(state?.contentHash || '')
  });
}

async function hasAnyProjects() {
  const index = await readIndex();
  return Array.isArray(index.projects) && index.projects.length > 0;
}

async function clearDataStore() {
  await fs.rm(PROJECTS_DIR, { recursive: true, force: true });
  await fs.mkdir(PROJECTS_DIR, { recursive: true });
  await writeIndex({ projects: [] });
  await fs.rm(SEARCH_DB_PATH, { force: true }).catch(() => {});
}

async function copyNativeSeed(seedDir) {
  const sourceIndexPath = path.join(seedDir, 'index.json');
  if (!(await fileExists(sourceIndexPath))) {
    throw new Error(`Native seed is missing index.json: ${sourceIndexPath}`);
  }
  const sourceProjectsDir = path.join(seedDir, 'projects');
  await clearDataStore();
  if (await fileExists(sourceProjectsDir)) {
    await fs.cp(sourceProjectsDir, PROJECTS_DIR, {
      recursive: true,
      force: true
    });
  }
  const sourceIndex = await readJson(sourceIndexPath, { projects: [] });
  const sanitizedIndex = { projects: sanitizeProjectList(sourceIndex?.projects) };
  const finalProjects = [];

  for (const entry of sanitizedIndex.projects) {
    const meta = await loadProjectMeta(entry.id);
    if (!meta) continue;
    const boardRows = [];
    const dir = boardsDir(entry.id);
    if (await fileExists(dir)) {
      const boardFiles = await fs.readdir(dir).catch(() => []);
      for (const fileName of boardFiles) {
        if (!fileName.endsWith('.json')) continue;
        const boardId = fileName.slice(0, -5);
        if (!isValidId(boardId)) continue;
        const board = await loadBoard(entry.id, boardId);
        if (!board) continue;
        await saveBoardPayload(entry.id, boardId, board);
        boardRows.push({
          id: boardId,
          name: String(board.name || 'Untitled'),
          createdAt: Number(board.createdAt || nowTs()),
          updatedAt: Number(board.updatedAt || nowTs())
        });
      }
    }
    const normalizedMeta = await saveProjectMeta(entry.id, {
      ...meta,
      boards: boardRows
    });

    const sourceAssets = await loadProjectAssets(entry.id);
    const keptAssets = [];
    for (const asset of sourceAssets.assets) {
      const file = assetPath(entry.id, asset.fileName);
      if (!(await fileExists(file))) continue;
      keptAssets.push(asset);
    }
    await saveProjectAssets(entry.id, { assets: keptAssets });

    finalProjects.push({
      id: normalizedMeta.id,
      name: normalizedMeta.name,
      createdAt: normalizedMeta.createdAt,
      updatedAt: normalizedMeta.updatedAt
    });
  }

  await writeIndex({ projects: finalProjects });
  const manifestPath = path.join(seedDir, 'seed.config.json');
  const manifest = await readJson(manifestPath, {});
  const hash = await hashFileSha1(sourceIndexPath);
  return {
    contentHash: hash,
    manifest,
    projectIds: finalProjects.map((project) => project.id)
  };
}

async function materializePortableSeed(seedJsonPath) {
  const payload = await readJson(seedJsonPath, null);
  if (!payload || typeof payload !== 'object') {
    throw new Error(`Invalid portable seed JSON: ${seedJsonPath}`);
  }
  const projectsPayload = Array.isArray(payload.projects) ? payload.projects : [];
  const usedProjectIds = new Set();
  const usedBoardIdsByProject = new Map();

  await clearDataStore();
  const indexProjects = [];
  const projectIdMap = new Map();

  for (const rawProject of projectsPayload) {
    let projectId = String(rawProject?.id || '').trim();
    if (!isValidId(projectId) || usedProjectIds.has(projectId)) {
      projectId = nanoid(16);
      while (usedProjectIds.has(projectId)) {
        projectId = nanoid(16);
      }
    }
    usedProjectIds.add(projectId);
    projectIdMap.set(String(rawProject?.id || projectId), projectId);

    const projectCreatedAt = Number(rawProject?.createdAt || nowTs());
    const projectUpdatedAt = Number(rawProject?.updatedAt || projectCreatedAt);
    const projectName = String(rawProject?.name || 'Untitled Project');

    await fs.mkdir(boardsDir(projectId), { recursive: true });
    await fs.mkdir(assetsDir(projectId), { recursive: true });

    const boardSet = new Set();
    usedBoardIdsByProject.set(projectId, boardSet);
    const boardRows = [];
    const boardsPayload = Array.isArray(rawProject?.boards) ? rawProject.boards : [];
    for (const rawBoard of boardsPayload) {
      let boardId = String(rawBoard?.id || '').trim();
      if (!isValidId(boardId) || boardSet.has(boardId)) {
        boardId = nanoid(16);
        while (boardSet.has(boardId)) {
          boardId = nanoid(16);
        }
      }
      boardSet.add(boardId);
      const payloadBoard = normalizeBoardPayload(boardId, {
        ...rawBoard,
        id: boardId,
        name: rawBoard?.name || 'Untitled'
      });
      const saved = await saveBoardPayload(projectId, boardId, payloadBoard);
      boardRows.push({
        id: saved.id,
        name: saved.name,
        createdAt: saved.createdAt,
        updatedAt: saved.updatedAt
      });
    }

    const rawAssets = Array.isArray(rawProject?.assets) ? rawProject.assets : [];
    const assetRows = [];
    for (const rawAsset of rawAssets) {
      const payloadBase64 = normalizeBase64Payload(rawAsset?.base64);
      if (!isValidBase64Payload(payloadBase64)) continue;
      let assetId = String(rawAsset?.id || '').trim();
      if (!isValidId(assetId) || assetRows.some((entry) => entry.id === assetId)) {
        assetId = nanoid(16);
        while (assetRows.some((entry) => entry.id === assetId)) {
          assetId = nanoid(16);
        }
      }
      const mimeType = String(rawAsset?.type || rawAsset?.mimeType || 'application/octet-stream').toLowerCase();
      const ext = resolveAssetExt(rawAsset?.name || rawAsset?.fileName, mimeType);
      const fileName = assetFileName(assetId, rawAsset?.ext || ext);
      const binary = Buffer.from(payloadBase64, 'base64');
      const ts = Number(rawAsset?.createdAt || nowTs());
      await fs.writeFile(assetPath(projectId, fileName), binary);
      assetRows.push({
        id: assetId,
        name: sanitizeAssetName(rawAsset?.name || fileName),
        type: mimeType || 'application/octet-stream',
        category: rawAsset?.category ? String(rawAsset.category) : null,
        ext: normalizeAssetExt(rawAsset?.ext || ext),
        fileName,
        size: binary.length,
        createdAt: ts,
        updatedAt: Number(rawAsset?.updatedAt || ts)
      });
    }

    await saveProjectAssets(projectId, { assets: assetRows });
    const savedMeta = await saveProjectMeta(projectId, {
      id: projectId,
      name: projectName,
      createdAt: projectCreatedAt,
      updatedAt: projectUpdatedAt,
      boards: boardRows
    });
    indexProjects.push({
      id: savedMeta.id,
      name: savedMeta.name,
      createdAt: savedMeta.createdAt,
      updatedAt: savedMeta.updatedAt
    });
  }

  await writeIndex({ projects: indexProjects });
  const hash = await hashFileSha1(seedJsonPath);
  const manifest = normalizeSeedManifest(payload);
  const mappedReadOnlyIds = manifest.readOnlyProjectIds
    .map((id) => projectIdMap.get(id) || id)
    .filter((id) => isValidId(id));
  return {
    contentHash: hash,
    manifest: { ...manifest, readOnlyProjectIds: mappedReadOnlyIds },
    projectIds: indexProjects.map((project) => project.id)
  };
}

async function applySeedBootstrap() {
  const hasSource = Boolean(SEED_OPTIONS.seedDir || SEED_OPTIONS.seedJson);
  if (!hasSource) {
    applyReadOnlyConfig({}, []);
    return { applied: false, reason: 'no-source' };
  }
  const sourceType = SEED_OPTIONS.seedDir ? 'native' : 'portable';
  const sourcePath = sourceType === 'native' ? SEED_OPTIONS.seedDir : SEED_OPTIONS.seedJson;
  const state = await readSeedState();
  const hasProjects = await hasAnyProjects();
  const previewManifest = sourceType === 'native'
    ? normalizeSeedManifest(await readJson(path.join(sourcePath, 'seed.config.json'), {}))
    : normalizeSeedManifest(await readJson(sourcePath, {}));

  if (SEED_OPTIONS.policy === 'first-run' && hasProjects) {
    applyReadOnlyConfig(previewManifest, []);
    return { applied: false, reason: 'first-run-existing', sourceType, sourcePath };
  }

  if (
    SEED_OPTIONS.policy === 'versioned'
    && hasProjects
    && state?.seedVersion
    && SEED_OPTIONS.version
    && state.seedVersion === SEED_OPTIONS.version
  ) {
    applyReadOnlyConfig(previewManifest, []);
    return { applied: false, reason: 'version-match', sourceType, sourcePath };
  }

  const result = sourceType === 'native'
    ? await copyNativeSeed(sourcePath)
    : await materializePortableSeed(sourcePath);

  const manifest = normalizeSeedManifest(result.manifest || {});
  const seedVersion = SEED_OPTIONS.version || manifest.seedVersion || '';
  const readOnlyManifest = {
    ...manifest,
    readOnlyMode: manifest.readOnlyMode,
    readOnlyProjectIds: manifest.readOnlyProjectIds || []
  };
  applyReadOnlyConfig(readOnlyManifest, result.projectIds);
  await writeSeedState({
    sourceType,
    sourcePath,
    appliedAt: nowTs(),
    seedVersion,
    contentHash: result.contentHash || ''
  });
  return {
    applied: true,
    sourceType,
    sourcePath,
    seedVersion,
    projectCount: result.projectIds.length
  };
}

async function touchProjectIndex(projectId, patch = {}) {
  await withLocks(['index'], async () => {
    const index = await readIndex();
    const existing = index.projects.find((entry) => entry.id === projectId);
    if (!existing) return;
    if (patch.name) existing.name = String(patch.name);
    if (patch.createdAt) existing.createdAt = Number(patch.createdAt);
    existing.updatedAt = Number(patch.updatedAt || nowTs());
    if (Object.prototype.hasOwnProperty.call(patch, 'description')) {
      existing.description = String(patch.description || '');
    }
    if (Object.prototype.hasOwnProperty.call(patch, 'publisher')) {
      existing.publisher = String(patch.publisher || '');
    }
    if (Object.prototype.hasOwnProperty.call(patch, 'publishedAt')) {
      existing.publishedAt = patch.publishedAt || null;
    }
    if (Object.prototype.hasOwnProperty.call(patch, 'version')) {
      existing.version = String(patch.version || '');
    }
    if (Object.prototype.hasOwnProperty.call(patch, 'coverUrl')) {
      existing.coverUrl = String(patch.coverUrl || '');
    }
    if (Object.prototype.hasOwnProperty.call(patch, 'tags')) {
      existing.tags = sanitizeTagList(patch.tags);
    }
    if (Object.prototype.hasOwnProperty.call(patch, 'remote')) {
      existing.remote = sanitizeRemoteMeta(patch.remote);
    }
    if (Object.prototype.hasOwnProperty.call(patch, 'repository')) {
      existing.repository = sanitizeRepositoryMeta(patch.repository, projectId);
    }
    await writeIndex(index);
  });
}

async function createProject(name, options = {}) {
  return withLocks(['index'], async () => {
    const index = await readIndex();
    let id = nanoid(16);
    while (index.projects.some((entry) => entry.id === id)) {
      id = nanoid(16);
    }

    const repositoryUrl = String(options?.repositoryUrl || '').trim();
    const localDirectoryPathRaw = String(options?.localDirectoryPath || '').trim();
    const repositoryMode = normalizeRepositoryMode(options?.repositoryMode || (localDirectoryPathRaw ? 'local' : 'github'));
    const createBoardsRequested = Boolean(options?.createBoards);
    const codexPolicy = sanitizeRepositoryCodexPolicy(options?.codexPolicy);
    if (repositoryUrl && localDirectoryPathRaw) {
      throw new Error('Provide either repositoryUrl or localDirectoryPath, not both.');
    }
    let repository = null;
    if (repositoryMode === 'local' || localDirectoryPathRaw) {
      const validatedLocalPath = await resolveValidatedLocalDirectoryPath(localDirectoryPathRaw);
      repository = buildInitialLocalRepositoryMeta(id, validatedLocalPath, { createBoardsRequested, codexPolicy });
      if (!repository) {
        throw new Error('Local directory path could not be linked.');
      }
    } else if (repositoryUrl) {
      const normalized = normalizeGithubRepositoryInput(repositoryUrl);
      if (!normalized) {
        throw new Error('Repository URL must be a valid public GitHub URL.');
      }
      repository = buildInitialRepositoryMeta(id, normalized, { createBoardsRequested, codexPolicy });
    }

    const createdAt = nowTs();
    const projectMeta = {
      id,
      name: String(name || 'Untitled Project'),
      createdAt,
      updatedAt: createdAt,
      description: '',
      publisher: '',
      publishedAt: null,
      version: '',
      coverUrl: '',
      tags: [],
      remote: null,
      repository,
      boards: []
    };

    await fs.mkdir(boardsDir(id), { recursive: true });
    await fs.mkdir(assetsDir(id), { recursive: true });
    await saveProjectMeta(id, projectMeta);
    await saveProjectAssets(id, { assets: [] });

    index.projects.push({
      id,
      name: projectMeta.name,
      createdAt,
      updatedAt: createdAt,
      description: projectMeta.description,
      publisher: projectMeta.publisher,
      publishedAt: projectMeta.publishedAt,
      version: projectMeta.version,
      coverUrl: projectMeta.coverUrl,
      tags: projectMeta.tags,
      remote: projectMeta.remote,
      repository: projectMeta.repository
    });
    await writeIndex(index);
    return projectMeta;
  });
}

async function renameProject(projectId, name) {
  return withLocks([`project-${projectId}`, 'index'], async () => {
    const meta = await loadProjectMeta(projectId);
    if (!meta) return null;
    meta.name = String(name || meta.name || 'Untitled Project');
    meta.updatedAt = nowTs();
    await saveProjectMeta(projectId, meta);

    const index = await readIndex();
    const existing = index.projects.find((entry) => entry.id === projectId);
    if (!existing) return null;
    existing.name = meta.name;
    existing.updatedAt = meta.updatedAt;
    await writeIndex(index);
    return meta;
  });
}

async function deleteProject(projectId) {
  return withLocks([`project-${projectId}`, 'index'], async () => {
    const meta = await loadProjectMeta(projectId);
    if (!meta) return false;

    const index = await readIndex();
    index.projects = index.projects.filter((entry) => entry.id !== projectId);
    await writeIndex(index);

    await fs.rm(projectDir(projectId), { recursive: true, force: true });
    await fs.rm(repoCloneDir(projectId), { recursive: true, force: true });
    repoQueue.delete(projectId);
    if (Array.isArray(meta.boards)) {
      meta.boards.forEach((board) => {
        if (!board?.id) return;
        enqueueIndexJob({ type: 'remove', projectId, boardId: board.id });
      });
    }
    return true;
  });
}

function trimErrorMessage(err) {
  const text = String(err?.message || err || '').trim();
  return text.slice(0, 1200);
}

function isLoopbackAddress(value) {
  const raw = String(value || '').trim().toLowerCase();
  if (!raw) return false;
  if (raw === '127.0.0.1' || raw === '::1' || raw === '::ffff:127.0.0.1') return true;
  return false;
}

function isLoopbackRequest(req) {
  return isLoopbackAddress(req?.socket?.remoteAddress);
}

async function pickDirectoryOnServer(options = {}) {
  const titleRaw = String(options?.title || 'Select Folder').trim();
  const title = titleRaw.slice(0, 140) || 'Select Folder';
  const defaultPathRaw = String(options?.defaultPath || '').trim();
  const defaultPath = defaultPathRaw ? path.resolve(defaultPathRaw) : '';
  if (process.platform !== 'win32') {
    throw new Error('Folder picker is currently supported only on Windows server runtime.');
  }
  const escapedTitle = title.replace(/'/g, "''");
  const escapedDefaultPath = defaultPath.replace(/'/g, "''");
  const scriptParts = [
    "$ErrorActionPreference='Stop'",
    'Add-Type -AssemblyName System.Windows.Forms',
    '$dialog = New-Object System.Windows.Forms.FolderBrowserDialog',
    `$dialog.Description='${escapedTitle}'`,
    '$dialog.ShowNewFolderButton=$true'
  ];
  if (defaultPath) {
    scriptParts.push(`if (Test-Path -LiteralPath '${escapedDefaultPath}') { $dialog.SelectedPath='${escapedDefaultPath}' }`);
  }
  scriptParts.push('$result = $dialog.ShowDialog()');
  scriptParts.push("if ($result -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::Out.Write($dialog.SelectedPath) }");
  const command = scriptParts.join('; ');
  const result = await execFile('powershell.exe', ['-NoProfile', '-STA', '-Command', command], {
    windowsHide: true,
    maxBuffer: 4 * 1024 * 1024,
    timeout: 10 * 60 * 1000
  });
  return String(result?.stdout || '').trim();
}

async function runGitCommand(args, cwd = null, timeoutMs = 180000) {
  const options = {
    windowsHide: true,
    maxBuffer: 16 * 1024 * 1024,
    timeout: timeoutMs
  };
  if (cwd) options.cwd = cwd;
  const result = await execFile('git', args, options);
  return {
    stdout: String(result?.stdout || '').trim(),
    stderr: String(result?.stderr || '').trim()
  };
}

async function cloneOrUpdateRepository(projectId, repository) {
  const clonePath = repoCloneDir(projectId);
  await fs.mkdir(reposDir(), { recursive: true });
  const gitDir = path.join(clonePath, '.git');
  const hasGit = await fileExists(gitDir);

  if (!hasGit) {
    await fs.rm(clonePath, { recursive: true, force: true });
    await runGitCommand(['clone', '--depth', '1', repository.cloneUrl, clonePath], null, 240000);
  } else {
    try {
      await runGitCommand(['pull', '--ff-only'], clonePath, 180000);
    } catch {
      await fs.rm(clonePath, { recursive: true, force: true });
      await runGitCommand(['clone', '--depth', '1', repository.cloneUrl, clonePath], null, 240000);
    }
  }

  const branchResult = await runGitCommand(['rev-parse', '--abbrev-ref', 'HEAD'], clonePath, 60000).catch(() => ({ stdout: '' }));
  return {
    clonePath,
    defaultBranch: String(branchResult.stdout || '').trim() || ''
  };
}

function isTextFileCandidate(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  if (ext && REPO_TEXT_EXTENSIONS.has(ext)) return true;
  if (!ext) return true;
  return false;
}

async function collectRepositoryFiles(rootPath, options = {}) {
  const maxFiles = Number.isFinite(options.maxFiles) ? Math.max(1, options.maxFiles) : REPO_INDEX_MAX_FILES;
  const files = [];
  const stack = [''];

  while (stack.length && files.length < maxFiles) {
    const relDir = stack.pop();
    const absDir = relDir ? path.join(rootPath, relDir) : rootPath;
    let entries = [];
    try {
      entries = await fs.readdir(absDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (files.length >= maxFiles) break;
      if (!entry || !entry.name) continue;
      if (entry.name.startsWith('.') && entry.name !== '.env') {
        if (entry.isDirectory()) continue;
      }
      const relPath = relDir ? path.join(relDir, entry.name) : entry.name;
      if (entry.isDirectory()) {
        if (REPO_IGNORED_DIRS.has(entry.name)) continue;
        stack.push(relPath);
        continue;
      }
      if (entry.isSymbolicLink()) continue;
      if (!isTextFileCandidate(relPath)) continue;
      files.push(relPath.replace(/\\/g, '/'));
    }
  }
  return files;
}

function isProbablyTextBuffer(buffer) {
  if (!buffer || !buffer.length) return true;
  const sample = buffer.subarray(0, Math.min(buffer.length, 4096));
  let suspicious = 0;
  for (let i = 0; i < sample.length; i += 1) {
    const code = sample[i];
    if (code === 0) return false;
    if (code < 7 || (code > 14 && code < 32)) suspicious += 1;
  }
  return suspicious <= Math.max(8, Math.floor(sample.length * 0.1));
}

async function readRepositoryFileSample(rootPath, relPath, maxBytes = REPO_MAX_FILE_BYTES) {
  const absPath = path.join(rootPath, relPath);
  const stat = await fs.stat(absPath).catch(() => null);
  if (!stat || !stat.isFile()) return '';
  const bytes = Number.isFinite(maxBytes) ? Math.max(512, maxBytes) : REPO_MAX_FILE_BYTES;
  const buffer = await fs.readFile(absPath).catch(() => null);
  if (!buffer || !buffer.length) return '';
  const sliced = buffer.subarray(0, bytes);
  if (!isProbablyTextBuffer(sliced)) return '';
  return sliced.toString('utf8');
}

function tokenizeRepositoryQuestion(question) {
  const tokens = String(question || '')
    .toLowerCase()
    .split(/[^a-z0-9_]+/g)
    .map((token) => token.trim())
    .filter(Boolean)
    .filter((token) => token.length >= 2)
    .filter((token) => !STOP_WORDS.has(token));
  return Array.from(new Set(tokens)).slice(0, 18);
}

function countTokenOccurrences(text, token) {
  if (!text || !token) return 0;
  let idx = 0;
  let count = 0;
  while (idx < text.length) {
    const pos = text.indexOf(token, idx);
    if (pos === -1) break;
    count += 1;
    idx = pos + token.length;
    if (count > 30) break;
  }
  return count;
}

function findSnippetForTokens(text, tokens) {
  const lines = String(text || '').split(/\r?\n/g);
  let best = null;
  lines.forEach((lineText, index) => {
    const lower = lineText.toLowerCase();
    let score = 0;
    for (const token of tokens) {
      if (lower.includes(token)) score += 1;
    }
    if (!score) return;
    if (!best || score > best.score) {
      best = {
        score,
        line: index + 1,
        snippet: lineText.trim()
      };
    }
  });
  if (!best) return { line: 1, snippet: lines[0] ? String(lines[0]).trim() : '' };
  return {
    line: best.line,
    snippet: String(best.snippet || '').slice(0, 280)
  };
}

async function searchRepositoryForQuestion(rootPath, question) {
  const tokens = tokenizeRepositoryQuestion(question);
  const files = await collectRepositoryFiles(rootPath, { maxFiles: REPO_QUERY_MAX_FILES });
  const matches = [];
  for (const relPath of files) {
    const text = await readRepositoryFileSample(rootPath, relPath, REPO_MAX_FILE_BYTES);
    if (!text) continue;
    const lowerText = text.toLowerCase();
    const lowerPath = relPath.toLowerCase();
    let score = 0;
    for (const token of tokens) {
      const textHits = countTokenOccurrences(lowerText, token);
      score += textHits;
      if (lowerPath.includes(token)) {
        score += 2;
      }
    }
    if (score <= 0) continue;
    const snippet = findSnippetForTokens(text, tokens);
    matches.push({
      file: relPath,
      line: Number(snippet.line || 1),
      snippet: String(snippet.snippet || '').trim(),
      score
    });
  }
  return matches
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return a.file.localeCompare(b.file);
    })
    .slice(0, REPO_MAX_MATCHES)
    .map((entry, index) => ({
      id: index + 1,
      file: entry.file,
      line: entry.line,
      snippet: entry.snippet
    }));
}

function buildRepositoryFallbackAnswer(question, matches) {
  if (!matches.length) {
    return [
      `I could not find matching files for "${question}".`,
      'Try using specific symbol names, route paths, or file names.'
    ].join(' ');
  }
  const lines = matches.map((entry) => {
    const suffix = entry.snippet ? ` -> ${entry.snippet}` : '';
    return `[${entry.id}] ${entry.file}:${entry.line}${suffix}`;
  });
  return [
    `I found the most relevant repository locations for "${question}":`,
    ...lines
  ].join('\n');
}

function isPolicyBlockedCodexAnswer(answer) {
  const text = String(answer || '').trim().toLowerCase();
  if (!text) return false;
  if (text.includes('blocked by policy')) return true;
  if (text.includes('file access/search commands are being blocked by policy')) return true;
  if (text.includes('cannot inspect any files') && text.includes('blocked by policy')) return true;
  if (text.includes('can’t inspect any files') && text.includes('blocked by policy')) return true;
  return false;
}

function buildGuideBoardPayload(name, sections = []) {
  const nodes = [];
  const edges = [];
  const nodeOrder = [];
  const columnWidth = 430;
  const rowHeight = 300;
  sections.forEach((section, index) => {
    const id = nanoid(12);
    const column = index % 2;
    const row = Math.floor(index / 2);
    nodes.push({
      id,
      type: 'html',
      component: 'MarkdownBlock',
      x: 80 + (column * columnWidth),
      y: 80 + (row * rowHeight),
      w: 380,
      h: 250,
      props: { title: String(section?.title || 'Section') },
      data: { markdown: String(section?.markdown || '') }
    });
    nodeOrder.push(id);
    if (index > 0) {
      edges.push({
        id: nanoid(12),
        from: nodeOrder[index - 1],
        to: id
      });
    }
  });
  return {
    name,
    meta: null,
    nodeOrder,
    nodes,
    edges,
    notifications: []
  };
}

function formatTopMapEntries(map, limit = 10) {
  return Array.from(map.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([key, count]) => `- \`${key}\`: ${count}`);
}

async function analyzeRepository(rootPath) {
  const files = await collectRepositoryFiles(rootPath, { maxFiles: REPO_INDEX_MAX_FILES });
  const extCounts = new Map();
  const dirCounts = new Map();
  files.forEach((file) => {
    const ext = path.extname(file).toLowerCase() || '(none)';
    extCounts.set(ext, (extCounts.get(ext) || 0) + 1);
    const rootDir = file.includes('/') ? file.split('/')[0] : '(root)';
    dirCounts.set(rootDir, (dirCounts.get(rootDir) || 0) + 1);
  });

  let packageJson = null;
  if (files.includes('package.json')) {
    const raw = await readRepositoryFileSample(rootPath, 'package.json', 96 * 1024);
    try {
      packageJson = raw ? JSON.parse(raw) : null;
    } catch {
      packageJson = null;
    }
  }

  const routeHints = [];
  if (files.includes('server/index.js')) {
    const serverCode = await readRepositoryFileSample(rootPath, 'server/index.js', 120 * 1024);
    const matches = Array.from(serverCode.matchAll(/\/api\/[A-Za-z0-9_:/-]+/g)).map((m) => m[0]);
    const uniq = Array.from(new Set(matches)).slice(0, 18);
    routeHints.push(...uniq);
  }

  const readme = files.find((file) => file.toLowerCase() === 'readme.md') || '';
  const scripts = packageJson?.scripts && typeof packageJson.scripts === 'object'
    ? Object.entries(packageJson.scripts).slice(0, 12).map(([key, value]) => `- \`${key}\`: \`${String(value)}\``)
    : [];

  return {
    fileCount: files.length,
    files,
    extCounts,
    dirCounts,
    readme,
    scripts,
    routeHints
  };
}

function formatGuideCitationRow(citation) {
  const file = String(citation?.file || '').trim();
  if (!file) return '';
  const line = Number(citation?.line || 0);
  const lineLabel = Number.isFinite(line) && line > 0 ? `:${line}` : '';
  const snippet = String(citation?.snippet || '').trim();
  if (!snippet) return `- \`${file}${lineLabel}\``;
  return `- \`${file}${lineLabel}\` - ${snippet}`;
}

function formatGuideCitationLines(citations, limit = 8) {
  if (!Array.isArray(citations) || !citations.length) return ['- No citations provided.'];
  const rows = [];
  for (const citation of citations.slice(0, limit)) {
    const line = formatGuideCitationRow(citation);
    if (!line) continue;
    rows.push(line);
  }
  return rows.length ? rows : ['- No citations provided.'];
}

function formatGuideBulletRows(items, fallback = '- None.', limit = 12) {
  if (!Array.isArray(items) || !items.length) return [fallback];
  const rows = [];
  for (const item of items.slice(0, limit)) {
    const text = String(item || '').trim();
    if (!text) continue;
    rows.push(`- ${text}`);
  }
  return rows.length ? rows : [fallback];
}

function buildGuideMarkdownDocument(guide, repository) {
  const repoLabel = repository?.owner && repository?.repo
    ? `${repository.owner}/${repository.repo}`
    : String(repository?.url || 'Repository');
  const lines = [
    `# Repository Deep Dive: ${repoLabel}`,
    '',
    `- Source: ${repository?.url || 'unknown'}`,
    `- Generated: ${new Date(nowTs()).toISOString()}`,
    '',
    '## Overview',
    '',
    String(guide?.overview || '').trim() || 'No overview provided.',
    '',
    '## Architecture',
    ''
  ];
  const architecture = Array.isArray(guide?.architecture) ? guide.architecture : [];
  if (!architecture.length) {
    lines.push('- No architecture sections produced.');
    lines.push('');
  }
  architecture.slice(0, 18).forEach((entry, index) => {
    lines.push(`### ${index + 1}. ${String(entry?.component || 'Component').trim() || 'Component'}`);
    lines.push('');
    lines.push(String(entry?.responsibility || '').trim() || 'No responsibility text provided.');
    lines.push('');
    lines.push('Key files:');
    lines.push(...formatGuideBulletRows((entry?.keyFiles || []).map((item) => `\`${item}\``), '- None listed.', 16));
    lines.push('');
    lines.push('Citations:');
    lines.push(...formatGuideCitationLines(entry?.citations, 10));
    lines.push('');
  });

  lines.push('## Data Flow');
  lines.push('');
  const dataFlows = Array.isArray(guide?.dataFlows) ? guide.dataFlows : [];
  if (!dataFlows.length) {
    lines.push('- No data flow sections produced.');
    lines.push('');
  }
  dataFlows.slice(0, 16).forEach((entry, index) => {
    lines.push(`### ${index + 1}. ${String(entry?.name || 'Flow').trim() || 'Flow'}`);
    lines.push('');
    lines.push(`Trigger: ${String(entry?.trigger || '').trim() || 'not specified'}`);
    lines.push('');
    lines.push('Steps:');
    lines.push(...formatGuideBulletRows(entry?.steps, '- None listed.', 14));
    lines.push('');
    lines.push('Storage touches:');
    lines.push(...formatGuideBulletRows(entry?.storageTouches, '- None listed.', 10));
    lines.push('');
    lines.push('Citations:');
    lines.push(...formatGuideCitationLines(entry?.citations, 10));
    lines.push('');
  });

  lines.push('## Storage');
  lines.push('');
  const storage = Array.isArray(guide?.storage) ? guide.storage : [];
  if (!storage.length) {
    lines.push('- No storage sections produced.');
    lines.push('');
  }
  storage.slice(0, 14).forEach((entry, index) => {
    lines.push(`### ${index + 1}. ${String(entry?.system || 'Storage').trim() || 'Storage'}`);
    lines.push('');
    lines.push(String(entry?.purpose || '').trim() || 'No purpose text provided.');
    lines.push('');
    lines.push(`Location: ${String(entry?.location || '').trim() || 'not specified'}`);
    lines.push('');
    lines.push('Access patterns:');
    lines.push(...formatGuideBulletRows(entry?.accessPatterns, '- None listed.', 10));
    lines.push('');
    lines.push('Citations:');
    lines.push(...formatGuideCitationLines(entry?.citations, 10));
    lines.push('');
  });

  lines.push('## Runtime');
  lines.push('');
  lines.push(String(guide?.runtime?.startup || '').trim() || 'No startup narrative provided.');
  lines.push('');
  lines.push('Configuration:');
  lines.push(...formatGuideBulletRows(guide?.runtime?.configuration, '- None listed.', 20));
  lines.push('');
  lines.push('Background jobs:');
  lines.push(...formatGuideBulletRows(guide?.runtime?.backgroundJobs, '- None listed.', 20));
  lines.push('');
  lines.push('Runtime citations:');
  lines.push(...formatGuideCitationLines(guide?.runtime?.citations, 10));
  lines.push('');

  lines.push('## APIs');
  lines.push('');
  const apis = Array.isArray(guide?.apis) ? guide.apis : [];
  if (!apis.length) {
    lines.push('- No API sections produced.');
    lines.push('');
  }
  apis.slice(0, 20).forEach((entry, index) => {
    lines.push(`### ${index + 1}. ${String(entry?.surface || 'API surface').trim() || 'API surface'}`);
    lines.push('');
    lines.push(String(entry?.contract || '').trim() || 'No contract details provided.');
    lines.push('');
    const notes = String(entry?.notes || '').trim();
    if (notes) {
      lines.push(`Notes: ${notes}`);
      lines.push('');
    }
    lines.push('Citations:');
    lines.push(...formatGuideCitationLines(entry?.citations, 10));
    lines.push('');
  });

  lines.push('## Risks');
  lines.push('');
  const risks = Array.isArray(guide?.risks) ? guide.risks : [];
  if (!risks.length) {
    lines.push('- No risks documented.');
    lines.push('');
  }
  risks.slice(0, 14).forEach((entry, index) => {
    lines.push(`### ${index + 1}. ${String(entry?.risk || 'Risk').trim() || 'Risk'}`);
    lines.push('');
    lines.push(`Impact: ${String(entry?.impact || '').trim() || 'not specified'}`);
    lines.push('');
    lines.push(`Mitigation: ${String(entry?.mitigation || '').trim() || 'not specified'}`);
    lines.push('');
    lines.push('Citations:');
    lines.push(...formatGuideCitationLines(entry?.citations, 10));
    lines.push('');
  });

  lines.push('## Next Actions');
  lines.push('');
  lines.push(...formatGuideBulletRows(guide?.nextActions, '- No next actions suggested.', 20));
  lines.push('');

  lines.push('## Global Citations');
  lines.push('');
  lines.push(...formatGuideCitationLines(guide?.citations, 30));
  lines.push('');
  return lines.join('\n');
}

function escapeMermaidLabel(value) {
  return String(value || '')
    .replace(/"/g, '\'')
    .replace(/\r?\n/g, ' ')
    .slice(0, 120);
}

function dedupeGuideCitations(citations, limit = 40) {
  if (!Array.isArray(citations)) return [];
  const seen = new Set();
  const out = [];
  for (const row of citations) {
    const file = String(row?.file || '').trim().replace(/\\/g, '/');
    if (!file) continue;
    const lineRaw = Number(row?.line || 0);
    const line = Number.isFinite(lineRaw) && lineRaw > 0 ? Math.floor(lineRaw) : null;
    const snippet = String(row?.snippet || '').trim();
    const key = `${file}:${line || 0}:${snippet}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ file, line, snippet });
    if (out.length >= limit) break;
  }
  return out;
}

function collectGuideCitations(guide, mode = 'global') {
  const rows = [];
  const pushRows = (items) => {
    if (!Array.isArray(items)) return;
    items.forEach((entry) => {
      if (!entry || typeof entry !== 'object') return;
      if (Array.isArray(entry.citations)) {
        rows.push(...entry.citations);
      }
    });
  };
  if (mode === 'architecture') pushRows(guide?.architecture);
  if (mode === 'flow') {
    pushRows(guide?.dataFlows);
    if (Array.isArray(guide?.runtime?.citations)) rows.push(...guide.runtime.citations);
  }
  if (mode === 'api') pushRows(guide?.apis);
  if (mode === 'risk') pushRows(guide?.risks);
  if (mode === 'global' && Array.isArray(guide?.citations)) rows.push(...guide.citations);
  if (!rows.length && Array.isArray(guide?.citations)) rows.push(...guide.citations);
  return dedupeGuideCitations(rows, 60);
}

function detectSnippetLanguage(filePath) {
  const ext = path.extname(String(filePath || '').toLowerCase());
  const byExt = {
    '.js': 'javascript',
    '.jsx': 'javascript',
    '.ts': 'typescript',
    '.tsx': 'typescript',
    '.json': 'json',
    '.md': 'markdown',
    '.html': 'html',
    '.css': 'css',
    '.py': 'python',
    '.go': 'go',
    '.rs': 'rust',
    '.java': 'java',
    '.sh': 'bash',
    '.yml': 'yaml',
    '.yaml': 'yaml'
  };
  return byExt[ext] || 'text';
}

async function buildCodeSnippetNodeFromCitation(clonePath, citation, x, y, titlePrefix) {
  if (!clonePath || !citation?.file) return null;
  const relPath = String(citation.file || '').replace(/\\/g, '/').replace(/^\/+/, '');
  if (!relPath) return null;
  const text = await readRepositoryFileSample(clonePath, relPath, 220 * 1024).catch(() => '');
  if (!text) return null;
  const lines = String(text || '').split(/\r?\n/g);
  if (!lines.length) return null;
  const lineRaw = Number(citation?.line || 0);
  const anchor = Number.isFinite(lineRaw) && lineRaw > 0 ? Math.min(lines.length, Math.max(1, Math.floor(lineRaw))) : 1;
  const start = Math.max(1, anchor - 4);
  const end = Math.min(lines.length, anchor + 10);
  const segment = [];
  for (let idx = start; idx <= end; idx += 1) {
    const lineText = String(lines[idx - 1] || '');
    segment.push(`${String(idx).padStart(4, ' ')}| ${lineText}`);
  }
  const code = `// ${relPath}:${start}-${end}\n${segment.join('\n')}`.slice(0, 3200);
  const title = `${String(titlePrefix || 'Code').trim()}: ${path.basename(relPath)}`;
  return {
    id: nanoid(12),
    type: 'html',
    component: 'CodeSnippet',
    x,
    y,
    w: 380,
    h: 440,
    props: {
      title,
      filename: relPath,
      language: detectSnippetLanguage(relPath)
    },
    data: {
      code
    }
  };
}

async function buildCodeSnippetNodesForBoard(clonePath, citations, options = {}) {
  const maxCount = Math.max(0, Number(options.maxCount || 2));
  if (!maxCount) return [];
  const startX = Number(options.startX || 580);
  const startY = Number(options.startY || 520);
  const colGap = Number(options.colGap || 420);
  const rowGap = Number(options.rowGap || 460);
  const titlePrefix = String(options.titlePrefix || 'Code').trim() || 'Code';
  const out = [];
  const seen = new Set();
  for (const citation of citations || []) {
    if (out.length >= maxCount) break;
    const key = `${String(citation?.file || '').trim()}:${Number(citation?.line || 0)}`;
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const index = out.length;
    const col = index % 2;
    const row = Math.floor(index / 2);
    const x = startX + (col * colGap);
    const y = startY + (row * rowGap);
    // eslint-disable-next-line no-await-in-loop
    const node = await buildCodeSnippetNodeFromCitation(clonePath, citation, x, y, titlePrefix);
    if (!node) continue;
    out.push(node);
  }
  return out;
}

function buildArchitectureMermaid(guide) {
  const rows = Array.isArray(guide?.architecture) ? guide.architecture.slice(0, 8) : [];
  if (!rows.length) return 'flowchart LR\n  A[Repository] --> B[No architecture components found]';
  const lines = ['flowchart LR'];
  rows.forEach((entry, index) => {
    const id = `C${index + 1}`;
    lines.push(`  ${id}["${escapeMermaidLabel(entry?.component || `Component ${index + 1}`)}"]`);
    if (index > 0) {
      lines.push(`  C${index} --> ${id}`);
    }
  });
  return lines.join('\n');
}

function buildDataFlowMermaid(guide) {
  const flows = Array.isArray(guide?.dataFlows) ? guide.dataFlows.slice(0, 6) : [];
  if (!flows.length) return 'flowchart TD\n  A[Request] --> B[No detailed data flows captured]';
  const lines = ['flowchart TD'];
  flows.forEach((entry, idx) => {
    const root = `F${idx + 1}`;
    lines.push(`  ${root}["${escapeMermaidLabel(entry?.name || `Flow ${idx + 1}`)}"]`);
    const trigger = `T${idx + 1}`;
    lines.push(`  ${trigger}["${escapeMermaidLabel(entry?.trigger || 'Trigger')}"]`);
    lines.push(`  ${root} --> ${trigger}`);
    const steps = Array.isArray(entry?.steps) ? entry.steps.slice(0, 3) : [];
    let prev = trigger;
    steps.forEach((step, stepIdx) => {
      const id = `S${idx + 1}_${stepIdx + 1}`;
      lines.push(`  ${id}["${escapeMermaidLabel(step || `Step ${stepIdx + 1}`)}"]`);
      lines.push(`  ${prev} --> ${id}`);
      prev = id;
    });
  });
  return lines.join('\n');
}

function buildApiMermaid(guide) {
  const apis = Array.isArray(guide?.apis) ? guide.apis.slice(0, 8) : [];
  if (!apis.length) return 'flowchart LR\n  A[API Surface] --> B[No API contracts captured]';
  const lines = ['flowchart LR'];
  apis.forEach((entry, idx) => {
    const surface = `P${idx + 1}`;
    const contract = `K${idx + 1}`;
    lines.push(`  ${surface}["${escapeMermaidLabel(entry?.surface || `Surface ${idx + 1}`)}"]`);
    lines.push(`  ${contract}["${escapeMermaidLabel(entry?.contract || 'Contract')}"]`);
    lines.push(`  ${surface} --> ${contract}`);
  });
  return lines.join('\n');
}

function buildRiskMermaid(guide) {
  const risks = Array.isArray(guide?.risks) ? guide.risks.slice(0, 6) : [];
  if (!risks.length) return 'flowchart TB\n  A[Risk Register] --> B[No risks documented]';
  const lines = ['flowchart TB'];
  risks.forEach((entry, idx) => {
    const riskId = `R${idx + 1}`;
    const mitId = `M${idx + 1}`;
    lines.push(`  ${riskId}["${escapeMermaidLabel(entry?.risk || `Risk ${idx + 1}`)}"]`);
    lines.push(`  ${mitId}["${escapeMermaidLabel(entry?.mitigation || 'Mitigation')}"]`);
    lines.push(`  ${riskId} --> ${mitId}`);
  });
  return lines.join('\n');
}

function buildLegendSvg() {
  return [
    '<svg viewBox="0 0 380 170" xmlns="http://www.w3.org/2000/svg">',
    '<rect x="18" y="18" width="100" height="34" rx="7" fill="#d8efff"/>',
    '<text x="30" y="40" font-size="12" fill="#1c3551">Flow stage</text>',
    '<rect x="138" y="18" width="100" height="34" rx="7" fill="#ffe9b8"/>',
    '<text x="152" y="40" font-size="12" fill="#4b3a12">Decision</text>',
    '<rect x="258" y="18" width="100" height="34" rx="7" fill="#ffd1d1"/>',
    '<text x="273" y="40" font-size="12" fill="#4d1c1c">Risk</text>',
    '<line x1="68" y1="84" x2="310" y2="84" stroke="#5d7290" stroke-width="2"/>',
    '<polygon points="310,84 300,79 300,89" fill="#5d7290"/>',
    '<text x="20" y="112" font-size="12" fill="#1f2c3a">Arrows map dependencies / control flow</text>',
    '<text x="20" y="132" font-size="12" fill="#1f2c3a">Generated from Codex index output</text>',
    '</svg>'
  ].join('');
}

function createGuideBoardPayload(name, nodes, edges = [], meta = null) {
  const safeNodes = Array.isArray(nodes) ? nodes.filter(Boolean) : [];
  const safeEdges = Array.isArray(edges) ? edges.filter(Boolean) : [];
  return {
    name,
    meta: meta && typeof meta === 'object' ? meta : null,
    nodeOrder: safeNodes.map((node) => node.id),
    nodes: safeNodes,
    edges: safeEdges.map((edge) => ({
      id: edge.id || nanoid(12),
      from: edge.from,
      to: edge.to,
      label: String(edge.label || '').trim()
    })),
    notifications: []
  };
}

const GUIDE_BOARD_NODE_TYPES = new Set(['text', 'html-text', 'html']);
const GUIDE_BOARD_COMPONENT_ALLOWLIST = new Set([
  'MarkdownBlock',
  'MermaidBlock',
  'CodeSnippet',
  'SvgBlock',
  'ImageViewer',
  'HtmlPreview',
  'OptionPicker',
  'TextInput',
  'DateTimeInput',
  'SliderInput',
  'MultiChoice',
  'VideoPlayer',
  'AudioPlayer',
  'LineChart',
  'AreaChart',
  'BarChart',
  'ScatterChart',
  'HeatmapChart',
  'RadarChart',
  'SparklineChart'
]);

function normalizeGuideBoardKey(value, fallback = '') {
  const raw = String(value || '').trim().toLowerCase();
  const normalized = raw.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 90);
  if (normalized) return normalized;
  const alt = String(fallback || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 90);
  return alt || `guide-board-${nanoid(4).toLowerCase()}`;
}

function sanitizeGuideBoardName(value, fallback = 'Repository Guide') {
  const text = String(value || '').trim().slice(0, 180);
  if (text) return text;
  const alt = String(fallback || '').trim().slice(0, 180);
  return alt || 'Repository Guide';
}

function clampGuideNumber(value, fallback, min, max) {
  const raw = Number(value);
  if (!Number.isFinite(raw)) return fallback;
  if (raw < min) return min;
  if (raw > max) return max;
  return Math.round(raw);
}

function sanitizeGuideJsonValue(value, depth = 0) {
  if (value == null) return null;
  if (typeof value === 'string') return String(value).slice(0, 5000);
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'boolean') return value;
  if (depth >= 4) return null;
  if (Array.isArray(value)) return value.slice(0, 40).map((entry) => sanitizeGuideJsonValue(entry, depth + 1));
  if (typeof value === 'object') {
    const out = {};
    const entries = Object.entries(value).slice(0, 80);
    for (const [key, row] of entries) {
      const nextKey = String(key || '').trim().slice(0, 120);
      if (!nextKey) continue;
      out[nextKey] = sanitizeGuideJsonValue(row, depth + 1);
    }
    return out;
  }
  return null;
}

function sanitizeGuideNodeType(value) {
  const type = String(value || '').trim().toLowerCase();
  return GUIDE_BOARD_NODE_TYPES.has(type) ? type : 'html';
}

function sanitizeGuideNodeComponent(value, nodeType) {
  if (nodeType !== 'html') return null;
  const component = String(value || '').trim();
  if (GUIDE_BOARD_COMPONENT_ALLOWLIST.has(component)) return component;
  return 'MarkdownBlock';
}

function normalizeGuideCitations(citations, limit = 40) {
  if (!Array.isArray(citations)) return [];
  const seen = new Set();
  const out = [];
  for (const row of citations) {
    const file = String(row?.file || '').trim().replace(/\\/g, '/');
    if (!file) continue;
    const lineRaw = Number(row?.line || 0);
    const line = Number.isFinite(lineRaw) && lineRaw > 0 ? Math.floor(lineRaw) : null;
    const snippet = String(row?.snippet || '').trim().slice(0, 320);
    const key = `${file}:${line || 0}:${snippet}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ file, line, snippet });
    if (out.length >= limit) break;
  }
  return out;
}

function ensureGuideNodeData(component, data, fallbackText) {
  const nextData = data && typeof data === 'object' ? { ...data } : {};
  if (component === 'MarkdownBlock') {
    if (!String(nextData.markdown || '').trim()) {
      nextData.markdown = fallbackText || 'No details provided.';
    }
    return nextData;
  }
  if (component === 'MermaidBlock') {
    if (!String(nextData.mermaid || '').trim()) {
      nextData.mermaid = 'flowchart LR\n  A[Analysis] --> B[Details unavailable]';
    }
    return nextData;
  }
  if (component === 'CodeSnippet') {
    if (!String(nextData.code || '').trim()) {
      nextData.code = `// ${fallbackText || 'Code sample unavailable.'}`;
    }
    return nextData;
  }
  if (component === 'SvgBlock') {
    if (!String(nextData.svg || '').trim()) {
      nextData.svg = '<svg viewBox="0 0 320 120" xmlns="http://www.w3.org/2000/svg"><text x="16" y="52" font-size="14">SVG detail unavailable</text></svg>';
    }
    return nextData;
  }
  if (component === 'ImageViewer') {
    if (!String(nextData.src || '').trim()) {
      nextData.src = '';
    }
    return nextData;
  }
  return nextData;
}

function materializeGuideBoardSpec(rawBoard, index = 0) {
  const boardKey = normalizeGuideBoardKey(rawBoard?.boardKey, rawBoard?.name || `guide-board-${index + 1}`);
  const boardName = sanitizeGuideBoardName(rawBoard?.name, `Guide Board ${index + 1}`);
  const objective = String(rawBoard?.objective || '').trim().slice(0, 2000);
  const warnings = [];
  const nodeIdByKey = new Map();
  const nodes = [];
  const rawNodes = Array.isArray(rawBoard?.nodes) ? rawBoard.nodes : [];

  rawNodes.forEach((row, nodeIndex) => {
    const nodeRaw = row && typeof row === 'object' ? row : {};
    const key = normalizeGuideBoardKey(nodeRaw.key, `node-${nodeIndex + 1}`);
    if (nodeIdByKey.has(key)) {
      warnings.push(`Duplicate node key "${key}" in board "${boardKey}" skipped.`);
      return;
    }
    const type = sanitizeGuideNodeType(nodeRaw.type);
    const component = sanitizeGuideNodeComponent(nodeRaw.component, type);
    const text = String(nodeRaw.text || '').trim().slice(0, 5000);
    const props = sanitizeGuideJsonValue(nodeRaw.props) || {};
    const data = sanitizeGuideJsonValue(nodeRaw.data) || {};
    const fallbackText = objective || boardName;
    const nextNode = {
      id: nanoid(12),
      type,
      x: clampGuideNumber(nodeRaw.x, 80 + (nodeIndex * 110), -6000, 6000),
      y: clampGuideNumber(nodeRaw.y, 80 + (nodeIndex * 80), -6000, 6000),
      w: clampGuideNumber(nodeRaw.w, type === 'html-text' ? 360 : 420, 140, 2600),
      h: clampGuideNumber(nodeRaw.h, type === 'html-text' ? 180 : 260, 80, 2600)
    };
    if (type === 'html') {
      nextNode.component = component;
      nextNode.props = props;
      nextNode.data = ensureGuideNodeData(component, data, fallbackText);
    } else if (type === 'html-text') {
      nextNode.text = text || fallbackText || 'Guide note';
    } else {
      nextNode.text = text || fallbackText || 'Guide note';
    }
    nodes.push(nextNode);
    nodeIdByKey.set(key, nextNode.id);
  });

  if (!nodes.length) {
    const fallbackNode = {
      id: nanoid(12),
      type: 'html',
      component: 'MarkdownBlock',
      x: 80,
      y: 80,
      w: 520,
      h: 300,
      props: { title: boardName },
      data: {
        markdown: objective || 'Codex did not emit valid board nodes for this section.'
      }
    };
    nodes.push(fallbackNode);
    nodeIdByKey.set('fallback', fallbackNode.id);
    warnings.push(`Board "${boardKey}" had no valid nodes; inserted fallback MarkdownBlock.`);
  }

  const edges = [];
  const rawEdges = Array.isArray(rawBoard?.edges) ? rawBoard.edges : [];
  rawEdges.forEach((row) => {
    const edgeRaw = row && typeof row === 'object' ? row : {};
    const fromKey = normalizeGuideBoardKey(edgeRaw.from);
    const toKey = normalizeGuideBoardKey(edgeRaw.to);
    const from = nodeIdByKey.get(fromKey);
    const to = nodeIdByKey.get(toKey);
    if (!from || !to) {
      warnings.push(`Edge "${fromKey}" -> "${toKey}" skipped in board "${boardKey}" (missing node key).`);
      return;
    }
    edges.push({
      id: nanoid(12),
      from,
      to,
      label: String(edgeRaw.label || '').trim().slice(0, 200),
      citations: normalizeGuideCitations(edgeRaw.citations, 8)
    });
  });

  const citations = normalizeGuideCitations(rawBoard?.citations, 24);
  return {
    boardKey,
    name: boardName,
    objective,
    warnings,
    citations,
    payload: createGuideBoardPayload(boardName, nodes, edges, {
      guide: {
        managedBy: 'codex-index',
        boardKey,
        objective,
        archived: false,
        stale: false,
        citations
      }
    })
  };
}

function extractGuideMetaFromBoardPayload(payload) {
  const guide = payload?.meta?.guide;
  if (!guide || typeof guide !== 'object') return null;
  if (String(guide.managedBy || '').trim() !== 'codex-index') return null;
  const boardKey = normalizeGuideBoardKey(guide.boardKey || '');
  if (!boardKey) return null;
  return {
    boardKey,
    archived: Boolean(guide.archived),
    stale: Boolean(guide.stale),
    objective: String(guide.objective || '').trim().slice(0, 2000),
    citations: normalizeGuideCitations(guide.citations, 24)
  };
}

async function loadManagedGuideBoards(projectId, metaBoards = []) {
  const out = [];
  for (const row of metaBoards) {
    const boardId = String(row?.id || '').trim();
    if (!isValidId(boardId)) continue;
    // eslint-disable-next-line no-await-in-loop
    const payload = await loadBoard(projectId, boardId);
    if (!payload) continue;
    const guideMeta = extractGuideMetaFromBoardPayload(payload);
    if (!guideMeta) continue;
    out.push({
      id: boardId,
      name: String(payload.name || row?.name || 'Untitled').trim(),
      payload,
      guideMeta
    });
  }
  return out;
}

async function buildGuideBoardsFromCodexGuide(guide, repository, options = {}) {
  const rawBoards = Array.isArray(guide?.boards) ? guide.boards : [];
  if (!rawBoards.length) return [];
  const out = [];
  const seen = new Set();
  for (let index = 0; index < rawBoards.length; index += 1) {
    const spec = materializeGuideBoardSpec(rawBoards[index], index);
    if (!spec || !spec.boardKey) continue;
    if (seen.has(spec.boardKey)) continue;
    seen.add(spec.boardKey);
    out.push(spec);
  }
  return out;
}

async function writeRepositoryGuideArtifacts(projectId, markdown) {
  const dir = repositoryGuideDir(projectId);
  await fs.mkdir(dir, { recursive: true });
  const version = `guide-${nowTs()}.md`;
  const versionPath = path.join(dir, version);
  const latestPath = repositoryGuideLatestPath(projectId);
  await fs.writeFile(versionPath, String(markdown || ''), 'utf8');
  await fs.writeFile(latestPath, String(markdown || ''), 'utf8');
  return { version, versionPath, latestPath };
}

async function upsertGuideBoards(projectId, boardSpecs, options = {}) {
  const meta = await loadProjectMeta(projectId);
  if (!meta) {
    return {
      activeBoardIds: [],
      createdBoardIds: [],
      updatedBoardIds: [],
      archivedBoardIds: [],
      warnings: [],
      skippedCount: 0
    };
  }
  const now = Number(options.runTs || nowTs());
  const managedBoards = await loadManagedGuideBoards(projectId, meta.boards || []);
  const managedByKey = new Map();
  managedBoards.forEach((entry) => {
    if (!managedByKey.has(entry.guideMeta.boardKey)) {
      managedByKey.set(entry.guideMeta.boardKey, entry);
    }
  });

  const activeBoardIds = [];
  const createdBoardIds = [];
  const updatedBoardIds = [];
  const archivedBoardIds = [];
  const warnings = [];
  let skippedCount = 0;
  const seenKeys = new Set();

  for (const spec of boardSpecs) {
    const boardKey = normalizeGuideBoardKey(spec?.boardKey, spec?.name || '');
    if (!boardKey) {
      skippedCount += 1;
      warnings.push('Skipped generated board with missing boardKey.');
      continue;
    }
    if (seenKeys.has(boardKey)) {
      skippedCount += 1;
      warnings.push(`Skipped duplicate generated boardKey "${boardKey}".`);
      continue;
    }
    seenKeys.add(boardKey);
    if (Array.isArray(spec?.warnings) && spec.warnings.length) {
      warnings.push(...spec.warnings.slice(0, 20));
    }

    const boardName = sanitizeGuideBoardName(spec?.name, boardKey);
    const boardObjective = String(spec?.objective || '').trim().slice(0, 2000);
    const boardCitations = normalizeGuideCitations(spec?.citations, 24);
    const payload = {
      ...(spec?.payload || {}),
      name: boardName,
      meta: {
        ...(spec?.payload?.meta && typeof spec.payload.meta === 'object' ? spec.payload.meta : {}),
        guide: {
          managedBy: 'codex-index',
          boardKey,
          objective: boardObjective,
          archived: false,
          stale: false,
          generatedAt: now,
          lastIndexedAt: now,
          citations: boardCitations
        }
      }
    };

    const existing = managedByKey.get(boardKey);
    if (existing?.id) {
      // eslint-disable-next-line no-await-in-loop
      const saved = await saveBoardForProject(projectId, existing.id, {
        ...payload,
        id: existing.id,
        name: boardName
      });
      if (saved?.id) {
        activeBoardIds.push(saved.id);
        updatedBoardIds.push(saved.id);
        logDebugEvent('info', 'codex-index', 'board-upsert', {
          projectId,
          boardId: saved.id,
          boardKey,
          name: boardName,
          action: 'updated'
        });
      }
      continue;
    }

    // eslint-disable-next-line no-await-in-loop
    const created = await createBoard(projectId, boardName, payload);
    if (created?.id) {
      activeBoardIds.push(created.id);
      createdBoardIds.push(created.id);
      logDebugEvent('info', 'codex-index', 'board-upsert', {
        projectId,
        boardId: created.id,
        boardKey,
        name: boardName,
        action: 'created'
      });
    }
  }

  const activeSet = new Set(activeBoardIds);
  for (const existing of managedBoards) {
    if (activeSet.has(existing.id)) continue;
    const boardKey = existing.guideMeta.boardKey;
    const archivedPayload = {
      ...existing.payload,
      meta: {
        ...(existing.payload?.meta && typeof existing.payload.meta === 'object' ? existing.payload.meta : {}),
        guide: {
          ...existing.guideMeta,
          managedBy: 'codex-index',
          boardKey,
          archived: true,
          stale: true,
          archivedAt: now,
          lastIndexedAt: now
        }
      }
    };
    // eslint-disable-next-line no-await-in-loop
    const saved = await saveBoardForProject(projectId, existing.id, archivedPayload);
    if (saved?.id) {
      archivedBoardIds.push(saved.id);
      logDebugEvent('info', 'codex-index', 'board-archive-stale', {
        projectId,
        boardId: saved.id,
        boardKey,
        name: existing.name
      });
    }
  }

  return {
    activeBoardIds,
    createdBoardIds,
    updatedBoardIds,
    archivedBoardIds,
    warnings,
    skippedCount
  };
}

async function patchProjectRepository(projectId, updater) {
  return withLocks([`project-${projectId}`], async () => {
    const meta = await loadProjectMeta(projectId);
    if (!meta) return null;
    const currentRepo = sanitizeRepositoryMeta(meta.repository, projectId);
    if (!currentRepo) return null;
    const nextRaw = typeof updater === 'function'
      ? updater({ ...currentRepo }, meta)
      : { ...currentRepo, ...(updater || {}) };
    const nextRepo = sanitizeRepositoryMeta(nextRaw, projectId);
    if (!nextRepo) return null;
    meta.repository = nextRepo;
    meta.updatedAt = nowTs();
    await saveProjectMeta(projectId, meta);
    await touchProjectIndex(projectId, {
      updatedAt: meta.updatedAt,
      repository: nextRepo
    });
    return nextRepo;
  });
}

async function setProjectRepository(projectId, repository) {
  return withLocks([`project-${projectId}`], async () => {
    const meta = await loadProjectMeta(projectId);
    if (!meta) return null;
    const nextRepo = sanitizeRepositoryMeta(repository, projectId);
    if (!nextRepo) return null;
    meta.repository = nextRepo;
    meta.updatedAt = nowTs();
    await saveProjectMeta(projectId, meta);
    await touchProjectIndex(projectId, {
      updatedAt: meta.updatedAt,
      repository: nextRepo
    });
    return nextRepo;
  });
}

async function processRepositoryJob(job) {
  const projectId = String(job?.projectId || '').trim();
  if (!isValidId(projectId)) {
    return { ok: false, skipped: true, error: 'Invalid project id.' };
  }
  const meta = await loadProjectMeta(projectId);
  if (!meta?.repository) {
    return { ok: false, skipped: true, error: 'Project has no linked repository.' };
  }
  let repository = sanitizeRepositoryMeta(meta.repository, projectId);
  if (!repository) {
    return { ok: false, skipped: true, error: 'Invalid repository metadata.' };
  }
  const isLocalMode = isLocalRepositoryEntry(repository);

  const shouldSync = Boolean(job?.resync || repository.status === 'pending' || repository.status === 'cloning');
  const shouldQueueIndex = Boolean(
    job?.buildGuide
    || job?.index
    || repository.createBoardsRequested
    || repository.indexStatus === 'queued'
    || repository.indexStatus === 'generating'
    || repository.guideStatus === 'queued'
    || repository.guideStatus === 'generating'
  );
  if (!shouldSync) {
    if (shouldQueueIndex) {
      enqueueCodexIndexJob({
        projectId,
        force: Boolean(job?.buildGuide || job?.index),
        reason: job?.reason || 'sync-skip'
      });
      return { ok: true, skipped: false, error: '' };
    }
    return { ok: false, skipped: true, error: 'No sync work required.' };
  }

  try {
    if (isLocalMode) {
      const localPath = resolveRepositoryWorkingDirectory(repository, projectId);
      repository = await patchProjectRepository(projectId, (current) => ({
        ...current,
        mode: 'local',
        provider: 'local',
        clonePath: localPath,
        workingDirectory: localPath,
        localDirectoryPath: localPath,
        status: 'cloning',
        lastError: ''
      })) || repository;

      const validatedLocalPath = await resolveValidatedLocalDirectoryPath(localPath);
      repository = await patchProjectRepository(projectId, (current) => ({
        ...current,
        mode: 'local',
        provider: 'local',
        clonePath: validatedLocalPath,
        workingDirectory: validatedLocalPath,
        localDirectoryPath: validatedLocalPath,
        defaultBranch: '',
        status: 'ready',
        lastClonedAt: nowTs(),
        lastError: ''
      })) || repository;
    } else {
      repository = await patchProjectRepository(projectId, (current) => ({
        ...current,
        clonePath: repoCloneDir(projectId),
        status: 'cloning',
        lastError: ''
      })) || repository;

      const syncResult = await cloneOrUpdateRepository(projectId, repository);
      repository = await patchProjectRepository(projectId, (current) => ({
        ...current,
        clonePath: syncResult.clonePath,
        workingDirectory: syncResult.clonePath,
        localDirectoryPath: '',
        defaultBranch: syncResult.defaultBranch || current.defaultBranch || '',
        status: 'ready',
        lastClonedAt: nowTs(),
        lastError: ''
      })) || repository;
    }

    if (shouldQueueIndex) {
      repository = await patchProjectRepository(projectId, (current) => ({
        ...current,
        indexStatus: 'queued',
        guideStatus: 'queued',
        indexLastError: '',
        lastError: ''
      })) || repository;
      enqueueCodexIndexJob({
        projectId,
        force: Boolean(job?.buildGuide || job?.index),
        reason: job?.reason || 'sync-complete'
      });
    }
    return { ok: true, skipped: false, error: '' };
  } catch (err) {
    const message = trimErrorMessage(err);
    await patchProjectRepository(projectId, (current) => ({
      ...current,
      status: 'error',
      indexStatus: shouldQueueIndex ? 'error' : current.indexStatus,
      guideStatus: shouldQueueIndex ? 'error' : current.guideStatus,
      indexLastError: shouldQueueIndex ? (message || current.indexLastError || 'Repository sync failed.') : current.indexLastError,
      lastError: message || current.lastError || 'Repository job failed.'
    })).catch(() => {});
    console.warn('Repository job failed', { projectId, error: message });
    return { ok: false, skipped: false, error: message };
  }
}

function scheduleRepositoryWorker(delay = REPO_QUEUE_DELAY_MS) {
  if (repoWorkerTimer || repoWorkerActive) return;
  repoWorkerTimer = setTimeout(() => {
    repoWorkerTimer = null;
    void runRepositoryWorker();
  }, delay);
}

function enqueueRepositoryJob(job = {}) {
  const projectId = String(job?.projectId || '').trim();
  if (!isValidId(projectId)) return;
  const existing = repoQueue.get(projectId) || { projectId, resync: false, buildGuide: false, enqueuedAt: nowTs(), reason: '' };
  const merged = {
    projectId,
    resync: existing.resync || Boolean(job?.resync),
    buildGuide: existing.buildGuide || Boolean(job?.buildGuide),
    reason: String(job?.reason || existing.reason || '').trim(),
    enqueuedAt: existing.enqueuedAt || nowTs()
  };
  repoQueue.set(projectId, merged);
  logJobDebug('repository', 'enqueue', { job: sanitizeWorkerJob(merged), queueDepth: repoQueue.size });
  scheduleRepositoryWorker(REPO_QUEUE_DELAY_MS);
}

async function runRepositoryWorker() {
  if (repoWorkerActive) return;
  repoWorkerActive = true;
  let runResult = null;
  try {
    const next = repoQueue.entries().next();
    if (next.done) return;
    const [key, job] = next.value;
    repoQueue.delete(key);
    repoWorkerCurrentJob = {
      ...sanitizeWorkerJob(job),
      startedAt: nowTs()
    };
    repoWorkerLastRun.startedAt = repoWorkerCurrentJob.startedAt;
    repoWorkerLastRun.status = 'running';
    repoWorkerLastRun.error = '';
    logJobDebug('repository', 'start', { job: repoWorkerCurrentJob, queueDepth: repoQueue.size });
    runResult = await processRepositoryJob(job);
    repoWorkerLastRun.finishedAt = nowTs();
    if (runResult?.ok === false && !runResult?.skipped) {
      repoWorkerLastRun.status = 'failed';
      repoWorkerLastRun.error = String(runResult?.error || 'Repository job failed.');
      logJobDebug('repository', 'fail', { job: repoWorkerCurrentJob, error: repoWorkerLastRun.error, queueDepth: repoQueue.size });
    } else if (runResult?.skipped) {
      repoWorkerLastRun.status = 'skipped';
      repoWorkerLastRun.error = String(runResult?.error || '');
      logJobDebug('repository', 'skip', { job: repoWorkerCurrentJob, reason: repoWorkerLastRun.error, queueDepth: repoQueue.size });
    } else {
      repoWorkerLastRun.status = 'completed';
      repoWorkerLastRun.error = '';
      logJobDebug('repository', 'finish', { job: repoWorkerCurrentJob, queueDepth: repoQueue.size });
    }
  } finally {
    repoWorkerCurrentJob = null;
    repoWorkerActive = false;
    if (repoQueue.size) {
      scheduleRepositoryWorker(REPO_QUEUE_DELAY_MS);
    }
  }
}

async function processCodexIndexJob(job) {
  const projectId = String(job?.projectId || '').trim();
  if (!isValidId(projectId)) {
    return { ok: false, skipped: true, error: 'Invalid project id.' };
  }
  const meta = await loadProjectMeta(projectId);
  if (!meta?.repository) {
    return { ok: false, skipped: true, error: 'Project has no linked repository.' };
  }
  let repository = sanitizeRepositoryMeta(meta.repository, projectId);
  if (!repository) {
    return { ok: false, skipped: true, error: 'Invalid repository metadata.' };
  }
  const isLocalMode = isLocalRepositoryEntry(repository);
  const repositoryLocation = formatRepositoryLocationLabel(repository, projectId);
  const shouldIndex = Boolean(
    job?.force
    || repository.indexStatus === 'queued'
    || repository.indexStatus === 'generating'
    || repository.guideStatus === 'queued'
    || repository.guideStatus === 'generating'
  );
  if (!shouldIndex) {
    return { ok: false, skipped: true, error: 'No Codex indexing work required.' };
  }
  if (repository.status !== 'ready') {
    if (repository.status === 'pending' || repository.status === 'cloning') {
      enqueueRepositoryJob({ projectId, resync: true, reason: 'index-waits-for-sync' });
    }
    return { ok: false, skipped: true, error: `Repository status is "${repository.status || 'pending'}".` };
  }
  const workingDirectory = resolveRepositoryWorkingDirectory(repository, projectId);
  let hasWorkingDirectory = await fileExists(workingDirectory);
  let hasGitDir = false;
  if (isLocalMode) {
    try {
      await resolveValidatedLocalDirectoryPath(workingDirectory);
      hasWorkingDirectory = true;
    } catch {
      hasWorkingDirectory = false;
    }
  } else {
    hasGitDir = hasWorkingDirectory ? await fileExists(path.join(workingDirectory, '.git')) : false;
  }
  if (!hasWorkingDirectory || (!isLocalMode && !hasGitDir)) {
    enqueueRepositoryJob({
      projectId,
      resync: true,
      reason: isLocalMode ? 'index-missing-local-dir' : 'index-missing-clone'
    });
    return {
      ok: false,
      skipped: true,
      error: isLocalMode
        ? 'Local directory is not ready on disk.'
        : 'Repository clone is not ready on disk.'
    };
  }

  const apiKey = await resolveAiProviderKey('openai');
  if (!apiKey) {
    return { ok: false, skipped: false, error: 'Codex SDK requires OPENAI API key in server environment.' };
  }
  const model = firstNonEmptyString(
    process.env.ELENWEAVE_CODEX_MODEL,
    process.env.ELENWEAVE_OPENAI_MODEL,
    process.env.ELENWEAVE_OPENAI_DEFAULT_MODEL,
    await resolveAiProviderDefaultModel('openai')
  );
  const codexPolicy = sanitizeRepositoryCodexPolicy(repository.codexPolicy);
  const componentGuideText = await getComponentGuideText();
  if (!String(componentGuideText || '').trim()) {
    const message = componentGuideState.error || 'Component guide is required for Codex indexing.';
    await patchProjectRepository(projectId, (current) => ({
      ...current,
      guideStatus: 'error',
      indexStatus: 'error',
      indexLastError: message,
      lastError: message
    })).catch(() => {});
    logDebugEvent('error', 'codex-index', 'missing-component-guide', {
      projectId,
      path: componentGuideState.path,
      error: message
    });
    return { ok: false, skipped: false, error: message };
  }
  const codexStart = nowTs();
  let codexTurnEventCount = 0;
  let codexTurnUpdateCount = 0;
  const onCodexTurnEvent = (event) => {
    codexTurnEventCount += 1;
    const eventType = String(event?.type || '').trim();
    const itemType = String(event?.itemType || '').trim();
    updateCodexIndexLiveState({
      eventCount: codexTurnEventCount,
      lastEventAt: nowTs(),
      lastEventType: itemType ? `${eventType}:${itemType}` : eventType
    });

    let shouldLog = true;
    if (eventType === 'item.updated') {
      codexTurnUpdateCount += 1;
      if (itemType === 'command_execution') {
        const status = String(event?.status || '').trim().toLowerCase();
        const hasExitCode = Object.prototype.hasOwnProperty.call(event || {}, 'exitCode');
        shouldLog = status === 'completed' || status === 'failed' || hasExitCode || (codexTurnUpdateCount % 3 === 1);
      } else {
        shouldLog = codexTurnUpdateCount % 5 === 1;
      }
    }
    if (!shouldLog || !CODEX_EVENT_LOGS) return;
    logDebugEvent('debug', 'codex-index', 'turn-event', {
      projectId,
      seq: codexTurnEventCount,
      ...event
    });
  };

  updateCodexIndexLiveState({
    active: true,
    projectId,
    startedAt: codexStart,
    phase: 'prepare',
    phaseStartedAt: codexStart,
    eventCount: 0,
    lastEventAt: codexStart,
    lastEventType: '',
    lastError: ''
  });
  logDebugEvent('info', 'codex-index', 'start', {
    projectId,
    model,
    repositoryUrl: repositoryLocation,
    componentGuide: {
      available: Boolean(componentGuideText),
      hash: componentGuideState.hash || '',
      bytes: componentGuideState.bytes || 0
    },
    componentGuideAttached: true,
    threadId: repository.codexIndexThreadId || '',
    reason: String(job?.reason || '').trim(),
    codexPolicy
  });

  try {
    setCodexIndexPhase(projectId, 'set-status-generating', {
      workingDirectory,
      threadId: repository.codexIndexThreadId || ''
    });
    repository = await patchProjectRepository(projectId, (current) => ({
      ...current,
      indexStatus: 'generating',
      guideStatus: 'generating',
      indexLastStartedAt: nowTs(),
      indexLastError: '',
      lastError: ''
    })) || repository;
    setCodexIndexPhase(projectId, 'codex-turn', {
      model,
      repositoryUrl: repositoryLocation,
      componentGuideAvailable: Boolean(componentGuideText)
    });
    const codex = await runRepositoryCodexIndexTurn({
      apiKey,
      model,
      workingDirectory,
      threadId: repository.codexIndexThreadId || '',
      projectName: meta?.name || 'Untitled Project',
      repositoryUrl: repository.url || '',
      repositoryLocation,
      repositoryMode: isLocalMode ? 'local' : 'github',
      skipGitRepoCheck: isLocalMode,
      codexPolicy,
      componentGuideText,
      onEvent: onCodexTurnEvent
    });
    setCodexIndexPhase(projectId, 'parse-guide', {
      codexEventCount: codexTurnEventCount,
      threadId: codex?.threadId || repository.codexIndexThreadId || ''
    });
    const guide = codex?.guide && typeof codex.guide === 'object'
      ? codex.guide
      : { overview: 'No Codex guide output was produced.' };

    setCodexIndexPhase(projectId, 'write-guide-doc');
    const markdown = buildGuideMarkdownDocument(guide, repository);
    const artifacts = await writeRepositoryGuideArtifacts(projectId, markdown);

    setCodexIndexPhase(projectId, 'build-guide-boards');
    const boardSpecs = await buildGuideBoardsFromCodexGuide(guide, repository, { clonePath: workingDirectory });
    logDebugEvent('info', 'codex-index', 'boards-built', {
      projectId,
      boardSpecCount: boardSpecs.length,
      boards: boardSpecs.slice(0, 12).map((entry) => ({
        name: String(entry?.name || '').trim(),
        nodeCount: Number(entry?.payload?.nodes?.length || 0),
        edgeCount: Number(entry?.payload?.edges?.length || 0)
      }))
    });
    if (!boardSpecs.length) {
      throw new Error('Codex indexing returned no dynamic boards.');
    }

    setCodexIndexPhase(projectId, 'upsert-guide-boards', { boardSpecCount: boardSpecs.length });
    const boardResult = await upsertGuideBoards(projectId, boardSpecs, { runTs: nowTs() });
    const boardIds = Array.isArray(boardResult?.activeBoardIds) ? boardResult.activeBoardIds : [];
    if (!boardIds.length) {
      throw new Error('Codex indexing completed but no guide boards were created.');
    }
    if (Array.isArray(boardResult?.warnings) && boardResult.warnings.length) {
      logDebugEvent('warn', 'codex-index', 'board-warnings', {
        projectId,
        count: boardResult.warnings.length,
        warnings: boardResult.warnings.slice(0, 50)
      });
    }

    setCodexIndexPhase(projectId, 'persist-index-meta', { boardCount: boardIds.length });
    const codexIndexThreadId = String(codex?.threadId || repository.codexIndexThreadId || '').trim() || nanoid(24);
    await patchProjectRepository(projectId, (current) => ({
      ...current,
      guideStatus: 'ready',
      guideBoardIds: boardIds,
      indexStatus: 'ready',
      indexBoardIds: boardIds,
      indexDocPath: artifacts.latestPath,
      indexDocVersion: artifacts.version,
      indexLastCompletedAt: nowTs(),
      lastIndexedAt: nowTs(),
      indexLastError: '',
      lastError: '',
      codexIndexThreadId
    }));

    updateCodexIndexLiveState({
      active: false,
      projectId,
      phase: 'completed',
      phaseStartedAt: nowTs(),
      eventCount: codexTurnEventCount,
      lastEventAt: nowTs(),
      lastError: ''
    });
    logDebugEvent('info', 'codex-index', 'finish', {
      projectId,
      repositoryUrl: repositoryLocation,
      durationMs: nowTs() - codexStart,
      threadId: codexIndexThreadId,
      boardCount: boardIds.length,
      boardCreateCount: Number(boardResult?.createdBoardIds?.length || 0),
      boardUpdateCount: Number(boardResult?.updatedBoardIds?.length || 0),
      boardArchiveCount: Number(boardResult?.archivedBoardIds?.length || 0),
      boardSkipCount: Number(boardResult?.skippedCount || 0),
      indexDocPath: artifacts.latestPath,
      indexDocVersion: artifacts.version,
      codexEventCount: codexTurnEventCount
    });
    return { ok: true, skipped: false, error: '' };
  } catch (err) {
    const message = trimErrorMessage(err);
    await patchProjectRepository(projectId, (current) => ({
      ...current,
      guideStatus: 'error',
      indexStatus: 'error',
      indexLastError: message || current.indexLastError || 'Codex indexing failed.',
      lastError: message || current.lastError || 'Codex indexing failed.'
    })).catch(() => {});
    updateCodexIndexLiveState({
      active: false,
      projectId,
      phase: 'failed',
      phaseStartedAt: nowTs(),
      eventCount: codexTurnEventCount,
      lastEventAt: nowTs(),
      lastError: message
    });
    logDebugEvent('error', 'codex-index', 'fail', {
      projectId,
      repositoryUrl: repositoryLocation,
      durationMs: nowTs() - codexStart,
      codexEventCount: codexTurnEventCount,
      ...codexErrorDebugPayload(err),
      error: message
    });
    console.warn('Codex index job failed', { projectId, error: message });
    return { ok: false, skipped: false, error: message };
  }
}

function scheduleCodexIndexWorker(delay = REPO_QUEUE_DELAY_MS) {
  if (codexIndexWorkerTimer || codexIndexWorkerActive) return;
  codexIndexWorkerTimer = setTimeout(() => {
    codexIndexWorkerTimer = null;
    void runCodexIndexWorker();
  }, delay);
}

function enqueueCodexIndexJob(job = {}) {
  const projectId = String(job?.projectId || '').trim();
  if (!isValidId(projectId)) return;
  const existing = codexIndexQueue.get(projectId) || {
    projectId,
    force: false,
    reason: '',
    enqueuedAt: nowTs()
  };
  const merged = {
    projectId,
    force: existing.force || Boolean(job?.force),
    reason: String(job?.reason || existing.reason || '').trim(),
    enqueuedAt: existing.enqueuedAt || nowTs()
  };
  codexIndexQueue.set(projectId, merged);
  logJobDebug('codex-index', 'enqueue', { job: sanitizeWorkerJob(merged), queueDepth: codexIndexQueue.size });
  scheduleCodexIndexWorker(REPO_QUEUE_DELAY_MS);
}

async function runCodexIndexWorker() {
  if (codexIndexWorkerActive) return;
  codexIndexWorkerActive = true;
  let runResult = null;
  try {
    const next = codexIndexQueue.entries().next();
    if (next.done) return;
    const [key, job] = next.value;
    codexIndexQueue.delete(key);
    codexIndexWorkerCurrentJob = {
      ...sanitizeWorkerJob(job),
      startedAt: nowTs()
    };
    codexIndexWorkerLastRun.startedAt = codexIndexWorkerCurrentJob.startedAt;
    codexIndexWorkerLastRun.status = 'running';
    codexIndexWorkerLastRun.error = '';
    logJobDebug('codex-index', 'start', { job: codexIndexWorkerCurrentJob, queueDepth: codexIndexQueue.size });
    runResult = await processCodexIndexJob(job);
    codexIndexWorkerLastRun.finishedAt = nowTs();
    if (runResult?.ok === false && !runResult?.skipped) {
      codexIndexWorkerLastRun.status = 'failed';
      codexIndexWorkerLastRun.error = String(runResult?.error || 'Codex index job failed.');
      logJobDebug('codex-index', 'fail', { job: codexIndexWorkerCurrentJob, error: codexIndexWorkerLastRun.error, queueDepth: codexIndexQueue.size });
    } else if (runResult?.skipped) {
      codexIndexWorkerLastRun.status = 'skipped';
      codexIndexWorkerLastRun.error = String(runResult?.error || '');
      logJobDebug('codex-index', 'skip', { job: codexIndexWorkerCurrentJob, reason: codexIndexWorkerLastRun.error, queueDepth: codexIndexQueue.size });
    } else {
      codexIndexWorkerLastRun.status = 'completed';
      codexIndexWorkerLastRun.error = '';
      logJobDebug('codex-index', 'finish', { job: codexIndexWorkerCurrentJob, queueDepth: codexIndexQueue.size });
    }
  } finally {
    codexIndexWorkerCurrentJob = null;
    codexIndexWorkerActive = false;
    if (codexIndexQueue.size) {
      scheduleCodexIndexWorker(REPO_QUEUE_DELAY_MS);
    }
  }
}

async function enqueuePendingRepositoryJobs() {
  const index = await readIndex();
  const projects = Array.isArray(index?.projects) ? index.projects : [];
  for (const entry of projects) {
    const projectId = String(entry?.id || '').trim();
    if (!isValidId(projectId)) continue;
    const repository = sanitizeRepositoryMeta(entry?.repository, projectId);
    if (!repository) continue;
    const shouldSync = repository.status === 'pending' || repository.status === 'cloning';
    const shouldIndex = repository.indexStatus === 'queued'
      || repository.indexStatus === 'generating'
      || repository.guideStatus === 'queued'
      || repository.guideStatus === 'generating';
    if (shouldSync) {
      enqueueRepositoryJob({
        projectId,
        resync: true,
        reason: 'startup-resume'
      });
    }
    if (shouldIndex) {
      enqueueCodexIndexJob({
        projectId,
        reason: 'startup-resume'
      });
    }
  }
}

async function answerRepositoryQuestion(project, question) {
  const repository = sanitizeRepositoryMeta(project?.repository, project?.id || '');
  if (!repository) {
    throw new Error('Repository is not linked to this project.');
  }
  const isLocalMode = isLocalRepositoryEntry(repository);
  const repositoryLocation = formatRepositoryLocationLabel(repository, project?.id || '');
  if (repository.status !== 'ready') {
    throw new Error('Repository is not ready yet. Wait for clone/index completion.');
  }
  const workingDirectory = resolveRepositoryWorkingDirectory(repository, project.id);
  if (!(await fileExists(workingDirectory))) {
    throw new Error(isLocalMode ? 'Linked local directory is missing on disk.' : 'Repository clone path is missing on disk.');
  }
  if (isLocalMode) {
    await resolveValidatedLocalDirectoryPath(workingDirectory);
  } else {
    const hasGitDir = await fileExists(path.join(workingDirectory, '.git'));
    if (!hasGitDir) {
      throw new Error('Repository clone path exists but is not a Git repository.');
    }
  }
  const apiKey = await resolveAiProviderKey('openai');
  if (!apiKey) {
    throw new Error('Codex SDK requires OPENAI API key in server environment.');
  }
  const model = firstNonEmptyString(
    process.env.ELENWEAVE_CODEX_MODEL,
    process.env.ELENWEAVE_OPENAI_MODEL,
    process.env.ELENWEAVE_OPENAI_DEFAULT_MODEL,
    await resolveAiProviderDefaultModel('openai')
  );
  const codexPolicy = sanitizeRepositoryCodexPolicy(repository.codexPolicy);
  const componentGuideText = await getComponentGuideText();
  if (!String(componentGuideText || '').trim()) {
    const message = componentGuideState.error || 'Component guide is unavailable.';
    logDebugEvent('error', 'codex-query', 'missing-component-guide', {
      projectId: project.id,
      repositoryUrl: repositoryLocation,
      message,
      componentGuide: {
        available: Boolean(componentGuideState.available),
        hash: componentGuideState.hash || '',
        bytes: componentGuideState.bytes || 0
      }
    });
    throw new Error('Component guide is unavailable. Codex query is disabled until the guide loads.');
  }
  const codexStart = nowTs();
  let codexTurnEventCount = 0;
  let codexTurnUpdateCount = 0;
  const onCodexTurnEvent = (event) => {
    codexTurnEventCount += 1;
    const summary = event && typeof event === 'object' ? event : {};
    const type = String(summary.type || '').trim();
    const status = String(summary.status || '').trim().toLowerCase();
    const hasError = type === 'error' || status === 'failed';
    const isTerminal = status === 'completed' || status === 'failed';
    codexTurnUpdateCount += 1;
    const shouldLog = hasError || isTerminal || codexTurnUpdateCount % 3 === 1;
    if (!shouldLog) return;
    logDebugEvent(hasError ? 'warn' : 'debug', 'codex-query', 'turn-event', {
      projectId: project.id,
      repositoryUrl: repositoryLocation,
      seq: codexTurnEventCount,
      type,
      status,
      message: truncateDebugText(summary.message || summary.reason || summary.itemType || '', 500),
      eventCount: Number(summary.eventCount || 0),
      toolName: summary.toolName || '',
      exitCode: summary.exitCode
    });
  };
  logDebugEvent('info', 'codex-query', 'start', {
    projectId: project.id,
    repositoryUrl: repositoryLocation,
    model,
    question: truncateDebugText(question, 500),
    componentGuide: {
      available: Boolean(componentGuideText),
      hash: componentGuideState.hash || '',
      bytes: componentGuideState.bytes || 0
    },
    threadId: repository.codexThreadId || '',
    codexPolicy
  });

  let codexResult = null;
  try {
    codexResult = await runRepositoryCodexTurn({
      apiKey,
      model,
      workingDirectory,
      threadId: repository.codexThreadId || '',
      projectName: project?.name || 'Untitled Project',
      repositoryUrl: repository.url || '',
      repositoryLocation,
      repositoryMode: isLocalMode ? 'local' : 'github',
      skipGitRepoCheck: isLocalMode,
      codexPolicy,
      question,
      componentGuideText,
      onEvent: onCodexTurnEvent
    });
  } catch (err) {
    logDebugEvent('error', 'codex-query', 'fail', {
      projectId: project.id,
      repositoryUrl: repositoryLocation,
      durationMs: nowTs() - codexStart,
      error: trimErrorMessage(err),
      codexEventCount: codexTurnEventCount
    });
    throw new Error(`Codex SDK query failed: ${trimErrorMessage(err) || 'unknown error'}`);
  }

  let answer = String(codexResult?.answer || '').trim();
  let citations = Array.isArray(codexResult?.citations)
    ? codexResult.citations.map((entry, index) => ({
      id: index + 1,
      file: String(entry?.file || '').trim(),
      line: Number(entry?.line || 0) > 0 ? Number(entry.line) : null,
      snippet: String(entry?.snippet || '').trim()
    })).filter((entry) => entry.file)
    : [];

  let responseMode = 'codex';
  let warning = '';
  const policyBlocked = isPolicyBlockedCodexAnswer(answer);
  const missingAnswer = !answer;
  const missingCitations = !citations.length;
  if (missingAnswer || missingCitations || policyBlocked) {
    const matches = await searchRepositoryForQuestion(workingDirectory, question);
    if (missingAnswer || policyBlocked) {
      answer = buildRepositoryFallbackAnswer(question, matches);
    }
    if (missingCitations || policyBlocked) {
      citations = matches;
    }
    responseMode = 'fallback';
    if (policyBlocked) {
      warning = 'Codex was blocked by policy in this thread. Returned local repository search results instead.';
    } else if (missingAnswer || missingCitations) {
      warning = 'Codex returned an incomplete response. Returned local repository search results instead.';
    }
  }

  const threadId = String(codexResult?.threadId || repository.codexThreadId || '').trim() || nanoid(24);
  const nextRepo = await patchProjectRepository(project.id, (current) => ({
    ...current,
    codexThreadId: threadId,
    lastIndexedAt: nowTs(),
    lastError: ''
  }));
  logDebugEvent('info', 'codex-query', 'finish', {
    projectId: project.id,
    repositoryUrl: repositoryLocation,
    durationMs: nowTs() - codexStart,
    citations: citations.length,
    threadId: nextRepo?.codexThreadId || threadId,
    answerPreview: truncateDebugText(answer, 500),
    codexEventCount: codexTurnEventCount,
    responseMode,
    warning,
    policyBlocked
  });
  return {
    answer,
    citations,
    threadId: nextRepo?.codexThreadId || threadId,
    responseMode,
    warning
  };
}

function collectChangedFilesFromCodexSummary(summary, collector) {
  if (!collector || !(collector instanceof Set)) return;
  const itemType = String(summary?.itemType || '').trim().toLowerCase();
  if (itemType !== 'file_change') return;
  const rows = Array.isArray(summary?.changes) ? summary.changes : [];
  for (const row of rows) {
    const filePath = String(row?.path || '').trim().replace(/\\/g, '/');
    if (!filePath) continue;
    collector.add(filePath);
    if (collector.size >= 80) break;
  }
}

async function answerRepositoryWork(project, request) {
  const repository = sanitizeRepositoryMeta(project?.repository, project?.id || '');
  if (!repository) {
    throw new Error('Repository is not linked to this project.');
  }
  const isLocalMode = isLocalRepositoryEntry(repository);
  if (!isLocalMode) {
    throw new Error('Work mode is only available for projects linked to a local directory.');
  }
  const repositoryLocation = formatRepositoryLocationLabel(repository, project?.id || '');
  const workingDirectory = resolveRepositoryWorkingDirectory(repository, project.id);
  if (!workingDirectory) {
    throw new Error('Local working directory path is missing.');
  }
  await resolveValidatedLocalDirectoryPath(workingDirectory);

  const apiKey = await resolveAiProviderKey('openai');
  if (!apiKey) {
    throw new Error('Codex SDK requires OPENAI API key in server environment.');
  }
  const model = firstNonEmptyString(
    process.env.ELENWEAVE_CODEX_MODEL,
    process.env.ELENWEAVE_OPENAI_MODEL,
    process.env.ELENWEAVE_OPENAI_DEFAULT_MODEL,
    await resolveAiProviderDefaultModel('openai')
  );
  const componentGuideText = await getComponentGuideText();
  if (!String(componentGuideText || '').trim()) {
    const message = componentGuideState.error || 'Component guide is unavailable.';
    logDebugEvent('error', 'codex-work', 'missing-component-guide', {
      projectId: project.id,
      repositoryUrl: repositoryLocation,
      message,
      componentGuide: {
        available: Boolean(componentGuideState.available),
        hash: componentGuideState.hash || '',
        bytes: componentGuideState.bytes || 0
      }
    });
    throw new Error('Component guide is unavailable. Work mode is disabled until the guide loads.');
  }

  const workStart = nowTs();
  let codexTurnEventCount = 0;
  let codexTurnUpdateCount = 0;
  const changedFiles = new Set();
  const onCodexTurnEvent = (event) => {
    codexTurnEventCount += 1;
    const summary = event && typeof event === 'object' ? event : {};
    collectChangedFilesFromCodexSummary(summary, changedFiles);
    const type = String(summary.type || '').trim();
    const status = String(summary.status || '').trim().toLowerCase();
    const hasError = type === 'error' || status === 'failed';
    const isTerminal = status === 'completed' || status === 'failed';
    codexTurnUpdateCount += 1;
    const shouldLog = hasError || isTerminal || codexTurnUpdateCount % 3 === 1;
    if (!shouldLog) return;
    logDebugEvent(hasError ? 'warn' : 'debug', 'codex-work', 'turn-event', {
      projectId: project.id,
      repositoryUrl: repositoryLocation,
      seq: codexTurnEventCount,
      type,
      status,
      message: truncateDebugText(summary.message || summary.reason || summary.itemType || '', 500),
      eventCount: Number(summary.eventCount || 0),
      toolName: summary.toolName || '',
      exitCode: summary.exitCode,
      changedFileCount: changedFiles.size
    });
  };

  logDebugEvent('info', 'codex-work', 'start', {
    projectId: project.id,
    repositoryUrl: repositoryLocation,
    model,
    request: truncateDebugText(request, 500),
    componentGuide: {
      available: Boolean(componentGuideText),
      hash: componentGuideState.hash || '',
      bytes: componentGuideState.bytes || 0
    },
    threadId: repository.codexWorkThreadId || '',
    codexPolicy
  });

  let codexResult = null;
  try {
    codexResult = await runRepositoryCodexWorkTurn({
      apiKey,
      model,
      workingDirectory,
      threadId: repository.codexWorkThreadId || '',
      projectName: project?.name || 'Untitled Project',
      repositoryUrl: repository.url || '',
      repositoryLocation,
      repositoryMode: 'local',
      skipGitRepoCheck: true,
      codexPolicy,
      request,
      componentGuideText,
      onEvent: onCodexTurnEvent
    });
  } catch (err) {
    logDebugEvent('error', 'codex-work', 'fail', {
      projectId: project.id,
      repositoryUrl: repositoryLocation,
      durationMs: nowTs() - workStart,
      error: trimErrorMessage(err),
      codexEventCount: codexTurnEventCount,
      changedFileCount: changedFiles.size
    });
    throw new Error(`Codex SDK work request failed: ${trimErrorMessage(err) || 'unknown error'}`);
  }

  const answer = String(codexResult?.answer || '').trim() || 'No answer returned.';
  const citations = Array.isArray(codexResult?.citations)
    ? codexResult.citations.map((entry, index) => ({
      id: index + 1,
      file: String(entry?.file || '').trim(),
      line: Number(entry?.line || 0) > 0 ? Number(entry.line) : null,
      snippet: String(entry?.snippet || '').trim()
    })).filter((entry) => entry.file)
    : [];
  const threadId = String(codexResult?.threadId || repository.codexWorkThreadId || '').trim() || nanoid(24);
  const nextRepo = await patchProjectRepository(project.id, (current) => ({
    ...current,
    codexWorkThreadId: threadId,
    lastError: ''
  }));

  const changedFileList = Array.from(changedFiles).slice(0, 40);
  logDebugEvent('info', 'codex-work', 'finish', {
    projectId: project.id,
    repositoryUrl: repositoryLocation,
    durationMs: nowTs() - workStart,
    citations: citations.length,
    threadId: nextRepo?.codexWorkThreadId || threadId,
    answerPreview: truncateDebugText(answer, 500),
    codexEventCount: codexTurnEventCount,
    changedFileCount: changedFileList.length
  });

  return {
    answer,
    citations,
    changedFiles: changedFileList,
    threadId: nextRepo?.codexWorkThreadId || threadId
  };
}

async function getRepositoryHealthDiagnostics(project) {
  const repository = sanitizeRepositoryMeta(project?.repository, project?.id || '');
  if (!repository) {
    throw new Error('Repository is not linked to this project.');
  }
  const isLocalMode = isLocalRepositoryEntry(repository);
  const workingDirectory = resolveRepositoryWorkingDirectory(repository, project.id);
  let cloneExists = await fileExists(workingDirectory);
  if (isLocalMode) {
    const localStat = await fs.stat(workingDirectory).catch(() => null);
    cloneExists = Boolean(localStat && localStat.isDirectory());
  }
  const gitDirExists = cloneExists ? await fileExists(path.join(workingDirectory, '.git')) : false;
  const apiKey = await resolveAiProviderKey('openai');
  const model = firstNonEmptyString(
    process.env.ELENWEAVE_CODEX_MODEL,
    process.env.ELENWEAVE_OPENAI_MODEL,
    process.env.ELENWEAVE_OPENAI_DEFAULT_MODEL,
    await resolveAiProviderDefaultModel('openai')
  );
  const codexPolicy = sanitizeRepositoryCodexPolicy(repository.codexPolicy);

  const codex = getCodexRuntimeDiagnostics({
    apiKey,
    model,
    threadId: repository.codexThreadId || '',
    codexPolicy
  });
  const codexIndex = getCodexRuntimeDiagnostics({
    apiKey,
    model,
    threadId: repository.codexIndexThreadId || '',
    codexPolicy
  });

  const issues = [...(Array.isArray(codex.issues) ? codex.issues : [])];
  issues.push(...(Array.isArray(codexIndex.issues) ? codexIndex.issues : []));
  if (!cloneExists) {
    issues.push(isLocalMode ? 'Linked local directory does not exist yet.' : 'Repository clone path does not exist yet.');
  }
  if (!isLocalMode && cloneExists && !gitDirExists) {
    issues.push('Repository clone path exists but is not a Git repository.');
  }
  if (repository.status !== 'ready') {
    issues.push(`Repository status is "${repository.status || 'pending'}".`);
  }
  if (!componentGuideState.available) {
    issues.push(componentGuideState.error || 'Component guide is unavailable.');
  }
  if (repository.indexStatus === 'error') {
    issues.push(repository.indexLastError || 'Repository index status is "error".');
  } else if (repository.createBoardsRequested && repository.indexStatus !== 'ready') {
    issues.push(`Repository index status is "${repository.indexStatus || 'idle'}".`);
  }

  const ready = repository.status === 'ready' && cloneExists && (isLocalMode || gitDirExists) && codex.ready;
  const queuedSyncJob = repoQueue.get(project.id) || null;
  const runningSyncForProject = repoWorkerCurrentJob && String(repoWorkerCurrentJob.projectId || '') === String(project.id || '');
  const queuedIndexJob = codexIndexQueue.get(project.id) || null;
  const runningIndexForProject = codexIndexWorkerCurrentJob && String(codexIndexWorkerCurrentJob.projectId || '') === String(project.id || '');

  return {
    ready,
    repositoryMode: isLocalMode ? 'local' : 'github',
    workingDirectory,
    repositoryStatus: repository.status || 'pending',
    guideStatus: repository.guideStatus || 'idle',
    indexStatus: repository.indexStatus || repository.guideStatus || 'idle',
    indexBoardIds: repository.indexBoardIds || repository.guideBoardIds || [],
    indexDocPath: repository.indexDocPath || '',
    indexDocVersion: repository.indexDocVersion || '',
    indexLastStartedAt: repository.indexLastStartedAt || null,
    indexLastCompletedAt: repository.indexLastCompletedAt || null,
    indexLastError: repository.indexLastError || '',
    threadId: repository.codexThreadId || null,
    indexThreadId: repository.codexIndexThreadId || null,
    workThreadId: repository.codexWorkThreadId || null,
    clone: {
      path: workingDirectory,
      exists: cloneExists,
      gitRepo: isLocalMode ? null : gitDirExists
    },
    worker: {
      workerActive: repoWorkerActive,
      queueDepth: repoQueue.size,
      projectQueued: Boolean(queuedSyncJob),
      projectRunning: Boolean(runningSyncForProject),
      currentJob: runningSyncForProject ? sanitizeWorkerJob(repoWorkerCurrentJob) : null,
      queuedJob: queuedSyncJob ? sanitizeWorkerJob(queuedSyncJob) : null,
      lastRun: { ...repoWorkerLastRun },
      indexWorkerActive: codexIndexWorkerActive,
      indexQueueDepth: codexIndexQueue.size,
      projectIndexQueued: Boolean(queuedIndexJob),
      projectIndexRunning: Boolean(runningIndexForProject),
      indexCurrentJob: runningIndexForProject ? sanitizeWorkerJob(codexIndexWorkerCurrentJob) : null,
      indexQueuedJob: queuedIndexJob ? sanitizeWorkerJob(queuedIndexJob) : null,
      indexLastRun: { ...codexIndexWorkerLastRun }
    },
    codex,
    codexIndex,
    componentGuide: snapshotComponentGuideState(),
    effectiveCodexPolicy: codex?.tuning || null,
    issues
  };
}

function parseInitialBoardPayload(body) {
  if (!body || typeof body !== 'object') return null;
  if (body.board && typeof body.board === 'object') return body.board;
  if (
    Array.isArray(body.nodes)
    || Array.isArray(body.edges)
    || Array.isArray(body.nodeOrder)
    || Array.isArray(body.notifications)
    || Object.prototype.hasOwnProperty.call(body, 'meta')
  ) {
    return body;
  }
  return null;
}

function normalizePublicManifest(raw = {}) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const project = source.project && typeof source.project === 'object' ? source.project : {};
  const name = String(source.name || project.name || source.id || 'Imported Project').trim() || 'Imported Project';
  const description = String(source.description || project.description || '').trim();
  const publisher = String(source.publisher || project.publisher || '').trim();
  const publishedAt = source.publishedAt || project.publishedAt || null;
  const updatedAt = source.updatedAt || project.updatedAt || null;
  const version = String(source.version || project.version || '').trim();
  const coverUrl = String(source.coverUrl || project.coverUrl || '').trim();
  const tags = sanitizeTagList(source.tags || project.tags);
  const catalogId = String(source.catalogId || source.id || project.id || '').trim();
  const boards = Array.isArray(source.boards)
    ? source.boards
    : Array.isArray(project.boards)
    ? project.boards
    : [];
  const assets = Array.isArray(source.assets)
    ? source.assets
    : Array.isArray(project.assets)
    ? project.assets
    : [];
  return {
    name,
    description,
    publisher,
    publishedAt,
    updatedAt,
    version,
    coverUrl,
    tags,
    catalogId,
    boards,
    assets
  };
}

function remapBoardAssets(payload, assetIdMap) {
  if (!payload || typeof payload !== 'object') return payload;
  if (!Array.isArray(payload.nodes)) return payload;
  const map = assetIdMap || new Map();
  payload.nodes = payload.nodes.map((node) => {
    if (!node || typeof node !== 'object') return node;
    const data = node.data && typeof node.data === 'object' ? { ...node.data } : null;
    if (!data || !data.assetId) return node;
    const nextId = map.get(String(data.assetId)) || null;
    if (!nextId) return node;
    data.assetId = nextId;
    delete data.src;
    delete data.remoteSrc;
    delete data.remoteProjectId;
    return { ...node, data };
  });
  return payload;
}

async function importPublicProject(manifestUrl, options = {}) {
  const manifest = normalizePublicManifest(await fetchRemoteJson(manifestUrl, MAX_PUBLIC_MANIFEST_BYTES));
  const projectMeta = await createProject(options.rename || manifest.name || 'Imported Project');
  const projectId = projectMeta.id;

  const remoteMeta = sanitizeRemoteMeta({
    catalogId: options.catalogId || manifest.catalogId || '',
    manifestUrl,
    version: manifest.version,
    updatedAt: manifest.updatedAt,
    publishedAt: manifest.publishedAt,
    description: manifest.description,
    publisher: manifest.publisher,
    coverUrl: manifest.coverUrl,
    tags: manifest.tags,
    supersedesProjectId: options.baseProjectId || ''
  });

  try {
    const assetIdMap = new Map();
    for (const asset of manifest.assets) {
      const ref = String(asset?.file || asset?.url || '').trim();
      if (!ref) continue;
      const assetUrl = resolveRemoteUrl(manifestUrl, ref);
      if (!assetUrl) continue;
      const buffer = await fetchRemoteBuffer(assetUrl, MAX_PUBLIC_ASSET_BYTES);
      const saved = await createProjectAsset(projectId, {
        filename: String(asset?.name || path.basename(ref) || 'asset'),
        mimeType: String(asset?.mimeType || asset?.type || '').trim(),
        category: asset?.category ? String(asset.category) : null,
        buffer
      });
      if (saved?.id && asset?.id) {
        assetIdMap.set(String(asset.id), saved.id);
      }
    }

    const boardSummaries = [];
    for (const board of manifest.boards) {
      const ref = String(board?.file || board?.url || '').trim();
      let payload = null;
      if (board?.payload && typeof board.payload === 'object') {
        payload = board.payload;
      } else if (ref) {
        const boardUrl = resolveRemoteUrl(manifestUrl, ref);
        if (!boardUrl) continue;
        payload = await fetchRemoteJson(boardUrl, MAX_PUBLIC_BOARD_BYTES);
      }
      if (!payload || typeof payload !== 'object') continue;

      const boardId = nanoid(16);
      const namedPayload = {
        ...payload,
        id: boardId,
        name: String(board?.name || payload?.name || 'Untitled')
      };
      remapBoardAssets(namedPayload, assetIdMap);
      await saveBoardPayload(projectId, boardId, namedPayload);
      boardSummaries.push({
        id: boardId,
        name: namedPayload.name || 'Untitled',
        createdAt: nowTs(),
        updatedAt: nowTs()
      });
    }

    const meta = await loadProjectMeta(projectId);
    if (meta) {
      meta.description = manifest.description || meta.description;
      meta.publisher = manifest.publisher || meta.publisher;
      meta.publishedAt = manifest.publishedAt || meta.publishedAt;
      meta.version = manifest.version || meta.version;
      meta.coverUrl = manifest.coverUrl || meta.coverUrl;
      meta.tags = manifest.tags || meta.tags;
      meta.remote = remoteMeta || meta.remote;
      meta.updatedAt = nowTs();
      meta.boards = boardSummaries;
      await saveProjectMeta(projectId, meta);
      await touchProjectIndex(projectId, {
        name: meta.name,
        updatedAt: meta.updatedAt,
        description: meta.description,
        publisher: meta.publisher,
        publishedAt: meta.publishedAt,
        version: meta.version,
        coverUrl: meta.coverUrl,
        tags: meta.tags,
        remote: meta.remote
      });
    }
    return meta;
  } catch (err) {
    await deleteProject(projectId).catch(() => {});
    throw err;
  }
}

async function createBoard(projectId, name, initialPayload = null) {
  return withLocks([`project-${projectId}`], async () => {
    const meta = await loadProjectMeta(projectId);
    if (!meta) return null;

    let boardId = nanoid(16);
    while (meta.boards.some((entry) => entry.id === boardId)) {
      boardId = nanoid(16);
    }

    const payload = initialPayload && typeof initialPayload === 'object'
      ? { ...initialPayload, id: boardId, name: initialPayload.name || name || 'Untitled' }
      : createEmptyBoard(boardId, name || 'Untitled');

    const saved = await saveBoardPayload(projectId, boardId, payload);

    const existing = meta.boards.find((entry) => entry.id === boardId);
    const summary = {
      id: boardId,
      name: saved.name,
      createdAt: saved.createdAt,
      updatedAt: saved.updatedAt
    };
    if (existing) {
      Object.assign(existing, summary);
    } else {
      meta.boards.push(summary);
    }
    meta.updatedAt = nowTs();
    await saveProjectMeta(projectId, meta);

    await touchProjectIndex(projectId, {
      name: meta.name,
      createdAt: meta.createdAt,
      updatedAt: meta.updatedAt
    });

    return saved;
  });
}

async function renameBoard(projectId, boardId, name) {
  return withLocks([`project-${projectId}`, `board-${projectId}-${boardId}`], async () => {
    const meta = await loadProjectMeta(projectId);
    if (!meta) return null;

    const board = await loadBoard(projectId, boardId);
    if (!board) return null;

    board.name = String(name || board.name || 'Untitled');
    board.updatedAt = nowTs();
    await saveBoardPayload(projectId, boardId, board);

    const existing = meta.boards.find((entry) => entry.id === boardId);
    if (existing) {
      existing.name = board.name;
      existing.updatedAt = board.updatedAt;
    } else {
      meta.boards.push({
        id: boardId,
        name: board.name,
        createdAt: board.createdAt,
        updatedAt: board.updatedAt
      });
    }
    meta.updatedAt = nowTs();
    await saveProjectMeta(projectId, meta);

    await touchProjectIndex(projectId, {
      name: meta.name,
      createdAt: meta.createdAt,
      updatedAt: meta.updatedAt
    });

    return board;
  });
}

async function saveBoardForProject(projectId, boardId, payload) {
  return withLocks([`project-${projectId}`, `board-${projectId}-${boardId}`], async () => {
    const meta = await loadProjectMeta(projectId);
    if (!meta) return null;

    const existing = meta.boards.find((entry) => entry.id === boardId);
    if (!existing) return null;

    const saved = await saveBoardPayload(projectId, boardId, payload);
    existing.name = saved.name;
    existing.updatedAt = saved.updatedAt;
    if (!existing.createdAt) existing.createdAt = saved.createdAt;
    meta.updatedAt = nowTs();
    await saveProjectMeta(projectId, meta);

    await touchProjectIndex(projectId, {
      name: meta.name,
      createdAt: meta.createdAt,
      updatedAt: meta.updatedAt
    });

    return saved;
  });
}

async function addNodesToBoard(projectId, boardId, nodes = [], edges = []) {
  return withLocks([`project-${projectId}`, `board-${projectId}-${boardId}`], async () => {
    const meta = await loadProjectMeta(projectId);
    if (!meta) return null;

    const board = await loadBoard(projectId, boardId);
    if (!board) return null;

    const nodeIds = new Set(board.nodes.map((node) => node.id));
    const edgeIds = new Set(board.edges.map((edge) => edge.id));

    nodes.forEach((node) => {
      if (!node || !node.id || nodeIds.has(node.id)) return;
      board.nodes.push(node);
      nodeIds.add(node.id);
    });

    edges.forEach((edge) => {
      if (!edge || !edge.id || edgeIds.has(edge.id)) return;
      board.edges.push(edge);
      edgeIds.add(edge.id);
    });

    board.updatedAt = nowTs();
    await saveBoardPayload(projectId, boardId, board);

    const existing = meta.boards.find((entry) => entry.id === boardId);
    if (existing) {
      existing.name = board.name;
      existing.updatedAt = board.updatedAt;
    } else {
      meta.boards.push({
        id: boardId,
        name: board.name,
        createdAt: board.createdAt,
        updatedAt: board.updatedAt
      });
    }
    meta.updatedAt = nowTs();
    await saveProjectMeta(projectId, meta);

    await touchProjectIndex(projectId, {
      name: meta.name,
      createdAt: meta.createdAt,
      updatedAt: meta.updatedAt
    });

    return board;
  });
}

async function deleteBoard(projectId, boardId) {
  return withLocks([`project-${projectId}`, `board-${projectId}-${boardId}`], async () => {
    const meta = await loadProjectMeta(projectId);
    if (!meta) return false;

    const existing = await loadBoard(projectId, boardId);
    if (!existing) return false;

    meta.boards = meta.boards.filter((entry) => entry.id !== boardId);
    meta.updatedAt = nowTs();
    await saveProjectMeta(projectId, meta);

    await fs.unlink(boardPath(projectId, boardId)).catch(() => {});

    await touchProjectIndex(projectId, {
      name: meta.name,
      createdAt: meta.createdAt,
      updatedAt: meta.updatedAt
    });

    enqueueIndexJob({ type: 'remove', projectId, boardId });

    return true;
  });
}

function normalizeBase64Payload(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  return raw.replace(/^data:[^,]+,/, '').replace(/\s+/g, '');
}

function isValidBase64Payload(value) {
  if (!value) return false;
  if (value.length % 4 !== 0) return false;
  return /^[A-Za-z0-9+/]*={0,2}$/.test(value);
}

async function createProjectAsset(projectId, input = {}) {
  return withLocks([`project-${projectId}`], async () => {
    const meta = await loadProjectMeta(projectId);
    if (!meta) return null;

    const assetsDoc = await loadProjectAssets(projectId);
    let assetId = nanoid(16);
    const taken = new Set(assetsDoc.assets.map((entry) => entry.id));
    while (taken.has(assetId)) {
      assetId = nanoid(16);
    }

    const mimeType = String(input.mimeType || 'application/octet-stream')
      .split(';')[0]
      .trim()
      .toLowerCase() || 'application/octet-stream';
    const ext = resolveAssetExt(input.filename, mimeType);
    const ts = nowTs();
    const fileName = assetFileName(assetId, ext);
    const body = Buffer.isBuffer(input.buffer) ? input.buffer : Buffer.alloc(0);

    await fs.mkdir(assetsDir(projectId), { recursive: true });
    await fs.writeFile(assetPath(projectId, fileName), body);

    const assetMeta = {
      id: assetId,
      name: sanitizeAssetName(input.filename || `asset.${ext}`),
      type: mimeType,
      category: input.category ? String(input.category) : null,
      ext,
      fileName,
      size: body.length,
      createdAt: ts,
      updatedAt: ts
    };
    assetsDoc.assets.push(assetMeta);
    await saveProjectAssets(projectId, assetsDoc);

    meta.updatedAt = ts;
    await saveProjectMeta(projectId, meta);
    await touchProjectIndex(projectId, {
      name: meta.name,
      createdAt: meta.createdAt,
      updatedAt: meta.updatedAt
    });

    return assetMeta;
  });
}

async function readProjectAsset(projectId, assetId) {
  const meta = await loadProjectMeta(projectId);
  if (!meta) return null;
  const assetsDoc = await loadProjectAssets(projectId);
  const assetMeta = assetsDoc.assets.find((entry) => entry.id === assetId);
  if (!assetMeta) return null;
  const file = assetPath(projectId, assetMeta.fileName);
  try {
    const stat = await fs.stat(file);
    if (!stat.isFile()) return null;
    return { ...assetMeta, file, size: stat.size };
  } catch {
    return null;
  }
}

async function deleteProjectAsset(projectId, assetId) {
  return withLocks([`project-${projectId}`], async () => {
    const meta = await loadProjectMeta(projectId);
    if (!meta) return false;

    const assetsDoc = await loadProjectAssets(projectId);
    const assetMeta = assetsDoc.assets.find((entry) => entry.id === assetId);
    if (!assetMeta) return false;

    assetsDoc.assets = assetsDoc.assets.filter((entry) => entry.id !== assetId);
    await saveProjectAssets(projectId, assetsDoc);
    await fs.unlink(assetPath(projectId, assetMeta.fileName)).catch(() => {});

    meta.updatedAt = nowTs();
    await saveProjectMeta(projectId, meta);
    await touchProjectIndex(projectId, {
      name: meta.name,
      createdAt: meta.createdAt,
      updatedAt: meta.updatedAt
    });

    return true;
  });
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload || {});
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET,POST,PATCH,PUT,DELETE,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type'
  });
  res.end(body);
}

function sendText(res, status, message) {
  const body = message || '';
  res.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET,POST,PATCH,PUT,DELETE,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type'
  });
  res.end(body);
}

function sendStream(res, status, stream, headers = {}) {
  res.writeHead(status, {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET,POST,PATCH,PUT,DELETE,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    ...headers
  });
  stream.pipe(res);
}

async function sendUpstreamResponse(res, upstream) {
  const body = Buffer.from(await upstream.arrayBuffer());
  const contentType = upstream.headers.get('content-type') || 'application/json; charset=utf-8';
  res.writeHead(upstream.status, {
    'Content-Type': contentType,
    'Content-Length': body.length,
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET,POST,PATCH,PUT,DELETE,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type'
  });
  res.end(body);
}

function sendLockError(res, err) {
  if (err?.code === 'LockTimeout') {
    sendJson(res, 409, { error: 'Conflict', message: err.message || 'Resource lock timeout.' });
    return true;
  }
  return false;
}

function readRawBody(req) {
  return new Promise((resolve, reject) => {
    let total = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        reject(new Error('Body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      resolve(Buffer.concat(chunks));
    });
    req.on('error', reject);
  });
}

function parseJsonBuffer(buffer) {
  const raw = Buffer.isBuffer(buffer) ? buffer.toString('utf8') : String(buffer || '');
  return JSON.parse(raw.replace(/^\uFEFF/, ''));
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let total = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        reject(new Error('Body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!chunks.length) {
        resolve({});
        return;
      }
      try {
        const body = Buffer.concat(chunks).toString('utf8');
        resolve(JSON.parse(body));
      } catch (err) {
        reject(err);
      }
    });
  });
}

function decodeId(raw) {
  try {
    return decodeURIComponent(raw);
  } catch {
    return String(raw || '');
  }
}

function validateIds(res, projectId, boardId = null) {
  if (!isValidId(projectId)) {
    sendJson(res, 400, { error: 'InvalidRequest', message: 'Invalid project id.' });
    return false;
  }
  if (boardId !== null && !isValidId(boardId)) {
    sendJson(res, 400, { error: 'InvalidRequest', message: 'Invalid board id.' });
    return false;
  }
  return true;
}

async function handleApi(req, res, url) {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET,POST,PATCH,PUT,DELETE,OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type'
    });
    res.end();
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/debug/jobs') {
    if (!IS_SERVER_RUNTIME) {
      sendJson(res, 404, { error: 'ApiDisabled', message: 'API routes are disabled in client runtime mode.' });
      return;
    }
    sendJson(res, 200, { jobs: snapshotJobDebugState() });
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/debug/logs') {
    if (!IS_SERVER_RUNTIME) {
      sendJson(res, 404, { error: 'ApiDisabled', message: 'API routes are disabled in client runtime mode.' });
      return;
    }
    const limitRaw = Number.parseInt(String(url.searchParams.get('limit') || '200'), 10);
    const sinceRaw = Number.parseInt(String(url.searchParams.get('since') || '0'), 10);
    const filters = {
      limit: Number.isFinite(limitRaw) ? Math.max(1, Math.min(2000, limitRaw)) : 200,
      since: Number.isFinite(sinceRaw) && sinceRaw > 0 ? sinceRaw : 0,
      scope: String(url.searchParams.get('scope') || '').trim().toLowerCase(),
      level: String(url.searchParams.get('level') || '').trim().toLowerCase(),
      projectId: String(url.searchParams.get('projectId') || '').trim()
    };
    const logs = await queryDebugLogs(filters);
    const latestTs = logs.length ? Number(logs[logs.length - 1]?.ts || 0) : 0;
    sendJson(res, 200, {
      logs,
      latestTs,
      filters,
      source: DEBUG_LOGS ? 'jsonl-or-memory' : 'memory',
      fileEnabled: DEBUG_LOGS,
      filePath: DEBUG_LOG_FILE
    });
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/system/pick-directory') {
    if (!IS_SERVER_RUNTIME) {
      sendJson(res, 404, { error: 'ApiDisabled', message: 'API routes are disabled in client runtime mode.' });
      return;
    }
    if (!isLoopbackRequest(req)) {
      sendJson(res, 403, { error: 'Forbidden', message: 'Folder picker is only available from localhost.' });
      return;
    }
    try {
      const body = await readJsonBody(req);
      const selectedPath = await pickDirectoryOnServer({
        title: body?.title,
        defaultPath: body?.defaultPath
      });
      sendJson(res, 200, {
        path: selectedPath,
        canceled: !selectedPath
      });
    } catch (err) {
      sendJson(res, 400, {
        error: 'DirectoryPickerFailed',
        message: err?.message || 'Folder picker failed.'
      });
    }
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/search') {
    const rawQuery = String(url.searchParams.get('q') || '').trim();
    if (!rawQuery) {
      sendJson(res, 400, { error: 'InvalidRequest', message: 'Missing search query.' });
      return;
    }
    const projectIdRaw = String(url.searchParams.get('projectId') || '').trim();
    const boardIdRaw = String(url.searchParams.get('boardId') || '').trim();
    const projectId = projectIdRaw || null;
    const boardId = boardIdRaw || null;
    if (boardId && !projectId) {
      sendJson(res, 400, { error: 'InvalidRequest', message: 'Board filter requires project id.' });
      return;
    }
    if (projectId && !isValidId(projectId)) {
      sendJson(res, 400, { error: 'InvalidRequest', message: 'Invalid project id.' });
      return;
    }
    if (boardId && !isValidId(boardId)) {
      sendJson(res, 400, { error: 'InvalidRequest', message: 'Invalid board id.' });
      return;
    }
    const limitRaw = Number.parseInt(String(url.searchParams.get('limit') || '25'), 10);
    const limit = Number.isFinite(limitRaw)
      ? Math.max(1, Math.min(SEARCH_MAX_LIMIT, limitRaw))
      : 25;
    const ftsQuery = buildSearchQuery(rawQuery);
    if (!ftsQuery) {
      sendJson(res, 400, { error: 'InvalidRequest', message: 'Search query is empty.' });
      return;
    }
    const db = initSearchDb();
    if (!db) {
      sendJson(res, 503, { error: 'SearchUnavailable', message: 'Search index unavailable.' });
      return;
    }
    if (isSearchIndexEmpty()) {
      enqueueRebuildJob();
    }
    try {
      const perTypeLimit = Math.min(limit, SEARCH_MAX_LIMIT);
      const boardScopeClauses = [];
      const boardScopeParams = [ftsQuery];
      if (projectId) {
        boardScopeClauses.push('AND board_fts.project_id = ?');
        boardScopeParams.push(projectId);
      }
      if (boardId) {
        boardScopeClauses.push('AND board_fts.board_id = ?');
        boardScopeParams.push(boardId);
      }
      boardScopeParams.push(perTypeLimit);
      const boardScopeSql = boardScopeClauses.length
        ? `\n        ${boardScopeClauses.join('\n        ')}`
        : '';
      const boardRows = db.prepare(`
        SELECT
          board_fts.project_id AS projectId,
          board_fts.board_id AS boardId,
          board_meta.name AS name,
          board_meta.updated_at AS updatedAt,
          bm25(board_fts) AS score
        FROM board_fts
        JOIN board_meta
          ON board_meta.project_id = board_fts.project_id
          AND board_meta.board_id = board_fts.board_id
        WHERE board_fts MATCH ?
        ${boardScopeSql}
        ORDER BY score
        LIMIT ?
      `).all(...boardScopeParams);

      const nodeScopeClauses = [];
      const nodeScopeParams = [ftsQuery];
      if (projectId) {
        nodeScopeClauses.push('AND node_fts.project_id = ?');
        nodeScopeParams.push(projectId);
      }
      if (boardId) {
        nodeScopeClauses.push('AND node_fts.board_id = ?');
        nodeScopeParams.push(boardId);
      }
      nodeScopeParams.push(perTypeLimit);
      const nodeScopeSql = nodeScopeClauses.length
        ? `\n        ${nodeScopeClauses.join('\n        ')}`
        : '';

      const nodeRows = db.prepare(`
        SELECT
          node_fts.project_id AS projectId,
          node_fts.board_id AS boardId,
          node_fts.node_id AS nodeId,
          node_meta.title AS nodeTitle,
          board_meta.name AS boardName,
          board_meta.updated_at AS updatedAt,
          bm25(node_fts) AS score
        FROM node_fts
        JOIN node_meta
          ON node_meta.project_id = node_fts.project_id
          AND node_meta.board_id = node_fts.board_id
          AND node_meta.node_id = node_fts.node_id
        LEFT JOIN board_meta
          ON board_meta.project_id = node_fts.project_id
          AND board_meta.board_id = node_fts.board_id
        WHERE node_fts MATCH ?
        ${nodeScopeSql}
        ORDER BY score
        LIMIT ?
      `).all(...nodeScopeParams);

      const boardResults = boardRows.map((row) => ({
        type: 'board',
        projectId: row.projectId,
        boardId: row.boardId,
        name: row.name || 'Untitled',
        updatedAt: row.updatedAt || null,
        score: row.score !== null && row.score !== undefined ? -row.score : 0
      }));

      const nodeResults = nodeRows.map((row) => ({
        type: 'node',
        projectId: row.projectId,
        boardId: row.boardId,
        nodeId: row.nodeId,
        boardName: row.boardName || '',
        nodeTitle: row.nodeTitle || '',
        updatedAt: row.updatedAt || null,
        score: row.score !== null && row.score !== undefined ? -row.score : 0
      }));

      const results = [...boardResults, ...nodeResults]
        .sort((a, b) => {
          if (b.score !== a.score) return b.score - a.score;
          return (b.updatedAt || 0) - (a.updatedAt || 0);
        })
        .slice(0, limit);

      sendJson(res, 200, {
        query: rawQuery,
        filters: {
          projectId: projectId || null,
          boardId: boardId || null
        },
        count: results.length,
        results
      });
    } catch (err) {
      sendJson(res, 400, { error: 'InvalidRequest', message: err.message });
    }
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/ai/providers') {
    const providers = await listAvailableAiProviders();
    const defaultModels = {};
    const taskModels = {};
    for (const provider of providers) {
      const model = await resolveAiProviderDefaultModel(provider);
      if (model) {
        defaultModels[provider] = model;
      }
      const tasks = await resolveAiProviderTaskModels(provider);
      if (tasks && Object.keys(tasks).length) {
        taskModels[provider] = tasks;
      }
    }
    sendJson(res, 200, { providers, defaultModels, taskModels });
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/ai/openai/responses') {
    try {
      const apiKey = await resolveAiProviderKey('openai');
      if (!apiKey) {
        sendJson(res, 503, { error: 'MissingKey', message: 'OpenAI key not configured on server.' });
        return;
      }
      const rawBody = await readRawBody(req);
      const contentType = String(req.headers['content-type'] || '').toLowerCase();
      let upstreamBody = rawBody.length ? rawBody : undefined;
      let upstreamContentType = req.headers['content-type'] || 'application/json';
      if (contentType.includes('application/json')) {
        let payload = {};
        try {
          payload = rawBody.length ? parseJsonBuffer(rawBody) : {};
        } catch (err) {
          sendJson(res, 400, { error: 'InvalidRequest', message: 'Invalid JSON body for OpenAI request.' });
          return;
        }
        const requestedModel = String(payload?.model || '').trim();
        const fallbackModel = await resolveAiProviderDefaultModel('openai');
        const model = requestedModel || fallbackModel;
        if (!model) {
          sendJson(res, 400, { error: 'InvalidRequest', message: 'Missing model for OpenAI request.' });
          return;
        }
        payload.model = model;
        upstreamBody = Buffer.from(JSON.stringify(payload));
        upstreamContentType = 'application/json';
      }
      const upstream = await fetch('https://api.openai.com/v1/responses', {
        method: 'POST',
        headers: {
          'Content-Type': upstreamContentType,
          'Authorization': `Bearer ${apiKey}`
        },
        body: upstreamBody
      });
      await sendUpstreamResponse(res, upstream);
    } catch (err) {
      sendJson(res, 502, { error: 'UpstreamError', message: err.message || 'OpenAI request failed.' });
    }
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/ai/openai/transcriptions') {
    try {
      const apiKey = await resolveAiProviderKey('openai');
      if (!apiKey) {
        sendJson(res, 503, { error: 'MissingKey', message: 'OpenAI key not configured on server.' });
        return;
      }
      const rawBody = await readRawBody(req);
      const upstream = await fetch('https://api.openai.com/v1/audio/transcriptions', {
        method: 'POST',
        headers: {
          'Content-Type': req.headers['content-type'] || 'application/octet-stream',
          'Authorization': `Bearer ${apiKey}`
        },
        body: rawBody.length ? rawBody : undefined
      });
      await sendUpstreamResponse(res, upstream);
    } catch (err) {
      sendJson(res, 502, { error: 'UpstreamError', message: err.message || 'OpenAI transcription failed.' });
    }
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/ai/gemini/generateContent') {
    try {
      const apiKey = await resolveAiProviderKey('gemini');
      if (!apiKey) {
        sendJson(res, 503, { error: 'MissingKey', message: 'Gemini key not configured on server.' });
        return;
      }
      const body = await readJsonBody(req);
      const requestedModel = String(body?.model || '').trim();
      const fallbackModel = await resolveAiProviderDefaultModel('gemini');
      const model = requestedModel || fallbackModel;
      if (!model) {
        sendJson(res, 400, { error: 'InvalidRequest', message: 'Missing model for Gemini request.' });
        return;
      }
      const payload = { ...body };
      delete payload.model;
      const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
      const upstream = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey
        },
        body: JSON.stringify(payload)
      });
      await sendUpstreamResponse(res, upstream);
    } catch (err) {
      sendJson(res, 502, { error: 'UpstreamError', message: err.message || 'Gemini request failed.' });
    }
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/public-projects/import') {
    if (!IS_SERVER_RUNTIME) {
      sendJson(res, 404, { error: 'ApiDisabled', message: 'API routes are disabled in client runtime mode.' });
      return;
    }
    if (READ_ONLY_CONFIG.mode === 'all') {
      sendReadOnlyError(res);
      return;
    }
    try {
      const body = await readJsonBody(req);
      const manifestUrl = String(body?.manifestUrl || '').trim();
      if (!manifestUrl) {
        sendJson(res, 400, { error: 'InvalidRequest', message: 'Missing manifestUrl.' });
        return;
      }
      const imported = await importPublicProject(manifestUrl, {
        catalogId: String(body?.catalogId || '').trim(),
        rename: String(body?.rename || '').trim(),
        baseProjectId: String(body?.baseProjectId || '').trim()
      });
      if (!imported) {
        sendJson(res, 400, { error: 'ImportFailed', message: 'Unable to import project.' });
        return;
      }
      sendJson(res, 201, {
        project: {
          id: imported.id,
          name: imported.name,
          createdAt: imported.createdAt,
          updatedAt: imported.updatedAt
        },
        remote: imported.remote || null
      });
    } catch (err) {
      sendJson(res, 400, { error: 'ImportFailed', message: err?.message || 'Project import failed.' });
    }
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/projects') {
    const index = await readIndex();
    sendJson(res, 200, { projects: index.projects });
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/projects') {
    if (READ_ONLY_CONFIG.mode === 'all') {
      sendReadOnlyError(res);
      return;
    }
    try {
      const body = await readJsonBody(req);
      const repositoryUrl = String(body?.repositoryUrl || '').trim();
      const localDirectoryPath = String(body?.localDirectoryPath || '').trim();
      const repositoryMode = normalizeRepositoryMode(body?.repositoryMode || (localDirectoryPath ? 'local' : 'github'));
      const createBoards = Boolean(body?.createBoards);
      const codexPolicy = sanitizeRepositoryCodexPolicy(body?.codexPolicy);
      const project = await createProject(body?.name, {
        repositoryUrl,
        localDirectoryPath,
        repositoryMode,
        createBoards,
        codexPolicy
      });
      if (project?.id && project?.repository) {
        enqueueRepositoryJob({
          projectId: project.id,
          resync: true,
          reason: 'project-create'
        });
      }
      sendJson(res, 201, {
        project: {
          id: project.id,
          name: project.name,
          createdAt: project.createdAt,
          updatedAt: project.updatedAt,
          repository: project.repository || null
        }
      });
    } catch (err) {
      if (sendLockError(res, err)) return;
      sendJson(res, 400, { error: 'InvalidRequest', message: err.message });
    }
    return;
  }

  const projectRepositoryMatch = url.pathname.match(/^\/api\/projects\/([^/]+)\/repository\/(query|work|resync|rebuild-guide|health)$/);
  if (projectRepositoryMatch) {
    const projectId = decodeId(projectRepositoryMatch[1]);
    const action = decodeId(projectRepositoryMatch[2]);
    if (!validateIds(res, projectId)) return;

    const project = await loadProjectMeta(projectId);
    if (!project) {
      sendJson(res, 404, { error: 'ProjectNotFound', message: 'Project not found.' });
      return;
    }

    if (!project.repository) {
      sendJson(res, 400, {
        error: 'RepositoryNotLinked',
        message: 'This project has no linked repository.'
      });
      return;
    }

    if (action === 'health') {
      if (req.method !== 'GET') {
        sendJson(res, 405, { error: 'MethodNotAllowed', message: 'Method not allowed.' });
        return;
      }
      try {
        const health = await getRepositoryHealthDiagnostics(project);
        sendJson(res, 200, {
          health,
          repository: project.repository || null
        });
      } catch (err) {
        sendJson(res, 400, { error: 'RepositoryHealthFailed', message: err?.message || 'Repository diagnostics failed.' });
      }
      return;
    }

    if (req.method !== 'POST') {
      sendJson(res, 405, { error: 'MethodNotAllowed', message: 'Method not allowed.' });
      return;
    }

    if (action === 'query') {
      try {
        const body = await readJsonBody(req);
        const question = String(body?.question || '').trim();
        if (!question) {
          sendJson(res, 400, { error: 'InvalidRequest', message: 'Missing question.' });
          return;
        }
        const result = await answerRepositoryQuestion(project, question);
        const refreshed = await loadProjectMeta(projectId);
        sendJson(res, 200, {
          answer: result.answer,
          citations: result.citations,
          threadId: result.threadId,
          responseMode: result.responseMode || 'codex',
          warning: result.warning || '',
          repository: refreshed?.repository || project.repository
        });
      } catch (err) {
        const message = err?.message || 'Repository query failed.';
        await patchProjectRepository(projectId, (current) => ({
          ...current,
          lastError: String(message || '').trim()
        })).catch(() => {});
        sendJson(res, 400, { error: 'RepositoryQueryFailed', message });
      }
      return;
    }

    if (isReadOnlyProject(projectId)) {
      sendReadOnlyError(res, projectId);
      return;
    }

    if (action === 'work') {
      try {
        const body = await readJsonBody(req);
        const request = String(body?.request || body?.question || '').trim();
        if (!request) {
          sendJson(res, 400, { error: 'InvalidRequest', message: 'Missing work request.' });
          return;
        }
        const result = await answerRepositoryWork(project, request);
        const refreshed = await loadProjectMeta(projectId);
        sendJson(res, 200, {
          answer: result.answer,
          citations: result.citations,
          changedFiles: result.changedFiles,
          threadId: result.threadId,
          repository: refreshed?.repository || project.repository
        });
      } catch (err) {
        const message = err?.message || 'Repository work request failed.';
        await patchProjectRepository(projectId, (current) => ({
          ...current,
          lastError: String(message || '').trim()
        })).catch(() => {});
        sendJson(res, 400, { error: 'RepositoryWorkFailed', message });
      }
      return;
    }

    if (action === 'resync') {
      const nextRepo = await patchProjectRepository(projectId, (current) => ({
        ...current,
        status: 'pending',
        indexStatus: current.createBoardsRequested ? 'queued' : current.indexStatus,
        guideStatus: current.createBoardsRequested ? 'queued' : current.guideStatus,
        indexLastError: '',
        lastError: ''
      }));
      enqueueRepositoryJob({
        projectId,
        resync: true,
        reason: 'api-resync'
      });
      sendJson(res, 202, {
        ok: true,
        queued: true,
        repository: nextRepo
      });
      return;
    }

    if (action === 'rebuild-guide') {
      const nextRepo = await patchProjectRepository(projectId, (current) => ({
        ...current,
        indexStatus: 'queued',
        guideStatus: 'queued',
        indexLastError: '',
        lastError: ''
      }));
      enqueueCodexIndexJob({
        projectId,
        force: true,
        reason: 'api-rebuild-guide'
      });
      if (nextRepo?.status !== 'ready') {
        enqueueRepositoryJob({ projectId, resync: true, reason: 'rebuild-guide-needs-sync' });
      }
      sendJson(res, 202, {
        ok: true,
        queued: true,
        repository: nextRepo
      });
      return;
    }
  }

  const projectBoardNodesMatch = url.pathname.match(/^\/api\/projects\/([^/]+)\/boards\/([^/]+)\/nodes$/);
  if (projectBoardNodesMatch) {
    const projectId = decodeId(projectBoardNodesMatch[1]);
    const boardId = decodeId(projectBoardNodesMatch[2]);
    if (!validateIds(res, projectId, boardId)) return;

    if (req.method === 'POST') {
      if (isReadOnlyProject(projectId)) {
        sendReadOnlyError(res, projectId, boardId);
        return;
      }
      try {
        const body = await readJsonBody(req);
        const nodes = Array.isArray(body?.nodes) ? body.nodes : [];
        const edges = Array.isArray(body?.edges) ? body.edges : [];
        const board = await addNodesToBoard(projectId, boardId, nodes, edges);
        if (!board) {
          sendJson(res, 404, { error: 'BoardNotFound', message: 'Board not found.' });
          return;
        }
        sendJson(res, 200, { ok: true, updatedAt: board.updatedAt });
      } catch (err) {
        if (sendLockError(res, err)) return;
        sendJson(res, 400, { error: 'InvalidRequest', message: err.message });
      }
      return;
    }
  }

  const projectBoardMatch = url.pathname.match(/^\/api\/projects\/([^/]+)\/boards\/([^/]+)$/);
  if (projectBoardMatch) {
    const projectId = decodeId(projectBoardMatch[1]);
    const boardId = decodeId(projectBoardMatch[2]);
    if (!validateIds(res, projectId, boardId)) return;

    if (req.method === 'GET') {
      const board = await loadBoard(projectId, boardId);
      if (!board) {
        sendJson(res, 404, { error: 'BoardNotFound', message: 'Board not found.' });
        return;
      }
      sendJson(res, 200, { board });
      return;
    }

    if (req.method === 'PATCH') {
      if (isReadOnlyProject(projectId)) {
        sendReadOnlyError(res, projectId, boardId);
        return;
      }
      try {
        const body = await readJsonBody(req);
        const board = await renameBoard(projectId, boardId, body?.name);
        if (!board) {
          sendJson(res, 404, { error: 'BoardNotFound', message: 'Board not found.' });
          return;
        }
        sendJson(res, 200, { board: { id: board.id, name: board.name, updatedAt: board.updatedAt } });
      } catch (err) {
        if (sendLockError(res, err)) return;
        sendJson(res, 400, { error: 'InvalidRequest', message: err.message });
      }
      return;
    }

    if (req.method === 'PUT') {
      if (isReadOnlyProject(projectId)) {
        sendReadOnlyError(res, projectId, boardId);
        return;
      }
      try {
        const body = await readJsonBody(req);
        const payload = body?.board || body;
        const saved = await saveBoardForProject(projectId, boardId, payload);
        if (!saved) {
          sendJson(res, 404, { error: 'BoardNotFound', message: 'Board not found.' });
          return;
        }
        sendJson(res, 200, { board: saved });
      } catch (err) {
        if (sendLockError(res, err)) return;
        sendJson(res, 400, { error: 'InvalidRequest', message: err.message });
      }
      return;
    }

    if (req.method === 'DELETE') {
      if (isReadOnlyProject(projectId)) {
        sendReadOnlyError(res, projectId, boardId);
        return;
      }
      try {
        const removed = await deleteBoard(projectId, boardId);
        if (!removed) {
          sendJson(res, 404, { error: 'BoardNotFound', message: 'Board not found.' });
          return;
        }
        sendJson(res, 200, { ok: true });
      } catch (err) {
        if (sendLockError(res, err)) return;
        sendJson(res, 400, { error: 'InvalidRequest', message: err.message });
      }
      return;
    }
  }

  const projectBoardsMatch = url.pathname.match(/^\/api\/projects\/([^/]+)\/boards$/);
  if (projectBoardsMatch) {
    const projectId = decodeId(projectBoardsMatch[1]);
    if (!validateIds(res, projectId)) return;

    if (req.method === 'GET') {
      const project = await loadProjectMeta(projectId);
      if (!project) {
        sendJson(res, 404, { error: 'ProjectNotFound', message: 'Project not found.' });
        return;
      }
      sendJson(res, 200, { boards: sanitizeBoardList(project.boards) });
      return;
    }

    if (req.method === 'POST') {
      if (isReadOnlyProject(projectId)) {
        sendReadOnlyError(res, projectId);
        return;
      }
      try {
        const body = await readJsonBody(req);
        const payload = parseInitialBoardPayload(body);
        const board = await createBoard(projectId, body?.name, payload);
        if (!board) {
          sendJson(res, 404, { error: 'ProjectNotFound', message: 'Project not found.' });
          return;
        }
        sendJson(res, 201, {
          board: {
            id: board.id,
            name: board.name,
            createdAt: board.createdAt,
            updatedAt: board.updatedAt
          }
        });
      } catch (err) {
        if (sendLockError(res, err)) return;
        sendJson(res, 400, { error: 'InvalidRequest', message: err.message });
      }
      return;
    }
  }

  const projectAssetsMatch = url.pathname.match(/^\/api\/projects\/([^/]+)\/assets$/);
  if (projectAssetsMatch) {
    const projectId = decodeId(projectAssetsMatch[1]);
    if (!validateIds(res, projectId)) return;

    if (req.method === 'POST') {
      if (isReadOnlyProject(projectId)) {
        sendReadOnlyError(res, projectId);
        return;
      }
      try {
        const body = await readJsonBody(req);
        const payload = normalizeBase64Payload(body?.base64);
        if (!isValidBase64Payload(payload)) {
          sendJson(res, 400, { error: 'InvalidRequest', message: 'Invalid base64 payload.' });
          return;
        }
        const binary = Buffer.from(payload, 'base64');
        if (!binary.length) {
          sendJson(res, 400, { error: 'InvalidRequest', message: 'Asset payload is empty.' });
          return;
        }
        const saved = await createProjectAsset(projectId, {
          filename: body?.filename,
          mimeType: body?.mimeType,
          category: body?.category,
          buffer: binary
        });
        if (!saved) {
          sendJson(res, 404, { error: 'ProjectNotFound', message: 'Project not found.' });
          return;
        }
        sendJson(res, 201, {
          asset: {
            id: saved.id,
            name: saved.name,
            type: saved.type,
            category: saved.category,
            size: saved.size,
            createdAt: saved.createdAt,
            updatedAt: saved.updatedAt,
            url: assetUrl(projectId, saved.id)
          }
        });
      } catch (err) {
        if (sendLockError(res, err)) return;
        sendJson(res, 400, { error: 'InvalidRequest', message: err.message });
      }
      return;
    }
  }

  const projectAssetMatch = url.pathname.match(/^\/api\/projects\/([^/]+)\/assets\/([^/]+)$/);
  if (projectAssetMatch) {
    const projectId = decodeId(projectAssetMatch[1]);
    const assetId = decodeId(projectAssetMatch[2]);
    if (!validateIds(res, projectId)) return;
    if (!isValidId(assetId)) {
      sendJson(res, 400, { error: 'InvalidRequest', message: 'Invalid asset id.' });
      return;
    }

    if (req.method === 'GET') {
      const asset = await readProjectAsset(projectId, assetId);
      if (!asset) {
        sendJson(res, 404, { error: 'AssetNotFound', message: 'Asset not found.' });
        return;
      }
      const stream = createReadStream(asset.file);
      const safeName = sanitizeAssetName(asset.name || `${asset.id}.${asset.ext || 'bin'}`);
      const headers = {
        'Content-Type': asset.type || 'application/octet-stream',
        'Content-Length': Number(asset.size || 0),
        'Cache-Control': 'no-store',
        'Content-Disposition': `inline; filename="${safeName}"`,
        'X-Elenweave-Asset-Name': safeName
      };
      if (asset.category) {
        headers['X-Elenweave-Asset-Category'] = String(asset.category);
      }
      sendStream(res, 200, stream, headers);
      return;
    }

    if (req.method === 'DELETE') {
      if (isReadOnlyProject(projectId)) {
        sendReadOnlyError(res, projectId);
        return;
      }
      try {
        const removed = await deleteProjectAsset(projectId, assetId);
        if (!removed) {
          sendJson(res, 404, { error: 'AssetNotFound', message: 'Asset not found.' });
          return;
        }
        sendJson(res, 200, { ok: true });
      } catch (err) {
        if (sendLockError(res, err)) return;
        sendJson(res, 400, { error: 'InvalidRequest', message: err.message });
      }
      return;
    }
  }

  const projectMatch = url.pathname.match(/^\/api\/projects\/([^/]+)$/);
  if (projectMatch) {
    const projectId = decodeId(projectMatch[1]);
    if (!validateIds(res, projectId)) return;

    if (req.method === 'GET') {
      const project = await loadProjectMeta(projectId);
      if (!project) {
        sendJson(res, 404, { error: 'ProjectNotFound', message: 'Project not found.' });
        return;
      }
      sendJson(res, 200, {
        project: {
          id: project.id,
          name: project.name,
          createdAt: project.createdAt,
          updatedAt: project.updatedAt,
          description: project.description || '',
          publisher: project.publisher || '',
          publishedAt: project.publishedAt || null,
          version: project.version || '',
          coverUrl: project.coverUrl || '',
          tags: project.tags || [],
          remote: project.remote || null,
          repository: project.repository || null
        },
        boards: sanitizeBoardList(project.boards)
      });
      return;
    }

    if (req.method === 'PATCH') {
      if (isReadOnlyProject(projectId)) {
        sendReadOnlyError(res, projectId);
        return;
      }
      try {
        const body = await readJsonBody(req);
        const hasName = Object.prototype.hasOwnProperty.call(body || {}, 'name');
        const hasRepositoryUrl = Object.prototype.hasOwnProperty.call(body || {}, 'repositoryUrl');
        const hasLocalDirectoryPath = Object.prototype.hasOwnProperty.call(body || {}, 'localDirectoryPath');
        const hasRepositoryMode = Object.prototype.hasOwnProperty.call(body || {}, 'repositoryMode');
        const hasCreateBoards = Object.prototype.hasOwnProperty.call(body || {}, 'createBoards');
        const hasCodexPolicy = Object.prototype.hasOwnProperty.call(body || {}, 'codexPolicy');
        if (hasRepositoryUrl && hasLocalDirectoryPath) {
          throw new Error('Provide either repositoryUrl or localDirectoryPath, not both.');
        }
        if (!hasName && !hasRepositoryUrl && !hasLocalDirectoryPath && !hasRepositoryMode && !hasCreateBoards && !hasCodexPolicy) {
          throw new Error('Provide at least one field to update (name, repositoryUrl, localDirectoryPath, createBoards, codexPolicy).');
        }

        let project = await loadProjectMeta(projectId);
        if (!project) {
          sendJson(res, 404, { error: 'ProjectNotFound', message: 'Project not found.' });
          return;
        }

        if (hasName) {
          project = await renameProject(projectId, body?.name);
          if (!project) {
            sendJson(res, 404, { error: 'ProjectNotFound', message: 'Project not found.' });
            return;
          }
        }

        let repository = project.repository || null;
        const repositoryMode = normalizeRepositoryMode(body?.repositoryMode || (hasLocalDirectoryPath ? 'local' : 'github'));
        const codexPolicy = hasCodexPolicy ? sanitizeRepositoryCodexPolicy(body?.codexPolicy) : null;
        let shouldQueueIndex = false;
        const wantsLocalLink = repositoryMode === 'local' ? hasLocalDirectoryPath || hasRepositoryMode : hasLocalDirectoryPath;
        const wantsGithubLink = repositoryMode === 'github' && hasRepositoryUrl;
        if (wantsLocalLink) {
          const localDirectoryPath = String(body?.localDirectoryPath || '').trim();
          if (!localDirectoryPath) {
            throw new Error('Local directory path is required for local repository mode.');
          }
          const validatedLocalPath = await resolveValidatedLocalDirectoryPath(localDirectoryPath);
          const existingRepository = sanitizeRepositoryMeta(project.repository, projectId);
          const createBoardsRequested = hasCreateBoards
            ? Boolean(body?.createBoards)
            : existingRepository
              ? Boolean(existingRepository.createBoardsRequested)
              : true;
          const seededRepository = buildInitialLocalRepositoryMeta(projectId, validatedLocalPath, {
            createBoardsRequested,
            codexPolicy: hasCodexPolicy ? codexPolicy : existingRepository?.codexPolicy
          });
          repository = await setProjectRepository(projectId, seededRepository);
          if (!repository) {
            throw new Error('Unable to link local directory for this project.');
          }
          enqueueRepositoryJob({
            projectId,
            resync: true,
            reason: 'project-patch-link-local'
          });
        } else if (wantsGithubLink) {
          const repositoryUrl = String(body?.repositoryUrl || '').trim();
          if (!repositoryUrl) {
            throw new Error('Repository URL must be a valid public GitHub URL.');
          }
          const normalized = normalizeGithubRepositoryInput(repositoryUrl);
          if (!normalized) {
            throw new Error('Repository URL must be a valid public GitHub URL.');
          }
          const existingRepository = sanitizeRepositoryMeta(project.repository, projectId);
          const createBoardsRequested = hasCreateBoards
            ? Boolean(body?.createBoards)
            : existingRepository
              ? Boolean(existingRepository.createBoardsRequested)
              : true;
          const seededRepository = buildInitialRepositoryMeta(projectId, normalized, {
            createBoardsRequested,
            codexPolicy: hasCodexPolicy ? codexPolicy : existingRepository?.codexPolicy
          });
          repository = await setProjectRepository(projectId, seededRepository);
          if (!repository) {
            throw new Error('Unable to link repository for this project.');
          }
          enqueueRepositoryJob({
            projectId,
            resync: true,
            reason: 'project-patch-link-github'
          });
        } else if (hasCreateBoards || hasCodexPolicy) {
          const existingRepository = sanitizeRepositoryMeta(project.repository, projectId);
          if (!existingRepository) {
            throw new Error('Link a repository before updating createBoards or codexPolicy.');
          }
          const nextCreateBoardsRequested = hasCreateBoards
            ? Boolean(body?.createBoards)
            : Boolean(existingRepository.createBoardsRequested);
          const nextCodexPolicy = hasCodexPolicy ? codexPolicy : existingRepository.codexPolicy;
          const createBoardsEnabled = !existingRepository.createBoardsRequested && nextCreateBoardsRequested;
          repository = await patchProjectRepository(projectId, (current) => {
            const currentStatus = String(current?.status || '').trim().toLowerCase();
            const shouldQueue = createBoardsEnabled && currentStatus === 'ready';
            return {
              ...current,
              createBoardsRequested: nextCreateBoardsRequested,
              codexPolicy: nextCodexPolicy,
              indexStatus: shouldQueue ? 'queued' : current.indexStatus,
              guideStatus: shouldQueue ? 'queued' : current.guideStatus,
              indexLastError: shouldQueue ? '' : current.indexLastError,
              lastError: ''
            };
          });
          if (!repository) {
            throw new Error('Unable to update repository settings for this project.');
          }
          shouldQueueIndex = createBoardsEnabled && repository.status === 'ready';
        } else if (hasRepositoryMode && !hasRepositoryUrl && !hasLocalDirectoryPath) {
          throw new Error('Repository mode update requires repositoryUrl or localDirectoryPath.');
        }

        if (shouldQueueIndex) {
          enqueueCodexIndexJob({
            projectId,
            force: true,
            reason: 'project-patch-enable-create-boards'
          });
        }

        const refreshed = await loadProjectMeta(projectId);
        const responseProject = refreshed || project;
        sendJson(res, 200, {
          project: {
            id: responseProject.id,
            name: responseProject.name,
            createdAt: responseProject.createdAt,
            updatedAt: responseProject.updatedAt,
            description: responseProject.description || '',
            publisher: responseProject.publisher || '',
            publishedAt: responseProject.publishedAt || null,
            version: responseProject.version || '',
            coverUrl: responseProject.coverUrl || '',
            tags: responseProject.tags || [],
            remote: responseProject.remote || null,
            repository: responseProject.repository || repository || null
          }
        });
      } catch (err) {
        if (sendLockError(res, err)) return;
        sendJson(res, 400, { error: 'InvalidRequest', message: err.message });
      }
      return;
    }

    if (req.method === 'DELETE') {
      if (isReadOnlyProject(projectId)) {
        sendReadOnlyError(res, projectId);
        return;
      }
      try {
        const removed = await deleteProject(projectId);
        if (!removed) {
          sendJson(res, 404, { error: 'ProjectNotFound', message: 'Project not found.' });
          return;
        }
        sendJson(res, 200, { ok: true });
      } catch (err) {
        if (sendLockError(res, err)) return;
        sendJson(res, 400, { error: 'InvalidRequest', message: err.message });
      }
      return;
    }
  }

  sendJson(res, 404, { error: 'NotFound', message: 'Route not found.' });
}

async function serveStatic(req, res, url) {
  if (url.pathname === '/') {
    const indexPath = path.join(PAGES_DIR, 'app', 'index.html');
    await sendFile(res, indexPath);
    return;
  }
  if (url.pathname === '/app' || url.pathname === '/app/' || url.pathname === '/app/index.html') {
    res.writeHead(301, { Location: '/' });
    res.end();
    return;
  }
  if (url.pathname === '/embed') {
    const embedPath = path.join(PAGES_DIR, 'app', 'embed.html');
    const inServerMode = RUNTIME_STORAGE_MODE === 'server';
    await sendIndexHtmlWithRuntimeConfig(res, embedPath, {
      storageMode: RUNTIME_STORAGE_MODE,
      serverBase: '',
      seedReadOnlyMode: inServerMode ? READ_ONLY_CONFIG.mode : 'off',
      seedReadOnlyProjectIds: inServerMode ? Array.from(READ_ONLY_CONFIG.projectIds) : [],
      readOnlyFork: inServerMode ? READ_ONLY_CONFIG.fork : 'off',
      publicProjectsCatalogUrl: PUBLIC_CATALOG_URL
    });
    return;
  }
  const requestPath = url.pathname;
  const normalized = path.normalize(decodeURIComponent(requestPath));
  const filePath = path.resolve(PAGES_DIR, `.${normalized}`);
  const relativePath = path.relative(PAGES_DIR, filePath);
  if (relativePath.startsWith('..') || path.isAbsolute(relativePath)) {
    sendText(res, 403, 'Forbidden');
    return;
  }
  let stat;
  try {
    stat = await fs.stat(filePath);
  } catch {
    sendText(res, 404, 'Not found');
    return;
  }
  if (stat.isDirectory()) {
    const indexPath = path.join(filePath, 'index.html');
    try {
      await fs.access(indexPath);
      await sendFile(res, indexPath);
    } catch {
      sendText(res, 404, 'Not found');
    }
    return;
  }
  await sendFile(res, filePath);
}

function isAppIndexFile(filePath) {
  const rel = path.relative(PAGES_DIR, filePath).replace(/\\/g, '/');
  return rel === 'app/index.html';
}

function buildRuntimeScript(config) {
  const body = JSON.stringify(config, null, 2);
  return `<script id="elenweave-runtime-config">\n      window.__ELENWEAVE_RUNTIME__ = ${body};\n    </script>`;
}

async function sendIndexHtmlWithRuntimeConfig(res, filePath, config) {
  const source = await fs.readFile(filePath, 'utf8');
  const script = buildRuntimeScript(config);
  const body = RUNTIME_CONFIG_SCRIPT_PATTERN.test(source)
    ? source.replace(RUNTIME_CONFIG_SCRIPT_PATTERN, script)
    : source.replace('</head>', `    ${script}\n  </head>`);
  res.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Length': Buffer.byteLength(body)
  });
  res.end(body);
}

async function sendFile(res, filePath) {
  if (isAppIndexFile(filePath)) {
    const inServerMode = RUNTIME_STORAGE_MODE === 'server';
    await sendIndexHtmlWithRuntimeConfig(res, filePath, {
      storageMode: RUNTIME_STORAGE_MODE,
      serverBase: '',
      seedReadOnlyMode: inServerMode ? READ_ONLY_CONFIG.mode : 'off',
      seedReadOnlyProjectIds: inServerMode ? Array.from(READ_ONLY_CONFIG.projectIds) : [],
      readOnlyFork: inServerMode ? READ_ONLY_CONFIG.fork : 'off',
      publicProjectsCatalogUrl: PUBLIC_CATALOG_URL
    });
    return;
  }
  const ext = path.extname(filePath).toLowerCase();
  const type = MIME_TYPES.get(ext) || 'application/octet-stream';
  res.writeHead(200, { 'Content-Type': type });
  createReadStream(filePath).pipe(res);
}

async function start() {
  let seedResult = { reason: 'runtime-client' };
  if (IS_SERVER_RUNTIME) {
    await ensureStore();
    await refreshComponentGuideState(true);
    seedResult = await applySeedBootstrap();
    initSearchDb();
    if (isSearchIndexEmpty()) {
      enqueueRebuildJob();
    }
    await enqueuePendingRepositoryJobs();
  } else {
    applyReadOnlyConfig({}, []);
  }
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host}`);
    if (url.pathname.startsWith('/api/')) {
      if (!IS_SERVER_RUNTIME) {
        sendJson(res, 404, {
          error: 'ApiDisabled',
          message: 'API routes are disabled in client runtime mode.'
        });
        return;
      }
      await handleApi(req, res, url);
      return;
    }
    await serveStatic(req, res, url);
  });
  server.listen(PORT, HOST, () => {
    console.log(`Elenweave server running at http://${HOST}:${PORT}`);
    console.log(`Runtime mode: ${RUNTIME_STORAGE_MODE}`);
    if (IS_SERVER_RUNTIME) {
      console.log(`Data root: ${DATA_ROOT}`);
      console.log(`Component guide: ${componentGuideState.available ? 'loaded' : 'missing'} (${componentGuideState.path})`);
      if (DEBUG_LOGS) {
        console.log(`Debug logs: enabled (${DEBUG_LOG_FILE})`);
      }
      if (seedResult?.applied) {
        console.log(
          `Seed applied (${seedResult.sourceType}) from ${seedResult.sourcePath}`
          + ` [projects=${seedResult.projectCount}, version=${seedResult.seedVersion || 'n/a'}]`
        );
      } else if (seedResult?.reason && seedResult.reason !== 'no-source') {
        console.log(`Seed skipped: ${seedResult.reason}`);
      }
      console.log(
        `Seed read-only mode: ${READ_ONLY_CONFIG.mode}`
        + (READ_ONLY_CONFIG.mode === 'projects' ? ` (${Array.from(READ_ONLY_CONFIG.projectIds).join(',') || 'none'})` : '')
        + `; fork=${READ_ONLY_CONFIG.fork}`
      );
      return;
    }
    console.log('Client runtime mode active: /api routes are disabled; browser uses IndexedDB storage.');
  });
}

start().catch((err) => {
  console.error('Failed to start server', err);
  process.exitCode = 1;
});
