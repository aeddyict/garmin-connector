import { GarminError } from './garmin.mjs';
import { readFitLaps } from './fit-laps.mjs';
import { activityId, dateQuery, dates, personalTools } from './personal-api.mjs';

const dayMs = 86_400_000;
const pageSize = 25;
const activityType = { type: 'string', minLength: 1, maxLength: 80 };

const activityProperties = {
  ...dates,
  activity_type: activityType,
  activity_sub_type: activityType,
  offset: { type: 'integer', minimum: 0, maximum: 10_000, description: 'Zero-based start position. Defaults to 0.' },
  limit: { type: 'integer', minimum: 1, maximum: 25, description: 'Activities per page. Defaults to 10.' },
};

const activityFields = [
  'activityId', 'activityName', 'activityType', 'startTimeLocal', 'distance',
  'duration', 'movingDuration', 'elapsedDuration', 'elevationGain', 'elevationLoss',
  'averageSpeed', 'maxSpeed', 'averageHR', 'maxHR', 'averagePower', 'maxPower',
  'normalizedPower', 'normPower', 'averageCadence', 'maxCadence', 'averageBikingCadenceInRevPerMinute',
  'maxBikingCadenceInRevPerMinute', 'averageBikeCadence', 'maxBikeCadence',
  'averageRunCadence', 'maxRunCadence', 'calories',
];

const tools = {
  garmin_activities: {
    description: 'Read recent Garmin activity summaries. Distances are in metres, durations in seconds and speed in metres per second.',
    properties: activityProperties,
    required: [],
    maxDays: 90,
    path(args) {
      const query = new URLSearchParams({ start: args.offset ?? 0, limit: args.limit ?? 10 });
      if (args.start_date) query.set('startDate', args.start_date);
      if (args.end_date) query.set('endDate', args.end_date);
      if (args.activity_type) query.set('activityType', args.activity_type);
      if (args.activity_sub_type) query.set('activitySubType', args.activity_sub_type);
      return `/activitylist-service/activities/search/activities?${query}`;
    },
    select(data, args) {
      if (data === null) return [];
      if (!Array.isArray(data)) throw new GarminError(0, 'Garmin returned an unexpected activity response.');
      return data.slice(0, args.limit ?? 10).map(item => pick(item, activityFields));
    },
  },
  garmin_activity_details: {
    description: 'Read activity totals, available power, cadence and heart rate, and recorded lap splits. Units are metres, seconds, metres per second, watts and beats per minute unless indicated.',
    properties: {
      activity_id: activityId,
      include_laps: { type: 'boolean', description: 'Read recorded FIT laps if Garmin detail omits them. Defaults to true.' },
    },
    required: ['activity_id'],
    run: activityDetails,
  },
  garmin_activity_history: {
    description: 'Summarise up to 366 inclusive dates in one call, automatically splitting date ranges and paging results. Returns totals, monthly and sport breakdowns, and the five longest and hilliest activities.',
    properties: {
      ...dates,
      activity_type: activityType,
      activity_sub_type: activityType,
      include_activities: { type: 'boolean', description: 'Include individual activity summaries. Defaults to false.' },
    },
    required: Object.keys(dates),
    maxDays: 366,
    run: activityHistory,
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
    properties: { ...dates, chunks: { type: 'integer', minimum: 1, maximum: 1440, description: 'Intervals per day for intraday lows and highs.' } },
    path(args) {
      const query = dateQuery(args);
      if (args.chunks !== undefined) query.set('chunks', args.chunks);
      return `/wellness-service/wellness/bodyBattery/reports/daily?${query}`;
    },
  },
  ...personalTools,
};

export const toolList = Object.entries(tools).map(([name, tool]) => ({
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

export function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function dateMillis(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return NaN;
  const ms = Date.parse(value);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value ? ms : NaN;
}

function validField(value, schema) {
  switch (schema.type) {
    case 'boolean': return typeof value === 'boolean';
    case 'integer': return Number.isSafeInteger(value) && value >= schema.minimum && value <= schema.maximum;
    case 'string':
      return typeof value === 'string' && (schema.format === 'date'
        ? Number.isFinite(dateMillis(value))
        : value.trim().length >= schema.minLength && value.length <= schema.maxLength);
    case 'array': return Array.isArray(value) && value.length <= schema.maxItems && value.every(item => validField(item, schema.items));
    default: return false;
  }
}

function validate(tool, args) {
  if (!isObject(args)) return 'Arguments must be an object.';
  const properties = tool.properties ?? dates;
  if (Object.keys(args).some(key => !Object.hasOwn(properties, key))) return 'Unexpected tool argument.';
  for (const key of tool.required ?? Object.keys(dates)) {
    if (!Object.hasOwn(args, key)) return `Missing required argument ${key}.`;
  }
  for (const [field, schema] of Object.entries(properties)) {
    if (!Object.hasOwn(args, field)) continue;
    if (!validField(args[field], schema)) return `Invalid ${field}. Follow its input schema.`;
  }
  if (!Object.hasOwn(properties, 'start_date')) return;
  if (!args.start_date || !args.end_date) return;
  const start = dateMillis(args.start_date);
  const end = dateMillis(args.end_date);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) {
    return 'Provide valid start_date and end_date in YYYY-MM-DD order.';
  }
  const maxDays = tool.maxDays ?? 14;
  if ((end - start) / dayMs >= maxDays) return `The range may include at most ${maxDays} dates.`;
}

export function errorResult(text) {
  return { isError: true, content: [{ type: 'text', text }] };
}

export async function callTool(client, params, context) {
  const name = params?.name;
  if (typeof name !== 'string' || !Object.hasOwn(tools, name)) return errorResult('Unknown Garmin tool.');
  const tool = tools[name];
  const args = params.arguments === undefined ? {} : params.arguments;
  const error = validate(tool, args);
  if (error) return errorResult(error);
  try {
    let data;
    if (tool.run) {
      data = await tool.run(client, args, context);
    } else {
      const payload = await client.get(tool.path(args));
      data = tool.select ? tool.select(payload, args) : payload;
    }
    const text = JSON.stringify({ data });
    if (new TextEncoder().encode(text).byteLength > 128 * 1024) return errorResult('Response is too large. Request fewer dates or activities.');
    return { content: [{ type: 'text', text }] };
  } catch (error) {
    return errorResult(error instanceof GarminError ? error.message : 'The Garmin request could not be completed.');
  }
}

function pick(data, fields) {
  if (!isObject(data)) return {};
  return Object.fromEntries(fields.filter(key => data[key] != null).map(key => [key, data[key]]));
}

async function activityDetails(client, args) {
  const id = args.activity_id;
  const data = await client.get(`/activity-service/activity/${id}`);
  if (data === null) return null;
  if (!isObject(data)) throw new GarminError(0, 'Garmin returned an unexpected activity detail response.');
  const splitFields = [...activityFields, 'lapIndex', 'splitType', 'messageIndex', 'totalDistance', 'totalTimerTime',
    'totalMovingTime', 'totalAscent', 'averageHeartRate', 'maximumHeartRate', 'splitCount', 'startTimeLocal'];
  const result = {
    activityId: id,
    ...pick(data, ['activityName', 'activityType', 'activityTypeDTO']),
    summary: { ...pick(data, activityFields), ...pick(data.summaryDTO, activityFields) },
    splitSummaries: (Array.isArray(data.splitSummaries) ? data.splitSummaries : []).map(split => pick(split, splitFields)),
  };

  if (args.include_laps !== false) {
    if (Array.isArray(data.lapDTOs) && data.lapDTOs.length) {
      result.laps = data.lapDTOs.map((lap, index) => ({ lap: index + 1, ...pick(lap, splitFields) }));
    } else {
      try {
        const bytes = await client.get(`/download-service/files/activity/${id}`, true);
        result.laps = bytes ? (await readFitLaps(bytes)) ?? [] : [];
        if (!result.laps.length) result.lapNote = 'No recorded FIT laps were returned.';
      } catch (error) {
        result.lapNote = error instanceof GarminError
          ? `Recorded laps unavailable. ${error.message}`
          : 'Recorded laps unavailable. The activity archive could not be read.';
      }
    }
  }
  return result;
}

function totals(rows) {
  const output = { activityCount: rows.length, distanceMetres: 0, movingSeconds: 0, elapsedSeconds: 0, elevationGainMetres: 0 };
  const metrics = [['distanceMetres', 'distance'], ['movingSeconds', 'movingDuration'],
    ['elapsedSeconds', 'elapsedDuration'], ['elevationGainMetres', 'elevationGain']];
  for (const row of rows) {
    for (const [target, source] of metrics) {
      if (Number.isFinite(row[source])) output[target] += row[source];
    }
  }
  // Report coverage so absent metrics are distinguishable from measured zero.
  output.coverage = Object.fromEntries(metrics.map(([target, source]) => [target, rows.filter(row => Number.isFinite(row[source])).length]));
  return output;
}

function breakdown(rows, key) {
  return Object.fromEntries(Object.entries(Object.groupBy(rows, key)).map(([group, records]) => [group, totals(records)]));
}

async function activityHistory(client, args) {
  const start = dateMillis(args.start_date);
  const end = dateMillis(args.end_date);
  const results = new Map();
  let requests = 0;
  for (let first = start; first <= end; first += 90 * dayMs) {
    const last = Math.min(first + 89 * dayMs, end);
    const window = {
      start_date: new Date(first).toISOString().slice(0, 10),
      end_date: new Date(last).toISOString().slice(0, 10),
      limit: pageSize,
      activity_type: args.activity_type,
      activity_sub_type: args.activity_sub_type,
    };
    const seenInWindow = new Set();
    for (let offset = 0; ; offset += pageSize) {
      if (++requests > 36) throw new GarminError(0, 'This range has too many activity pages for one call. Select a shorter range.');
      const page = await client.get(tools.garmin_activities.path({ ...window, offset }));
      if (page === null || (Array.isArray(page) && !page.length)) break;
      if (!Array.isArray(page)) throw new GarminError(0, 'Garmin returned an unexpected activity page.');
      let newCount = 0;
      for (const item of page) {
        if (!Number.isSafeInteger(item?.activityId)) throw new GarminError(0, 'Garmin returned an activity without a usable ID.');
        if (!seenInWindow.has(item.activityId)) newCount++;
        seenInWindow.add(item.activityId);
        results.set(item.activityId, pick(item, activityFields));
      }
      if (!newCount) throw new GarminError(0, 'Garmin repeated an activity page. Select a shorter range.');
      if (page.length < pageSize) break;
    }
  }
  const rows = [...results.values()].sort((a, b) => (a.startTimeLocal ?? '').localeCompare(b.startTimeLocal ?? ''));
  const top = field => rows.filter(row => Number.isFinite(row[field])).sort((a, b) => b[field] - a[field]).slice(0, 5);
  const result = {
    startDate: args.start_date, endDate: args.end_date,
    totals: totals(rows),
    byMonth: breakdown(rows, row => row.startTimeLocal?.slice(0, 7) ?? 'unknown'),
    bySport: breakdown(rows, row => row.activityType?.typeKey ?? 'unknown'),
    longest: top('distance'),
    mostClimbing: top('elevationGain'),
  };
  if (args.include_activities) result.activities = rows;
  return result;
}
