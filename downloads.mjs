import { GarminError } from './garmin.mjs';

export const downloadRoute = /^\/downloads\/([1-9]\d{0,15})$/;

export async function downloadActivity(client, activityId) {
  const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
  if (!Number.isSafeInteger(Number(activityId))) return new Response('Invalid activity ID.', { status: 400, headers });
  try {
    const bytes = await client.get(`/download-service/files/activity/${activityId}`, true);
    if (!bytes || bytes[0] !== 0x50 || bytes[1] !== 0x4b) {
      return new Response('Garmin did not return a ZIP archive.', { status: 502, headers });
    }
    return new Response(bytes, { headers: {
      ...headers,
      'Content-Type': 'application/zip',
      'Content-Disposition': `attachment; filename="garmin-activity-${activityId}.zip"`,
    } });
  } catch (error) {
    const status = error instanceof GarminError && error.status === 404 ? 404 : 502;
    const message = error instanceof GarminError ? error.message : 'Garmin download is unavailable.';
    return new Response(message, { status, headers });
  }
}
