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
  required: ['overview', 'architecture', 'dataFlows', 'storage', 'runtime', 'apis', 'risks', 'nextActions', 'citations'],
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
    citations: sanitizeCodexCitations(parsed.citations)
  };
}

function buildRepositoryQuestionPrompt({ projectName, repositoryUrl, question }) {
  return [
    'You are a repository assistant operating inside a local Git checkout.',
    'Answer only from code and files available in the current working directory.',
    'If the answer is uncertain or not found, say so explicitly.',
    'Return concise technical answers with concrete file references.',
    '',
    `Project: ${projectName || 'Untitled Project'}`,
    `Repository URL: ${repositoryUrl || 'unknown'}`,
    `Question: ${String(question || '').trim()}`
  ].join('\n');
}

function buildRepositoryIndexPrompt({ projectName, repositoryUrl }) {
  return [
    'You are a senior staff engineer producing a repository deep-dive for onboarding and maintenance.',
    '',
    'Analyze the entire repository in the current working directory. Prioritize concrete evidence from source files.',
    'Focus on:',
    '1) Architecture (major modules, responsibilities, boundaries)',
    '2) Data flow (request/event lifecycle, async workflows, worker paths)',
    '3) Storage/persistence (files, DB/indexes, cache, locking, atomic writes)',
    '4) Runtime/configuration (env vars, startup flow, external dependencies)',
    '5) API surface and contracts (routes, payloads, schemas, invariants)',
    '6) Failure modes and operational risks (timeouts, contention, retries, observability gaps)',
    '7) Recommended next steps (high-impact technical improvements)',
    '',
    'Rules:',
    '- Do not invent files or symbols.',
    '- Every substantial claim must be backed by citations with file path + line number.',
    '- If uncertain, state uncertainty and what information is missing.',
    '- Keep output implementation-oriented and specific.',
    '- Return JSON only using the provided schema.',
    '',
    `Project: ${projectName || 'Untitled Project'}`,
    `Repository URL: ${repositoryUrl || 'unknown'}`
  ].join('\n');
}

function resolveCodexTuning(model = '') {
  const tuning = {
    sandboxMode: normalizeSandboxMode(process.env.ELENWEAVE_CODEX_SANDBOX_MODE || process.env.ELENWEAVE_CODEX_SANDBOX),
    approvalPolicy: normalizeApprovalMode(process.env.ELENWEAVE_CODEX_APPROVAL_POLICY || process.env.ELENWEAVE_CODEX_APPROVAL),
    modelReasoningEffort: normalizeReasoningEffort(process.env.ELENWEAVE_CODEX_REASONING),
    webSearchMode: normalizeWebSearchMode(process.env.ELENWEAVE_CODEX_WEB_SEARCH_MODE),
    networkAccessEnabled: normalizeNetworkAccessFlag(process.env.ELENWEAVE_CODEX_NETWORK_ACCESS)
  };
  const chosenModel = String(model || process.env.ELENWEAVE_CODEX_MODEL || '').trim();
  if (chosenModel) {
    tuning.model = chosenModel;
  }
  return tuning;
}

function buildThreadOptions(workingDirectory, model = '') {
  const tuning = resolveCodexTuning(model);
  const threadOptions = {
    workingDirectory,
    skipGitRepoCheck: false,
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

async function runThreadTurn(codex, existingThreadId, threadOptions, prompt, outputSchema) {
  const canResume = Boolean(existingThreadId);
  let thread = canResume
    ? codex.resumeThread(existingThreadId, threadOptions)
    : codex.startThread(threadOptions);
  try {
    const turn = await thread.run(prompt, { outputSchema });
    return { turn, threadId: thread.id || existingThreadId || '' };
  } catch (err) {
    if (!canResume || !isThreadResumeError(err)) {
      throw err;
    }
    thread = codex.startThread(threadOptions);
    const turn = await thread.run(prompt, { outputSchema });
    return { turn, threadId: thread.id || '' };
  }
}

export function getCodexTuningSnapshot(model = '') {
  const tuning = resolveCodexTuning(model);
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
    tuning: getCodexTuningSnapshot(options.model),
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

  const codex = new Codex({ apiKey });
  const threadOptions = buildThreadOptions(workingDirectory, options.model);
  const prompt = buildRepositoryQuestionPrompt({
    projectName: options.projectName,
    repositoryUrl: options.repositoryUrl,
    question
  });

  const existingThreadId = String(options.threadId || '').trim();
  const { turn, threadId } = await runThreadTurn(
    codex,
    existingThreadId,
    threadOptions,
    prompt,
    REPOSITORY_QA_SCHEMA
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

  const codex = new Codex({ apiKey });
  const threadOptions = buildThreadOptions(workingDirectory, options.model);
  const prompt = buildRepositoryIndexPrompt({
    projectName: options.projectName,
    repositoryUrl: options.repositoryUrl
  });
  const existingThreadId = String(options.threadId || '').trim();
  const { turn, threadId } = await runThreadTurn(
    codex,
    existingThreadId,
    threadOptions,
    prompt,
    REPOSITORY_INDEX_SCHEMA
  );
  const guide = parseCodexGuideResponse(turn?.finalResponse || '');
  return {
    guide,
    threadId: threadId || existingThreadId || ''
  };
}
