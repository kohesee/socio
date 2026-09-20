/**
 * Model registry access.
 *
 * Every analytical row in this database names the model version that produced
 * it. That is what makes a result reproducible: six months from now, a
 * researcher looking at a drift score can see it came from
 * `ppmi-svd-procrustes-256 v1.0.0` with a specific window size, rather than
 * from "the model", which by then will mean something else.
 *
 * `ensureModel` registers the active model for a type on first use and returns
 * it thereafter, so a fresh database becomes usable without a seeding step.
 */

import type { AiModel, ModelType } from "@/lib/supabase/types";
import { EMBEDDING_DIM, EMBEDDING_MODEL_NAME } from "@/lib/nlp/embeddings";
import type { PipelineContext } from "./context";

interface ModelDefinition {
  model_name: string;
  algorithm: string;
  framework: string;
  version: string;
  parameters: Record<string, unknown>;
}

/**
 * The models this pipeline implements.
 *
 * Bumping `version` here creates a new registry row rather than mutating the
 * old one, so historical results stay attached to the model that actually
 * produced them.
 */
const DEFINITIONS: Record<ModelType, ModelDefinition> = {
  sentiment_model: {
    model_name: "lexicon-valence-rules",
    algorithm: "VADER-style lexicon with negation and intensifier rules",
    framework: "typescript",
    version: "1.0.0",
    parameters: {
      negation_damping: -0.74,
      modifier_window: 3,
      normalisation_alpha: 15,
    },
  },
  topic_model: {
    model_name: "windowed-nmf",
    algorithm: "Non-negative matrix factorisation, Lee & Seung multiplicative updates",
    framework: "typescript",
    version: "1.0.0",
    parameters: {
      objective: "frobenius",
      max_iterations: 200,
      tolerance: 1e-4,
      matching: "greedy cosine over topic-term vectors",
    },
  },
  embedding_model: {
    model_name: EMBEDDING_MODEL_NAME,
    algorithm: "PPMI co-occurrence reduced by randomised truncated SVD",
    framework: "typescript",
    version: "1.0.0",
    parameters: {
      dimensions: EMBEDDING_DIM,
      context_window: 5,
      context_weighting: "harmonic",
      ppmi_shift: 1,
      context_distribution_smoothing: 0.75,
      scaling: "sigma^0.5",
    },
  },
  semantic_shift_model: {
    model_name: "procrustes-diachronic-drift",
    algorithm: "Orthogonal Procrustes alignment, cosine distance between windows",
    framework: "typescript",
    version: "1.0.0",
    parameters: {
      reference: "Hamilton, Leskovec & Jurafsky 2016",
      min_anchors: 50,
      min_occurrences: 10,
    },
  },
  entity_model: {
    model_name: "gazetteer-pattern-ner",
    algorithm: "Capitalised-span detection with marker-word classification",
    framework: "typescript",
    version: "1.0.0",
    parameters: {
      types: ["policy", "community", "region", "movement", "concept", "institution"],
      person_entities: false,
    },
  },
};

/** Memoised per process — the registry does not change during a run. */
const cache = new Map<ModelType, AiModel>();

export async function ensureModel(
  context: PipelineContext,
  type: ModelType,
): Promise<AiModel> {
  const cached = cache.get(type);
  if (cached) return cached;

  const definition = DEFINITIONS[type];

  const { data: existing, error: readError } = await context.db
    .from("ai_model_master")
    .select("*")
    .eq("model_name", definition.model_name)
    .eq("version", definition.version)
    .maybeSingle();

  if (readError) throw new Error(`model registry read failed: ${readError.message}`);

  if (existing) {
    const model = existing as AiModel;
    cache.set(type, model);
    return model;
  }

  // The partial unique index allows only one active model per type, so any
  // previous active row for this type has to stand down first.
  await context.db
    .from("ai_model_master")
    .update({ is_active: false })
    .eq("model_type", type)
    .eq("is_active", true);

  const { data: created, error: writeError } = await context.db
    .from("ai_model_master")
    .insert({
      model_name: definition.model_name,
      model_type: type,
      algorithm: definition.algorithm,
      framework: definition.framework,
      version: definition.version,
      parameters: definition.parameters,
      is_active: true,
    })
    .select("*")
    .single();

  if (writeError) throw new Error(`model registration failed: ${writeError.message}`);

  const model = created as AiModel;
  cache.set(type, model);
  return model;
}

/**
 * Register every model this pipeline implements.
 *
 * Called once at worker startup. Without it, a model would only appear in the
 * registry once a stage that attributes rows to it happens to run — so the
 * entity extractor, whose output is stored under the sentiment model's row (see
 * the note in stages/analyze.ts), would never be listed at all. The Research
 * Audit view is supposed to show what produced the findings, and a model missing
 * from it is a gap in exactly the provenance guarantee the platform claims.
 */
export async function registerAllModels(context: PipelineContext): Promise<number> {
  const types = Object.keys(DEFINITIONS) as ModelType[];

  for (const type of types) {
    await ensureModel(context, type);
  }

  return types.length;
}

/** Test seam. */
export function resetModelCache(): void {
  cache.clear();
}
