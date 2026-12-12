export async function fetchJson(url, { method = 'GET', headers = {}, body, timeoutS = 15 } = {}) {
  const res = await fetch(url, {
    method,
    headers: body ? { 'content-type': 'application/json', ...headers } : headers,
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(timeoutS * 1000),
  });
  const text = await res.text();
  let json;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    throw new Error(`${method} ${redact(url)} → ${res.status}, non-JSON body: ${text.slice(0, 120)}`);
  }
  if (!res.ok) {
    const err = new Error(`${method} ${redact(url)} → ${res.status}: ${JSON.stringify(json).slice(0, 200)}`);
    err.status = res.status;
    err.body = json;
    throw err;
  }
  return json;
}

// Keep tokens and passwords out of logs.
export const redact = (url) => String(url).replace(/([?&](?:t|s|p|api_key|auth)=)[^&]+/g, '$1***');
