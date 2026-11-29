import { readLimitedBytes } from './fit-laps.mjs';

const baseUrl = 'https://personal.connectapi.garmin.com';
const tokenPath = '/personalapitoken-service/personal-api/personal-api-key/token';

export class GarminError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function createGarminClient(apiKey, fetchRequest = (url, options) => fetch(url, options)) {
  const key = apiKey?.trim();
  if (!key) throw new Error('Set GARMIN_PERSONAL_API_KEY on the connector host.');

  let cachedToken;

  async function request(path, authorization, method = 'GET', binary = false) {
    let response;
    try {
      response = await fetchRequest(new URL(path, baseUrl), {
        method,
        headers: { authorization, accept: method === 'POST' ? '*/*' : binary ? 'application/zip, application/x-zip-compressed, application/octet-stream' : 'application/json' },
        redirect: 'manual',
        signal: AbortSignal.timeout(15_000),
      });
    } catch (error) {
      // Runtime errors can contain request details. Return only a fixed category.
      const detail = error instanceof Error ? error.message : '';
      if (/byte.?string|header.*(invalid|character)|invalid.*header/i.test(detail)) {
        throw new GarminError(0, 'The Garmin credential contains characters that cannot be sent in an HTTP header.');
      }
      if (/not allowed|disallowed|denied|blocked|forbidden/i.test(detail)) {
        throw new GarminError(0, 'The Site runtime refused the outbound Garmin request.');
      }
      if (/timeout|timed out|abort/i.test(detail)) {
        throw new GarminError(0, 'The request to Garmin timed out.');
      }
      if (/illegal invocation|not a function|not implemented/i.test(detail)) {
        throw new GarminError(0, 'The Site runtime could not start the Garmin request.');
      }
      throw new GarminError(0, 'The Site could not establish a connection to Garmin.');
    }

    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      const message = response.status === 429
        ? 'Garmin is rate limiting requests. Try again later.'
        : `Garmin returned HTTP ${response.status}.`;
      throw new GarminError(response.status, message);
    }

    try {
      if (method === 'POST') return await response.text();
      if (response.status === 204) return null;
      if (binary) return await readLimitedBytes(response.body);
      const text = await response.text();
      return text.trim() ? JSON.parse(text) : null;
    } catch {
      throw new GarminError(0, 'Garmin returned an unreadable response.');
    }
  }

  async function exchangeToken() {
    const value = (await request(tokenPath, `ApiKey ${key}`, 'POST')).trim();
    try {
      const encodedClaims = value.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
      const claims = JSON.parse(atob(encodedClaims));
      const expiresAt = Number(claims.exp) * 1000;
      if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) throw new Error();
      return { value, expiresAt };
    } catch {
      throw new GarminError(0, 'Garmin returned an invalid or expired access token.');
    }
  }

  async function getToken() {
    if (cachedToken?.expiresAt > Date.now() + 60_000) return cachedToken;
    // Workers cannot share an in-flight network request across invocations.
    cachedToken = await exchangeToken();
    return cachedToken;
  }

  return {
    async get(path, binary = false) {
      const token = await getToken();
      try {
        return await request(path, `Bearer ${token.value}`, 'GET', binary);
      } catch (error) {
        if (error.status !== 401) throw error;
        if (cachedToken === token) cachedToken = undefined;
        const renewed = await getToken();
        return request(path, `Bearer ${renewed.value}`, 'GET', binary);
      }
    },
  };
}
