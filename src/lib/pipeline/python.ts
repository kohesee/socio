/**
 * Bridge to the Python AI pipeline.
 *
 * The modelling layer the specification asks for is Python — scikit-learn for
 * TF-IDF and NMF, NumPy for the temporal prior. This spawns it per window,
 * writes one JSON request to stdin and reads one JSON response from stdout.
 *
 * A subprocess rather than a service, deliberately. A long-running FastAPI
 * process buys throughput this pipeline does not need — a window is a few
 * hundred documents fitted in well under a second — and costs a port to open, a
 * process to supervise, and one more thing that has to already be running
 * before a demonstration works. A crash in a subprocess surfaces as a failed
 * stage with the traceback attached; a crash in a service surfaces as a
 * connection refused several minutes later.
 *
 * stderr is captured but not merged into stdout. scikit-learn emits runtime
 * warnings on degenerate windows — an over-specified rank on near-duplicate
 * documents, for instance — and those are diagnostics, not failures, so they go
 * to the pipeline log rather than corrupting the response.
 */

import { spawn } from "node:child_process";

/** How long a single window may take before the worker gives up on it. */
const TIMEOUT_MS = 120_000;

/**
 * Interpreter candidates, tried in order.
 *
 * `python3` first on POSIX and `python` first on Windows, because on Windows
 * `python3` is often a Store stub that exits without running anything, and on
 * Linux `python` may be absent entirely. PYTHON_BIN overrides both, which is
 * what a virtualenv needs.
 */
function interpreterCandidates(): string[] {
  const override = process.env.PYTHON_BIN;
  if (override) return [override];
  return process.platform === "win32" ? ["python", "python3", "py"] : ["python3", "python"];
}

export interface PythonTopicRequest {
  documents: string[];
  registers: string[];
  /**
   * The project's stopword list, sent rather than replicated in Python.
   *
   * It is tuned for this corpus — administrative filler alongside the ordinary
   * closed class — and a second copy would drift from it. Fitting without it
   * produced topics named "Is the" and "Was are": the model finds the closed
   * class when nothing removes it, because it is the strongest shared signal
   * in the matrix.
   */
  stopWords: string[];
  nTopics: number;
  previousH?: number[][] | null;
  previousTerms?: string[] | null;
  evolutionRate?: number;
  freeRows?: boolean[] | null;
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
  assignments: Array<{ topicIndex: number; confidence: number }>;
  h: number[][];
  terms: string[];
  continued: boolean[];
  error: number;
  objective: number;
  iterations: number;
  sharedVocabulary: number;
  registerRestricted: boolean;
  documents: number;
  elapsedSeconds: number;
}

interface PythonFailure {
  ok: false;
  error: string;
  traceback?: string;
}

export class PythonUnavailableError extends Error {}

/** Cached across calls: the interpreter probe costs a process spawn. */
let resolvedInterpreter: string | null = null;

async function runOnce(
  interpreter: string,
  payload: string,
  onLog?: (message: string) => void,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(interpreter, ["-m", "pipeline.cli"], {
      cwd: process.cwd(),
      // Force UTF-8 on both pipes. Windows defaults the child to cp1252, which
      // mangles any non-ASCII term on the way back and produces a JSON parse
      // error a long way from its cause.
      env: { ...process.env, PYTHONIOENCODING: "utf-8", PYTHONUTF8: "1" },
    });

    let stdout = "";
    let stderr = "";
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill("SIGKILL");
      reject(new Error(`python pipeline timed out after ${TIMEOUT_MS / 1000}s`));
    }, TIMEOUT_MS);

    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => (stderr += chunk));

    child.on("error", (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new PythonUnavailableError(`could not start ${interpreter}: ${error.message}`));
    });

    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);

      // Warnings are expected on degenerate windows and are not failures.
      const noise = stderr.trim();
      if (noise && onLog) {
        for (const line of noise.split("\n").slice(0, 3)) {
          onLog(`[python] ${line.trim()}`);
        }
      }

      if (stdout.trim().length === 0) {
        reject(
          new PythonUnavailableError(
            `python pipeline produced no output (exit ${code}). ${noise.slice(0, 400)}`,
          ),
        );
        return;
      }
      resolve(stdout);
    });

    child.stdin.write(payload);
    child.stdin.end();
  });
}

/**
 * Fit one window's topics in Python.
 *
 * Throws `PythonUnavailableError` when the interpreter or the package cannot be
 * reached at all, which the caller distinguishes from a modelling failure: the
 * first means the environment is not set up, the second means this window could
 * not be fitted.
 */
export async function fitTopicsInPython(
  request: PythonTopicRequest,
  onLog?: (message: string) => void,
): Promise<PythonTopicResponse> {
  const payload = JSON.stringify({ command: "fit_topics", ...request });

  const candidates = resolvedInterpreter ? [resolvedInterpreter] : interpreterCandidates();
  let lastError: Error | null = null;

  for (const interpreter of candidates) {
    try {
      const raw = await runOnce(interpreter, payload, onLog);
      resolvedInterpreter = interpreter;

      const parsed = JSON.parse(raw) as PythonTopicResponse | PythonFailure;
      if (!parsed.ok) {
        const failure = parsed as PythonFailure;
        throw new Error(
          `python pipeline failed: ${failure.error}${failure.traceback ? `\n${failure.traceback}` : ""}`,
        );
      }
      return parsed;
    } catch (caught) {
      // Only an unavailable interpreter is worth trying the next candidate for.
      // A modelling failure or a bad response would fail identically under any
      // interpreter, and retrying would just repeat it.
      if (!(caught instanceof PythonUnavailableError)) throw caught;
      lastError = caught;
    }
  }

  throw new PythonUnavailableError(
    `no usable Python interpreter found (tried ${candidates.join(", ")}). ` +
      `Install the pipeline dependencies with \`pip install -r pipeline/requirements.txt\`, ` +
      `or set PYTHON_BIN. Last error: ${lastError?.message ?? "unknown"}`,
  );
}
