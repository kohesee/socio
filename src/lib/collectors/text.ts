/**
 * Cleaning real text before it reaches the corpus.
 *
 * The simulation corpus is plain sentences. Real collected text is not: Reddit
 * is Markdown with quoted replies, links and bot footers; PIB is HTML with
 * inline styles, entities and a sign-off block; a third of what PIB publishes
 * is in Hindi or another Indian language. Every one of those, left in, turns
 * into a feature the models happily fit:
 *
 *   · a quoted parent comment counts the same words twice, once per reply;
 *   · `&rsquo;` survives as the token "rsquo" and ranks as public vocabulary;
 *   · a Hindi release tokenises into Devanagari words that no English stopword
 *     list, sentiment lexicon or POS tagger knows, and dominates any topic it
 *     lands in.
 *
 * So cleaning happens once, at collection, and language is recorded on the
 * document. Analysis reads English only (see ANALYSIS_LANGUAGE) and says so,
 * rather than pretending an English pipeline understands Tamil.
 */

/** The language every analytical stage restricts itself to. */
export const ANALYSIS_LANGUAGE = "en";

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ",
  mdash: "—", ndash: "–", hellip: "…", rsquo: "'", lsquo: "'",
  rdquo: '"', ldquo: '"', sbquo: "'", bdquo: '"', times: "×",
  middot: "·", bull: "•", rarr: "→", larr: "←", deg: "°", rs: "₹",
  laquo: '"', raquo: '"', copy: "©", reg: "®", trade: "™", zwj: "", zwnj: "",
};

/** Decode HTML entities, named and numeric. Unknown named entities become a space. */
export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (_, body: string) => {
    if (body[0] === "#") {
      const code = body[1] === "x" || body[1] === "X"
        ? Number.parseInt(body.slice(2), 16)
        : Number(body.slice(1));
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : " ";
    }
    return NAMED_ENTITIES[body.toLowerCase()] ?? " ";
  });
}

/** HTML fragment → plain text, keeping paragraph breaks as newlines. */
export function htmlToText(html: string): string {
  const text = html
    .replace(/<(script|style|noscript|iframe)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|tr|h[1-6]|table|blockquote)>/gi, "\n")
    .replace(/<[^>]+>/g, " ");
  return normaliseWhitespace(decodeEntities(text));
}

export function normaliseWhitespace(text: string): string {
  return text
    .replace(/[\u200b-\u200d\ufeff]/g, "")
    .replace(/[ \t\u00a0]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Reddit Markdown → the words the author actually wrote.
 *
 * Quoted lines are removed, not unquoted. `> text` in a reply is somebody
 * else's words; keeping it would attribute them to the replier and count them
 * once for every reply that quotes them.
 */
export function cleanMarkdown(text: string): string {
  const withoutQuotes = text
    .split("\n")
    .filter((line) => !/^\s*(&gt;|>)/.test(line))
    .join("\n");

  return normaliseWhitespace(
    decodeEntities(withoutQuotes)
      .replace(/```[\s\S]*?```/g, " ")
      .replace(/`[^`]*`/g, " ")
      // [label](url) → label; ![alt](url) → nothing.
      .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
      .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/https?:\/\/\S+|www\.\S+/gi, " ")
      // Subreddit and user references carry no lexical content, and /u/ names a person.
      .replace(/(^|\s)\/?[ur]\/[A-Za-z0-9_-]+/g, " ")
      .replace(/(\*\*|__|~~|\^|\*|_)(?=\S)|(?<=\S)(\*\*|__|~~|\*|_)/g, "")
      .replace(/^#{1,6}\s+/gm, "")
      .replace(/^\s*[-*+]\s+/gm, "")
      .replace(/^\s*\|?[-:| ]{3,}\|?\s*$/gm, " ")
      .replace(/\|/g, " "),
  );
}

/** Placeholder bodies Reddit leaves when content is removed. */
const REMOVED = new Set(["[deleted]", "[removed]", "[ removed by reddit ]", "[removed by reddit]"]);

/**
 * Footers and whole comments written by bots.
 *
 * AutoModerator alone accounts for a visible share of r/india comments, and its
 * text is identical every time — which makes it the single most frequent
 * "public" utterance and a topic of its own if admitted.
 */
const BOT_MARKERS = [
  /i am a bot/i,
  /this action was performed automatically/i,
  /please contact the moderators/i,
  /^your (post|submission|comment|post\/comment) has been removed/i,
  /has been removed for violating/i,
  // The long form of the removal placeholder, which the short-form check above
  // misses: "[ Removed by Reddit ] Removed by Reddit on account of violating…"
  /^\s*\[\s*removed by reddit\s*\]/i,
];

export function isRemovedOrBot(text: string, author?: string | null): boolean {
  const trimmed = text.trim().toLowerCase();
  if (REMOVED.has(trimmed)) return true;
  if (author && /^(automoderator|.*bot)$/i.test(author)) return true;
  return BOT_MARKERS.some((pattern) => pattern.test(text));
}

/**
 * A key under which near-identical texts collide.
 *
 * Content hashing catches exact repeats. It does not catch copypasta: one r/pune
 * user posted the same 300-word comment twenty-four times in twenty minutes,
 * each copy ending slightly differently, and on its own it put fifteen words —
 * "pashan", "thrive", "dominated", "inch" — into that week's emerging public
 * vocabulary. The opening 160 letters and digits, case and spacing folded, are
 * the same across copies and almost never shared by two independent texts.
 */
export function nearDuplicateKey(text: string): string {
  return text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "").slice(0, 160);
}

// ── Language identification ────────────────────────────────────────────────

/**
 * A small language identifier, deliberately.
 *
 * What it has to decide is narrow: is this English, another script, or Hindi
 * written in Latin letters. The last case is the hard one and the common one on
 * Indian Reddit, and a general-purpose identifier trained on news text routinely
 * calls Hinglish "Indonesian" or "Tagalog". Marker words decide it here: a
 * sentence with "hai", "nahi" and "kya" in it is not English whatever its
 * alphabet.
 */
const SCRIPTS: Array<[RegExp, string]> = [
  [/[\u0900-\u097f]/g, "hi"],   // Devanagari — Hindi, Marathi and others; recorded as hi
  [/[\u0980-\u09ff]/g, "bn"],
  [/[\u0a00-\u0a7f]/g, "pa"],
  [/[\u0a80-\u0aff]/g, "gu"],
  [/[\u0b00-\u0b7f]/g, "or"],
  [/[\u0b80-\u0bff]/g, "ta"],
  [/[\u0c00-\u0c7f]/g, "te"],
  [/[\u0c80-\u0cff]/g, "kn"],
  [/[\u0d00-\u0d7f]/g, "ml"],
  [/[\u0600-\u06ff]/g, "ur"],
];

const ENGLISH_MARKERS = new Set(
  (
    "the and of to in is that for it with was on as are be this have by not " +
    "from at or but an they which you we his her their has had were been will " +
    "would there what all can if about more when so no do my me our your who"
  ).split(" "),
);

const ROMAN_HINDI_MARKERS = new Set(
  (
    "hai hain nahi nahin kya bhi aur ka ki ke ko se mein mai main tha thi the " +
    "yeh ye woh wo kuch sab abhi kaise kyun kyu toh bhai hoga raha rahe rahi " +
    "karo karna kar diya liya gaya jaata jata hota hoti apna apne mera meri " +
    "tera teri uska uski kisi koi aap tum hum yaar accha acha bahut bohot matlab"
  ).split(" "),
);

// "the", "to", "me", "main", "hum" and a few others are in both lists by
// spelling; they count for English only, since English uses them far more.
for (const word of ENGLISH_MARKERS) ROMAN_HINDI_MARKERS.delete(word);
ROMAN_HINDI_MARKERS.delete("main");

export interface LanguageGuess {
  /** ISO 639-1 code, `hi-Latn` for romanised Hindi, `und` when undecidable. */
  language: string;
  /** Share of the text's letters that are Latin. */
  latinShare: number;
}

export function detectLanguage(text: string): LanguageGuess {
  const letters = text.match(/\p{L}/gu)?.length ?? 0;
  if (letters === 0) return { language: "und", latinShare: 0 };

  const latin = text.match(/[a-z]/gi)?.length ?? 0;
  const latinShare = latin / letters;

  if (latinShare < 0.6) {
    let best = "und";
    let bestCount = 0;
    for (const [pattern, code] of SCRIPTS) {
      const count = text.match(pattern)?.length ?? 0;
      if (count > bestCount) {
        best = code;
        bestCount = count;
      }
    }
    return { language: best, latinShare };
  }

  const words = text.toLowerCase().match(/[a-z']+/g) ?? [];
  if (words.length < 4) return { language: "und", latinShare };

  let english = 0;
  let hindi = 0;
  for (const word of words) {
    if (ENGLISH_MARKERS.has(word)) english++;
    else if (ROMAN_HINDI_MARKERS.has(word)) hindi++;
  }

  if (hindi >= 3 && hindi >= english * 0.5) return { language: "hi-Latn", latinShare };
  // Real English prose runs at 25-45% function words; a headline or a list of
  // names can fall below this and is left undecided rather than guessed.
  if (english / words.length >= 0.12) return { language: "en", latinShare };
  return { language: "und", latinShare };
}
