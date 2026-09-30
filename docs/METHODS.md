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

## 2 · TF-IDF

`src/lib/nlp/tfidf.ts`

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

`src/lib/nlp/topics.ts`, `src/lib/pipeline/stages/topics.ts`

### NMF over LDA

Non-negative matrix factorisation decomposes the TF-IDF matrix V (docs × terms)
into W (docs × k) and H (k × terms) with V ≈ W·H, via Lee & Seung multiplicative
updates. Non-negativity is what makes the output readable: a topic is always a
list of words that belong together, never words subtracted from each other.

LDA is the more common choice and is generative, which is a real advantage. It
is not used here because its Gibbs sampler converges slowly on the short, noisy
documents that dominate this corpus, and because it is stochastic between runs in
a way that makes topic identity unstable. NMF on TF-IDF is deterministic given a
seed and converges in a few hundred iterations.

Every product in the update is ordered to avoid materialising the dense
docs × terms reconstruction: `WᵀW` and `HHᵀ` are both k × k, so the large
dimension is only ever touched through V's sparse rows.

### What makes it *dynamic*

The corpus is cut into weekly windows and each is factorised independently. A
topic that persists comes back with different axes, a different index and often a
different label, so identity has to be re-established.

The factorisation carries the previous window's topics into the next as a prior:

```
min_{W,H >= 0}  ||V_t - W_t H_t||^2_F  +  lambda ||H_t - H_{t-1}||^2_F
```

The second term is the evolution prior. Topics may move, and movement costs.
`lambda` is the counterpart of `1/sigma^2` in Blei & Lafferty's state-space
formulation: at 0 this is an independent Lee & Seung fit, and at large values
topics are pinned nearly still.

The multiplicative update follows from splitting the gradient into its positive
and negative parts:

```
H <- H * (W^T V + lambda H_prev) / (W^T W H + lambda H + eps)
```

Both added terms are non-negative, so non-negativity is preserved without a
projection step, and at `lambda = 0` it reduces exactly to the original rule —
which `scripts/test-dtm.ts` asserts byte-for-byte rather than assuming.

**Why this matters more than smoothness.** The obvious benefit is that topics
evolve instead of being refitted. The larger one is that topic identity stops
being a guess. Row *i* of `H_t` is the successor of row *i* of `H_{t-1}` by
construction, so each live topic owns a row of the model (`topic_master.model_row`)
and keeps it for life. Nothing downstream has to reconstruct which new topic
corresponds to which old one by comparing outputs that refitting has already
degraded. Cosine matching survives only as a fallback, for a topic that retired
and returned.

**Birth and death.** A fixed-rank factorisation whose every row is held cannot
represent a new subject — the model can only deform what it has. The first
dynamic run showed this exactly: all twelve topics tracked all thirty-five
windows, and nothing new appeared in ten weeks of corpus. Perfect stability is
a poor result for a platform meant to catch emerging concerns. So the rank
carries spare unanchored rows, and a spare row becomes a topic only when it
holds a real share of the window's documents — NMF puts mass in every row it is
given, so persisting them unconditionally created three topics per window until
the rank ceiling, which is birth with nothing born. Retirement frees the row
again.

**Measured effect.** Against the same corpus, replacing independent fits plus
post-hoc matching with this:

| | before | after |
|---|---|---|
| live topics | ~26 | 18 |
| mean timeline length | fragmented | 33.6 of 35 windows |
| shortest timeline | 1 point | 27 points |
| topics "emerging" | 36 | 6 |

The emergence figure falling is the improvement, not a regression. Most of the
earlier 36 were the same subjects being rediscovered under new identities
because nothing carried them across windows — churn counted as emergence. The
six that remain persisted into later windows.

**What this is and is not.** This is the NMF formulation of dynamic topic
modelling (Saha & Sindhwani 2012; Greene & Cross 2016, who apply it to political
text). It is not Blei & Lafferty's LDA-DTM, which chains multinomial natural
parameters through a Gaussian state space and infers them with variational
Kalman smoothing. The NMF form fits the TF-IDF pipeline this platform already
runs on, and gives the same three properties: chained topics, a tunable
evolution rate, and birth and death.

### Coherence

NPMI (Bouma 2009; Lau et al. 2014) over document co-occurrence. Approaches +1 for
tightly co-occurring word sets, falls towards 0 or below for statistical
artefacts. A pair that never co-occurs scores −1 rather than 0 — treating it as 0
would flatter junk topics.

Negative coherence is surfaced in the UI in warning colour, because a topic whose
words never appear together is not a theme.

### Fitting on real text: balance

Two changes after the first run on real data, where one topic held 168 of a
week's 198 PIB releases and every other topic was public-only:

- **Shared vocabulary means comparable rates, not mere presence.** A term is
  shared if it is in ≥ 3 documents of each register **and** its document rate in
  one register is at most 8× its rate in the other (`MAX_RATE_RATIO`). "Shri" is
  in 70% of PIB releases and 0.3% of Reddit posts; it passed the old test and
  defined the register-sized topic. Pure numbers ("2026") are no longer tokens.
- **Each register has equal weight in the fit.** A real week is ~5,500 public
  documents to ~200 official ones, and NMF minimises squared error summed over
  documents, so the majority register decides the topics. Rows are scaled by
  √(N / (2·N_register)) before factorising and W is unscaled afterwards
  (`vectorise.register_weights`), so memberships are unaffected.

After both, every topic that week held documents from both registers.

A document with no weight on any topic is now unassigned (index −1). It was
previously assigned to topic 0 — `argmax` of a zero row — which padded the
first topic with every document the model could not place.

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
