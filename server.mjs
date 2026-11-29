import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { createGarminClient } from './garmin.mjs';
import { callTool, isObject, toolList } from './tools.mjs';
import { downloadActivity, downloadRoute } from './downloads.mjs';

const serverInfo = { name: 'garmin-personal', version: '1.0.0' };
const legacyVersions = ['2025-11-25', '2025-06-18', '2025-03-26'];
const currentVersion = '2026-07-28';
const versions = [currentVersion, ...legacyVersions];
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
    const download = downloadRoute.exec(req.url);
    if (download && req.method === 'GET') {
      const file = await downloadActivity(client, download[1]);
      res.writeHead(file.status, Object.fromEntries(file.headers));
      res.end(Buffer.from(await file.arrayBuffer()));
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
        result = await callTool(client, params, { downloadOrigin: `http://127.0.0.1:${res.socket.localPort}` });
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
