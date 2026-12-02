# Pasketti phonetic transcription evaluation review

The fine-tuned evaluator measures base-phone transcription on clips it can score. Sarah’s CSV reanalysis measures a narrower set of consonant distinctions on saved predictions. Use the base-phone evaluator as the starting point for the transcription benchmark, and label the reanalysis as a supplementary consonant score. Both need the scoring and eligibility rules below settled before their results can support ST-N01.

## What the scripts do

- **Fine-tuned evaluation.** Reads each clip and its human `actual_ipa` reference, loads the local fine-tuned checkpoint, runs recognition, and tokenizes both sides as base IPA phones. It reports corpus phone error rate (PER), mean per-clip PER, and exact sequence matches for assessed rows. It can also write per-clip CSV and summary JSON. [Fine-tuned evaluator](fine_tuned_pasketti/evaluate_fine_tuned_pasketti.py#L204)
- **CSV reanalysis.** Reads a prior model-results CSV with `status` and pipe-delimited `pred_phones`. It rebuilds the reference phones from `actual_ipa`, applies consonant-focused cleanup to both sides, writes per-clip scores, and produces a text summary. An optional list marks poor audio, which stays in the CSV and is excluded from aggregate scores. [CSV rewrite](reanalyze_csv.py#L348) · [Aggregate scoring](reanalyze_csv.py#L543)

## What the saved Paidologos run shows

| Scoring rules | Clips scored | Corpus PER | Exact sequence match |
| --- | ---: | ---: | ---: |
| Base phones as published | 4,798 | 18.54% | 53.40% |
| Base phones on the same clips as the reanalysis | 4,731 | 17.72% | 53.98% |
| Consonant reanalysis as published | 4,731 | 18.82% | 61.19% |

The middle row uses the saved base-phone sequences on the 4,731 clips scored by both scripts. Filtering audio accounts for the change from 18.54% to 17.72%. On the same clips, changing the phone rules raises the exact-match rate while changing the reference denominator and raising PER. These scores come from the same model predictions. [Saved base-phone summary](../.verification/fine_tuned_pasketti/paidologos/fine_tuned_pasketti_evaluation_summary.json) · [Saved reanalysis summary](../.verification/fine_tuned_pasketti/paidologos/fine_tuned_pasketti_reanalyzed_report.txt)

## Diagnostics available on new runs

- The fine-tuned evaluator labels the scoring scope and reports scored clip coverage, reference phone counts, and total edits. With `--out-dir`, the CSV records original decoded IPA, exclusion reasons, model version, inference time when available, and per-clip edit and reference counts. The JSON records the dataset filename, device, requested row cap, and observed model versions. [CSV diagnostics](fine_tuned_pasketti/evaluate_fine_tuned_pasketti.py#L307) · [Summary metadata](fine_tuned_pasketti/evaluate_fine_tuned_pasketti.py#L387)
- The reanalysis carries forward the upstream decode diagnostics when present. Its text report breaks down poor-audio exclusions by upstream status, counts empty normalized references and predictions in their respective scoring populations, and lists substitutions, deletions, insertions, and the reference-phone denominator. Tie-bar counts describe both sides of the input across all rows. [Diagnostic columns](reanalyze_csv.py#L378) · [Text report](reanalyze_csv.py#L611)

Replaying the saved Paidologos predictions with the new report gives 944 substitutions, 1,537 deletions, and 212 insertions across 14,310 scored reference tokens. Together these produce the published 18.82% consonant PER.

## Fix before using the scores for ST-N01

1. **The reanalysis gives full credit when vowels are missing.** A reference `keɪk` and a prediction `k|k` both become `k|k`. A vowel-only reference disappears from scoring entirely. Report this as normalized consonant agreement, and keep vowels in the main base-phone benchmark so vowel substitutions and omissions count. [Reanalysis normalization](reanalyze_csv.py#L312)

2. **The two scripts use different rules for the same IPA.** In the reanalysis, a tied reference `t͡ʃ` becomes `t|ʃ`, while an untied prediction supplied as the single token `tʃ` stays intact and costs two edits. The fine-tuned scorer maps both spellings to one phone. The reanalysis also scores `kʲ` as `k|j` and `kʷ` as `k|w`, giving a separate glide and secondary articulation the same score. Meanwhile, its `ɚ → ə|r` conversion runs on predictions only, so identical raw IPA `bɚ` incurs an insertion. Define one tokenization policy per metric and apply it to both sides, with fixtures for affricates, glides, and rhotic vowels. [Prediction cleanup](reanalyze_csv.py#L156) · [Reanalysis normalization](reanalyze_csv.py#L312) · [Base-phone tokenizer](fine_tuned_pasketti/evaluate_fine_tuned_pasketti.py#L36)

3. **The meaning of `x` changes the Paidologos result.** Paidologos has 638 reference rows containing `x`. The base evaluation counts it as a phone, and the reanalysis removes it as a standalone token. In the saved run, “seven” at `e4at01m311/u2` changes from one deletion to an exact match after reanalysis. Confirm what `x` means in the export and encode that rule explicitly. If it represents a speech sound, score it. If it represents annotation or uncertainty, handle it through the reference eligibility rules. [Ignored phones](reanalyze_csv.py#L47) · [Saved per-clip base-phone results](../.verification/fine_tuned_pasketti/paidologos/fine_tuned_pasketti_evaluation_results.csv)

4. **Usable clips with empty model output can disappear from PER.** A successful decode with zero phones is marked unassessable by the recognizer. The evaluator skips it like a runtime failure. A three-phone reference with a blank decode on usable audio should contribute three deletions to end-to-end PER. Preserve the reason returned by the recognizer so empty decodes, inference failures, and unsuitable audio can be handled explicitly. Report scored coverage and the number of model failures alongside PER. The saved run has 14 unassessable rows, four of which are outside the poor-audio list. The saved output does not identify which were blank decodes. [Evaluator scoring gate](fine_tuned_pasketti/evaluate_fine_tuned_pasketti.py#L287) · [Recognizer return paths](../src/engine/pronouncedfish_engine/fine_tuned_pasketti.py#L159)

5. **The reported “accuracy” differs from the acceptance criterion.** With reference `k|t` and prediction `k|s|t`, both reference phones match, but `1 - PER` is 50% because it subtracts the insertion. With enough insertions this value goes below zero, which happened in 29 rows in the saved evaluator CSV. The reanalysis clamps it to zero. ST-N01 calls for correct aligned reference phones divided by reference phones, plus separate substitution, omission, and addition counts. Report that match rate and keep PER as its own metric. [Reanalysis clip score](reanalyze_csv.py#L441) · [Evaluator summary fields](fine_tuned_pasketti/evaluate_fine_tuned_pasketti.py#L400) · [ST-N01](../docs/VnVPlan/VnVPlan.tex#L874)

6. **Eligibility depends on how the scripts are run.** The fine-tuned evaluator skips 12 marked alternative references in the saved run. The reanalysis inherits those statuses, but its own parser can score the markup when an input CSV marks such a row assessed. It also requires an explicit poor-audio list on the command line. In the saved reanalysis, 67 assessed clips flagged for poor audio still have numeric CSV scores, so aggregating that CSV without its quality field brings them back. Use the same fixed clip manifest, reference exclusions, and audio decisions for every model and metric. [Alternative reference check](fine_tuned_pasketti/evaluate_fine_tuned_pasketti.py#L239) · [Reanalysis clip scoring](reanalyze_csv.py#L441) · [Poor-audio argument](reanalyze_csv.py#L728)

## Check before claiming broader coverage

7. **Base-phone scoring ignores phonetic detail.** The fine-tuned scorer makes `kʰek` and `kek` identical and strips length and other marks. The checked-in Penney references include 53 rows with stress or length marks. Describe this metric as base-phone recognition. If the testing goal includes aspiration, length, or other detail, add a score that preserves the features the references and model can represent. The reanalysis currently retains some marks on consonants and can score them as full-token differences, so it applies a different policy again. [Fine-tuned tokenizer](fine_tuned_pasketti/evaluate_fine_tuned_pasketti.py#L36) · [Penney references](pasketti_model/ProcessedPreliminaryData/Penney/dataset.csv)

8. **The saved aggregate is missing validation context.** The checked-in run covers Paidologos. The evaluator uses input order for `--max-clips`, and the first 100 Paidologos rows come from just two sessions. Use a fixed validation manifest and record reference review and known overlap with training data. Report coverage and errors by corpus, age, and target phone as required by the project plan. [Row cap](fine_tuned_pasketti/evaluate_fine_tuned_pasketti.py#L218) · [Software validation](../docs/VnVPlan/VnVPlan.tex#L410) · [ST-N01](../docs/VnVPlan/VnVPlan.tex#L874)

9. **A run needs a stable identifier for its inputs.** Both dataset exports are named `dataset.csv`. The filename in the JSON is useful for local debugging, but two runs can carry the same filename and use different clips or audio exclusions. Record a versioned manifest ID or checksum and the audio exclusion list version when comparing runs. [Summary metadata](fine_tuned_pasketti/evaluate_fine_tuned_pasketti.py#L387) · [Software validation](../docs/VnVPlan/VnVPlan.tex#L410)

The scripts and saved outputs were reviewed with local data. The checkpoint was unavailable for a fresh inference run, and training overlap was unverified.
