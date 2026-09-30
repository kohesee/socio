# Who moves whose meaning?

**Calibrated, style-erased usage-type comparison between an institution and its
public — with a direction test that survives the confounds that break the
obvious ones.**

This is the research contribution of the platform, written as the methods and
results sections of a paper. Code: `pipeline/` (`encoder.py`, `senses.py`,
`convergence.py`, `llm.py`, `study.py`); validation: `pipeline/tests/`;
reproduce with `npm run study`.

---

## 1 · Questions

The platform observes two registers of Indian public discourse: the Government
of India's press releases (PIB, the *state* register) and Reddit posts and
comments from r/india and seven metro subreddits (the *public*, or grassroots,
register).

- **RQ1** When the state and the public use the same word, do they use it the
  same way?
- **RQ2** When their usage converges, which side moves first?
- **RQ3** When the state takes up a word, does its usage move toward the
  public's?

### Related work, and what is new

Measuring how two communities use the same word differently with contextual
embeddings is established — for polarised online communities over time (Nature
HSSC 2024, *Evolving linguistic divergence on polarizing social media*; arXiv
2608.01176, *When Words Divide*), for moral vocabulary across parties (BJPolS,
*Lexical Ambiguity in Political Rhetoric*), and for semantic variation across
online communities (Del Tredici & Fernández 2017). Usage types as clusters of
contextual occurrences follow Giulianelli, Del Tredici & Fernández (2020).

What this study adds:

1. **Direction.** Prior work measures how far apart two communities are and
   whether that grows. It does not test which one moves toward the other. §4
   gives a direction estimator, and shows by simulation why three natural
   alternatives are biased.
2. **Institution against public.** The communities compared in prior work share
   a medium (Reddit against Reddit). A ministry's press release and a Reddit
   comment do not, and that difference in medium produces a confound (§3.3) the
   same-medium setting does not face.
3. **Style–use separation by leave-one-word-out concept erasure** (§3.3), which
   removes register style from occurrence vectors without erasing the
   word-specific differences in use that are the finding.
4. **Calibration throughout.** Every distance is corrected for the sample-size
   bias that dominates on real data (§3.4).
5. **Indian, partly code-mixed data**, with a multilingual encoder so Hinglish
   contexts are analysed rather than discarded.

---

## 2 · Data

| | |
|---|---|
| Period | 29 July – 22 September 2026, eight complete weeks |
| State | 1,160 PIB English press releases (PRID-sampled, every third release) |
| Public | 46,576 Reddit self-posts and comments (Arctic Shift archive), after removing bots, removed content, link-post titles and near-duplicate copypasta |
| Languages | 94% English; romanised Hindi, Bengali and Devanagari make up most of the rest |

Register is assigned structurally, by source, never by reading the text: a
PIB release is *state* because PIB published it. Inferring register from
language would build the answer into the measurement.

---

## 3 · Method

### 3.1 Words

Candidates are words used by both registers in at least 40 documents each
(893 words). The 600 most balanced are POS-tagged in their own sentences, and
those behaving as nouns in at least 60% of occurrences are kept — the usage of
an adjective moves with whatever it modifies that week, which is not a change
in the word. The 300 most balanced nouns are studied. The list is saved with
every run (`terms.json`), because the GPU tagger can flip a borderline word.

### 3.2 Occurrences and representation

Every occurrence is cut to ±32 words of context and encoded with
`intfloat/multilingual-e5-large` (XLM-RoBERTa-large, 1024 dimensions); its
vector is the mean of the last four layers over the word's own subword tokens.
At most 60 occurrences are sampled per word × register × week, and at most two
per document. In total: 138,556 occurrences (53,423 state, 85,133 public).

### 3.3 Separating style from use

Clustering the raw vectors found **register, not use**: 55% of usage types were
more than 85% one register (after weighting the registers equally), and almost
every word split into a "PIB" type and a "Reddit" type. A linear probe
predicted register from a held-out word's occurrence vectors with balanced
accuracy 0.93. The vectors encode the style of the surrounding text, and a
press release differs in style from a Reddit comment on every word.

Register information is therefore removed with LEACE (Belrose et al. 2023), the
closed-form affine map that removes all linear information about a concept with
least distortion. For a binary concept it is an oblique projection
`x' = x − σ·wᵀ(x − μ)/(wᵀσ)`, with `σ = Cov(x, z)` and `w = Σ⁻¹σ`.

The eraser must not be fitted on a word's own occurrences: if the state really
uses the word differently, that difference also predicts register and would be
erased with the style. A synthetic test (`tests/test_senses.py`) confirms the
circularity: own-word erasure removes a planted, word-specific difference in
use; leave-one-word-out erasure removes the shared style direction and keeps
it. On 300 words, one word is ~0.3% of a global eraser's statistics, and global
and leave-one-out erasure gave the same results (§5.4), so the global form is
used.

### 3.4 Usage types and calibrated distances

Each word's (centred, erased) occurrences are clustered by k-means with k from
2 to 4 chosen by cosine silhouette; each register's occurrences are weighted to
equal total mass, so a usage type only the state has is not absorbed into the
majority's clusters. One inventory per word is induced over all occurrences —
both registers, all weeks — so every distribution below is in the same
coordinates.

A distance between two samples is biased upward by sampling alone, more so for
small samples, and the state is the smaller side on every word. Gaps and drifts
are therefore Jensen–Shannon divergences between usage-type distributions,
each against its own permutation null (the two samples' labels pooled and
reshuffled); the reported quantity is observed minus null mean, with a
permutation p-value. Weekly p-values for a word are combined by Fisher's method
and corrected across words by Benjamini–Hochberg.

---

## 4 · The direction estimator

Let `s_k(w)` and `p_k(w)` be the state's and public's shares of usage type k in
week w, and `Δx(w) = x(w) − x(w − 1)`. The estimator is the **time-reversal
asymmetry of the cross-covariance of changes**:

    T(w) = Σ_k [ Δs_k(w) · Δp_k(w − 1)  −  Δp_k(w) · Δs_k(w − 1) ]

`T > 0` means the state's changes follow the public's earlier changes more than
the reverse: the public leads. For a synchronous coupling `s = λp + η` of any
strength, both cross-covariances equal `λγ(1)`, where γ is the autocovariance of
the public's changes, and cancel. Persistent gaps vanish in the differencing.
Mean reversion of a shared driver enters both terms through the same even
autocovariance. Sampling noise in the two registers is independent, so it
contributes nothing in expectation and needs no calibration. A true lag
`s(w) = λp(w − 1)` gives `λγ(0) − λγ(2) > 0`.

Across words the mean T is tested by randomisation: under the null the two
registers are exchangeable, exchanging them negates a word's T, and the mean is
compared with 10,000 random sign flips at the word level.

### 4.1 Three estimators that fail

Each of these was implemented and rejected by the simulation study
(`tests/test_convergence.py`), where the truth is known. The failures are the
confounds real data contains.

| Estimator | Confound | False positives at α = 0.05 |
|---|---|---|
| Error-correction regression (change on lagged gap to the other) | Regression to the mean: the noisier, smaller register "follows" by construction | biased in the direction of the smaller register |
| Lagged cross-distance asymmetry `d(p_w, s_{w−1}) − d(s_w, p_{w−1})` | Differential stability (Rogosa 1980): the more volatile register's future drifts further from anything | 43% |
| Relative predictive gain (own past vs other's past), unbiased quadratic distance | Mean reversion of a shared driver correlates with the gap; plain Granger regression fails the same way | 55% |

### 4.2 Validation of the estimator

Simulated corpora of 20 or 40 words over eight weeks, three usage types, state
samples of 9–20 occurrences a week and public samples of 60–120. The null
scenarios have a persistent gap and a shared, drifting driver to which the state
responds more weakly — linearly in one, in logit space in the other. 300
corpora per cell.

| Scenario | Words | Rejection at 0.05 | at 0.01 |
|---|---|---|---|
| Null, linear coupling | 20 / 40 | 0.067 / 0.060 | 0.010 / 0.013 |
| Null, nonlinear coupling | 20 / 40 | 0.067 / 0.033 | 0.003 / 0.000 |
| Public leads by one week | 20 / 40 | 0.990 / 1.000 | 0.953 / 1.000 |
| State leads by one week | 20 / 40 | 0.963 / 0.997 | 0.813 / 0.993 |

---

## 5 · Results

The main run uses global erasure and analysis seed 7. §5.5 repeats it with five
more seeds. Figures and per-word tables are in `paper/results/<run>/` after
`npm run study`. Divergences are Jensen–Shannon divergences in bits (maximum 1).

### 5.1 RQ1 — the registers use most shared nouns differently

**256 of 300 shared nouns (85%) differ significantly between the registers**
(Fisher-combined weekly permutation tests, Benjamini–Hochberg at 5%). The
median calibrated gap is 0.190 bits (interquartile range 0.084–0.326), against
a mean permutation null of 0.026. The difference is persistent rather than
episodic: 57 words differ significantly in all eight weeks, and only 18 in
none.

| | |
|---|---|
| Words with a significant gap (FDR 5%) | 256 / 300 |
| Median calibrated gap (IQR) | 0.190 bits (0.084–0.326) |
| Significant in all 8 weeks / in none | 57 / 18 |
| Usage types per word (k = 2 / 3 / 4) | 211 / 43 / 42 (4 words with one type) |
| Median gap by k = 2 / 3 / 4 | 0.174 / 0.249 / 0.270 bits |

The largest gaps are words that name something different in each register.
In PIB, 94% of occurrences of *vote* fall in a usage type that is the "vote of
thanks" closing an official function; on Reddit, 99.6% are voting. *Planning*
is project and town planning in one register and personal plans (a trip, a move
to Hyderabad) in the other; *reply* is a minister's written reply in the Rajya
Sabha against a reply in a thread. The
smallest are words both registers use in the same way — *registration*,
*students*, *Bengal*, *Maharashtra*, *Kolkata* — which is the check
that the gap is not simply the register difference renamed: a proper name or
an unambiguous common noun shows none.

### 5.2 RQ2 — no detectable leader

**Neither register leads.** Across 279 words with enough weekly data, the mean
time-reversal asymmetry is T = −0.0013 (public leads on 128 words, the state on
151), and the sign-flip randomisation test gives p = 0.46. The simulation study
(§4.2) puts the test's power at 0.96–1.00 for a one-week lead of the simulated
size on twenty words or more, so a systematic one-week lead of that size in
either direction would have been detected.

At the level of single words the picture is close to symmetric: 21 words have
a bootstrap interval for T entirely above zero and 29 entirely below. With six
weekly changes per word those intervals are not reliable individually, and
nothing here is reported per word; the point is that they do not lean one way.

### 5.3 RQ3 — take-ups

Fourteen words were taken up by the state during the eight weeks — a week in
which the word appears in at least ten releases and in at least three times
its earlier share of releases. Most take-ups are calendar-driven (*independence*
and *celebrations* around 15 August; *parliament*, *discussions* and *meeting*
during the monsoon session).

**Taking a word up does not move the state's usage toward the public's.** In
the take-up week the gap narrowed for 8 words and widened for 6; the mean
change is −0.016 bits against the word's gap in other weeks (sign-flip test,
p = 0.74). Individual changes run both ways and are large: the gap on
*celebrations* narrowed by 0.28, on *interaction* by 0.27 and on *parliament*
by 0.20, while on *discussions* and *meeting* it widened by 0.33 and 0.26. With fourteen events
the test can only rule out a large, consistent effect; it does not show there
is none.

### 5.4 Ablations

| | No erasure | Global erasure (main) | Leave-one-word-out |
|---|---|---|---|
| Register probe on held-out words (balanced accuracy) | 0.930 | 0.639 | — |
| Usage types > 85% one register | 55.0% | 24.5% | 24.9% |
| Significant term-weeks (of 2,022) | 1,753 | 1,413 | 1,444 |
| Direction test p | **0.092** | 0.46 | 0.863 |

_The no-erasure and leave-one-word-out columns come from runs made before the
per-word random seeding used everywhere else; re-runs on the current code write
to `paper/results/main-none` and `main-loo`._

**Without erasure the result changes.** Half the usage types are register
clusters, a sixth more term-weeks come out significant, and the direction test
moves to p = 0.09 — close to a finding that the registers' shares move with a
lead, produced by style rather than use. Erasure is what removes it.

**Global and leave-one-out erasure agree** on every quantity except the
direction p, which is not significant under either; the leave-one-out eraser
is the principled one (§3.3), and the global one is used because one shared
eraser leaves no word-to-word inconsistency a probe can exploit.

**Hinglish contexts change little.** Restricted to English-only contexts, the
same 281 words give 1,335 significant term-weeks, as many as with all
contexts; the median word has 1.2% of its occurrences in code-mixed text.

Erasure is partial (§6): a probe trained on other words still recovers register
from a held-out word's vectors at 0.64. Removing a learned style subspace before
LEACE lowers that only slowly — 0.63, 0.62, 0.61, 0.60, 0.59 at 5, 10, 20, 40
and 80 dimensions — so the reported gaps are upper bounds on differences in use.

### 5.5 Robustness across analysis seeds

The analysis seed controls usage-type induction (k-means starts) and every
permutation and randomisation null; the occurrence sample is held fixed.

| Seed | Significant gaps | Mean T | Public leads | Direction p | Take-ups narrowed / widened | Mean gap change | p |
|---|---|---|---|---|---|---|---|
| 7 (main) | 256 | −0.0013 | 128 / 279 | 0.46 | 8 / 6 | −0.016 | 0.74 |
| 1 | 253 | −0.0023 | 118 / 279 | 0.23 | 7 / 7 | −0.008 | 0.83 |
| 2 | 251 | −0.0014 | 127 / 279 | 0.44 | 8 / 6 | −0.025 | 0.66 |
| 3 | 251 | −0.0015 | 129 / 280 | 0.48 | 7 / 7 | −0.032 | 0.50 |
| 4 | 252 | −0.0006 | 124 / 280 | 0.78 | 7 / 7 | −0.015 | 0.75 |
| 5 | 254 | −0.0012 | 132 / 280 | 0.51 | 8 / 6 | −0.024 | 0.59 |

All three findings hold on every seed: 251–256 significant gaps, a direction
test that is never below p = 0.2, and take-ups that neither narrow nor widen the
gap. The sign of mean T is negative on every seed; with p between 0.23 and
0.78, that is not evidence of a state lead.

---

## 6 · Limitations

- **Eight weeks.** Direction is estimated from week-on-week changes; the
  simulation's power figures assume a one-week lag and effects of the size
  simulated. A slower lead, or one visible only at daily resolution, is not
  tested here.
- **Sampled state register.** Every third PIB PRID was fetched; state weekly
  volume varies from 63 to 198 releases, which is why take-ups are measured as
  rates.
- **Erasure is linear and partial.** A probe on words the eraser never saw
  still recovers register above chance; nonlinear style information remains.
  Remaining gaps are therefore upper bounds on differences in use.
- **Usage types are not senses.** They are clusters of contextual vectors; some
  are dictionary senses, some finer contextual regularities.
- **Reddit is not "the public".** It skews urban, English-speaking and young.
- **LLM labels name, they never measure.** Gemma 4 31B only labels usage types
  whose keywords are ambiguous; each label is stored with its source.

## References

- Belrose, N. et al. (2023). *LEACE: Perfect linear concept erasure in closed form.* NeurIPS.
- Benjamini, Y., & Hochberg, Y. (1995). *Controlling the false discovery rate.* JRSS B.
- Del Tredici, M., & Fernández, R. (2017). *Semantic variation in online communities of practice.* IWCS.
- Ethayarajh, K. (2019). *How contextual are contextualized word representations?* EMNLP.
- Giulianelli, M., Del Tredici, M., & Fernández, R. (2020). *Analysing lexical semantic change with contextualised word representations.* ACL.
- Phipson, B., & Smyth, G. (2010). *Permutation p-values should never be zero.* SAGMB.
- Rogosa, D. (1980). *A critique of cross-lagged correlation.* Psychological Bulletin.
- Wang, L. et al. (2024). *Multilingual E5 text embeddings.* arXiv:2402.05672.
