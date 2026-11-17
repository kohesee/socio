# Methods

The algorithms behind each analytical claim, with the reasoning and the
references. Written to be defensible in a viva: for every number the dashboard
shows, this document says what it measures, how, and what it does not mean.

---

## 1 · Tokenisation

`src/lib/nlp/tokenize.ts`

Unicode-aware (`\p{L}`), so Devanagari, Tamil and Telugu text tokenises rather
than vanishing — the specification asks for regional language analysis.

Three decisions worth defending:

**Hashtags survive, with the `#` stripped but the fact recorded.** In grassroots
discourse a hashtag frequently *is* the coinage being tracked. Merging
`#farmerprotest` into the ordinary word loses that it was minted as a tag.

**`@`-handles are dropped entirely.** They identify individuals, and the ethical
controls rule out building a picture of any private person.

**No stemming.** Semantic drift is measured on surface forms. A stemmer would
collapse `movement` and `movements` into one vector whose drift is the average of
two possibly divergent senses.

### Stopwords

Three lists, kept separate because they answer different questions.

- `ENGLISH_STOPWORDS` — ordinary function words.
- `REGISTER_MARKERS` — `nobody`, `since`, `already`, `gone`. These carry no
  subject content but distribute very unevenly between formal and informal
  writing. The log-odds estimator in the lexicon stage is doing its job when it
  ranks them highly, which is exactly the problem: a list titled "emerging public
  vocabulary" topped by `every` and `nothing` is a true finding about English
  registers and a useless one about what the public is discussing.
- `GOVERNMENT_BOILERPLATE` — `hereby`, `pursuant`, `aforesaid`. **Opt-in.**
  Keep it when profiling how the state speaks (it is the fingerprint of the
  register); drop it when comparing registers (it swamps the comparison).

---

## 2 · TF-IDF (per-document keywords only)

`src/lib/nlp/tfidf.ts`

Used only to rank each document's own keywords for display and for the state
rhetoric table. Topics no longer use it (§4). IDF is computed over the NLP
batch, so a document's keywords depend slightly on which documents it was
batched with; nothing cross-document is computed from them.

Smoothed IDF, `log((1 + N) / (1 + df)) + 1` — the scikit-learn convention. The
smoothing matters because the corpus is streamed: a term appearing in every
document so far would otherwise get IDF 0 and vanish, then reappear with weight
the moment one more document arrives without it.

Sublinear TF (`1 + log(tf)`) and L2 row normalisation. Without normalisation,
long documents dominate every similarity computation purely by being long.

---

## 3 · Sentiment

`src/lib/nlp/sentiment.ts`

A VADER-style rule scorer: valence lexicon, intensifier multipliers, negation
within a three-token window, damping factor −0.74 on negation (flipping a valence
weakens it — "not good" is mildly negative, not strongly). Compound score squashed
to [−1, 1] by `x / √(x² + 15)`.

Scored on **raw text, not filtered tokens**, because negations and intensifiers
are precisely the function words a stopword filter removes — and dropping them
inverts the reading of "not a good outcome".

The lexicon deliberately excludes political identity terms. Several off-the-shelf
lexicons score `protest` and `activist` as inherently negative, which would bake a
political judgement into an instrument the specification requires to be
descriptive.

### What it does not measure

It scores the affective colouring of the *wording*, not the speaker's stance, and
it has no idea what sarcasm is. Official communication is written to sound
positive, so state text reliably scores higher than grassroots text about the
identical event. **That gap is an artefact of register, not of sentiment**, which
is why the platform reports the two series separately and never subtracts them.

Aggregates carry a standard error. A daily figure over nine posts is not the same
kind of number as one over nine hundred.

---

## 4 · Dynamic topic modelling

`pipeline/topics.py`, `pipeline/store.py`, `src/lib/pipeline/stages/topics.ts`;
tests in `pipeline/tests/test_topics.py`

### Why not TF-IDF and NMF any more

The first model factorised a TF-IDF matrix per window (NMF with a temporal
prior on the topic-term matrix). On real text it had three problems that more
tuning could not fix, because they came from the representation:

- **Words, not meanings.** A topic was a set of words that co-occurred in one
  week's documents. "Tanker", "water supply" and "pani nahi aaya" share no
  vocabulary, so the same subject split into several topics, and a subject
  whose wording shifted between weeks was retired and reborn.
- **Register first.** Official and public writing differ in nearly every word
  that is not a subject noun, so the factorisation found who was writing before
  what they were writing about. The fix was to fit on vocabulary both registers
  use at comparable rates — which threw away most of the vocabulary, and left
  the few state-only subjects with nothing to be named by.
- **Frequency, not subject.** On Reddit-scale weeks the topics were dominated
  by whatever the public repeated most that week.

### The model

Each document is embedded once with `intfloat/multilingual-e5-large`
(`passage:` prefix, mean-pooled, L2-normalised) and stored in
`digital_content_master.embedding`; the NLP stage embeds each batch as it
analyses it, and the topic stage embeds anything still missing. A window's fit
then reads vectors instead of re-encoding documents, and the service reads them
from the table rather than receiving tens of megabytes of floats per window.

A window is fitted in four steps.

1. **Register erasure.** LEACE (Belrose et al. 2023) is fitted on the window's
   documents with register as the concept, and applied to every embedding. It
   is the least-squares-optimal affine map after which no linear classifier can
   predict register. This is the embedding counterpart of the old
   shared-vocabulary restriction, without discarding anything.
2. **A space to cluster in.** The erased embeddings are centred, reduced to 64
   principal components and put back on the unit sphere. Raw e5 embeddings sit
   in a narrow cone: on a real week every document was 0.42–0.49 from every
   topic centre, and the median margin between a post's nearest and
   second-nearest topic was 3–5%, so posts that matched no subject landed
   almost arbitrarily. Centring and reducing removes the direction the cone
   points along; the median margin roughly doubles (0.04 → 0.09 on four real
   weeks).
3. **Weighted k-means with a centroid prior.** The smaller register gets a share
   of the mass proportional to the square root of its size — about 15% for
   ~150 releases against ~5,500 posts — and never less than its raw share.
   Unweighted, the state could only form topics out of what the public left
   unexplained. Equal mass was the first answer and over-corrected: each
   release weighed as much as thirty posts, ten of sixteen topics went to
   clusters of 2–31 releases, and the public — 97% of the documents — was
   squeezed into catch-alls of 1,000+ posts that then attached themselves to
   release topics and took their names. The model fits 24 topics a window
   (`PIPELINE_TOPIC_COUNT`); at 12–16, a week's very varied posts collapsed
   into catch-alls whatever the weighting. Each row that a live topic owns
   starts at that topic's centroid from the previous window and is re-estimated
   as

   ```
   c_k = (Σ_{i in k} w_i x_i  +  λ m̄ c_k^prev) / (Σ_{i in k} w_i  +  λ m̄)
   ```

   — the posterior mean under a Gaussian prior on last window's centroid,
   worth λ = 0.35 of a typical topic's mass m̄. Free rows are seeded by
   k-means++ away from the anchored ones, the best of five restarts is kept, and
   iteration stops once under 0.5% of documents change topic.
4. **Labels.** Each topic's keywords are the words most over-represented in its
   documents by z-scored log odds of document frequency (Monroe, Colaresi &
   Quinn 2008), computed within each register — the topic's state documents
   against the window's other state documents, and likewise for the public —
   and combined by Stouffer's method. A register's filler is as common inside a
   topic as outside it among that register's documents, so "shri" and
   "hon'ble" cannot name a topic, while "rozgar" can name a state-only one.
   Terms must reach z ≥ 1.96, and **a register names a topic only if it holds
   at least a quarter of it.** When a topic held both registers, its releases
   and its posts shared almost no distinctive words (Jaccard 0.00–0.04 on four
   real weeks): the registers rarely discuss the same thing in the same week, so
   a few releases in a topic of posts are not evidence of a shared subject. They
   used to name it anyway, because their words were concentrated and the
   posts' were not — "Campaign swachhata" was 205 releases about cleanliness
   and 5,011 posts about everything else. A topic with no word distinctive
   enough is labelled "(no clear subject)" rather than given an invented name.

Centroids are stored raw in `topic_master.centroid` and mapped through the
current window's eraser and cluster space when used, so last week's centroid
stays meaningful when this week's eraser and principal components differ.

A topic is renamed only from a window in which it holds at least 12 documents:
the last windows of a snapshot hold a handful, every word in them ties, and a
topic of 13,000 posts was once renamed "Undertake product" from two releases.

### Identity, birth and death

Unchanged from the NMF model, because they were answers to this project's
problems rather than to NMF's. Row *i* of this window's fit continues row *i* of
the last, so each live topic owns a row (`topic_master.model_row`) for life, and
identity is a lookup rather than a similarity guess. The rank carries three
spare rows so a new subject has somewhere to form; a spare row becomes a topic
only when it holds at least 12 documents, and 2% of **either register's**
documents that week (and at least 6 of them) — half an average topic's share at
24 topics.

Size cannot be the whole test. k-means fills every row it is given, so a spare
row always holds an ordinary slice of the window, and the first run of the
24-topic model "created" two or three topics in every window until it reached
its cap of 48. A spare row must also be **emerging**: its documents at least
1.5 times as likely to be new to the window (published in the last step, so
not in the previous window — about 2 days in 7) as the window's documents
overall. On three real weeks the spare rows that had been becoming topics were
exactly as fresh as the established ones (0.24–0.38, against a window's
0.27–0.30): finer subjects carved out of existing material — doctors and
AIIMS, college admissions — not subjects appearing. A spare row whose
documents mostly sat in one live topic a window ago is refused too, as that
topic splitting. Documents in a refused row go to their next-nearest topic.
With both tests the model held 24 topics and created one new one in its first
twelve windows. A share of the whole window let a
subject the state spent a fifth of its releases on go unrecorded because the
public did not discuss it — the first real run of this model dropped half a
week's releases that way.
Topics with no documents for three window spans retire and free their row.

### What the tests check

`pipeline/tests/test_topics.py` builds windows in which every document is a
subject direction plus a strong register-style direction plus noise, with the
public outnumbering the state as in real weeks, and checks that topics recover
subjects (purity > 0.95) while the same data clustered without erasure puts the
state in topics of its own; that a topic keeps its row across windows under the
prior; that a new subject forms in a free row; that labels name subjects, not
register filler, including for a state-only topic; and that documents without
an embedding get no topic.

**Limitation.** The eraser is fitted on the window, so a subject only one
register discusses is register information too, and part of it is erased with
the style. At a realistic share — a state-only subject a seventh or a quarter of
the week's releases — it still gets its own topic; at nearly half of them the
eraser can merge it into a neighbouring subject.

### On the real corpus

One week (18–24 September, partly analysed at the time: 3,352 documents) gave
topics such as *UPI, pay, MDR, credit card* (26 state, 216 public documents),
*awareness, hospital, rabies, campaign* (31 / 30), *youth, rozgar, appointment
letters* (17 / 4), *Modi, PMO, wishes* (23 / 2), and on the public side city
recommendations, national politics (*BJP, caste, Hindi*) and moral argument —
subjects, and several shared between the registers.

### Coherence

NPMI (Bouma 2009; Lau et al. 2014) over document co-occurrence. Approaches +1 for
tightly co-occurring word sets, falls towards 0 or below for statistical
artefacts. A pair that never co-occurs scores −1 rather than 0 — treating it as 0
would flatter junk topics.

Negative coherence is surfaced in the UI in warning colour, because a topic whose
words never appear together is not a theme.

---

## 5 · Semantic drift

`src/lib/nlp/embeddings.ts`, `src/lib/nlp/linalg.ts`

The most involved method here, and the one most able to mislead.

### The construction

Levy & Goldberg (2014) for the embeddings, Hamilton, Leskovec & Jurafsky (2016)
for the across-time alignment.

1. **Co-occurrence.** Per window, count how often each word appears near each
   other word, within a symmetric 5-token window, weighted by 1/distance
   (GloVe's harmonic weighting). Windows are **sentence-bounded** — a context
   window must not reach across a full stop, or the vectors pick up spurious
   associations between the end of one thought and the start of the next.

2. **PPMI.** Reweight as positive pointwise mutual information, so "appears near"
   means "appears near more than chance predicts". Shifted by log k (equivalent
   to negative sampling with k samples) and clipped at zero, which suppresses the
   long tail of weak associations and makes the matrix sparse enough for a fast
   solver. Context distributional smoothing at α = 0.75 flattens the context
   marginal, stopping rare context words from receiving implausibly high PMI
   purely because their denominators are small.

3. **Truncated SVD.** Randomised SVD (Halko, Martinsson & Tropp 2011) to 256
   dimensions, with two power iterations — PPMI matrices have a slowly decaying
   spectrum, so two is the floor for a usable basis. Rows scaled by Σ^0.5 rather
   than Σ: Levy & Goldberg found the symmetric square-root scaling gives markedly
   better similarity behaviour, because it stops the leading, largely
   frequency-driven components from dominating every cosine.

4. **Procrustes alignment.** Each window's SVD picks its axes freely, so
   unaligned windows would report enormous "drift" for every word caused entirely
   by the decomposition. `orthogonalProcrustes(A, B)` finds the rotation R
   minimising ‖A·R − B‖_F via R = U·Vᵀ where U·Σ·Vᵀ = SVD(AᵀB), fitted on the
   vocabulary the two windows share. Below 50 shared anchors the function
   **refuses** rather than returning a plausible-looking wrong answer.

### The measure: local neighbourhood, not global cosine

This is the decision that makes the detector work, and it was arrived at by
watching the global measure fail.

A truncated SVD's leading components encode frequency and broad topical position,
not fine-grained sense. A term used sixty times a window sits in the dense,
high-frequency region in both windows, so even a complete change of sense moves
it only slightly in global cosine terms. Meanwhile a term used eleven times has a
vector determined by eleven contexts, and re-drawing eleven more moves it a long
way for reasons that are pure sampling noise.

Measured on this project's own test corpus, with a sense flip planted on
`gateway`:

| Measure | `gateway` score | Rank |
| --- | --- | --- |
| Global cosine distance | 0.061 | 83rd of 169 |
| Local neighbourhood | 0.948 | **1st of 169** |

The top of the global ranking was entirely low-frequency noise. The local measure
(Hamilton et al. §4) instead asks: *has this word changed the company it keeps?*
Take the union of its nearest neighbours in both windows, build a vector of its
similarity to each of them within each window, and compare those two vectors.

It has a second useful property: because it only ever compares similarities
*within* a single window, it does not depend on the two spaces being aligned, so
the reported number does not inherit alignment error.

### The noise floor

On real text the local measure alone is not a finding. Measured on one real
week of Reddit (baseline 9–15 Sep, current 16–22 Sep 2026), the median noun
scored 0.74 between two random halves of the **same** week, and 0.79 between
the two weeks. A fixed threshold (the old 0.35) flagged 717 of 817 nouns, and
the ranking was led by `effect`, `measure`, `instance` — words whose
neighbourhoods are simply unstable at a few dozen occurrences.

So every term is measured against its own noise (`drift.noise_controls`):

1. Split each window into two halves **by document** (a sentence-level split
   leaks long documents into both halves and understates the noise).
2. Embed the four halves and score each term in four cross-period pairs
   (B₁C₁, B₂C₂, B₁C₂, B₂C₁) and two same-period pairs (B₁B₂, C₁C₂). All six
   comparisons are at the same sample size, so they are directly comparable.
3. `noise_floor` = mean same-period score; `excess` = mean cross-period score −
   `noise_floor`.
4. Flag a term only if **every** cross-period score exceeds **every**
   same-period score and `excess ≥ PIPELINE_DRIFT_MIN_EXCESS` (0.2).

This is the shuffled-corpus control of Dubossarsky, Weinshall & Grossman (2017),
applied per term. On the same real week it leaves a short list led by
`reservation` (legislative seats → caste, merit) and `seats` (reserved seats →
elections). `pipeline/tests/test_real_data_guards.py` checks both directions:
two samples of pure noise flag nothing, and a planted shift still ranks first.

Drift is measured on grassroots text by default (`PIPELINE_DRIFT_REGISTER`).
Pooled with PIB releases, a word's neighbourhood mostly tracks which ministries
happened to publish that week.

### Guards

- A term must occur ≥ 10 times in **both** windows.
- The embedding vocabulary is deliberately wider than the reporting threshold
  (min count 5 vs report at 10), because every additional common word is a usable
  Procrustes anchor even though nobody will ask whether `district` drifted.
- Each window needs ≥ 40 documents.
- Combined occurrences under 30 are graded *low evidence* in the UI.
- Every detection stores the collocate lists that are the actual evidence.
- Nothing is marked validated until a researcher signs off.

### What a high score does not mean

That the word's dictionary meaning changed. A term can score highly because the
*topic* it appears in shifted — a word tied to one news event looks like it
drifted when the event ends. Separating semantic change from topical churn
requires reading the documents. That is what validation is for.

---

## 6 · Narrative gap

`src/lib/nlp/metrics.ts`

### Jensen-Shannon divergence

The headline metric: how differently do the two registers distribute their
vocabulary? Computed in base 2, so it is bounded in [0, 1] and interpretable
without reference to the corpus — 0 means identical usage, 1 means no shared
vocabulary.

JS rather than KL because KL is asymmetric and undefined wherever one
distribution has mass and the other has none, which for two registers of
discourse is most of the vocabulary.

**Unigrams only.** The lexicon stage indexes bigrams as well, and should — many
grassroots coinages are two words. But bigrams are catastrophic for a
distributional divergence: the bigram vocabulary is enormous, nearly every bigram
occurs once, and essentially none is shared between registers that phrase things
differently. Including them pins the divergence near its ceiling regardless of how
much vocabulary the registers actually share.

### Per-term: log-odds with an informative prior (align stage)

Monroe, Colaresi & Quinn (2008). The right tool for "which words distinguish these
two groups". Raw frequency differences are dominated by common words; plain
log-odds are dominated by rare ones. This estimator regularises towards the
combined corpus and divides by its own standard error, giving a z-score:
|z| > 1.96 is the conventional 5% threshold.

Used by the align stage, per topic, to find each register's characteristic
vocabulary for a shared subject.

### Emerging public vocabulary (lexicon stage)

The lexicon used to be "terms the public uses more than the state", by the
estimator above over one window. On real text that is a list of informal
English — 776 terms in one week, led by `can't`, `right`, `good`, `life` — none
of it emerging. The table the specification describes stores *emerging*
vocabulary, which is a claim about time. A term is admitted when:

- its share of public **documents** this window rises against the previous 21
  days: `documentLogOdds(df_now, N_now, df_before, N_before) ≥ 3`;
- the public carries it: its share of public documents exceeds its share of
  official ones (z > 0);
- it is in at least 5 public documents;
- a single word must behave as a noun in the sentences it occurred in (POS-tagged
  by the AI service's `/noun_terms`). Without this, `especially`, `personally`
  and `crowded` rose in some week and were later reported as adopted.

The baseline must also span at least 14 days of history, not merely hold 100
documents: two days of real Reddit is over a thousand documents, and against it
ordinary words look new.

`documentLogOdds` is the z of a Haldane-smoothed log odds ratio of two
proportions. Documents, not tokens, because one post repeating a word thirty
times is one voice. z ≥ 3 rather than 1.96 because thousands of terms are
tested in every window. Until the previous 21 days hold 100 public documents
the stage reports that it is building a baseline and admits nothing.

On the week of 16 September 2026 (r/india subset) this found the public dispute over UPI
merchant charges — `upi`, `mdr`, `merchants`, `shopkeepers`, `gst` — unprompted.

### Crossings

A tracked public term is marked adopted when official communication that had
**not used it at all** in the previous 21 days now uses it in at least 2
documents, and the term was admitted as public vocabulary in an earlier window.
The absence condition is what makes this a crossing. The previous rule (any
public-distinctive term the state used five times) marked 144 ordinary words
"adopted" in one real week — `able`, `another`, `around`.

---

## 7 · Statistics

`src/lib/nlp/metrics.ts`

**Pearson correlation** with a two-tailed t-test. The p-value comes from the
regularised incomplete beta function via the Numerical Recipes §6.4 continued
fraction, accurate to ~1e-10.

**Cross-correlation** across ±14 lags, so "grassroots language moves before
official language" becomes testable rather than assertable: correlate at several
day offsets and see which maximises the relationship. The hypothesis engine
reports whether the stated lag is where the relationship actually peaks, or
whether the hypothesis picked a lag that happens to flatter it.

**Caveat, stated in the UI as well as here.** Both series in any test are daily
aggregates of the same corpus. They are autocorrelated, which inflates apparent
significance, and they are not independent measurements. p-values here are a
screen for which hypotheses deserve a proper look, not evidence.

**Burst detection** for alerts: z-score against a trailing baseline, with a
minimum baseline standard deviation so a series flat at zero does not report an
infinite z on its first observation.

**Time decay** for lexicon popularity: exponential with a 30-day half-life,
because the question `popularity_score` answers is "what are people saying now".

---

## 8 · Linear algebra

`src/lib/nlp/linalg.ts`

Written out rather than imported. The matrices are small (a few thousand rows,
256 columns) and a numerical dependency shipping a WASM blob is a worse trade
than 300 lines of transparent arithmetic — particularly for a project whose
examiners will ask how semantic drift is computed.

| Routine | Method | Note |
| --- | --- | --- |
| Truncated SVD | Randomised (Halko et al. 2011) | Seeded; two power iterations |
| Symmetric eigen | Cyclic Jacobi | Unconditionally stable on symmetric input |
| Small SVD | Via eigendecomposition of AᵀA | Squaring costs ~half the digits; acceptable because it runs only on the tiny d×d Procrustes matrix where singular values are O(1) |
| Orthonormalisation | Modified Gram-Schmidt | Classical loses orthogonality badly on the near-dependent columns that sketch matrices become after a power iteration |
| Procrustes | R = U·Vᵀ from SVD(AᵀB) | |

The PRNG is seeded `mulberry32`. Two runs over the same corpus produce the same
embedding space; without that, drift scores would wobble between runs for reasons
unrelated to the language.

---

## References

- Dubossarsky, H., Weinshall, D., & Grossman, E. (2017). *Outta Control: Laws of Semantic Change and Inherent Biases in Word Representation Models.* EMNLP.
- Bouma, G. (2009). *Normalized (Pointwise) Mutual Information in Collocation Extraction.*
- Halko, N., Martinsson, P.-G., & Tropp, J. (2011). *Finding Structure with Randomness.* SIAM Review 53(2).
- Hamilton, W., Leskovec, J., & Jurafsky, D. (2016). *Diachronic Word Embeddings Reveal Statistical Laws of Semantic Change.* ACL.
- Hutto, C., & Gilbert, E. (2014). *VADER: A Parsimonious Rule-based Model for Sentiment Analysis of Social Media Text.* ICWSM.
- Lau, J. H., Newman, D., & Baldwin, T. (2014). *Machine Reading Tea Leaves: Automatically Evaluating Topic Coherence.* EACL.
- Lee, D., & Seung, H. (2001). *Algorithms for Non-negative Matrix Factorization.* NIPS.
- Levy, O., & Goldberg, Y. (2014). *Neural Word Embedding as Implicit Matrix Factorization.* NIPS.
- Monroe, B., Colaresi, M., & Quinn, K. (2008). *Fightin' Words: Lexical Feature Selection for Identifying Content of Political Conflict.* Political Analysis 16(4).
