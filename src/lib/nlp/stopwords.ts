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
 * scikit-learn's English list (Glasgow IR group), merged in because the list
 * above was written against a synthetic corpus and was missing a good third of
 * ordinary English: "whereas", "whatever", "somehow", "became", "around". On
 * real text every one of those surfaced as "emerging public vocabulary".
 */
const GLASGOW_CONTENT_WORDS = new Set([
  "bill", "fire", "system", "interest", "empty", "fill", "mill", "name", "detail",
  "describe", "cry", "serious", "front", "bottom", "top", "side", "show", "move",
  "full", "amount",
]);

const GLASGOW_STOPWORDS = `
a about above across after afterwards again against all almost alone along
already also although always am among amongst amoungst amount an and another
any anyhow anyone anything anyway anywhere are around as at back be became
because become becomes becoming been before beforehand behind being below
beside besides between beyond bill both bottom but by call can cannot cant co
con could couldnt cry de describe detail do done down due during each eg eight
either eleven else elsewhere empty enough etc even ever every everyone
everything everywhere except few fifteen fifty fill find fire first five for
former formerly forty found four from front full further get give go had has
hasnt have he hence her here hereafter hereby herein hereupon hers herself him
himself his how however hundred i ie if in inc indeed interest into is it its
itself keep last latter latterly least less ltd made many may me meanwhile
might mill mine more moreover most mostly move much must my myself name namely
neither never nevertheless next nine no nobody none noone nor not nothing now
nowhere of off often on once one only onto or other others otherwise our ours
ourselves out over own part per perhaps please put rather re same see seem
seemed seeming seems serious several she should show side since sincere six
sixty so some somehow someone something sometime sometimes somewhere still
such system take ten than that the their them themselves then thence there
thereafter thereby therefore therein thereupon these they thick thin third
this those though three through throughout thru thus to together too top
toward towards twelve twenty two un under until up upon us very via was we
well were what whatever when whence whenever where whereafter whereas whereby
wherein whereupon wherever whether which while whither who whoever whole whom
whose why will with within without would yet you your yours yourself
yourselves
`
  .trim()
  .split(/\s+/)
  // The Glasgow list was built for document retrieval and treats some nouns as
  // noise. In civic text they are the subject: a farm bill, a fire, a tax
  // system, interest rates, empty tanks.
  .filter((word) => !GLASGOW_CONTENT_WORDS.has(word));

/**
 * How people actually write online.
 *
 * Contractions without the apostrophe ("dont", "im"), filler ("literally",
 * "gonna"), address terms ("bro", "guys") and bare evaluations ("good",
 * "wrong", "sure"). Measured on eight weeks of r/india, these were the top of
 * the grassroots lexicon — `can't`, `right`, `good`, `sure`, `guy`, `yes` —
 * which is a true statement about informal English and says nothing about what
 * the public was discussing. Sentiment does not read this list; it scores the
 * evaluations with its own lexicon.
 */
const CONVERSATIONAL = `
can't cant dont didnt doesnt isnt wasnt arent werent wont wouldnt couldnt
shouldnt havent hasnt hadnt im ive id ill youre youve youd theyre theyve
thats theres whats heres lets aint y'all ya u ur pls plz thx
yeah yes yep yup nope nah ok okay okey lol lmao haha hahaha omg wtf btw imo
imho tbh idk iirc fyi etc eg ie vs
bro bhai dude guy guys man sir mam madam folks
gonna wanna gotta kinda sorta dunno lemme
like literally actually honestly seriously simply exactly totally
stuff thing things lot lots bit kind sort type
good bad great better best worse worst nice fine right wrong sure true false
real big small little huge whole
might may must shall will would could should can
said saying says tell telling told talk talking
anyone someone everyone anything something everything nothing
also even still yet already just only really very much many
post posted posts thread reddit sub subreddit upvoted downvoted op mods
hai hain nahi nahin kya bhi aur ka ki ke ko se mein toh yeh ye woh wo kuch
sab abhi bhai yaar acha accha bahut matlab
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
  ...GLASGOW_STOPWORDS,
  ...CONVERSATIONAL,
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
  // Honorifics and datelines. PIB puts "Shri" before every name and a date on
  // every paragraph; left in, they were the defining terms of the one topic
  // that absorbed 168 of 198 official documents in a real week.
  "shri", "smt", "sh", "kumari", "hon'ble", "honble", "dr", "ji",
  "january", "february", "march", "april", "may", "june", "july", "august",
  "september", "october", "november", "december",
  "monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday",
  "pib", "release", "posted",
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
