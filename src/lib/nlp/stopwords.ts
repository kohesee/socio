/**
 * Stopword list.
 *
 * Two lists, kept separate on purpose.
 *
 * STOPWORDS is the ordinary English function-word list. GOVERNMENT_BOILERPLATE
 * holds the procedural filler that saturates official communication — "hereby",
 * "pursuant", "ministry" — and it is *not* applied by default. Removing it when
 * profiling state rhetoric would delete the very register markers that make
 * official language identifiable; removing it when comparing state against
 * grassroots vocabulary stops every comparison from being dominated by words
 * that only one side has any occasion to use. The caller decides which of those
 * two jobs it is doing.
 */

const ENGLISH_STOPWORDS = `
a about above after again against all am an and any are aren't as at be because
been before being below between both but by can cannot could couldn't did didn't
do does doesn't doing don't down during each few for from further had hadn't has
hasn't have haven't having he he'd he'll he's her here here's hers herself him
himself his how how's i i'd i'll i'm i've if in into is isn't it it's its itself
let's me more most mustn't my myself no nor not of off on once only or other
ought our ours ourselves out over own same shan't she she'd she'll she's should
shouldn't so some such than that that's the their theirs them themselves then
there there's these they they'd they'll they're they've this those through to
too under until up very was wasn't we we'd we'll we're we've were weren't what
what's when when's where where's which while who who's whom why why's with won't
would wouldn't you you'd you'll you're you've your yours yourself yourselves
also just get got make made many much even still back way well going go come
came said says say one two three new like really lot thing things something
anything everything someone anyone everyone people time year years day days
today tomorrow yesterday now then first last next
`
  .trim()
  .split(/\s+/);

/**
 * Register markers.
 *
 * These carry no subject content but distribute very unevenly between formal
 * and informal writing. Public posts are full of "nobody", "since", "already",
 * "gone"; official prose has almost no occasion for any of them.
 *
 * The log-odds estimator in the lexicon stage is doing its job when it ranks
 * them highly — which is exactly the problem. A list titled "emerging public
 * vocabulary" topped by "every" and "nothing" is a true finding about English
 * registers and a useless one about what the public is discussing. Removing
 * them leaves the register comparison to content words.
 *
 * Kept separate from the list above so the distinction stays visible: these are
 * removed because they are *uninformative about subject matter*, not because
 * they are frequent.
 */
const REGISTER_MARKERS = `
nobody noone nothing nowhere somebody somewhere anybody anywhere
every everybody everywhere each either neither
since already yet ever never always often sometimes usually rarely
gone went goes gets getting give given gives take taken takes
put puts keep keeps kept let lets leave leaves
know known knows think thinks thought see sees seen seem seems seemed
want wants wanted need needs needed try tries tried tell tells told
ask asks asked look looks looked find finds found feel feels felt
use using uses call calls
actually basically certainly definitely probably possibly maybe perhaps
however therefore moreover furthermore nevertheless nonetheless besides
though although unless whether whereas whilst
almost enough quite pretty fairly totally completely entirely
again anymore altogether meanwhile afterwards beforehand
`
  .trim()
  .split(/\s+/);

/**
 * Platform furniture. These appear at high frequency purely because of where
 * the text was collected, and carry no information about what was said.
 */
const PLATFORM_NOISE = [
  "rt", "via", "http", "https", "www", "com", "amp", "utm",
  "edit", "deleted", "removed", "nbsp", "quot",
  "subscribe", "comment", "comments", "upvote", "downvote", "repost",
  "read more", "click here", "source", "pic", "twitter", "instagram",
];

export const STOPWORDS: ReadonlySet<string> = new Set([
  ...ENGLISH_STOPWORDS,
  ...REGISTER_MARKERS,
  ...PLATFORM_NOISE,
]);

/**
 * Procedural vocabulary of official communication.
 *
 * Opt-in. See the note at the top of this file: these words are signal when the
 * question is "how does the state speak", and noise when the question is "which
 * concepts do the two registers share".
 */
export const GOVERNMENT_BOILERPLATE: ReadonlySet<string> = new Set([
  "hereby", "pursuant", "aforesaid", "whereas", "thereof", "therein",
  "notification", "gazette", "circular", "annexure", "clause", "subsection",
  "ministry", "department", "secretary", "undersigned", "competent",
  "authority", "shall", "accordance", "provisions", "prescribed",
  "aforementioned", "henceforth", "vide", "reference", "subject",
]);

/**
 * Terms never to be indexed, whatever the caller asks for.
 *
 * Slurs and identity-targeting epithets are excluded from the lexicon layer.
 * The platform's purpose is to describe how public language evolves; a ranked,
 * searchable index of who is being abused and with which word is a different
 * artefact with different consequences, and the spec's ethical controls rule it
 * out ("no automated political judgement", "context preservation"). Documents
 * containing them stay in the corpus verbatim for a human to read in context —
 * this list governs what gets *aggregated into a metric*, not what gets stored.
 *
 * Left empty here rather than shipped pre-filled: the terms are locale-specific,
 * and a deployment should populate this from a list its own review board owns.
 */
export const EXCLUDED_FROM_LEXICON: ReadonlySet<string> = new Set<string>([]);

/** Build a stopword set for a specific analytical job. */
export function stopwordsFor(
  job: "state-profile" | "register-comparison" | "general",
): ReadonlySet<string> {
  switch (job) {
    // Keep boilerplate: it is the fingerprint of the register.
    case "state-profile":
      return STOPWORDS;
    // Drop boilerplate: otherwise it swamps the comparison.
    case "register-comparison":
      return new Set([...STOPWORDS, ...GOVERNMENT_BOILERPLATE]);
    default:
      return STOPWORDS;
  }
}
