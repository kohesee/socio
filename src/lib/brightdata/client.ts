/**
 * Bright Data API client.
 *
 * Covers the two surfaces this platform collects through:
 *
 *   Web Scraper API  — structured datasets for sites Bright Data maintains a
 *                      parser for (Reddit, X, Instagram, …). Returns clean JSON
 *                      records rather than HTML.
 *   Web Unlocker     — fetches arbitrary URLs, which is what government portals
 *                      and regional news sites need since no dataset exists for
 *                      them.
 *
 * Endpoints verified against https://docs.brightdata.com (September 2026):
 *   POST /datasets/v3/scrape            synchronous, 200 with data or 202 with snapshot_id
 *   POST /datasets/v3/trigger           asynchronous, returns snapshot_id
 *   GET  /datasets/v3/progress/{id}     status: starting|running|ready|failed|canceled
 *   GET  /datasets/v3/snapshot/{id}     the records
 *   POST /request                       Web Unlocker
 *
 * With no API key configured the client reports `isConfigured === false` and
 * every method throws `BrightDataNotConfiguredError`. Callers are expected to
 * fall back to the bundled corpus — see `collectors.ts`. That fallback is why
 * the whole platform runs end to end before anyone has signed up.
 */

const API_BASE = "https://api.brightdata.com";

/** The sync endpoint returns 202 rather than blocking past this. */
const SYNC_TIMEOUT_HINT_MS = 60_000;

export class BrightDataNotConfiguredError extends Error {
  constructor() {
    super(
      "BRIGHTDATA_API_KEY is not set. The platform is running in simulation mode; " +
        "set the key in .env.local to collect live data.",
    );
    this.name = "BrightDataNotConfiguredError";
  }
}

export class BrightDataError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly body: string,
  ) {
    super(message);
    this.name = "BrightDataError";
  }

  /**
   * Whether retrying could plausibly succeed.
   *
   * 429 and 5xx are transient. 400 and 401 are not — retrying a malformed
   * request or a bad key just spends quota to receive the same answer.
   */
  get isRetryable(): boolean {
    return this.status === 429 || this.status >= 500;
  }
}

export interface ScrapeInput {
  url?: string;
  keyword?: string;
  [key: string]: unknown;
}

export interface TriggerOptions {
  /** Dataset identifier, `gd_...`. */
  datasetId: string;
  /** Pipe-separated field list, e.g. `title|final_price|url`. */
  customOutputFields?: string;
  /** Records to return per input. */
  limitPerInput?: number;
  /** `discover_new` runs the discovery phase instead of collect-by-URL. */
  type?: "discover_new";
  /** Discovery strategy, required when `type` is `discover_new`. */
  discoverBy?: "keyword" | "best_sellers_url" | "category_url" | "location";
  includeErrors?: boolean;
}

export interface SnapshotProgress {
  snapshot_id: string;
  dataset_id: string;
  status: "starting" | "running" | "ready" | "failed" | "canceled";
}

export interface BrightDataClientOptions {
  apiKey?: string;
  unlockerZone?: string;
  /** Total attempts per request, including the first. Default 3. */
  maxRetries?: number;
  /** Per-request timeout in ms. Default 90s, above the sync endpoint's own limit. */
  timeoutMs?: number;
  /** Injectable for tests. */
  fetchImpl?: typeof fetch;
}

export class BrightDataClient {
  private readonly apiKey: string | undefined;
  private readonly unlockerZone: string | undefined;
  private readonly maxRetries: number;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(options: BrightDataClientOptions = {}) {
    this.apiKey = options.apiKey ?? process.env.BRIGHTDATA_API_KEY ?? undefined;
    this.unlockerZone = options.unlockerZone ?? process.env.BRIGHTDATA_UNLOCKER_ZONE ?? undefined;
    this.maxRetries = options.maxRetries ?? 3;
    this.timeoutMs = options.timeoutMs ?? 90_000;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  /** False when no API key is present; callers should fall back to simulation. */
  get isConfigured(): boolean {
    return Boolean(this.apiKey && this.apiKey.trim().length > 0);
  }

  get hasUnlockerZone(): boolean {
    return Boolean(this.unlockerZone && this.unlockerZone.trim().length > 0);
  }

  /**
   * Synchronous scrape. Returns records directly when the job finishes inside
   * the API's own one-minute budget.
   *
   * On 202 the job outlived that budget and Bright Data hands back a
   * snapshot_id instead. Rather than surfacing two different return shapes to
   * every caller, this transparently switches to polling — the caller asked for
   * records and gets records.
   */
  async scrape<T = Record<string, unknown>>(
    inputs: ScrapeInput[],
    options: TriggerOptions,
  ): Promise<T[]> {
    this.assertConfigured();

    const query = new URLSearchParams({ dataset_id: options.datasetId, format: "json" });
    if (options.customOutputFields) query.set("custom_output_fields", options.customOutputFields);
    if (options.includeErrors) query.set("include_errors", "true");

    const body: Record<string, unknown> = { input: inputs };
    if (options.limitPerInput !== undefined) body.limit_per_input = options.limitPerInput;

    const response = await this.request(`/datasets/v3/scrape?${query}`, {
      method: "POST",
      body: JSON.stringify(body),
    });

    if (response.status === 202) {
      const { snapshot_id: snapshotId } = (await response.json()) as { snapshot_id: string };
      return this.awaitSnapshot<T>(snapshotId);
    }

    const data = await response.json();
    return Array.isArray(data) ? (data as T[]) : [data as T];
  }

  /** Asynchronous trigger. Returns a snapshot id to poll. */
  async trigger(inputs: ScrapeInput[], options: TriggerOptions): Promise<string> {
    this.assertConfigured();

    const query = new URLSearchParams({ dataset_id: options.datasetId, format: "json" });
    if (options.customOutputFields) query.set("custom_output_fields", options.customOutputFields);
    if (options.limitPerInput !== undefined) query.set("limit_per_input", String(options.limitPerInput));
    if (options.type) query.set("type", options.type);
    if (options.discoverBy) query.set("discover_by", options.discoverBy);
    if (options.includeErrors) query.set("include_errors", "true");

    const response = await this.request(`/datasets/v3/trigger?${query}`, {
      method: "POST",
      body: JSON.stringify(inputs),
    });

    const { snapshot_id: snapshotId } = (await response.json()) as { snapshot_id: string };
    if (!snapshotId) {
      throw new BrightDataError("Trigger returned no snapshot_id", 200, "");
    }
    return snapshotId;
  }

  async getProgress(snapshotId: string): Promise<SnapshotProgress> {
    this.assertConfigured();
    const response = await this.request(`/datasets/v3/progress/${encodeURIComponent(snapshotId)}`, {
      method: "GET",
    });
    return (await response.json()) as SnapshotProgress;
  }

  async downloadSnapshot<T = Record<string, unknown>>(snapshotId: string): Promise<T[]> {
    this.assertConfigured();
    const response = await this.request(
      `/datasets/v3/snapshot/${encodeURIComponent(snapshotId)}?format=json`,
      { method: "GET" },
    );

    const text = await response.text();
    if (!text.trim()) return [];

    try {
      const parsed = JSON.parse(text);
      return Array.isArray(parsed) ? (parsed as T[]) : [parsed as T];
    } catch {
      // A large snapshot can come back as NDJSON even when JSON was requested.
      return text
        .split("\n")
        .filter((line) => line.trim())
        .map((line) => JSON.parse(line) as T);
    }
  }

  /**
   * Poll a snapshot to completion.
   *
   * Backs off from 2s to 30s. Collection jobs take anywhere from seconds to
   * several minutes depending on how many URLs were submitted, and a fixed
   * short interval would spend most of its requests learning nothing.
   */
  async awaitSnapshot<T = Record<string, unknown>>(
    snapshotId: string,
    options: { maxWaitMs?: number; signal?: AbortSignal } = {},
  ): Promise<T[]> {
    const { maxWaitMs = 15 * 60_000, signal } = options;

    const deadline = Date.now() + maxWaitMs;
    let delay = 2_000;

    while (Date.now() < deadline) {
      if (signal?.aborted) throw new Error("awaitSnapshot aborted");

      const progress = await this.getProgress(snapshotId);

      if (progress.status === "ready") return this.downloadSnapshot<T>(snapshotId);
      if (progress.status === "failed" || progress.status === "canceled") {
        throw new BrightDataError(
          `Snapshot ${snapshotId} ended with status "${progress.status}"`,
          200,
          JSON.stringify(progress),
        );
      }

      await sleep(delay, signal);
      delay = Math.min(delay * 1.5, 30_000);
    }

    throw new BrightDataError(
      `Snapshot ${snapshotId} did not become ready within ${Math.round(maxWaitMs / 1000)}s`,
      408,
      "",
    );
  }

  /**
   * Fetch a URL through Web Unlocker.
   *
   * `format: "raw"` returns the page as the browser would see it. Used for
   * government portals and regional news, where no Scraper API dataset exists
   * and the page has to be parsed by our own extractor.
   */
  async unlock(url: string, options: { zone?: string; country?: string } = {}): Promise<string> {
    this.assertConfigured();

    const zone = options.zone ?? this.unlockerZone;
    if (!zone) {
      throw new BrightDataError(
        "Web Unlocker needs a zone. Set BRIGHTDATA_UNLOCKER_ZONE, or pass one per call.",
        400,
        "",
      );
    }

    const body: Record<string, unknown> = { zone, url, format: "raw" };
    if (options.country) body.country = options.country;

    const response = await this.request("/request", {
      method: "POST",
      body: JSON.stringify(body),
    });

    return response.text();
  }

  // ── internals ─────────────────────────────────────────────────────────────

  private assertConfigured(): void {
    if (!this.isConfigured) throw new BrightDataNotConfiguredError();
  }

  /**
   * One HTTP call with timeout and bounded retry.
   *
   * Retries only what is worth retrying (see `BrightDataError.isRetryable`) and
   * honours a `retry-after` header when the API sends one, because guessing a
   * shorter interval than the server asked for is how a rate limit becomes a
   * ban.
   */
  private async request(path: string, init: RequestInit): Promise<Response> {
    let lastError: Error | null = null;

    for (let attempt = 0; attempt < this.maxRetries; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.timeoutMs);

      try {
        const response = await this.fetchImpl(`${API_BASE}${path}`, {
          ...init,
          signal: controller.signal,
          headers: {
            Authorization: `Bearer ${this.apiKey}`,
            "Content-Type": "application/json",
            ...init.headers,
          },
        });

        if (response.ok || response.status === 202) return response;

        const body = await response.text().catch(() => "");
        const error = new BrightDataError(
          `Bright Data ${init.method ?? "GET"} ${path} failed: ${response.status} ${response.statusText}`,
          response.status,
          body.slice(0, 2000),
        );

        if (!error.isRetryable || attempt === this.maxRetries - 1) throw error;

        const retryAfter = response.headers.get("retry-after");
        const backoff = retryAfter
          ? Number(retryAfter) * 1000
          : Math.min(2 ** attempt * 1000, 30_000);

        lastError = error;
        await sleep(Number.isFinite(backoff) ? backoff : 5_000);
      } catch (error) {
        if (error instanceof BrightDataError) throw error;

        // AbortError from the timeout, or a network failure. Both worth retrying.
        lastError = error as Error;
        if (attempt === this.maxRetries - 1) break;
        await sleep(Math.min(2 ** attempt * 1000, 30_000));
      } finally {
        clearTimeout(timer);
      }
    }

    throw lastError ?? new Error(`Bright Data request to ${path} failed`);
  }
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(new Error("aborted"));
      },
      { once: true },
    );
  });
}

/** Process-wide client, built from the environment. */
let shared: BrightDataClient | null = null;

export function getBrightDataClient(): BrightDataClient {
  if (!shared) shared = new BrightDataClient();
  return shared;
}

export { SYNC_TIMEOUT_HINT_MS };
