import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deflateRawSync } from 'node:zlib';
import { callTool } from './tools.mjs';

const invoke = async (client, name, args) => {
  const result = await callTool(client, { name, arguments: args });
  assert.equal(result.isError, undefined, result.content[0].text);
  return JSON.parse(result.content[0].text).data;
};

test('splits a full year into nonoverlapping windows and reads additional pages', async () => {
  const pages = [];
  const row = id => ({
    activityId: id, startTimeLocal: '2026-03-24 12:00:00', activityType: { typeKey: 'road_biking' },
    distance: 5000, elapsedDuration: 901, movingDuration: 900, elevationGain: 20,
  });
  const client = { async get(path) {
    const q = new URL(path, 'https://garmin.example').searchParams;
    const offset = Number(q.get('start'));
    const start = q.get('startDate');
    pages.push([start, q.get('endDate'), offset]);
    if (start === '2026-01-01') return offset === 0
      ? Array.from({ length: 25 }, (_, idx) => row(idx + 1)) : [row(26)];
    // A boundary duplicate must not inflate totals.
    return start === '2026-04-01' ? [row(26)] : [];
  } };
  const data = await invoke(client, 'garmin_activity_history', {
    start_date: '2026-01-01', end_date: '2026-12-31', include_activities: true,
  });
  assert.deepEqual(pages, [
    ['2026-01-01', '2026-03-31', 0], ['2026-01-01', '2026-03-31', 25],
    ['2026-04-01', '2026-06-29', 0], ['2026-06-30', '2026-09-27', 0],
    ['2026-09-28', '2026-12-26', 0], ['2026-12-27', '2026-12-31', 0],
  ]);
  assert.equal(data.totals.activityCount, 26);
  assert.equal(data.totals.distanceMetres, 130000);
  assert.equal(data.totals.coverage.movingSeconds, 26);
  assert.equal(data.bySport.road_biking.elevationGainMetres, 520);
  assert.equal(data.activities.length, 26);
});

function fitZip() {
  const definition = Buffer.from([0x40, 0, 0, 19, 0, 4, 9, 4, 0x86, 15, 1, 2, 17, 1, 2, 19, 2, 0x84]);
  const data = Buffer.alloc(9);
  data.writeUInt32LE(510000, 1);
  data[5] = 137;
  data[6] = 88;
  data.writeUInt16LE(196, 7);
  const header = Buffer.alloc(12);
  header[0] = 12;
  header.writeUInt32LE(definition.length + data.length, 4);
  header.write('.FIT', 8);
  const fit = Buffer.concat([header, definition, data]);
  const compressed = deflateRawSync(fit);
  const name = Buffer.from('ride.fit');
  const local = Buffer.alloc(30);
  const directory = Buffer.alloc(46);
  const end = Buffer.alloc(22);
  local.writeUInt32LE(0x04034b50);
  local.writeUInt16LE(8, 8);
  local.writeUInt16LE(name.length, 26);
  directory.writeUInt32LE(0x02014b50);
  directory.writeUInt16LE(8, 10);
  directory.writeUInt32LE(compressed.length, 20);
  directory.writeUInt32LE(fit.length, 24);
  directory.writeUInt16LE(name.length, 28);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(directory.length + name.length, 12);
  end.writeUInt32LE(local.length + name.length + compressed.length, 16);
  return Buffer.concat([local, name, compressed, directory, name, end]);
}

test('returns recorded lap metrics from FIT without exposing position data or the file', async () => {
  const calls = [];
  const client = { async get(path, binary) {
    calls.push([path, binary]);
    if (binary) return fitZip();
    return { activityName: 'Test ride', summaryDTO: { averageHR: 145, startLatitude: -33, averagePower: 200 } };
  } };
  const data = await invoke(client, 'garmin_activity_details', { activity_id: 42 });
  assert.deepEqual(calls, [
    ['/activity-service/activity/42', undefined], ['/download-service/files/activity/42', true],
  ]);
  assert.deepEqual(data.summary, { activityName: "Test ride", averageHR: 145, averagePower: 200 });
  assert.deepEqual(data.laps, [{ lap: 1, distance: 5100, averageHR: 137, averageCadence: 88, averagePower: 196 }]);
});
