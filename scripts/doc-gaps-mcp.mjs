import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import {
  claim,
  prOpened,
  release,
  summary,
  verifyEvidenceRefs,
} from './gap-client.mjs';

const PROTOCOL_VERSION = '2024-11-05';
const SERVER_INFO = {
  name: 'cleanquote-doc-gaps',
  version: '1.0.0',
};

const PRIVACY_REMINDER =
  'Never put the lease token, private source excerpts, or staff context/notes into a PR, commit message, or public MDX file.';

export const TOOLS = [
  {
    name: 'claim_doc_gap',
    description:
      'Claim the next owner-approved documentation gap from the CleanQuote documentation queue and receive a temporary lease token, generalized question, commit-pinned evidence refs, and optional sanitized notes. ' +
      PRIVACY_REMINDER,
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'release_doc_gap',
    description:
      'Release an active documentation gap claim back to the approved queue if evidence is insufficient or work cannot be completed. ' +
      PRIVACY_REMINDER,
    inputSchema: {
      type: 'object',
      properties: {
        id: {
          type: 'string',
          description: 'Gap UUID returned by claim_doc_gap.',
        },
        token: {
          type: 'string',
          description:
            'Lease token UUID returned by claim_doc_gap. Keep this token private and never write it to any file or PR.',
        },
      },
      required: ['id', 'token'],
      additionalProperties: false,
    },
  },
  {
    name: 'mark_doc_gap_pr_opened',
    description:
      'Record the canonical public documentation pull request URL for a claimed gap (https://github.com/bloodbruise7/cleanquote-documentation/pull/<number>). ' +
      PRIVACY_REMINDER,
    inputSchema: {
      type: 'object',
      properties: {
        id: {
          type: 'string',
          description: 'Gap UUID returned by claim_doc_gap.',
        },
        token: {
          type: 'string',
          description:
            'Lease token UUID returned by claim_doc_gap. Keep this token private and never write it to any file or PR.',
        },
        url: {
          type: 'string',
          description:
            'Canonical PR URL under https://github.com/bloodbruise7/cleanquote-documentation/pull/<number>.',
        },
      },
      required: ['id', 'token', 'url'],
      additionalProperties: false,
    },
  },
  {
    name: 'doc_gap_queue_summary',
    description:
      'Return integer counts only (approvedUnclaimed, claimed, prOpened) for the documentation gap queue without exposing any free text. ' +
      PRIVACY_REMINDER,
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'verify_evidence_refs',
    description:
      'Verify that each commit-pinned <40-hex-sha>:<path> evidence reference exists in the read-only CLEANQUOTE_APP_CHECKOUT using git cat-file -e. ' +
      PRIVACY_REMINDER,
    inputSchema: {
      type: 'object',
      properties: {
        refs: {
          type: 'array',
          items: { type: 'string' },
          minItems: 1,
          maxItems: 8,
          description: 'Array of <40-hex-sha>:<repository-relative-path> references to verify.',
        },
      },
      required: ['refs'],
      additionalProperties: false,
    },
  },
];

function jsonRpcResult(id, result) {
  return { jsonrpc: '2.0', id, result };
}

function jsonRpcError(id, code, message) {
  return { jsonrpc: '2.0', id, error: { code, message } };
}

export async function handleRpcMessage(message, deps = {}) {
  const client = {
    claim: deps.claim ?? (() => claim({}, deps.env ?? process.env)),
    release:
      deps.release ?? ((args) => release(args, {}, deps.env ?? process.env)),
    prOpened:
      deps.prOpened ?? ((args) => prOpened(args, {}, deps.env ?? process.env)),
    summary: deps.summary ?? (() => summary({}, deps.env ?? process.env)),
    verifyEvidenceRefs:
      deps.verifyEvidenceRefs ??
      ((refs) =>
        verifyEvidenceRefs(refs, {
          checkoutDir: (deps.env ?? process.env).CLEANQUOTE_APP_CHECKOUT,
        })),
  };

  if (!message || typeof message !== 'object' || message.jsonrpc !== '2.0') {
    return jsonRpcError(null, -32600, 'Invalid JSON-RPC request.');
  }

  const hasId = Object.hasOwn(message, 'id');
  const id = hasId ? message.id : null;
  const method = message.method;

  if (typeof method !== 'string') {
    return hasId ? jsonRpcError(id, -32600, 'Missing method.') : null;
  }

  if (method === 'notifications/initialized') {
    return null;
  }

  if (method === 'ping') {
    return hasId ? jsonRpcResult(id, {}) : null;
  }

  if (method === 'initialize') {
    const requestedVersion =
      typeof message.params?.protocolVersion === 'string'
        ? message.params.protocolVersion
        : PROTOCOL_VERSION;
    return hasId
      ? jsonRpcResult(id, {
          protocolVersion: requestedVersion,
          capabilities: { tools: {} },
          serverInfo: SERVER_INFO,
        })
      : null;
  }

  if (method === 'tools/list') {
    return hasId ? jsonRpcResult(id, { tools: TOOLS }) : null;
  }

  if (method === 'tools/call') {
    if (!hasId) return null;
    const name = message.params?.name;
    const args =
      message.params?.arguments && typeof message.params.arguments === 'object'
        ? message.params.arguments
        : {};

    try {
      let data;
      switch (name) {
        case 'claim_doc_gap':
          data = await client.claim();
          break;
        case 'release_doc_gap':
          data = await client.release({ id: args.id, token: args.token });
          break;
        case 'mark_doc_gap_pr_opened':
          data = await client.prOpened({
            id: args.id,
            token: args.token,
            url: args.url,
          });
          break;
        case 'doc_gap_queue_summary':
          data = await client.summary();
          break;
        case 'verify_evidence_refs':
          data = client.verifyEvidenceRefs(args.refs);
          break;
        default:
          return jsonRpcError(id, -32602, `Unknown tool: ${String(name)}`);
      }
      return jsonRpcResult(id, {
        content: [{ type: 'text', text: JSON.stringify(data) }],
      });
    } catch (err) {
      return jsonRpcResult(id, {
        isError: true,
        content: [
          {
            type: 'text',
            text: err instanceof Error ? err.message : 'Tool execution failed.',
          },
        ],
      });
    }
  }

  return hasId ? jsonRpcError(id, -32601, `Method not found: ${method}`) : null;
}

export function startStdioServer(
  input = process.stdin,
  output = process.stdout,
  deps = {},
) {
  const rl = createInterface({ input, crlfDelay: Infinity });
  let chain = Promise.resolve();

  const writeResponse = (resp) => {
    if (!resp) return;
    output.write(JSON.stringify(resp) + '\n');
  };

  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    chain = chain.then(async () => {
      let parsed;
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        writeResponse(jsonRpcError(null, -32700, 'Parse error.'));
        return;
      }
      const response = await handleRpcMessage(parsed, deps);
      writeResponse(response);
    });
  });

  return rl;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  startStdioServer();
}
