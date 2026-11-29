const baseUrl = 'https://personal.connectapi.garmin.com';
const tokenPath = '/personalapitoken-service/personal-api/personal-api-key/token';

export class GarminError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function createGarminClient(apiKey, fetchRequest = fetch) {
  if (!apiKey?.trim()) throw new Error('Set GARMIN_PERSONAL_API_KEY on the connector host.');

  let cachedToken;
  let pendingExchange;

  async function request(path, authorization, method = 'GET') {
    let response;
    try {
      response = await fetchRequest(new URL(path, baseUrl), {
        method,
        headers: { authorization, accept: method === 'POST' ? '*/*' : 'application/json' },
        redirect: 'error',
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      throw new GarminError(0, 'Garmin did not respond. Check connectivity and try again.');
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
      return response.status === 204 ? null : await response.json();
    } catch {
      throw new GarminError(0, 'Garmin returned an unreadable response.');
    }
  }

  async function exchangeToken() {
    const value = (await request(tokenPath, `ApiKey ${apiKey.trim()}`, 'POST')).trim();
    try {
      const claims = JSON.parse(Buffer.from(value.split('.')[1], 'base64url').toString());
      const expiresAt = Number(claims.exp) * 1000;
      if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) throw new Error();
      return { value, expiresAt };
    } catch {
      throw new GarminError(0, 'Garmin returned an invalid or expired access token.');
    }
  }

  async function getToken() {
    if (cachedToken?.expiresAt > Date.now() + 60_000) return cachedToken;
    pendingExchange ??= exchangeToken().then(token => {
      cachedToken = token;
      return token;
    }).finally(() => { pendingExchange = undefined; });
    return pendingExchange;
  }

  return {
    async get(path) {
      const token = await getToken();
      try {
        return await request(path, `Bearer ${token.value}`);
      } catch (error) {
        if (error.status !== 401) throw error;
        if (cachedToken === token) cachedToken = undefined;
        const renewed = await getToken();
        return request(path, `Bearer ${renewed.value}`);
      }
    },
  };
}
