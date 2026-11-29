import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { createGarminClient, GarminError } from './garmin.mjs';

const serverInfo = { name: 'garmin-personal', version: '1.0.0' };
const legacyVersions = ['2025-11-25', '2025-06-18', '2025-03-26'];
const currentVersion = '2026-07-28';
const versions = [currentVersion, ...legacyVersions];
const dates = {
  start_date: { type: 'string', format: 'date', description: 'First Garmin calendar date, YYYY-MM-DD.' },
  end_date: { type: 'string', format: 'date', description: 'Last Garmin calendar date, inclusive.' },
};

const activityProperties = {
  ...dates,
  offset: { type: 'integer', minimum: 0, maximum: 10_000, description: 'Zero-based start position. Defaults to 0.' },
  limit: { type: 'integer', minimum: 1, maximum: 25, description: 'Activities per page. Defaults to 10.' },
};

const activityFields = [
  'activityId', 'activityName', 'activityType', 'startTimeLocal', 'distance',
  'duration', 'movingDuration', 'elevationGain', 'averageSpeed', 'averageHR', 'maxHR',
];

const tools = {
  garmin_activities: {
    description: 'Read recent Garmin activity summaries. Distances are in metres, durations in seconds and speed in metres per second.',
    properties: activityProperties,
    required: [],
    path(args) {
      const query = new URLSearchParams({ start: args.offset ?? 0, limit: args.limit ?? 10 });
      if (args.start_date) {
        query.set('startDate', args.start_date);
        query.set('endDate', args.end_date);
      }
      return `/activitylist-service/activities/search/activities?${query}`;
    },
    select(data, args) {
      if (data === null) return [];
      if (!Array.isArray(data)) throw new GarminError(0, 'Garmin returned an unexpected activity response.');
      return data.slice(0, args.limit ?? 10).map(item =>
        Object.fromEntries(activityFields.filter(key => Object.hasOwn(item, key)).map(key => [key, item[key]])));
    },
  },
  garmin_sleep: {
    description: 'Read daily Garmin sleep summaries over up to 14 inclusive calendar dates.',
    path: args => `/sleep-service/sleep/dailySleepSummariesByDate?${dateQuery(args)}`,
  },
  garmin_hrv: {
    description: 'Read daily Garmin heart rate variability summaries over up to 14 inclusive calendar dates.',
    path: args => `/hrv-service/hrv/daily/${args.start_date}/${args.end_date}`,
  },
  garmin_body_battery: {
    description: 'Read daily Garmin Body Battery reports over up to 14 inclusive calendar dates.',
    path: args => `/wellness-service/wellness/bodyBattery/reports/daily?${dateQuery(args)}`,
  },
};

function dateQuery(args) {
  return new URLSearchParams({ startDate: args.start_date, endDate: args.end_date });
}

const toolList = Object.entries(tools).map(([name, tool]) => ({
  name,
  description: tool.description,
  inputSchema: {
    type: 'object',
    additionalProperties: false,
    properties: tool.properties ?? dates,
    required: tool.required ?? Object.keys(dates),
  },
  annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
}));

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function dateMillis(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return NaN;
  const ms = Date.parse(value);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value ? ms : NaN;
}

function validate(tool, args) {
  if (!isObject(args)) return 'Arguments must be an object.';
  const properties = tool.properties ?? dates;
  if (Object.keys(args).some(key => !Object.hasOwn(properties, key))) return 'Unexpected tool argument.';
  for (const [field, schema] of Object.entries(properties)) {
    if (schema.type !== 'integer' || !Object.hasOwn(args, field)) continue;
    const value = args[field];
    if (!Number.isInteger(value) || value < schema.minimum || value > schema.maximum) {
      return `${field} must be an integer between ${schema.minimum} and ${schema.maximum}.`;
    }
  }
  const hasDate = Object.hasOwn(args, 'start_date') || Object.hasOwn(args, 'end_date');
  if (!hasDate && tool.required?.length === 0) return;
  const start = dateMillis(args.start_date);
  const end = dateMillis(args.end_date);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) {
    return 'Provide valid start_date and end_date in YYYY-MM-DD order.';
  }
  const maxDays = tool.properties ? 90 : 14;
  if ((end - start) / 86_400_000 >= maxDays) return `The range may include at most ${maxDays} dates.`;
}

function errorResult(text) {
  return { isError: true, content: [{ type: 'text', text }] };
}

async function callTool(client, params) {
  const name = params?.name;
  if (typeof name !== 'string' || !Object.hasOwn(tools, name)) return errorResult('Unknown Garmin tool.');
  const tool = tools[name];
  const args = params.arguments === undefined ? {} : params.arguments;
  const error = validate(tool, args);
  if (error) return errorResult(error);
  try {
    const payload = await client.get(tool.path(args));
    const data = tool.select ? tool.select(payload, args) : payload;
    const text = JSON.stringify({ data });
    if (Buffer.byteLength(text) > 128 * 1024) return errorResult('Response is too large. Request fewer dates or activities.');
    return { content: [{ type: 'text', text }] };
  } catch (error) {
    return errorResult(error instanceof GarminError ? error.message : 'The Garmin request could not be completed.');
  }
}

async function readMessage(req) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > 16_384) {
      req.resume();
      return { status: 413 };
    }
    chunks.push(chunk);
  }
  try {
    return { message: JSON.parse(Buffer.concat(chunks).toString('utf8')) };
  } catch {
    return { status: 400 };
  }
}

export function createMcpServer(client) {
  return createServer({ requestTimeout: 30_000, headersTimeout: 10_000 }, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const json = (status, body) => {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(body));
    };
    const rpcError = (status, id, code, message) => json(status, { jsonrpc: '2.0', id, error: { code, message } });

    const allowedHosts = new Set([`127.0.0.1:${res.socket.localPort}`, `localhost:${res.socket.localPort}`]);
    if (req.headers.origin || !allowedHosts.has(req.headers.host)) {
      res.writeHead(403).end();
      return;
    }
    if (req.url !== '/mcp') {
      res.writeHead(404).end();
      return;
    }
    if (req.method !== 'POST') {
      res.writeHead(405, { Allow: 'POST' }).end();
      return;
    }
    const version = req.headers['mcp-protocol-version'];
    if (version && !versions.includes(version)) {
      rpcError(400, null, -32600, 'Unsupported MCP protocol version.');
      return;
    }
    if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
      res.writeHead(415).end();
      return;
    }

    let body;
    try {
      body = await readMessage(req);
    } catch {
      res.destroy();
      return;
    }
    if (body.status) {
      rpcError(body.status, null, -32700, body.status === 413 ? 'Request too large.' : 'Invalid JSON.');
      return;
    }
    const message = body.message;
    if (!isObject(message) || message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
      rpcError(400, null, -32600, 'Invalid JSON-RPC request.');
      return;
    }
    const { id, method, params } = message;
    if (id === undefined) {
      res.writeHead(202).end();
      return;
    }
    if (typeof id !== 'string' && !Number.isInteger(id)) {
      rpcError(400, null, -32600, 'Invalid request ID.');
      return;
    }

    let result;
    switch (method) {
      case 'initialize':
        result = {
          protocolVersion: legacyVersions.includes(params?.protocolVersion) ? params.protocolVersion : legacyVersions[0],
          serverInfo,
          capabilities: { tools: {} },
        };
        break;
      case 'server/discover':
        result = { supportedVersions: versions, capabilities: { tools: {} } };
        break;
      case 'ping':
        result = {};
        break;
      case 'tools/list':
        result = { tools: toolList };
        break;
      case 'tools/call':
        result = await callTool(client, params);
        break;
      default:
        rpcError(200, id, -32601, 'Method not found.');
        return;
    }
    if (version === currentVersion || method === 'server/discover') {
      res.setHeader('MCP-Protocol-Version', currentVersion);
      result._meta = { 'io.modelcontextprotocol/serverInfo': serverInfo };
    }
    json(200, { jsonrpc: '2.0', id, result });
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const port = Number(process.env.GARMIN_MCP_PORT ?? 8787);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new Error('GARMIN_MCP_PORT must be a valid port.');
  const server = createMcpServer(createGarminClient(process.env.GARMIN_PERSONAL_API_KEY));
  server.listen(port, '127.0.0.1', () => console.log(`Garmin MCP listening at http://127.0.0.1:${port}/mcp`));
}
