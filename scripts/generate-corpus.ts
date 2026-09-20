/**
 * Generate the simulation corpus.
 *
 * Writes `data/corpus/<source-slug>.json`, which the collection stage replays
 * when no Bright Data key is configured.
 *
 * This is synthetic text, and it is labelled as such everywhere it surfaces. It
 * exists so the analytical layer can be *verified*, not merely demonstrated:
 * three phenomena are planted at known positions, and a correct pipeline has to
 * find all three.
 *
 *   1. Semantic shift — "gateway" is used in a road-infrastructure sense for
 *      most of the timeline, then switches to a digital-identity sense in the
 *      final complete window. The drift stage should rank it first.
 *
 *   2. Grassroots→state adoption — "queue fatigue" is coined in public forums
 *      in week 3 and appears in official communication from week 8. The lexicon
 *      stage should record the adoption date.
 *
 *   3. Topic surge — water supply discussion roughly triples in week 7. The
 *      topic stage should raise a topic_explosion alert.
 *
 * Nothing else is planted. Everything else the platform reports over this
 * corpus — narrative gap, sentiment divergence, the knowledge graph — emerges
 * from the register vocabularies below rather than being written in directly.
 *
 * Run: npx tsx scripts/generate-corpus.ts
 */

import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

// ── Deterministic PRNG ──────────────────────────────────────────────────────
// A fixed seed means regenerating the corpus produces byte-identical output, so
// a drift score that changes between runs indicates a real code change rather
// than a different random draw.

function createRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const random = createRandom(20260920);

function pick<T>(items: readonly T[]): T {
  return items[Math.floor(random() * items.length)];
}

function pickMany<T>(items: readonly T[], count: number): T[] {
  const pool = [...items];
  const out: T[] = [];
  for (let i = 0; i < count && pool.length > 0; i++) {
    out.push(pool.splice(Math.floor(random() * pool.length), 1)[0]);
  }
  return out;
}

function chance(probability: number): boolean {
  return random() < probability;
}

function randomInt(min: number, max: number): number {
  return min + Math.floor(random() * (max - min + 1));
}

function capitalise(text: string): string {
  return text.length === 0 ? text : text[0].toUpperCase() + text.slice(1);
}

// ── Timeline ────────────────────────────────────────────────────────────────
// Windows are anchored to the same epoch the pipeline uses, so "week 7" here
// means the same slice of time that `windowStart()` will compute.

const WINDOW_EPOCH = Date.UTC(2020, 0, 6);
const WINDOW_DAYS = 7;
const TOTAL_WEEKS = 11;

function windowStartOf(date: Date): Date {
  const days = Math.floor((date.getTime() - WINDOW_EPOCH) / 86_400_000);
  return new Date(WINDOW_EPOCH + Math.floor(days / WINDOW_DAYS) * WINDOW_DAYS * 86_400_000);
}

const liveWindowStart = windowStartOf(new Date());

/** Start of week `index`, where the highest index is the live (incomplete) window. */
function weekStart(index: number): Date {
  const weeksBack = TOTAL_WEEKS - 1 - index;
  return new Date(liveWindowStart.getTime() - weeksBack * WINDOW_DAYS * 86_400_000);
}

/** The last complete window — the one the drift stage treats as "current". */
const CURRENT_WEEK = TOTAL_WEEKS - 2;
/** The window before it — the drift stage's "baseline". */
const BASELINE_WEEK = TOTAL_WEEKS - 3;

/** A timestamp somewhere inside week `index`. */
function timestampIn(index: number): string {
  const start = weekStart(index).getTime();
  // Daytime hours, so the timeline looks like human activity rather than a
  // uniform smear across the clock.
  const dayOffset = randomInt(0, WINDOW_DAYS - 1) * 86_400_000;
  const hour = randomInt(7, 22) * 3_600_000;
  const minute = randomInt(0, 59) * 60_000;
  return new Date(start + dayOffset + hour + minute).toISOString();
}

// ── Vocabulary ──────────────────────────────────────────────────────────────

/**
 * Subject areas. Each gives the topic model something coherent to find.
 *
 * The vocabulary pools are large on purpose. With small pools the most
 * register-distinctive words come out as whatever connective tissue the
 * templates happen to repeat — the lexicon stage correctly reports the most
 * distinctive terms, and in a thin corpus those are the filler. Wide pools push
 * the distinctiveness back onto subject vocabulary, which is what the stage is
 * meant to be tested against.
 */
const SUBJECTS = {
  water: {
    // Nouns both registers use. These carry the topic signal, and their being
    // shared is what lets the topic model group by subject rather than by who
    // is speaking.
    core: [
      "water", "supply", "connection", "pressure", "tank", "pipeline",
      "household", "area", "line", "storage",
    ],
    // Institutional framing around the shared nouns.
    stateOnly: [
      "augmentation", "commissioned", "distribution", "treatment", "capacity",
      "chlorination", "catchment", "metering", "desilting", "sanctioned outlay",
    ],
    // Experiential framing around the same shared nouns.
    publicOnly: [
      "tanker", "borewell", "bucket", "motor", "tap", "empty", "dry",
      "queue", "overnight", "weekly bill",
    ],
    verbs: ["restored", "expanded", "commissioned", "upgraded", "sanctioned", "augmented"],
    complaints: [
      "no water for three days", "the tanker never arrived", "supply was cut without notice",
      "pressure is gone by morning", "the motor runs dry every evening",
      "the borewell has gone deeper again", "we are paying for tankers every week",
      "the tank stays empty", "they promised a connection last year",
      "the line has been dry since Tuesday",
    ],
  },
  roads: {
    core: [
      "road", "junction", "footpath", "traffic", "crossing", "stretch",
      "corridor", "gateway", "lane", "drainage",
    ],
    stateOnly: [
      "carriageway", "realignment", "resurfacing", "tendered", "median works",
      "toll plaza", "bypass project", "widening", "alignment", "approved works",
    ],
    publicOnly: [
      "potholes", "dust", "detour", "bus", "auto", "commute", "streetlights",
      "diversion", "jam", "broken",
    ],
    verbs: ["widened", "resurfaced", "inaugurated", "approved", "tendered", "strengthened"],
    complaints: [
      "the road is broken again", "it is a two hour commute now",
      "there are no streetlights on the stretch", "buses skip our stop",
      "potholes appear after every rain", "there is dust everywhere since the digging started",
      "crossing the junction is dangerous", "the detour adds forty minutes",
      "autos refuse to come this side", "the footpath is completely gone",
    ],
  },
  digital: {
    core: [
      "portal", "application", "form", "login", "document", "service",
      "gateway", "account", "submission", "helpline",
    ],
    stateOnly: [
      "authentication layer", "interoperability", "grievance module", "workflow",
      "verification", "digitised", "unified platform", "integration", "rollout", "onboarding",
    ],
    publicOnly: [
      "otp", "crashes", "screenshot", "password", "receipt", "timeout",
      "error", "loops", "stuck", "hangs",
    ],
    verbs: ["launched", "integrated", "digitised", "streamlined", "rolled out", "migrated"],
    complaints: [
      "the portal is down again", "the otp never arrives", "the app crashes on submit",
      "the site logs me out", "there is no way to correct the form",
      "the upload fails every single time", "the helpline just disconnects",
      "the receipt number does not work", "password reset loops forever",
      "it says application not found",
    ],
  },
  employment: {
    core: [
      "wages", "work", "job", "payment", "training", "site", "contract",
      "attendance", "muster", "placement",
    ],
    stateOnly: [
      "livelihood mission", "apprenticeship", "skill development", "disbursal",
      "workforce readiness", "employer linkage", "vocational centre", "onboarded",
      "facilitated", "generation",
    ],
    publicOnly: [
      "supervisor", "overtime", "late", "pending", "deducted", "cash",
      "middleman", "unpaid", "shifts", "hours",
    ],
    verbs: ["created", "facilitated", "supported", "enabled", "expanded", "disbursed"],
    complaints: [
      "we are still waiting for wages", "the contract ended without notice",
      "the training led nowhere", "there were no jobs after the drive",
      "pay is three months late", "the muster roll shows fewer days",
      "the supervisor says the funds have not come", "attendance was marked wrong",
      "overtime never gets counted", "they took our documents and went quiet",
    ],
  },
  housing: {
    core: [
      "housing", "list", "allotment", "papers", "survey", "possession",
      "unit", "application", "eligibility", "block",
    ],
    stateOnly: [
      "beneficiary allocation", "sanction order", "dwelling units", "layout approval",
      "occupancy certificate", "tenement", "regularised", "urban development",
      "handed over", "criteria",
    ],
    publicOnly: [
      "rent", "landlord", "deposit", "keys", "eviction", "missing", "rejected",
      "waiting", "office", "queue",
    ],
    verbs: ["allotted", "disbursed", "handed over", "sanctioned", "completed", "surveyed"],
    complaints: [
      "my name is missing from the list", "the papers were rejected twice",
      "the allotment has been stuck for months", "rent keeps rising",
      "there is no response at the office", "the survey team never came back",
      "still no possession after two years", "the deposit is gone and nobody answers",
      "the landlord raised it again this month", "they say the file is with someone else",
    ],
  },
} as const;

type SubjectKey = keyof typeof SUBJECTS;
const SUBJECT_KEYS = Object.keys(SUBJECTS) as SubjectKey[];

/**
 * Institutional register.
 *
 * Procedural, agentless, positive by construction. The narrative-gap metric is
 * largely a measurement of the distance between this list and the next one.
 */
const STATE_FRAMING = [
  "The Ministry has taken significant steps on",
  "Under the guidance of the competent authority, progress continues on",
  "A comprehensive review was undertaken of",
  "The Department reaffirms its commitment to",
  "Substantial improvements have been recorded in",
  "In accordance with the prescribed framework, work has advanced on",
  "The initiative has delivered measurable outcomes in",
  "Field verification has been completed for",
  "A revised schedule has been issued for",
  "Additional resources have been allocated to",
];

/** Closers, also subject-bearing for the reason given above STATE_METRICS. */
const STATE_CLOSERS = [
  "Citizens may avail themselves of the {noun} facilities now available.",
  "The {noun} programme will extend to additional districts in due course.",
  "Beneficiaries may approach the designated office regarding {noun}.",
  "Further {noun} announcements will follow in the coming weeks.",
  "The department remains committed to efficient {noun} delivery.",
  "{noun} grievances may be registered through the official portal.",
];

/**
 * Progress claims, each carrying the subject noun.
 *
 * The earlier version of this list was subject-independent — "over eighty
 * percent of targets have been achieved" appeared in every official document
 * about every subject. Because it was the highest-frequency text in the state
 * register, NMF found it before it found anything about water or roads, and
 * four of the top topics came out as fragments of this boilerplate with 134
 * official documents and zero public ones.
 *
 * Every template now has a {noun} slot filled from the subject's shared
 * vocabulary, so official text is *about* something and the topic model groups
 * by subject rather than by register.
 */
const STATE_METRICS = [
  "{noun} coverage has increased substantially",
  "over eighty percent of {noun} targets have been achieved",
  "{noun} implementation is proceeding as scheduled",
  "the outlay sanctioned for {noun} has been fully utilised",
  "district level {noun} monitoring has been strengthened",
  "{noun} complaints have fallen against the previous quarter",
  "the {noun} backlog has been cleared in most wards",
];

/**
 * Public register. First person, specific, frequently exasperated.
 *
 * Both pools are large and both are applied probabilistically. A small pool
 * attached to every document makes its words the single most register-
 * distinctive thing in the corpus, and the lexicon stage would then correctly
 * report the scaffolding of this generator instead of its subject matter.
 */
const GRASSROOTS_OPENERS = [
  "Anyone else dealing with this?",
  "Third week now and nothing has changed.",
  "Genuine question for people in this area —",
  "Posting here because the office does not respond.",
  "Small update from our locality.",
  "Not sure where else to ask about this.",
  "This has been going on for a while now.",
  "Quick one for the group.",
  "Second time posting about the same thing.",
  "Adding to what was said last week.",
  "Curious whether it is just our block.",
  "Someone suggested I ask here.",
  "Bit of a long one, apologies.",
  "For anyone following the earlier thread —",
];

const GRASSROOTS_CLOSERS = [
  "Has anyone actually got this sorted?",
  "Sharing in case it helps someone.",
  "Tired of following up honestly.",
  "Will post again if anything changes.",
  "If anyone knows who to contact please say.",
  "Same story each time.",
  "Would appreciate any pointers.",
  "Photos attached in the replies.",
  "Not expecting much at this point.",
  "Happy to be corrected if I have this wrong.",
  "Anyone from that side reading this?",
  "Going to try the office once more tomorrow.",
];

/**
 * Language both registers share.
 *
 * Without this the two registers have almost disjoint vocabularies and the
 * narrative-gap metric pins near 1.0 — a number no real discourse produces,
 * because the public and the institution are at minimum talking about the same
 * nouns. Two bridges are modelled, both of which happen in real corpora:
 *
 *   · Officials occasionally drop the procedural register and speak plainly.
 *   · Members of the public quote official phrasing back, usually to dispute it.
 *
 * The second is the more interesting one, and it is why grassroots documents
 * below sometimes contain institutional vocabulary inside a quotation frame.
 */
const PUBLIC_QUOTING_OFFICIAL = [
  "They keep saying the {official} has been {verb}, but nothing has changed here.",
  "The notice says {official} — on our street that is simply not true.",
  "Officials call it {official}. We call it waiting.",
  "Read the announcement about the {official}. Does anyone know what it means in practice?",
  "The letter mentions {official} being {verb}. Nobody has come to check.",
  "Apparently the {official} was {verb} last month. First we are hearing of it.",
];

const OFFICIAL_SPEAKING_PLAINLY = [
  "In plain terms, the {plain} problem in these areas has not been fully resolved.",
  "The department is aware that residents continue to report {plain} difficulties.",
  "Complaints regarding {plain} have been received and are under examination.",
  "Field staff have confirmed the {plain} situation in several wards.",
];

/** Journalistic register. Attributive, hedged, quotes both sides. */
const PRESS_OPENERS = [
  "Officials said on Tuesday that",
  "Residents across several wards report that",
  "According to a departmental statement,",
  "A review of public records indicates that",
  "Local representatives have raised concerns that",
];

// ── Planted phenomenon 1 · semantic shift of "gateway" ──────────────────────

const GATEWAY_INFRASTRUCTURE = [
  "The gateway on the eastern corridor handles freight movement through the district every day.",
  "Traffic at the gateway was diverted while the toll plaza underwent resurfacing work.",
  "Commercial vehicles queue at the gateway before entering the highway corridor.",
  "The district gateway connects the bypass to the main transport route.",
  "Congestion near the gateway has increased since the checkpoint was relocated.",
  "Heavy vehicles crossing the gateway must register at the toll booth on the highway.",
  "The gateway bridge carries freight traffic between the port road and the bypass.",
];

const GATEWAY_DIGITAL = [
  "The new gateway handles authentication for every citizen using the online portal.",
  "Users report that the gateway rejects their otp during peak login hours.",
  "The payment gateway now sits behind the unified digital identity layer.",
  "Every service request passes through the gateway before reaching the department database.",
  "The gateway timed out again while uploading documents to the portal.",
  "Developers confirmed the gateway handles authentication tokens for the app login flow.",
  "Single sign on through the gateway replaced the separate portal password system.",
];

// ── Planted phenomenon 2 · "queue fatigue" ──────────────────────────────────

const QUEUE_FATIGUE_COINED = 3;   // first appears in grassroots text
const QUEUE_FATIGUE_ADOPTED = 8;  // first appears in official text

const QUEUE_FATIGUE_GRASSROOTS = [
  "Calling it queue fatigue at this point, four visits and still nothing.",
  "Queue fatigue is real, my father has stopped going to the office entirely.",
  "Everyone in our lane has queue fatigue, people just gave up applying.",
  "The queue fatigue is what makes people abandon the process halfway.",
  "Between the portal and the counter it is pure queue fatigue.",
];

const QUEUE_FATIGUE_STATE = [
  "The Department acknowledges concerns regarding queue fatigue at service centres and is reviewing counter capacity.",
  "Measures to address queue fatigue have been incorporated into the revised service delivery framework.",
  "A study on queue fatigue among applicants has informed the new appointment scheduling system.",
  "Reducing queue fatigue remains a priority under the citizen service improvement initiative.",
];

// ── Planted phenomenon 3 · water topic surge ────────────────────────────────

const WATER_SURGE_WEEK = 7;
const WATER_SURGE_MULTIPLIER = 3;

// ── Document generators ─────────────────────────────────────────────────────

interface CorpusRecord {
  text: string;
  published_at: string;
  url: string | null;
  topic: string | null;
  location: string | null;
  engagement: number;
}

const LOCATIONS = [
  "North Ward", "East District", "Riverside Block", "Old Town",
  "Industrial Belt", "Lake Colony", "Station Road", "Hill Quarter",
];

const DEPARTMENTS = [
  "Ministry of Rural Development",
  "Department of Urban Affairs",
  "Directorate of Water Resources",
  "Department of Digital Services",
  "Skill Development Authority",
];

function stateDocument(week: number, subject: SubjectKey): CorpusRecord {
  const data = SUBJECTS[subject];
  const sentences: string[] = [];

  const department = pick(DEPARTMENTS);
  // Shared core noun plus institutional framing: the noun carries the subject,
  // the framing carries the register.
  sentences.push(
    `${pick(STATE_FRAMING)} ${pick(data.core)} ${pick(data.stateOnly)}. ` +
      `The ${department} has ${pick(data.verbs)} the ${pick(data.core)} works across the region.`,
  );
  sentences.push(
    `Officials noted that ${pick(STATE_METRICS).replace("{noun}", pick(data.core))}.`,
  );

  // Bridge: officials occasionally use the public's plain vocabulary.
  if (chance(0.3)) {
    sentences.push(pick(OFFICIAL_SPEAKING_PLAINLY).replace("{plain}", pick(data.core)));
  }

  if (chance(0.5)) {
    sentences.push(
      `The ${pick(data.core)} programme was reviewed at the district level, ` +
        `where ${pick(STATE_METRICS).replace("{noun}", pick(data.core))}.`,
    );
  }

  // Planted phenomenon 1 · official text carries "gateway" in its road sense
  // throughout, including the current window. The shift is driven entirely by
  // grassroots and press usage, which is what makes it a change in *public*
  // meaning rather than a change in what the corpus is about.
  if (subject === "roads" && chance(0.45)) {
    sentences.push(pick(GATEWAY_INFRASTRUCTURE));
  }

  // Planted phenomenon 2 · the state begins using "queue fatigue" from week 8.
  if (week >= QUEUE_FATIGUE_ADOPTED && chance(0.3)) {
    sentences.push(pick(QUEUE_FATIGUE_STATE));
  }

  if (chance(0.6)) {
    sentences.push(capitalise(pick(STATE_CLOSERS).replace("{noun}", pick(data.core))));
  }

  return {
    text: sentences.join(" "),
    published_at: timestampIn(week),
    url: `https://example-gov.invalid/releases/${week}-${randomInt(1000, 9999)}`,
    topic: subject,
    location: chance(0.4) ? pick(LOCATIONS) : null,
    engagement: 0,
  };
}

/**
 * Body sentence patterns for public posts.
 *
 * `{a}` and `{b}` are filled from the subject's grassroots vocabulary. Several
 * distinct patterns rather than one, so the connective words spread thin and
 * the subject nouns stay the salient thing in the text.
 */
const GRASSROOTS_BODIES = [
  "The {a} has been like this since last month and the {b} is no better.",
  "We raised the {a} issue twice already, nothing about the {b} has moved.",
  "Every household on this lane has the same {a} trouble, and now the {b} too.",
  "Been checking on the {a} daily. The {b} is what worries me more.",
  "Neighbours say their {a} is fine, so maybe it is only our side. The {b} is definitely broken though.",
  "Went in person about the {a}. They wrote it down and said come back about the {b} later.",
  "The {a} was working till the repairs started. Since then the {b} has gone completely.",
  "Nobody can tell us when the {a} gets fixed, let alone the {b}.",
];

function grassrootsDocument(week: number, subject: SubjectKey): CorpusRecord {
  const data = SUBJECTS[subject];
  const sentences: string[] = [];

  // Openers and closers are optional. Attaching them to every document would
  // make them the corpus's most register-distinctive feature.
  if (chance(0.55)) {
    sentences.push(`${pick(GRASSROOTS_OPENERS)} ${pick(data.complaints)}.`);
  } else {
    sentences.push(`${capitalise(pick(data.complaints))}.`);
  }

  if (chance(0.75)) {
    const terms = pickMany(data.core, 2);
    sentences.push(
      pick(GRASSROOTS_BODIES)
        .replace("{a}", terms[0])
        .replace("{b}", terms[1] ?? terms[0]),
    );
  }

  if (chance(0.4)) {
    sentences.push(`Also ${pick(data.complaints)}.`);
  }

  // Bridge: the public quotes official phrasing back, usually to dispute it.
  // This is what puts institutional vocabulary into grassroots documents, and
  // it is the main reason the narrative gap lands somewhere plausible rather
  // than at the ceiling.
  if (chance(0.35)) {
    sentences.push(
      pick(PUBLIC_QUOTING_OFFICIAL)
        .replace("{official}", pick(data.core))
        .replace("{verb}", pick(data.verbs)),
    );
  }

  // Planted phenomenon 1 · the sense of "gateway" flips in the current window.
  if (subject === "roads" || subject === "digital") {
    const useDigitalSense = week >= CURRENT_WEEK;
    if (chance(0.55)) {
      sentences.push(pick(useDigitalSense ? GATEWAY_DIGITAL : GATEWAY_INFRASTRUCTURE));
    }
  }

  // Planted phenomenon 2 · the coinage appears in public talk from week 3.
  if (week >= QUEUE_FATIGUE_COINED && chance(0.22)) {
    sentences.push(pick(QUEUE_FATIGUE_GRASSROOTS));
  }

  if (chance(0.5)) sentences.push(pick(GRASSROOTS_CLOSERS));

  return {
    text: sentences.join(" "),
    published_at: timestampIn(week),
    url: `https://example-forum.invalid/t/${week}-${randomInt(10000, 99999)}`,
    topic: subject,
    location: chance(0.6) ? pick(LOCATIONS) : null,
    engagement: randomInt(0, 240),
  };
}

function pressDocument(week: number, subject: SubjectKey): CorpusRecord {
  const data = SUBJECTS[subject];
  const sentences: string[] = [];

  sentences.push(
    `${pick(PRESS_OPENERS)} ${pick(data.core)} ${pick(data.stateOnly)} has been ` +
      `${pick(data.verbs)} in several areas of the district.`,
  );
  sentences.push(
    `Residents interviewed for this report described the same ${pick(data.core)} ` +
      `differently, saying ${pick(data.complaints)}.`,
  );

  // Press is where the two senses of "gateway" briefly coexist, which is
  // realistic and also makes the drift harder to detect — a good property for
  // a test corpus.
  if ((subject === "roads" || subject === "digital") && chance(0.4)) {
    sentences.push(pick(week >= CURRENT_WEEK ? GATEWAY_DIGITAL : GATEWAY_INFRASTRUCTURE));
  }

  if (week >= QUEUE_FATIGUE_COINED + 1 && chance(0.2)) {
    sentences.push(
      `The phrase queue fatigue has begun circulating among applicants describing repeated visits.`,
    );
  }

  sentences.push(
    `The ${pick(DEPARTMENTS)} did not respond to a request for comment before publication.`,
  );

  return {
    text: sentences.join(" "),
    published_at: timestampIn(week),
    url: `https://example-press.invalid/${week}/${randomInt(1000, 9999)}`,
    topic: subject,
    location: chance(0.5) ? pick(LOCATIONS) : null,
    engagement: randomInt(0, 60),
  };
}

// ── Source plan ─────────────────────────────────────────────────────────────

interface SourcePlan {
  slug: string;
  name: string;
  perWeek: number;
  generate: (week: number, subject: SubjectKey) => CorpusRecord;
}

/**
 * Volumes are set so each weekly window clears the analysis stages' minimums
 * with margin: the drift stage needs 40 documents per window and enough shared
 * vocabulary to fit a rotation on, which in practice means a few hundred
 * documents a week rather than a few dozen.
 *
 * The grassroots:state ratio of roughly 4:1 is also deliberate. Public
 * discourse genuinely outvolumes official communication by about that much,
 * and the log-odds estimator the lexicon stage uses has to cope with unbalanced
 * groups — testing it on balanced ones would be testing the easy case.
 */
const SOURCES: SourcePlan[] = [
  { slug: "ministry-of-rural-development", name: "Ministry of Rural Development", perWeek: 30, generate: stateDocument },
  { slug: "department-of-digital-services", name: "Department of Digital Services", perWeek: 26, generate: stateDocument },
  { slug: "national-press-service", name: "National Press Service", perWeek: 34, generate: pressDocument },
  { slug: "citizen-community-forum", name: "Citizen Community Forum", perWeek: 120, generate: grassrootsDocument },
  { slug: "public-social-feed", name: "Public Social Feed", perWeek: 105, generate: grassrootsDocument },
];

/**
 * Subject mix for a week.
 *
 * Weighted, with the water surge folded in at week 7. Weighting rather than
 * uniform choice so the topic model sees topics of genuinely different sizes,
 * which is the case it has to handle in real data.
 */
function chooseSubject(week: number): SubjectKey {
  const weights: Record<SubjectKey, number> = {
    water: 1,
    roads: 1.1,
    digital: 1.3,
    employment: 0.9,
    housing: 1,
  };

  // Planted phenomenon 3 · water discussion surges in week 7 and stays elevated.
  if (week === WATER_SURGE_WEEK) weights.water *= WATER_SURGE_MULTIPLIER;
  else if (week > WATER_SURGE_WEEK) weights.water *= 1.8;

  const total = SUBJECT_KEYS.reduce((sum, key) => sum + weights[key], 0);
  let roll = random() * total;

  for (const key of SUBJECT_KEYS) {
    roll -= weights[key];
    if (roll <= 0) return key;
  }
  return SUBJECT_KEYS[0];
}

async function main(): Promise<void> {
  const outputDir = join(process.cwd(), "data", "corpus");
  await mkdir(outputDir, { recursive: true });

  let grandTotal = 0;
  const summary: string[] = [];

  for (const source of SOURCES) {
    const records: CorpusRecord[] = [];

    for (let week = 0; week < TOTAL_WEEKS; week++) {
      // ±25% week-to-week variation, so volume is not suspiciously flat.
      const count = Math.round(source.perWeek * (0.75 + random() * 0.5));
      for (let i = 0; i < count; i++) {
        records.push(source.generate(week, chooseSubject(week)));
      }
    }

    records.sort((a, b) => a.published_at.localeCompare(b.published_at));

    await writeFile(
      join(outputDir, `${source.slug}.json`),
      `${JSON.stringify(records, null, 2)}\n`,
      "utf8",
    );

    grandTotal += records.length;
    summary.push(`  ${source.name.padEnd(34)} ${String(records.length).padStart(5)} documents`);
  }

  console.log(`Generated ${grandTotal} documents across ${SOURCES.length} sources.\n`);
  console.log(summary.join("\n"));
  console.log(`\nTimeline: ${TOTAL_WEEKS} weekly windows ending ${liveWindowStart.toISOString().slice(0, 10)} (live, incomplete).`);
  console.log(`\nPlanted signals the pipeline should recover:`);
  console.log(`  1. "gateway" shifts from road infrastructure to digital identity`);
  console.log(`     between the baseline window (${weekStart(BASELINE_WEEK).toISOString().slice(0, 10)})`);
  console.log(`     and the current window (${weekStart(CURRENT_WEEK).toISOString().slice(0, 10)}).`);
  console.log(`  2. "queue fatigue" coined in public discourse in week ${QUEUE_FATIGUE_COINED},`);
  console.log(`     adopted into official communication from week ${QUEUE_FATIGUE_ADOPTED}.`);
  console.log(`  3. Water-supply discussion surges ~${WATER_SURGE_MULTIPLIER}x in week ${WATER_SURGE_WEEK}.`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
