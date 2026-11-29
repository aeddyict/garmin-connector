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

test('every additional Personal API tool uses its documented Garmin endpoint', async () => {
  const date = { calendar_date: '2026-11-21' };
  const range = { start_date: '2026-11-20', end_date: '2026-11-21' };
  const days = '/2026-11-20/2026-11-21';
  const cases = {
    garmin_activity_types: [{}, '/activity-service/activity/activityTypes/simple'],
    garmin_activity_workouts: [{ activity_id: 42 }, '/activity-service/activity/42/workouts'],
    garmin_steps: [range, '/usersummary-service/stats/steps/daily' + days],
    garmin_stress: [range, '/usersummary-service/stats/stress/daily' + days],
    garmin_hydration: [range, '/usersummary-service/stats/hydration/daily' + days],
    garmin_daily_summaries: [range, '/usersummary-service/v2/dailysummaries?startDate=2026-11-20&endDate=2026-11-21'],
    garmin_sleep_detail: [date, '/sleep-service/sleep/dailySleep?date=2026-11-21'],
    garmin_hrv_detail: [date, '/hrv-service/hrv/2026-11-21'],
    garmin_heart_rate: [date, '/wellness-service/wellness/dailyHeartRate?date=2026-11-21'],
    garmin_heart_rate_zones: [{}, '/biometric-service/heartRateZones/v2'],
    garmin_spo2: [date, '/wellness-service/wellness/daily/spo2acclimation/2026-11-21'],
    garmin_fitness_age: [date, '/fitnessage-service/fitnessage/v2/2026-11-21'],
    garmin_vo2_max: [{ ...range, sports: ['cycling', 'running'] }, '/metrics-service/metrics/maxmet/daily' + days + '?sport=cycling&sport=running'],
    garmin_wellness_activities: [range, '/wellnessactivity-service/activity/summary/range' + days],
    garmin_weight: [{ ...range, include_all: true }, '/weight-service/weight/range' + days + '?includeAll=true'],
    garmin_weight_measurements: [range, '/weight-service/weight/all' + days],
    garmin_weight_goals: [range, '/goal-service/goal/user/effective/weightgoal' + days],
    garmin_nutrition: [date, '/nutrition-service/food/logs/2026-11-21'],
    garmin_profile: [{}, '/userprofile-service/userprofile/settings'],
    garmin_menstrual_cycle: [date, '/periodichealth-service/menstrualcycle/summary/2026-11-21'],
    garmin_menstrual_day: [{ ...date, today_date: '2026-11-30' }, '/periodichealth-service/menstrualcycle/dayview/2026-11-21?todayDate=2026-11-30'],
  };
  for (const [name, [args, path]] of Object.entries(cases)) {
    const client = { async get(actual) { assert.equal(actual, path); return { verified: true }; } };
    assert.deepEqual(await invoke(client, name, args), { verified: true });
  }
});

test('offers an original activity ZIP link without sending the file to the model', async () => {
  const { downloadActivity } = await import('./downloads.mjs');
  const client = { async get(path, binary) {
    assert.equal(path, '/download-service/files/activity/42');
    assert.equal(binary, true);
    return fitZip();
  } };
  const result = await callTool(client, {
    name: 'garmin_download_activity', arguments: { activity_id: 42 },
  }, { downloadOrigin: 'https://private.example' });
  assert.deepEqual(JSON.parse(result.content[0].text).data, {
    activityId: 42, downloadUrl: 'https://private.example/downloads/42',
  });
  const response = await downloadActivity(client, '42');
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.match(response.headers.get('content-disposition'), /attachment;.*42\.zip/);
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), fitZip());
});
