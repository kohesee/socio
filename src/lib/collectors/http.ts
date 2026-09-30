/**
 * Polite HTTP for the open collectors.
 *
 * These sources are public services run by people who did not sign up to be a
 * data pipeline's upstream. Every request identifies the project, retries
 * back off rather than hammer, and concurrency is bounded per call site.
 */

const USER_AGENT =
  process.env.COLLECTOR_USER_AGENT ??
  "live-digital-ethnography/0.2 (academic research project)";

export class HttpError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export async function fetchText(
  url: string,
  options: { timeoutMs?: number; retries?: number; accept?: string } = {},
): Promise<string> {
  const { timeoutMs = 30_000, retries = 3, accept = "*/*" } = options;

  let lastError: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (attempt > 0) await sleep(1000 * 2 ** (attempt - 1) + Math.random() * 500);

    try {
      const response = await fetch(url, {
        // An honest agent string. PIB's filter 403s agents that contain a URL or
        // the word "crawler", so the contact goes in the project docs instead.
        headers: { "user-agent": USER_AGENT, accept },
        redirect: "follow",
        signal: AbortSignal.timeout(timeoutMs),
      });

      // Arctic Shift reports an overloaded query as 422 "Timeout. Maybe slow
      // down a bit" rather than 429, so it is retried with backoff too.
      if (response.status === 429 || response.status === 422 || response.status >= 500) {
        lastError = new HttpError(`${url} → ${response.status}`, response.status);
        continue;
      }
      if (!response.ok) {
        // APIs explain a 400 in the body; without it the failure is a bare status.
        const detail = (await response.text().catch(() => "")).slice(0, 200);
        throw new HttpError(`${url} → ${response.status} ${detail}`, response.status);
      }
      return await response.text();
    } catch (error) {
      if (error instanceof HttpError && error.status < 500 && error.status !== 429 && error.status !== 422) throw error;
      lastError = error;
    }
  }

  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

export async function fetchJson<T>(url: string, options: Parameters<typeof fetchText>[1] = {}): Promise<T> {
  const body = await fetchText(url, { accept: "application/json", ...options });
  return JSON.parse(body) as T;
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Map with bounded concurrency, preserving input order in the output. */
export async function mapPool<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;

  async function run(): Promise<void> {
    while (next < items.length) {
      const index = next++;
      out[index] = await worker(items[index], index);
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, run));
  return out;
}
