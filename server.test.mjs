import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { createGarminClient } from './garmin.mjs';
import { createMcpServer } from './server.mjs';

const dateRange = { start_date: '2026-11-15', end_date: '2026-11-16' };
const body = Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 })).toString('base64url');
const mockToken = `header.${body}.signature`;

async function start(t, client) {
  const server = createMcpServer(client);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}/mcp`;
  return (method, params, { id = 1, headers = {} } = {}) => fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers },
    body: JSON.stringify({ jsonrpc: '2.0', id: id === false ? undefined : id, method, params }),
  });
}

test('discovers tools and reads all four Garmin datasets with one token', async t => {
  const calls = [];
  const client = createGarminClient('synthetic-key', async (url, options) => {
    assert.equal(url.origin, 'https://personal.connectapi.garmin.com');
    calls.push(url.pathname + url.search);
    if (options.method === 'POST') {
      assert.equal(options.headers.authorization, 'ApiKey synthetic-key');
      return new Response(mockToken);
    }
    assert.equal(options.headers.authorization, `Bearer ${mockToken}`);
    return Response.json([{ activityId: 3, averageHR: 130, startLatitude: 12 }]);
  });
  const rpc = await start(t, client);
  const initial = await (await rpc('initialize', { protocolVersion: '2025-11-25' })).json();
  assert.equal(initial.result.protocolVersion, '2025-11-25');
  const discovery = await (await rpc('server/discover')).json();
  assert.ok(discovery.result.supportedVersions.includes('2026-07-28'));
  assert.equal((await rpc('notifications/initialized', {}, { id: false })).status, 202);
  const listed = await (await rpc('tools/list')).json();
  assert.equal(listed.result.tools.length, 28);
  assert.ok(listed.result.tools.every(tool => tool.annotations.readOnlyHint));
  const results = await Promise.all(listed.result.tools.filter(tool => ['garmin_activities', 'garmin_sleep', 'garmin_hrv', 'garmin_body_battery'].includes(tool.name)).map(async ({ name }) => {
    const response = await rpc('tools/call', { name, arguments: dateRange });
    const { result } = await response.json();
    assert.equal(result.isError, undefined);
    return JSON.parse(result.content[0].text).data;
  }));
  assert.deepEqual(results[0], [{ activityId: 3, averageHR: 130 }]);
  assert.deepEqual(calls.slice(1).sort(), [
    '/activitylist-service/activities/search/activities?start=0&limit=10&startDate=2026-11-15&endDate=2026-11-16',
    '/hrv-service/hrv/daily/2026-11-15/2026-11-16',
    '/sleep-service/sleep/dailySleepSummariesByDate?startDate=2026-11-15&endDate=2026-11-16',
    '/wellness-service/wellness/bodyBattery/reports/daily?startDate=2026-11-15&endDate=2026-11-16',
  ]);
  assert.equal(calls[0], '/personalapitoken-service/personal-api/personal-api-key/token');
});

test('blocks malformed inputs and browser-origin requests before reaching Garmin', async t => {
  const rpc = await start(t, { get() { assert.fail('Garmin should not be called'); } });
  assert.equal((await rpc('tools/list', {}, { headers: { origin: 'https://example.com' } })).status, 403);
  const invalid = [
    { name: 'garmin_hrv', arguments: { ...dateRange, start_date: '2026-02-30' } },
    { name: 'garmin_sleep', arguments: { ...dateRange, start_date: '2026-10-01' } },
    { name: 'garmin_activities', arguments: { limit: 100 } },
    { name: 'constructor', arguments: {} },
  ];
  for (const args of invalid) {
    assert.equal((await (await rpc('tools/call', args)).json()).result.isError, true);
  }
});

test('refreshes a rejected token once and keeps upstream error content private', async t => {
  let exchanges = 0;
  let requests = 0;
  const client = createGarminClient('synthetic-key', async (_url, options) => {
    if (options.method === 'POST') {
      exchanges++;
      return new Response(mockToken);
    }
    requests++;
    return requests === 1
      ? new Response('private upstream content', { status: 401 })
      : new Response('private upstream content', { status: 429 });
  });
  const rpc = await start(t, client);
  const reply = await (await rpc('tools/call', { name: 'garmin_activities' })).text();
  assert.match(reply, /rate limiting/);
  assert.doesNotMatch(reply, /private upstream content|synthetic-key/);
  assert.equal(exchanges, 2);
  assert.equal(requests, 2);
});
