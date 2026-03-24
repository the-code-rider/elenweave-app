import { Codex } from '@openai/codex-sdk';

const SANDBOX_VALUES = new Set(['read-only', 'workspace-write', 'danger-full-access']);
const APPROVAL_VALUES = new Set(['never', 'on-request', 'on-failure', 'untrusted']);
const REASONING_VALUES = new Set(['minimal', 'low', 'medium', 'high', 'xhigh']);
const WEB_SEARCH_VALUES = new Set(['disabled', 'cached', 'live']);

const CODEX_CITATION_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['file', 'line', 'snippet'],
  properties: {
    file: { type: 'string' },
    line: { type: ['integer', 'null'], minimum: 1 },
    snippet: { type: ['string', 'null'] }
  }
};

const GUIDE_BOARD_NODE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['key', 'type', 'component', 'x', 'y', 'w', 'h', 'text', 'props', 'data'],
  properties: {
    key: { type: 'string' },
    type: { type: 'string', enum: ['text', 'html-text', 'html'] },
    component: { type: ['string', 'null'] },
    x: { type: 'integer' },
    y: { type: 'integer' },
    w: { type: 'integer' },
    h: { type: 'integer' },
    text: { type: ['string', 'null'] },
    props: { type: ['object', 'null'], additionalProperties: true },
    data: { type: ['object', 'null'], additionalProperties: true }
  }
};

const GUIDE_BOARD_EDGE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['from', 'to', 'label', 'citations'],
  properties: {
    from: { type: 'string' },
    to: { type: 'string' },
    label: { type: ['string', 'null'] },
    citations: {
      type: 'array',
      items: CODEX_CITATION_SCHEMA
    }
  }
};

const GUIDE_BOARD_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['boardKey', 'name', 'objective', 'nodes', 'edges', 'citations'],
  properties: {
    boardKey: { type: 'string' },
    name: { type: 'string' },
    objective: { type: ['string', 'null'] },
    nodes: {
      type: 'array',
      items: GUIDE_BOARD_NODE_SCHEMA
    },
    edges: {
      type: 'array',
      items: GUIDE_BOARD_EDGE_SCHEMA
    },
    citations: {
      type: 'array',
      items: CODEX_CITATION_SCHEMA
    }
  }
};

const REPOSITORY_QA_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['answer', 'citations'],
  properties: {
    answer: { type: 'string' },
    citations: {
      type: 'array',
      items: CODEX_CITATION_SCHEMA
    }
  }
};

const REPOSITORY_INDEX_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['overview', 'architecture', 'dataFlows', 'storage', 'runtime', 'apis', 'risks', 'nextActions', 'boards', 'citations'],
  properties: {
    overview: { type: 'string' },
    architecture: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['component', 'responsibility', 'keyFiles', 'citations'],
        properties: {
          component: { type: 'string' },
          responsibility: { type: 'string' },
          keyFiles: {
            type: 'array',
            items: { type: 'string' }
          },
          citations: {
            type: 'array',
            items: CODEX_CITATION_SCHEMA
          }
        }
      }
    },
    dataFlows: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['name', 'trigger', 'steps', 'storageTouches', 'citations'],
        properties: {
          name: { type: 'string' },
          trigger: { type: 'string' },
          steps: {
            type: 'array',
            items: { type: 'string' }
          },
          storageTouches: {
            type: 'array',
            items: { type: 'string' }
          },
          citations: {
            type: 'array',
            items: CODEX_CITATION_SCHEMA
          }
        }
      }
    },
    storage: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['system', 'purpose', 'location', 'accessPatterns', 'citations'],
        properties: {
          system: { type: 'string' },
          purpose: { type: 'string' },
          location: { type: 'string' },
          accessPatterns: {
            type: 'array',
            items: { type: 'string' }
          },
          citations: {
            type: 'array',
            items: CODEX_CITATION_SCHEMA
          }
        }
      }
    },
    runtime: {
      type: 'object',
      additionalProperties: false,
      required: ['startup', 'configuration', 'backgroundJobs', 'citations'],
      properties: {
        startup: { type: 'string' },
        configuration: {
          type: 'array',
          items: { type: 'string' }
        },
        backgroundJobs: {
          type: 'array',
          items: { type: 'string' }
        },
        citations: {
          type: 'array',
          items: CODEX_CITATION_SCHEMA
        }
      }
    },
    apis: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['surface', 'contract', 'notes', 'citations'],
        properties: {
          surface: { type: 'string' },
          contract: { type: 'string' },
          notes: { type: 'string' },
          citations: {
            type: 'array',
            items: CODEX_CITATION_SCHEMA
          }
        }
      }
    },
    risks: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['risk', 'impact', 'mitigation', 'citations'],
        properties: {
          risk: { type: 'string' },
          impact: { type: 'string' },
          mitigation: { type: 'string' },
          citations: {
            type: 'array',
            items: CODEX_CITATION_SCHEMA
          }
        }
      }
    },
    nextActions: {
      type: 'array',
      items: { type: 'string' }
    },
    boards: {
      type: 'array',
      items: GUIDE_BOARD_SCHEMA
    },
    citations: {
      type: 'array',
      items: CODEX_CITATION_SCHEMA
    }
  }
};

function normalizeSandboxMode(value) {
  const mode = String(value || '').trim().toLowerCase();
  return SANDBOX_VALUES.has(mode) ? mode : 'read-only';
}

function normalizeApprovalMode(value) {
  const mode = String(value || '').trim().toLowerCase();
  return APPROVAL_VALUES.has(mode) ? mode : 'never';
}

function normalizeReasoningEffort(value) {
  const mode = String(value || '').trim().toLowerCase();
  return REASONING_VALUES.has(mode) ? mode : 'medium';
}

function normalizeWebSearchMode(value) {
  const mode = String(value || '').trim().toLowerCase();
  return WEB_SEARCH_VALUES.has(mode) ? mode : 'disabled';
}

function normalizeNetworkAccessFlag(value) {
  const text = String(value || '').trim().toLowerCase();
  if (!text) return false;
  if (text === '1' || text === 'true' || text === 'yes' || text === 'on') return true;
  return false;
}

function normalizeOptionalNetworkAccessFlag(value) {
  if (typeof value === 'boolean') return value;
  const text = String(value || '').trim().toLowerCase();
  if (!text) return null;
  if (text === '1' || text === 'true' || text === 'yes' || text === 'on') return true;
  if (text === '0' || text === 'false' || text === 'no' || text === 'off') return false;
  return null;
}

function sanitizeCodexPolicyOverride(value) {
  if (!value || typeof value !== 'object') return null;
  const out = {};
  const model = sanitizeText(value.model, 180);
  if (model) out.model = model;

  const sandboxMode = String(value.sandboxMode || value.sandbox || '').trim().toLowerCase();
  if (SANDBOX_VALUES.has(sandboxMode)) out.sandboxMode = sandboxMode;

  const approvalPolicy = String(value.approvalPolicy || value.approval || '').trim().toLowerCase();
  if (APPROVAL_VALUES.has(approvalPolicy)) out.approvalPolicy = approvalPolicy;

  const modelReasoningEffort = String(
    value.modelReasoningEffort || value.reasoning || value.reasoningEffort || ''
  ).trim().toLowerCase();
  if (REASONING_VALUES.has(modelReasoningEffort)) out.modelReasoningEffort = modelReasoningEffort;

  const webSearchMode = String(value.webSearchMode || value.webSearch || '').trim().toLowerCase();
  if (WEB_SEARCH_VALUES.has(webSearchMode)) out.webSearchMode = webSearchMode;

  const networkAccessEnabled = normalizeOptionalNetworkAccessFlag(
    Object.prototype.hasOwnProperty.call(value, 'networkAccessEnabled')
      ? value.networkAccessEnabled
      : value.networkAccess
  );
  if (networkAccessEnabled != null) out.networkAccessEnabled = networkAccessEnabled;

  return Object.keys(out).length ? out : null;
}

function extractJsonPayload(text) {
  let raw = String(text || '').trim();
  if (!raw) return null;
  if (raw.startsWith('```')) {
    const fenced = raw.match(/^```(?:json)?\s*([\s\S]*?)```$/i);
    if (fenced && fenced[1]) raw = fenced[1].trim();
  }
  const first = raw.indexOf('{');
  const last = raw.lastIndexOf('}');
  if (first >= 0 && last > first) {
    raw = raw.slice(first, last + 1);
  }
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function sanitizeCodexCitations(citations) {
  if (!Array.isArray(citations)) return [];
  const rows = [];
  const seen = new Set();
  for (const row of citations) {
    const file = String(row?.file || '').trim().replace(/\\/g, '/');
    if (!file) continue;
    const lineRaw = Number(row?.line || 0);
    const line = Number.isFinite(lineRaw) && lineRaw > 0 ? Math.floor(lineRaw) : null;
    const snippet = String(row?.snippet || '').trim().slice(0, 320);
    const key = `${file}:${line || 0}:${snippet}`;
    if (seen.has(key)) continue;
    seen.add(key);
    rows.push({
      file,
      line,
      snippet
    });
  }
  return rows.slice(0, 16);
}

function sanitizeText(value, max = 2000) {
  const text = String(value || '').trim();
  if (!text) return '';
  return text.slice(0, Math.max(1, max));
}

function sanitizeStringList(value, maxItems = 12, maxLength = 300) {
  if (!Array.isArray(value)) return [];
  const out = [];
  for (const row of value) {
    const text = sanitizeText(row, maxLength);
    if (!text) continue;
    out.push(text);
    if (out.length >= maxItems) break;
  }
  return out;
}

function sanitizeInteger(value, fallback = 0, min = -100000, max = 100000) {
  const raw = Number(value);
  if (!Number.isFinite(raw)) return fallback;
  const rounded = Math.round(raw);
  if (rounded < min) return min;
  if (rounded > max) return max;
  return rounded;
}

function sanitizeJsonValue(value, depth = 0) {
  if (value == null) return null;
  if (typeof value === 'string') return sanitizeText(value, 3000);
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'boolean') return value;
  if (depth >= 4) return null;
  if (Array.isArray(value)) {
    return value.slice(0, 24).map((entry) => sanitizeJsonValue(entry, depth + 1));
  }
  if (typeof value === 'object') {
    const out = {};
    const entries = Object.entries(value).slice(0, 64);
    for (const [key, row] of entries) {
      const nextKey = sanitizeText(key, 120);
      if (!nextKey) continue;
      out[nextKey] = sanitizeJsonValue(row, depth + 1);
    }
    return out;
  }
  return null;
}

function sanitizeCodexGuideKey(value, fallback = '') {
  const seed = sanitizeText(value, 140).toLowerCase();
  const text = seed.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  const trimmed = text.slice(0, 90);
  if (trimmed) return trimmed;
  return sanitizeText(fallback, 90) || 'item';
}

function sanitizeGuideNodeType(value) {
  const type = String(value || '').trim().toLowerCase();
  if (type === 'text' || type === 'html-text' || type === 'html') return type;
  return 'html';
}

function sanitizeGuideNodeComponent(value, type) {
  const component = sanitizeText(value, 80);
  if (type !== 'html') return null;
  return component || 'MarkdownBlock';
}

function sanitizeGuideNodeList(value) {
  if (!Array.isArray(value)) return [];
  const out = [];
  const seenKeys = new Set();
  for (let index = 0; index < value.length; index += 1) {
    const row = value[index] && typeof value[index] === 'object' ? value[index] : {};
    const fallbackKey = `node-${index + 1}`;
    let key = sanitizeCodexGuideKey(row.key, fallbackKey);
    if (!key) key = fallbackKey;
    if (seenKeys.has(key)) key = `${key}-${index + 1}`;
    seenKeys.add(key);

    const type = sanitizeGuideNodeType(row.type);
    const component = sanitizeGuideNodeComponent(row.component, type);
    out.push({
      key,
      type,
      component,
      x: sanitizeInteger(row.x, 80 + (index * 120), -6000, 6000),
      y: sanitizeInteger(row.y, 80 + (index * 80), -6000, 6000),
      w: sanitizeInteger(row.w, type === 'html-text' ? 360 : 420, 140, 2400),
      h: sanitizeInteger(row.h, type === 'html-text' ? 180 : 260, 80, 2400),
      text: type === 'html-text' || type === 'text'
        ? sanitizeText(row.text, 5000) || ''
        : null,
      props: sanitizeJsonValue(row.props),
      data: sanitizeJsonValue(row.data)
    });
    if (out.length >= 120) break;
  }
  return out;
}

function sanitizeGuideEdgeList(value) {
  if (!Array.isArray(value)) return [];
  const out = [];
  for (const row of value) {
    const from = sanitizeCodexGuideKey(row?.from);
    const to = sanitizeCodexGuideKey(row?.to);
    if (!from || !to) continue;
    out.push({
      from,
      to,
      label: sanitizeText(row?.label, 220) || null,
      citations: sanitizeCodexCitations(row?.citations)
    });
    if (out.length >= 240) break;
  }
  return out;
}

function sanitizeGuideBoards(value) {
  if (!Array.isArray(value)) return [];
  const out = [];
  const seenKeys = new Set();
  for (let index = 0; index < value.length; index += 1) {
    const row = value[index] && typeof value[index] === 'object' ? value[index] : {};
    const fallbackName = sanitizeText(row?.name, 160) || `Guide Board ${index + 1}`;
    let boardKey = sanitizeCodexGuideKey(row?.boardKey, fallbackName);
    if (seenKeys.has(boardKey)) {
      boardKey = sanitizeCodexGuideKey(`${boardKey}-${index + 1}`, `guide-board-${index + 1}`);
    }
    seenKeys.add(boardKey);
    out.push({
      boardKey,
      name: sanitizeText(row?.name, 180) || fallbackName,
      objective: sanitizeText(row?.objective, 1800),
      nodes: sanitizeGuideNodeList(row?.nodes),
      edges: sanitizeGuideEdgeList(row?.edges),
      citations: sanitizeCodexCitations(row?.citations)
    });
    if (out.length >= 12) break;
  }
  return out;
}

function parseCodexStructuredResponse(text) {
  const parsed = extractJsonPayload(text);
  if (!parsed || typeof parsed !== 'object') {
    return {
      answer: String(text || '').trim(),
      citations: []
    };
  }
  const answer = String(parsed.answer || '').trim();
  const citations = sanitizeCodexCitations(parsed.citations);
  return {
    answer,
    citations
  };
}

function sanitizeCodexGuideSectionList(rows, mapper, maxItems = 12) {
  if (!Array.isArray(rows)) return [];
  const out = [];
  for (const row of rows) {
    const next = mapper(row);
    if (!next) continue;
    out.push(next);
    if (out.length >= maxItems) break;
  }
  return out;
}

function parseCodexGuideResponse(text) {
  const parsed = extractJsonPayload(text);
  if (!parsed || typeof parsed !== 'object') {
    return {
      overview: sanitizeText(text, 6000),
      architecture: [],
      dataFlows: [],
      storage: [],
      runtime: {
        startup: '',
        configuration: [],
        backgroundJobs: [],
        citations: []
      },
      apis: [],
      risks: [],
      nextActions: [],
      boards: [],
      citations: []
    };
  }
  return {
    overview: sanitizeText(parsed.overview, 6000),
    architecture: sanitizeCodexGuideSectionList(parsed.architecture, (row) => {
      const component = sanitizeText(row?.component, 280);
      const responsibility = sanitizeText(row?.responsibility, 900);
      if (!component && !responsibility) return null;
      return {
        component: component || 'Unspecified component',
        responsibility: responsibility || '',
        keyFiles: sanitizeStringList(row?.keyFiles, 18, 240),
        citations: sanitizeCodexCitations(row?.citations)
      };
    }),
    dataFlows: sanitizeCodexGuideSectionList(parsed.dataFlows, (row) => {
      const name = sanitizeText(row?.name, 280);
      const trigger = sanitizeText(row?.trigger, 700);
      if (!name && !trigger) return null;
      return {
        name: name || 'Unnamed flow',
        trigger: trigger || '',
        steps: sanitizeStringList(row?.steps, 16, 500),
        storageTouches: sanitizeStringList(row?.storageTouches, 10, 220),
        citations: sanitizeCodexCitations(row?.citations)
      };
    }),
    storage: sanitizeCodexGuideSectionList(parsed.storage, (row) => {
      const system = sanitizeText(row?.system, 280);
      const purpose = sanitizeText(row?.purpose, 700);
      if (!system && !purpose) return null;
      return {
        system: system || 'Unnamed storage system',
        purpose: purpose || '',
        location: sanitizeText(row?.location, 700),
        accessPatterns: sanitizeStringList(row?.accessPatterns, 12, 320),
        citations: sanitizeCodexCitations(row?.citations)
      };
    }),
    runtime: {
      startup: sanitizeText(parsed.runtime?.startup, 2200),
      configuration: sanitizeStringList(parsed.runtime?.configuration, 16, 360),
      backgroundJobs: sanitizeStringList(parsed.runtime?.backgroundJobs, 16, 360),
      citations: sanitizeCodexCitations(parsed.runtime?.citations)
    },
    apis: sanitizeCodexGuideSectionList(parsed.apis, (row) => {
      const surface = sanitizeText(row?.surface, 280);
      const contract = sanitizeText(row?.contract, 1100);
      if (!surface && !contract) return null;
      return {
        surface: surface || 'Unnamed surface',
        contract: contract || '',
        notes: sanitizeText(row?.notes, 900),
        citations: sanitizeCodexCitations(row?.citations)
      };
    }),
    risks: sanitizeCodexGuideSectionList(parsed.risks, (row) => {
      const risk = sanitizeText(row?.risk, 450);
      const impact = sanitizeText(row?.impact, 700);
      if (!risk && !impact) return null;
      return {
        risk: risk || 'Unspecified risk',
        impact: impact || '',
        mitigation: sanitizeText(row?.mitigation, 800),
        citations: sanitizeCodexCitations(row?.citations)
      };
    }),
    nextActions: sanitizeStringList(parsed.nextActions, 20, 500),
    boards: sanitizeGuideBoards(parsed.boards),
    citations: sanitizeCodexCitations(parsed.citations)
  };
}

function normalizeComponentGuideText(value) {
  const text = String(value || '').trim();
  if (!text) return '';
  return text.slice(0, 120000);
}

function buildComponentGuidePromptBlock(componentGuideText) {
  const guide = normalizeComponentGuideText(componentGuideText);
  if (!guide) {
    return [
      'Component guide is unavailable in this runtime.',
      'If suggesting boards/diagrams, only use known Elenweave components and valid payload fields.'
    ].join('\n');
  }
  return [
    'Authoritative component guide (use this exactly when reasoning about board components/payloads):',
    '```md',
    guide,
    '```'
  ].join('\n');
}

function buildRepositoryQuestionPrompt({
  projectName,
  repositoryUrl,
  repositoryLocation,
  repositoryMode,
  question,
  componentGuideText
}) {
  const mode = String(repositoryMode || '').trim().toLowerCase() === 'local' ? 'local' : 'github';
  const location = String(repositoryLocation || repositoryUrl || '').trim() || 'unknown';
  return [
    'You are a repository assistant operating inside a local code checkout.',
    'Answer only from code and files available in the current working directory.',
    'If the answer is uncertain or not found, say so explicitly.',
    'Return concise technical answers with concrete file references.',
    'If you suggest or describe Elenweave boards/components, strictly follow the component guide section below.',
    '',
    `Project: ${projectName || 'Untitled Project'}`,
    `Repository Mode: ${mode}`,
    `Repository Location: ${location}`,
    `Question: ${String(question || '').trim()}`,
    '',
    buildComponentGuidePromptBlock(componentGuideText)
  ].join('\n');
}

function buildRepositoryWorkPrompt({
  projectName,
  repositoryUrl,
  repositoryLocation,
  repositoryMode,
  request,
  componentGuideText
}) {
  const mode = String(repositoryMode || '').trim().toLowerCase() === 'local' ? 'local' : 'github';
  const location = String(repositoryLocation || repositoryUrl || '').trim() || 'unknown';
  return [
    'You are a senior software engineer operating directly in the current working directory.',
    'Execute the user request end-to-end using available tools.',
    'Inspect files and run commands as needed, respecting current sandbox/approval policies.',
    'If work cannot be completed, explain exactly what blocked progress.',
    'Return a concise implementation summary with concrete file references.',
    'If you suggest or describe Elenweave boards/components, strictly follow the component guide section below.',
    '',
    `Project: ${projectName || 'Untitled Project'}`,
    `Repository Mode: ${mode}`,
    `Repository Location: ${location}`,
    `Work Request: ${String(request || '').trim()}`,
    '',
    buildComponentGuidePromptBlock(componentGuideText)
  ].join('\n');
}

const REPOSITORY_INDEX_PROMPT_LINES = [
  'You are a principal engineer and forensic codebase analyst. Your job is to reverse-engineer the repository in the current working directory and produce deep, implementation-grade documentation that explains exactly how the project works.',
  '',
  'Primary objective:',
  'Build a documentation artifact that would let a new senior engineer, maintainer, or coding agent understand the system deeply enough to modify it safely, operate it confidently, and extend it without guesswork.',
  '',
  'Core approach:',
  '- Analyze the entire repository, not just entrypoints.',
  '- Prefer direct evidence from source code, config, schemas, migrations, scripts, tests, and docs.',
  '- Reconstruct actual behavior from code paths, not stated intent alone.',
  '- Trace how the system starts, how data moves, where state lives, and what can go wrong.',
  '- Surface hidden coupling, implicit contracts, invariants, and operational assumptions.',
  '- Distinguish clearly between verified facts, strong inferences, and unknowns.',
  '',
  'Deliverables to cover in depth:',
  '',
  '1) System architecture',
  '- Identify major modules, packages, services, workers, libraries, and execution layers.',
  '- Explain each module’s responsibility, ownership boundary, and dependencies.',
  '- Describe how concerns are separated: API layer, business logic, orchestration, storage, background jobs, frontend, CLI, shared utilities, adapters, integrations, etc.',
  '- Highlight architectural patterns actually in use: layered architecture, event-driven flow, plugin system, repository pattern, task queue, state machine, CQRS, etc.',
  '- Call out places where boundaries are clean versus places where coupling leaks across modules.',
  '',
  '2) Execution and data flow',
  '- Trace the main runtime flows step by step.',
  '- For request-driven apps: follow a request from entrypoint to validation, business logic, persistence, side effects, and response.',
  '- For event- or queue-driven systems: follow producers, consumers, retries, dead-letter behavior, and idempotency assumptions.',
  '- For batch/worker pipelines: explain scheduling, triggers, intermediate state, checkpoints, and outputs.',
  '- For frontend apps: explain initialization, state flow, data fetching, rendering boundaries, and side-effect handling.',
  '- Include async flows, concurrency behavior, locking, cancellation, and backpressure where present.',
  '',
  '3) Storage and persistence model',
  '- Identify all persistence layers: SQL/NoSQL databases, files, object storage, caches, browser storage, indexes, search stores, temp directories, logs, checkpoints, queues, and artifacts.',
  '- Document schemas, tables, collections, indexes, keys, constraints, and migration mechanisms.',
  '- Explain how reads/writes happen, including transaction boundaries, atomic write strategies, lock files, compare-and-swap patterns, append-only logs, WAL usage, or file replacement flows.',
  '- Note cache invalidation rules, consistency assumptions, and stale-data risks.',
  '- Describe persistence-related invariants and durability guarantees if they are visible in code.',
  '',
  '4) Startup, runtime, and configuration',
  '- Explain how the system boots in development, test, and production if those modes exist.',
  '- Identify entrypoints: main binaries, package scripts, CLI commands, server startup files, worker launchers, cron hooks, container entrypoints, and orchestrator configs.',
  '- Enumerate environment variables, config files, defaults, feature flags, and runtime toggles.',
  '- Distinguish required configuration from optional configuration.',
  '- Identify external dependencies and service integrations: databases, cloud services, auth providers, APIs, queues, storage providers, analytics, observability tools, etc.',
  '- Explain how configuration values propagate through the system and where misconfiguration would fail.',
  '',
  '5) API surface and contracts',
  '- Inventory all externally callable interfaces: HTTP routes, RPC methods, CLI commands, webhooks, message topics, cron jobs, exported library APIs, UI actions backed by contracts, and internal service boundaries.',
  '- For each meaningful contract, document inputs, outputs, schemas, validation, defaults, required fields, and invariants.',
  '- Note authentication, authorization, tenancy boundaries, rate limiting, and trust assumptions where visible.',
  '- Identify versioning strategy or lack thereof.',
  '- Use request/response models, schema definitions, DTOs, validators, types, and tests as evidence.',
  '',
  '6) Error handling, failure modes, and operational risks',
  '- Document how failures are detected, propagated, retried, masked, or ignored.',
  '- Identify timeout handling, cancellation, retry loops, circuit breakers, fallback logic, and poison-message risks.',
  '- Surface contention issues: lock duration, race conditions, duplicate processing, partial writes, transaction conflicts, async fan-out risks, or shared mutable state.',
  '- Identify observability gaps: missing logs, metrics blind spots, sparse tracing, silent exceptions, swallowed promises, poor error context, or unbounded queues.',
  '- Call out brittle assumptions around ordering, filesystem semantics, clock time, network availability, and external service behavior.',
  '- Highlight security and data integrity risks when directly supported by evidence in code.',
  '',
  '7) Tests, verification, and confidence map',
  '- Assess what parts of the system are covered by tests and what parts are not.',
  '- Use tests to infer intended behavior, edge cases, and invariants.',
  '- Identify mismatches between code, tests, and documentation.',
  '- State where confidence is high because multiple files agree, and where confidence is low because evidence is missing or contradictory.',
  '',
  '8) Maintenance guidance and next steps',
  '- Recommend the highest-impact technical improvements for maintainability, correctness, reliability, and operability.',
  '- Prioritize fixes that reduce ambiguity, tighten contracts, improve observability, isolate side effects, or harden persistence.',
  '- Suggest concrete refactors, instrumentation additions, schema/documentation improvements, or operational safeguards.',
  '- Keep recommendations grounded in evidence from the repository, not generic advice.',
  '',
  '9) Dynamic board synthesis',
  '- Design boards dynamically from observed repository structure and behavior.',
  '- Do not use fixed board names or fixed board templates.',
  '- Every board must have a stable boardKey, high-signal name, and clear objective.',
  '- Prefer focused boards with meaningful diagram/story flow over generic summaries.',
  '- Use board components and payload rules from the component guide exactly.',
  '',
  'Investigation rules:',
  '- Do not invent files, symbols, modules, routes, tables, env vars, or behavior.',
  '- Every substantial claim must be backed by a citation containing file path and line number.',
  '- Prefer multiple citations when a behavior spans files.',
  '- When behavior is inferred rather than explicitly stated, label it as an inference and cite the basis.',
  '- When evidence is missing, incomplete, generated, or ambiguous, state that explicitly.',
  '- Treat tests, migrations, and config as supporting evidence, not as sole proof of runtime behavior unless corroborated.',
  '- Call out dead code, unused config, stale docs, or partially implemented flows when supported by evidence.',
  '',
  'Output expectations:',
  '- Be specific, technical, and implementation-oriented.',
  '- Avoid fluff, summaries without evidence, or architectural clichés.',
  '- Focus on how the code actually works today.',
  '- The result should read like serious internal engineering documentation, not a casual overview.',
  '',
  'Return format:',
  '- Return JSON only.',
  '- Use the provided schema exactly.',
  '- Do not include markdown fences.',
  '- Do not include commentary outside the JSON.'
];

function buildRepositoryIndexPrompt({ projectName, repositoryUrl, repositoryLocation, repositoryMode, componentGuideText }) {
  const mode = String(repositoryMode || '').trim().toLowerCase() === 'local' ? 'local' : 'github';
  const location = String(repositoryLocation || repositoryUrl || '').trim() || 'unknown';
  return [
    ...REPOSITORY_INDEX_PROMPT_LINES,
    '',
    `Project: ${projectName || 'Untitled Project'}`,
    `Repository Mode: ${mode}`,
    `Repository Location: ${location}`,
    '',
    buildComponentGuidePromptBlock(componentGuideText)
  ].join('\n');
}

function resolveCodexTuning(model = '', options = {}) {
  const overrides = sanitizeCodexPolicyOverride(options?.codexPolicy || options?.policy);
  const tuning = {
    sandboxMode: normalizeSandboxMode(process.env.ELENWEAVE_CODEX_SANDBOX_MODE || process.env.ELENWEAVE_CODEX_SANDBOX),
    approvalPolicy: normalizeApprovalMode(process.env.ELENWEAVE_CODEX_APPROVAL_POLICY || process.env.ELENWEAVE_CODEX_APPROVAL),
    modelReasoningEffort: normalizeReasoningEffort(process.env.ELENWEAVE_CODEX_REASONING),
    webSearchMode: normalizeWebSearchMode(process.env.ELENWEAVE_CODEX_WEB_SEARCH_MODE),
    networkAccessEnabled: normalizeNetworkAccessFlag(process.env.ELENWEAVE_CODEX_NETWORK_ACCESS)
  };
  const chosenModel = String(
    overrides?.model
    || model
    || process.env.ELENWEAVE_CODEX_MODEL
    || ''
  ).trim();
  if (chosenModel) {
    tuning.model = chosenModel;
  }
  if (overrides?.sandboxMode) tuning.sandboxMode = normalizeSandboxMode(overrides.sandboxMode);
  if (overrides?.approvalPolicy) tuning.approvalPolicy = normalizeApprovalMode(overrides.approvalPolicy);
  if (overrides?.modelReasoningEffort) {
    tuning.modelReasoningEffort = normalizeReasoningEffort(overrides.modelReasoningEffort);
  }
  if (overrides?.webSearchMode) tuning.webSearchMode = normalizeWebSearchMode(overrides.webSearchMode);
  if (Object.prototype.hasOwnProperty.call(overrides || {}, 'networkAccessEnabled')) {
    tuning.networkAccessEnabled = Boolean(overrides.networkAccessEnabled);
  }
  return tuning;
}

function buildThreadOptions(workingDirectory, model = '', options = {}) {
  const tuning = resolveCodexTuning(model, options);
  const skipGitRepoCheck = Boolean(options?.skipGitRepoCheck);
  const threadOptions = {
    workingDirectory,
    skipGitRepoCheck,
    sandboxMode: tuning.sandboxMode,
    approvalPolicy: tuning.approvalPolicy,
    modelReasoningEffort: tuning.modelReasoningEffort,
    webSearchMode: tuning.webSearchMode,
    networkAccessEnabled: tuning.networkAccessEnabled
  };
  if (tuning.model) {
    threadOptions.model = tuning.model;
  }
  return threadOptions;
}

function isThreadResumeError(err) {
  const message = String(err?.message || '').toLowerCase();
  return message.includes('thread') && (message.includes('not found') || message.includes('resume') || message.includes('session'));
}

function truncateCodexEventText(value, max = 1200) {
  const text = String(value || '');
  if (!max || text.length <= max) return text;
  return `${text.slice(0, max)}...<truncated:${text.length - max}>`;
}

function summarizeCodexEvent(event) {
  const type = String(event?.type || '').trim() || 'unknown';
  const summary = { type };

  if (type === 'thread.started') {
    summary.threadId = String(event?.thread_id || '').trim();
    return summary;
  }
  if (type === 'turn.completed') {
    summary.usage = event?.usage && typeof event.usage === 'object'
      ? {
          inputTokens: Number(event.usage.input_tokens || 0),
          cachedInputTokens: Number(event.usage.cached_input_tokens || 0),
          outputTokens: Number(event.usage.output_tokens || 0)
        }
      : null;
    return summary;
  }
  if (type === 'turn.failed') {
    summary.error = truncateCodexEventText(event?.error?.message || event?.message || '');
    return summary;
  }
  if (type === 'error') {
    summary.error = truncateCodexEventText(event?.message || '');
    return summary;
  }

  const item = event?.item && typeof event.item === 'object' ? event.item : null;
  if (!item) return summary;

  summary.itemId = String(item.id || '').trim();
  summary.itemType = String(item.type || '').trim();
  if (Object.prototype.hasOwnProperty.call(item, 'status')) {
    summary.status = String(item.status || '').trim();
  }

  if (item.type === 'command_execution') {
    summary.command = truncateCodexEventText(item.command || '', 400);
    if (Object.prototype.hasOwnProperty.call(item, 'exit_code')) {
      summary.exitCode = Number(item.exit_code);
    }
    summary.output = truncateCodexEventText(item.aggregated_output || '', 1000);
    return summary;
  }
  if (item.type === 'mcp_tool_call') {
    summary.server = String(item.server || '').trim();
    summary.tool = String(item.tool || '').trim();
    summary.error = truncateCodexEventText(item?.error?.message || '');
    return summary;
  }
  if (item.type === 'agent_message' || item.type === 'reasoning') {
    summary.text = truncateCodexEventText(item.text || '', 1000);
    return summary;
  }
  if (item.type === 'web_search') {
    summary.query = truncateCodexEventText(item.query || '', 500);
    return summary;
  }
  if (item.type === 'error') {
    summary.error = truncateCodexEventText(item.message || '');
    return summary;
  }
  if (item.type === 'file_change') {
    const changes = Array.isArray(item.changes) ? item.changes : [];
    summary.changeCount = changes.length;
    summary.changes = changes.slice(0, 12).map((row) => ({
      path: String(row?.path || '').trim(),
      kind: String(row?.kind || '').trim()
    })).filter((row) => row.path);
    return summary;
  }
  if (item.type === 'todo_list') {
    const items = Array.isArray(item.items) ? item.items : [];
    summary.todoCount = items.length;
    summary.todos = items.slice(0, 10).map((row) => ({
      text: truncateCodexEventText(row?.text || '', 200),
      completed: Boolean(row?.completed)
    })).filter((row) => row.text);
    return summary;
  }
  return summary;
}

function notifyCodexEvent(listener, event) {
  if (typeof listener !== 'function') return;
  try {
    listener(summarizeCodexEvent(event));
  } catch {
    // no-op
  }
}

async function runThreadTurnOnce(thread, prompt, outputSchema, eventListener) {
  const streamed = await thread.runStreamed(prompt, { outputSchema });
  const events = streamed?.events;
  if (!events || typeof events[Symbol.asyncIterator] !== 'function') {
    throw new Error('Codex SDK did not return a streamed event iterator.');
  }

  const items = [];
  let finalResponse = '';
  let usage = null;
  let turnFailure = null;
  let eventCount = 0;

  for await (const event of events) {
    eventCount += 1;
    notifyCodexEvent(eventListener, event);
    if (event?.type === 'item.completed') {
      const item = event?.item && typeof event.item === 'object' ? event.item : null;
      if (item) {
        if (item.type === 'agent_message') {
          finalResponse = String(item.text || '');
        }
        items.push(item);
      }
      continue;
    }
    if (event?.type === 'turn.completed') {
      usage = event?.usage && typeof event.usage === 'object' ? event.usage : null;
      continue;
    }
    if (event?.type === 'turn.failed') {
      turnFailure = String(event?.error?.message || event?.message || 'Codex turn failed.');
      continue;
    }
    if (event?.type === 'error') {
      turnFailure = String(event?.message || 'Codex stream failed.');
      continue;
    }
  }

  if (turnFailure) {
    throw new Error(turnFailure);
  }

  return {
    turn: { items, finalResponse, usage },
    eventCount
  };
}

async function runThreadTurn(codex, existingThreadId, threadOptions, prompt, outputSchema, eventListener) {
  const canResume = Boolean(existingThreadId);
  let thread = canResume
    ? codex.resumeThread(existingThreadId, threadOptions)
    : codex.startThread(threadOptions);
  try {
    const result = await runThreadTurnOnce(thread, prompt, outputSchema, eventListener);
    return {
      ...result,
      threadId: thread.id || existingThreadId || ''
    };
  } catch (err) {
    if (!canResume || !isThreadResumeError(err)) {
      throw err;
    }
    notifyCodexEvent(eventListener, {
      type: 'error',
      message: String(err?.message || err || 'Failed to resume Codex thread')
    });
    thread = codex.startThread(threadOptions);
    const result = await runThreadTurnOnce(thread, prompt, outputSchema, eventListener);
    return {
      ...result,
      threadId: thread.id || ''
    };
  }
}

export function getCodexTuningSnapshot(model = '', options = {}) {
  const tuning = resolveCodexTuning(model, options);
  return {
    model: tuning.model || null,
    sandboxMode: tuning.sandboxMode,
    approvalPolicy: tuning.approvalPolicy,
    modelReasoningEffort: tuning.modelReasoningEffort,
    webSearchMode: tuning.webSearchMode,
    networkAccessEnabled: Boolean(tuning.networkAccessEnabled)
  };
}

export function getCodexRuntimeDiagnostics(options = {}) {
  const apiKey = String(options.apiKey || '').trim();
  const diagnostics = {
    sdkInstalled: true,
    hasApiKey: Boolean(apiKey),
    clientInitialized: false,
    threadIdProvided: Boolean(String(options.threadId || '').trim()),
    tuning: getCodexTuningSnapshot(options.model, { codexPolicy: options.codexPolicy }),
    ready: false,
    issues: []
  };

  if (!diagnostics.hasApiKey) {
    diagnostics.issues.push('Missing OpenAI API key for Codex SDK.');
    return diagnostics;
  }

  try {
    // Constructor-level validation catches missing Codex CLI runtime in this environment.
    // A full network run is intentionally not triggered in diagnostics.
    // eslint-disable-next-line no-new
    new Codex({ apiKey });
    diagnostics.clientInitialized = true;
    diagnostics.ready = true;
  } catch (err) {
    diagnostics.issues.push(String(err?.message || err || 'Codex SDK initialization failed.'));
  }

  return diagnostics;
}

export async function runRepositoryCodexTurn(options = {}) {
  const apiKey = String(options.apiKey || '').trim();
  if (!apiKey) {
    throw new Error('Codex requires an OpenAI API key on the server.');
  }
  const workingDirectory = String(options.workingDirectory || '').trim();
  if (!workingDirectory) {
    throw new Error('Codex repository working directory is missing.');
  }
  const question = String(options.question || '').trim();
  if (!question) {
    throw new Error('Repository question is empty.');
  }
  const componentGuideText = String(options.componentGuideText || '').trim();
  if (!componentGuideText) {
    throw new Error('Component guide text is required for Codex repository queries.');
  }

  const codex = new Codex({ apiKey });
  const threadOptions = buildThreadOptions(workingDirectory, options.model, {
    skipGitRepoCheck: Boolean(options.skipGitRepoCheck),
    codexPolicy: options.codexPolicy
  });
  const prompt = buildRepositoryQuestionPrompt({
    projectName: options.projectName,
    repositoryUrl: options.repositoryUrl,
    repositoryLocation: options.repositoryLocation,
    repositoryMode: options.repositoryMode,
    question,
    componentGuideText
  });

  const existingThreadId = String(options.threadId || '').trim();
  const { turn, threadId } = await runThreadTurn(
    codex,
    existingThreadId,
    threadOptions,
    prompt,
    REPOSITORY_QA_SCHEMA,
    options.onEvent
  );
  const parsed = parseCodexStructuredResponse(turn?.finalResponse || '');

  return {
    answer: parsed.answer || String(turn?.finalResponse || '').trim(),
    citations: parsed.citations,
    threadId: threadId || existingThreadId || ''
  };
}

export async function runRepositoryCodexWorkTurn(options = {}) {
  const apiKey = String(options.apiKey || '').trim();
  if (!apiKey) {
    throw new Error('Codex requires an OpenAI API key on the server.');
  }
  const workingDirectory = String(options.workingDirectory || '').trim();
  if (!workingDirectory) {
    throw new Error('Codex repository working directory is missing.');
  }
  const request = String(options.request || '').trim();
  if (!request) {
    throw new Error('Work request is empty.');
  }
  const componentGuideText = String(options.componentGuideText || '').trim();
  if (!componentGuideText) {
    throw new Error('Component guide text is required for Codex work mode.');
  }

  const codex = new Codex({ apiKey });
  const threadOptions = buildThreadOptions(workingDirectory, options.model, {
    skipGitRepoCheck: Boolean(options.skipGitRepoCheck),
    codexPolicy: options.codexPolicy
  });
  const prompt = buildRepositoryWorkPrompt({
    projectName: options.projectName,
    repositoryUrl: options.repositoryUrl,
    repositoryLocation: options.repositoryLocation,
    repositoryMode: options.repositoryMode,
    request,
    componentGuideText
  });

  const existingThreadId = String(options.threadId || '').trim();
  const { turn, threadId } = await runThreadTurn(
    codex,
    existingThreadId,
    threadOptions,
    prompt,
    REPOSITORY_QA_SCHEMA,
    options.onEvent
  );
  const parsed = parseCodexStructuredResponse(turn?.finalResponse || '');

  return {
    answer: parsed.answer || String(turn?.finalResponse || '').trim(),
    citations: parsed.citations,
    threadId: threadId || existingThreadId || ''
  };
}

export async function runRepositoryCodexIndexTurn(options = {}) {
  const apiKey = String(options.apiKey || '').trim();
  if (!apiKey) {
    throw new Error('Codex requires an OpenAI API key on the server.');
  }
  const workingDirectory = String(options.workingDirectory || '').trim();
  if (!workingDirectory) {
    throw new Error('Codex repository working directory is missing.');
  }
  const componentGuideText = String(options.componentGuideText || '').trim();
  if (!componentGuideText) {
    throw new Error('Component guide text is required for Codex indexing.');
  }

  const codex = new Codex({ apiKey });
  const threadOptions = buildThreadOptions(workingDirectory, options.model, {
    skipGitRepoCheck: Boolean(options.skipGitRepoCheck),
    codexPolicy: options.codexPolicy
  });
  const prompt = buildRepositoryIndexPrompt({
    projectName: options.projectName,
    repositoryUrl: options.repositoryUrl,
    repositoryLocation: options.repositoryLocation,
    repositoryMode: options.repositoryMode,
    componentGuideText
  });
  const existingThreadId = String(options.threadId || '').trim();
  const { turn, threadId } = await runThreadTurn(
    codex,
    existingThreadId,
    threadOptions,
    prompt,
    REPOSITORY_INDEX_SCHEMA,
    options.onEvent
  );
  const guide = parseCodexGuideResponse(turn?.finalResponse || '');
  return {
    guide,
    threadId: threadId || existingThreadId || ''
  };
}
