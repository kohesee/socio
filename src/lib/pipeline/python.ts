/**
 * Client for the Python AI pipeline.
 *
 * This was a subprocess per window. The measurement that changed it:
 *
 *   POS model load        5.66s   once
 *   warm inference        9.2 ms/document
 *   scikit-learn import   1.03s   once
 *
 * A process per window paid both of those every time — roughly 200 seconds of
 * loading models across a 35-window backfill, in order to use them for under a
 * second each. Held resident they are paid once, at startup.
 *
 * The thing the subprocess design was protecting against — a service that has
 * to already be running before anything works — is handled by Compose rather
 * than by architecture. The worker depends on the service's healthcheck, and
 * that healthcheck reports ready only once the models are resident, not merely
 * once the process is up.
 */

/** Where the service lives. Compose sets this; the default suits a local run. */
const BASE_URL = process.env.AI_SERVICE_URL ?? "http://localhost:8000";

/**
 * A fit is seconds. The first window after an upgrade may also have to embed
 * every document in it — thousands, about a minute on a laptop GPU and several
 * on a CPU — so the bound is generous.
 */
const REQUEST_TIMEOUT_MS = 600_000;

/**
 * How long to wait for the service at startup.
 *
 * Generous because the first start outside the image downloads the POS model
 * (~450MB) and the document encoder (~2.2GB). Subsequent starts hit the cache
 * and take seconds.
 */
const READY_TIMEOUT_MS = 300_000;
const READY_POLL_MS = 2_000;

export interface PythonTopicRequest {
  /** Documents are identified so the service can read their stored embeddings. */
  contentIds: string[];
  documents: string[];
  registers: string[];
  /**
   * The project's stopword list, sent rather than replicated in Python. Topics
   * are found on embeddings; the stopwords only keep function words out of the
   * labels.
   */
  stopWords: string[];
  nTopics: number;
  /** Previous centroids by model row (raw embedding space); null for a free row. */
  prior?: Array<number[] | null> | null;
  evolutionRate?: number;
  randomState?: number;
}

export interface PythonTopicResponse {
  ok: true;
  topics: Array<{
    index: number;
    topTerms: Array<{ term: string; weight: number }>;
    mass: number;
    continued: boolean;
  }>;
  /** `alternative`: the document's next-nearest row, where it goes if its own row is refused as a topic. */
  assignments: Array<{ topicIndex: number; confidence: number; alternative?: number }>;
  /** One centroid per model row, to store as the next window's prior. */
  centroids: number[][];
  continued: boolean[];
  inertia: number;
  iterations: number;
  /** Terms considered for labels. */
  vocabulary: number;
  /** Documents embedded by this call because they had no stored embedding. */
  embedded: number;
  documents: number;
  embedSeconds: number;
  elapsedSeconds: number;
}

export interface PhraseRequest {
  documents: string[];
  stopWords: string[];
  minOccurrences?: number;
}

export interface PhraseResponse {
  ok: true;
  phrases: Array<{ text: string; occurrences: number; documents: number[] }>;
  documents: number;
  elapsedSeconds: number;
}

interface ServiceFailure {
  ok: false;
  error: string;
}

export class AiServiceUnavailableError extends Error {}

async function post<T>(path: string, body: unknown): Promise<T> {
  let response: Response;

  try {
    response = await fetch(`${BASE_URL}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (caught) {
    // A refused connection or a timeout means the service is not there, which
    // is a different problem from a request it rejected, and needs a different
    // message: one is "start the stack", the other is "this window failed".
    throw new AiServiceUnavailableError(
      `could not reach the AI service at ${BASE_URL}${path}. ` +
        `Start it with \`docker compose up\`, or run it directly with ` +
        `\`uvicorn pipeline.service:app --port 8000\`. ` +
        `(${caught instanceof Error ? caught.message : String(caught)})`,
    );
  }

  if (!response.ok) {
    throw new Error(
      `AI service returned ${response.status} for ${path}: ${(await response.text()).slice(0, 400)}`,
    );
  }

  const parsed = (await response.json()) as T | ServiceFailure;
  if (typeof parsed === "object" && parsed !== null && "ok" in parsed && !parsed.ok) {
    throw new Error(`AI service failed: ${(parsed as ServiceFailure).error}`);
  }
  return parsed as T;
}

/**
 * Block until the service reports its models resident.
 *
 * Called once before a run rather than before every window. Compose's
 * dependency ordering covers the containerised case; this covers someone
 * running the worker on the host against a service that is still warming up,
 * where the alternative is a first window that fails for no visible reason.
 */
export async function waitForAiService(log: (message: string) => void): Promise<void> {
  const deadline = Date.now() + READY_TIMEOUT_MS;
  let announced = false;

  for (;;) {
    try {
      const response = await fetch(`${BASE_URL}/health`, {
        signal: AbortSignal.timeout(5_000),
      });
      if (response.ok) {
        const body = (await response.json()) as { ok: boolean; modelsReady: boolean };
        if (body.modelsReady) {
          if (announced) log(`[ai] service ready at ${BASE_URL}`);
          return;
        }
      }
    } catch {
      // Not up yet. Fall through to the wait below.
    }

    if (Date.now() > deadline) {
      throw new AiServiceUnavailableError(
        `the AI service at ${BASE_URL} did not become ready within ` +
          `${READY_TIMEOUT_MS / 1000}s. On a first run it downloads its models, ` +
          `which needs network access; check \`docker compose logs ai\`.`,
      );
    }

    if (!announced) {
      log(`[ai] waiting for the AI service at ${BASE_URL} to load its models…`);
      announced = true;
    }
    await new Promise((resolve) => setTimeout(resolve, READY_POLL_MS));
  }
}

/**
 * Embed documents that have no stored embedding, and store them.
 *
 * Called by the NLP stage so later windows find their vectors ready; the topic
 * stage embeds anything still missing, so a failure here costs time, not data.
 */
export async function embedDocuments(
  contentIds: string[],
  documents: string[],
): Promise<{ computed: number; elapsedSeconds: number }> {
  return post<{ ok: true; computed: number; elapsedSeconds: number }>("/embed", { contentIds, documents });
}

/** Fit one window's topics. */
export async function fitTopicsInPython(
  request: PythonTopicRequest,
): Promise<PythonTopicResponse> {
  return post<PythonTopicResponse>("/fit_topics", request);
}

/** Extract noun-phrase concepts from a set of documents. */
export async function extractPhrases(request: PhraseRequest): Promise<PhraseResponse> {
  return post<PhraseResponse>("/extract_phrases", request);
}

export interface DriftRequest {
  /** Tokenised sentences, baseline window. */
  baseline: string[][];
  current: string[][];
  /** Document index per sentence, so the noise control splits by document. */
  baselineGroups?: number[];
  currentGroups?: number[];
  minOccurrences?: number;
  minFrequency?: number;
  dimensions?: number;
  randomState?: number;
}

export interface DriftMeasurement {
  term: string;
  score: number;
  globalScore: number;
  baselineCount: number;
  currentCount: number;
  baselineNeighbours: string[];
  currentNeighbours: string[];
  /** Mean score between the two periods, at half-window sample size. */
  between: number | null;
  /** Mean score between two halves of the same period: the term's noise floor. */
  noiseFloor: number | null;
  /** between − noiseFloor. Null when the term was too rare to control. */
  excess: number | null;
  /** Every cross-period comparison exceeded every same-period one. */
  consistent: boolean;
}

export interface DriftResponse {
  ok: true;
  measurements: DriftMeasurement[];
  /** Vectors for the top-scoring terms, keyed by term, for embedding_store. */
  vectors: { baseline: Record<string, number[]>; current: Record<string, number[]> };
  baselineTerms: number;
  currentTerms: number;
  sharedTerms: number;
  elapsedSeconds: number;
}

/**
 * Detect semantic shift between two windows.
 *
 * The service refuses rather than guesses when the windows share too little
 * vocabulary to fit a rotation, and that refusal arrives here as a thrown error
 * carrying the reason — which the stage reports as a skip, not a failure.
 */
/** Which of the given single-word terms behave as nouns in the sentences supplied for each. */
export async function nounTerms(contexts: Record<string, string[]>): Promise<string[]> {
  const response = await post<{ ok: true; nouns: string[] }>("/noun_terms", { contexts });
  return response.nouns;
}

export async function detectDriftInPython(request: DriftRequest): Promise<DriftResponse> {
  return post<DriftResponse>("/detect_drift", request);
}
