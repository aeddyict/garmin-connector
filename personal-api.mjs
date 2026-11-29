export const dates = {
  start_date: { type: 'string', format: 'date', description: 'First Garmin calendar date, YYYY-MM-DD.' },
  end_date: { type: 'string', format: 'date', description: 'Last Garmin calendar date, inclusive.' },
};

export const activityId = { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER };
const calendarDate = { type: 'string', format: 'date', description: 'Garmin calendar date, YYYY-MM-DD.' };
const dateField = { calendar_date: calendarDate };

const noArgs = (description, path) => ({ description, properties: {}, required: [], path: () => path });
const day = (description, path) => ({
  description, properties: dateField, required: ['calendar_date'], path,
});
const dateRange = (description, path, options = {}) => ({
  description, properties: { ...dates, ...options }, required: Object.keys(dates), maxDays: 28, path,
});
const dayPath = endpoint => a => `${endpoint}/${a.calendar_date}`;
const rangePath = endpoint => a => `${endpoint}/${a.start_date}/${a.end_date}`;

export function dateQuery(args) {
  return new URLSearchParams({ startDate: args.start_date, endDate: args.end_date });
}

export const personalTools = {
  garmin_activity_types: noArgs('List Garmin activity types and subtypes for filtering activities.', '/activity-service/activity/activityTypes/simple'),
  garmin_activity_workouts: {
    description: 'Read the structured workout associated with a recorded activity.',
    properties: { activity_id: activityId },
    required: ['activity_id'],
    path: a => `/activity-service/activity/${a.activity_id}/workouts`,
  },
  garmin_download_activity: {
    description: 'Get a private download link for a recorded activity’s original Garmin ZIP, usually containing a FIT file. The file opens in a signed-in browser.',
    properties: { activity_id: activityId },
    required: ['activity_id'],
    run(_client, args, { downloadOrigin } = {}) {
      if (!downloadOrigin) throw new Error('Activity downloads need an HTTP host.');
      return { activityId: args.activity_id, downloadUrl: new URL(`/downloads/${args.activity_id}`, downloadOrigin).href };
    },
  },
  garmin_steps: dateRange('Read daily step statistics for a date range.', rangePath('/usersummary-service/stats/steps/daily')),
  garmin_stress: dateRange('Read daily stress statistics for a date range.', rangePath('/usersummary-service/stats/stress/daily')),
  garmin_hydration: dateRange('Read daily hydration statistics for a date range.', rangePath('/usersummary-service/stats/hydration/daily')),
  garmin_daily_summaries: dateRange('Read Garmin daily wellness summaries for a date range.',
    a => `/usersummary-service/v2/dailysummaries?${dateQuery(a)}`),
  garmin_sleep_detail: day('Read detailed sleep for a Garmin calendar date.',
    a => `/sleep-service/sleep/dailySleep?${new URLSearchParams({ date: a.calendar_date })}`),
  garmin_hrv_detail: day('Read detailed heart rate variability for one Garmin calendar date.', dayPath('/hrv-service/hrv')),
  garmin_heart_rate: day('Read Garmin daily heart rate statistics and samples.',
    a => `/wellness-service/wellness/dailyHeartRate?${new URLSearchParams({ date: a.calendar_date })}`),
  garmin_heart_rate_zones: noArgs('Read heart rate zones configured in Garmin Connect.', '/biometric-service/heartRateZones/v2'),
  garmin_spo2: day('Read pulse oximetry and acclimation data for a Garmin calendar date.', dayPath('/wellness-service/wellness/daily/spo2acclimation')),
  garmin_fitness_age: day('Read Garmin Fitness Age and its associated metrics for a calendar date.', dayPath('/fitnessage-service/fitnessage/v2')),
  garmin_vo2_max: dateRange('Read daily VO₂ max estimates, optionally filtered by FIT sport names.',
    a => {
      const path = rangePath('/metrics-service/metrics/maxmet/daily')(a);
      const query = new URLSearchParams();
      for (const sport of a.sports ?? []) query.append('sport', sport);
      return query.size ? `${path}?${query}` : path;
    }, { sports: { type: 'array', items: { type: 'string', minLength: 1, maxLength: 80 }, maxItems: 20 } }),
  garmin_wellness_activities: dateRange('Read Garmin wellness activity summaries and available heart rate zone data.',
    rangePath('/wellnessactivity-service/activity/summary/range')),
  garmin_weight: dateRange('Read Garmin weight summaries for a date range, optionally including all weigh-ins.',
    a => {
      const path = rangePath('/weight-service/weight/range')(a);
      return a.include_all === undefined ? path : `${path}?includeAll=${a.include_all}`;
    }, { include_all: { type: 'boolean', description: 'Include all individual weigh-ins.' } }),
  garmin_weight_measurements: dateRange('Read individual Garmin weigh-ins for a date range.',
    rangePath('/weight-service/weight/all')),
  garmin_weight_goals: dateRange('Read weight goals in effect during a date range.', rangePath('/goal-service/goal/user/effective/weightgoal')),
  garmin_nutrition: day('Read Garmin food logs and nutrition data for a calendar date.', dayPath('/nutrition-service/food/logs')),
  garmin_profile: noArgs('Read the signed-in Garmin account’s profile settings, including units and preferences.', '/userprofile-service/userprofile/settings'),
  garmin_menstrual_cycle: day('Read logged Garmin menstrual cycle summary data for a date.', dayPath('/periodichealth-service/menstrualcycle/summary')),
  garmin_menstrual_day: {
    description: 'Read Garmin menstrual day details. Use the current Garmin calendar date as today_date.',
    properties: { ...dateField, today_date: calendarDate },
    required: ['calendar_date', 'today_date'],
    path: a => `/periodichealth-service/menstrualcycle/dayview/${a.calendar_date}?${new URLSearchParams({ todayDate: a.today_date })}`,
  },
};
