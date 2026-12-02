# Rescore existing predictions using normalized phones without rerunning inference.
import csv
import re
import sys
import unicodedata
from collections import Counter

COLUMNS = [
    "session_id",
    "utterance_id",
    "word",
    "actual_ipa",
    "status",
    "pred_phones"
]

OUTPUT_COLUMNS = COLUMNS + [
    "audio_quality",
    "ref_phones",
    "stripped_pred_phones",
    "accuracy",
    "phone_error_rate"
]

WITH_VOWELS_COLUMNS = [
    "ref_phones_with_vowels",
    "stripped_pred_phones_with_vowels",
    "accuracy_with_vowels",
    "phone_error_rate_with_vowels",
]

UPSTREAM_DIAGNOSTIC_COLUMNS = [
    "decoded_ipa",
    "exclusion_reason",
    "model_version",
    "inference_time_ms",
]

TIE_BARS = {"\u0361", "\u035c"}
REPORT_PATH = "new.txt"
TIE_RE = re.compile("[\u0361\u035c]")

ASPIRATION = "\u02b0"
LABIALIZATION = "\u02b7"
PALATALIZATION = "\u02b2"
PALATAL_GLIDE = "j"

ASCII_G = "g"
IPA_G = "\u0261"

DARK_L = "\u026b"
REGULAR_L = "l"

IGNORE_PHONES = {"x"}

SYLLABIC_MARKS = {"\u0329", "\u030d", "\u032f"}

VOWELS = set("aeiouyɪʏɨʉɯʊøɘɵɤəɛœɜɞʌɔæɐɶɑɒɚɝ")


# ---------------------------------------------------------------------------
# Poor-audio list
# ---------------------------------------------------------------------------

def load_poor_audio_ids(list_path):
    """
    Load poor-audio IDs from a text file.

    Example:
        e5at01f121_u52
        e5at01f122_u5
        e5at01f122_u11

    Each line represents:
        session_id_utterance_id
    """

    poor_audio_ids = set()

    if not list_path:
        return poor_audio_ids

    with open(list_path, encoding="utf-8") as infile:

        for line_number, line in enumerate(infile, start=1):

            item = line.strip()

            # Ignore blank lines and comments.
            if not item or item.startswith("#"):
                continue

            if "_" not in item:
                raise ValueError(
                    f"Invalid poor-audio ID on line {line_number}: "
                    f"{item!r}. Expected session_id_utterance_id."
                )

            # Split at the final underscore.
            session_id, utterance_id = item.rsplit("_", 1)

            poor_audio_ids.add((session_id, utterance_id))

    return poor_audio_ids


# ---------------------------------------------------------------------------
# Phone building / cleanup
# ---------------------------------------------------------------------------

def ipa_to_phones(ipa):
    """Split IPA into phone tokens, preserving attached diacritics."""

    tokens = []
    join_next = False

    for ch in ipa:

        is_combining = unicodedata.category(ch) == "Mn"
        is_modifier = unicodedata.category(ch) == "Lm"

        if tokens and (join_next or is_combining or is_modifier):
            tokens[-1] += ch
            join_next = ch in TIE_BARS

        else:
            tokens.append(ch)
            join_next = ch in TIE_BARS

    return "|".join(tokens)


def _is_orphan_modifier(tok):
    """True if a token consists only of modifier/combining marks."""

    return bool(tok) and all(
        unicodedata.category(c) in ("Mn", "Lm")
        for c in tok
    )


def strip_ref_phones(ref_phones):
    """Remove syllable dots and related junk."""

    cleaned = []

    for tok in ref_phones.split("|"):

        tok = tok.replace(".", "").strip()

        if not tok:
            continue

        if cleaned and _is_orphan_modifier(tok):
            cleaned[-1] += tok

        else:
            cleaned.append(tok)

    return "|".join(cleaned)


def strip_pred_phones(pred_phones):
    """Normalize ɚ into ə|r."""

    out = []

    for tok in pred_phones.split("|"):

        if tok == "ɚ":
            out.extend(["ə", "r"])

        elif tok:
            out.append(tok)

    return "|".join(out)


def is_vowel(token):
    """Determine whether a token begins with a vowel."""

    for ch in token:

        if unicodedata.category(ch) in ("Mn", "Lm"):
            continue

        return ch.lower() in VOWELS

    return False


def remove_vowels(phones):
    """Drop vowel tokens."""

    return "|".join(
        t for t in phones.split("|")
        if t and not is_vowel(t)
    )


def split_tie_bars(phones, log=None):
    """Split affricates into separate phones."""

    out = []

    for tok in phones.split("|"):

        if TIE_RE.search(tok):

            if log is not None:
                log[tok] += 1

            out.extend(
                p for p in TIE_RE.split(tok) if p
            )

        elif tok:
            out.append(tok)

    return "|".join(out)


def remove_aspiration(phones):
    """Remove aspiration diacritics."""

    out = []

    for tok in phones.split("|"):

        tok = tok.replace(ASPIRATION, "")

        if tok:
            out.append(tok)

    return "|".join(out)


def split_palatalization(phones):
    """Convert palatalization ʲ into a separate j phone."""

    out = []

    for tok in phones.split("|"):

        if PALATALIZATION in tok:

            base = tok.replace(PALATALIZATION, "")

            if base:
                out.append(base)

            out.append(PALATAL_GLIDE)

        elif tok:
            out.append(tok)

    return "|".join(out)


def split_labialization(phones):
    """Convert labialization ʷ into a separate w phone."""

    out = []

    for tok in phones.split("|"):

        if LABIALIZATION in tok:

            base = tok.replace(LABIALIZATION, "")

            if base:
                out.append(base)

            out.append("w")

        elif tok:
            out.append(tok)

    return "|".join(out)


def unify_g(phones):
    """Map ASCII g to IPA ɡ."""

    return phones.replace(ASCII_G, IPA_G)


def normalize_dark_l(phones):
    """Map dark l to regular l."""

    return phones.replace(DARK_L, REGULAR_L)


def remove_syllabicity_marks(phones):
    """Remove syllabicity and non-syllabicity diacritics."""

    out = []

    for tok in phones.split("|"):

        for mark in SYLLABIC_MARKS:
            tok = tok.replace(mark, "")

        if tok:
            out.append(tok)

    return "|".join(out)


def remove_ignored_phones(phones):
    """Remove phones that should be entirely disregarded."""

    return "|".join(
        tok for tok in phones.split("|")
        if tok and tok not in IGNORE_PHONES
    )


def normalize_phones(phones, log=None, *, keep_vowels=False):
    """
    Shared cleanup for reference and predicted phones.

    - Drop vowels by default
    - Split tie-bar pairs
    - Remove aspiration
    - Convert palatalization into a separate j phone
    - Split labialization into a separate w phone
    - Unify g and ɡ
    - Normalize dark l
    - Remove syllabicity marks
    - Remove ignored phones
    """

    # Filter vowels before splitting tied tokens, while the original token is still intact.
    if not keep_vowels:
        phones = remove_vowels(phones)
    phones = split_tie_bars(phones, log)

    phones = remove_syllabicity_marks(phones)
    phones = remove_aspiration(phones)
    phones = split_palatalization(phones)
    phones = split_labialization(phones)
    phones = unify_g(phones)
    phones = normalize_dark_l(phones)
    phones = remove_ignored_phones(phones)

    return phones


# ---------------------------------------------------------------------------
# CSV rewrite
# ---------------------------------------------------------------------------

def extract_columns(
    input_path,
    output_path,
    columns=COLUMNS,
    poor_audio_path=None
):
    """
    Extract and normalize CSV columns.

    Poor-audio rows are retained in the output CSV but marked
    with audio_quality = poor_audio.
    """

    poor_audio_ids = load_poor_audio_ids(poor_audio_path)

    with open(input_path, newline="", encoding="utf-8") as infile:

        reader = csv.DictReader(infile)

        missing = [
            c for c in columns
            if c not in reader.fieldnames
        ]

        if missing:
            raise KeyError(
                f"Input CSV is missing columns: {missing}"
            )

        # Carry through raw decode diagnostics when the input evaluator provides them.
        diagnostic_columns = [c for c in UPSTREAM_DIAGNOSTIC_COLUMNS if c in reader.fieldnames]
        split_counts = Counter()

        with open(
            output_path,
            "w",
            newline="",
            encoding="utf-8"
        ) as outfile:

            writer = csv.DictWriter(
                outfile,
                fieldnames=OUTPUT_COLUMNS + diagnostic_columns + WITH_VOWELS_COLUMNS,
                extrasaction="ignore"
            )

            writer.writeheader()

            for row in reader:

                # -------------------------------------------------------
                # Flag poor-audio clips
                # -------------------------------------------------------

                clip_id = (
                    row["session_id"],
                    row["utterance_id"]
                )

                if clip_id in poor_audio_ids:
                    row["audio_quality"] = "poor_audio"
                else:
                    row["audio_quality"] = "ok"

                # Rebuild the reference from actual IPA because the input may already be normalized.
                ref_phones = strip_ref_phones(ipa_to_phones(row["actual_ipa"]))
                pred_phones = strip_pred_phones(row["pred_phones"])

                for suffix, keep_vowels, log in (
                    ("", False, split_counts),
                    ("_with_vowels", True, None),
                ):
                    ref = normalize_phones(ref_phones, log, keep_vowels=keep_vowels)
                    hyp = normalize_phones(pred_phones, log, keep_vowels=keep_vowels)
                    row[f"ref_phones{suffix}"] = ref
                    row[f"stripped_pred_phones{suffix}"] = hyp
                    row[f"accuracy{suffix}"] = ""
                    row[f"phone_error_rate{suffix}"] = ""

                    # Keep per-clip scores for flagged audio so those clips remain reviewable.
                    if row["status"] == "assessed" and ref:
                        ref_tokens = split_phones(ref)
                        S, D, I = edit_ops(ref_tokens, split_phones(hyp))
                        per = (S + D + I) / len(ref_tokens)
                        row[f"phone_error_rate{suffix}"] = f"{per:.4f}"
                        row[f"accuracy{suffix}"] = f"{max(0.0, 1 - per):.4f}"

                writer.writerow(row)

    return split_counts


# ---------------------------------------------------------------------------
# Scoring
# ---------------------------------------------------------------------------

def split_phones(s):
    return s.split("|") if s else []


def edit_ops(ref, hyp):
    """Return substitutions, deletions, and insertions."""

    n, m = len(ref), len(hyp)

    dp = [
        [0] * (m + 1)
        for _ in range(n + 1)
    ]

    for i in range(n + 1):
        dp[i][0] = i

    for j in range(m + 1):
        dp[0][j] = j

    for i in range(1, n + 1):

        for j in range(1, m + 1):

            sub = (
                dp[i - 1][j - 1]
                + (ref[i - 1] != hyp[j - 1])
            )

            dp[i][j] = min(
                sub,
                dp[i - 1][j] + 1,
                dp[i][j - 1] + 1
            )

    i, j = n, m
    S, D, I = 0, 0, 0

    while i > 0 or j > 0:

        if (
            i > 0
            and j > 0
            and dp[i][j] == (
                dp[i - 1][j - 1]
                + (ref[i - 1] != hyp[j - 1])
            )
        ):

            S += ref[i - 1] != hyp[j - 1]

            i -= 1
            j -= 1

        elif (
            i > 0
            and dp[i][j] == dp[i - 1][j] + 1
        ):

            D += 1
            i -= 1

        else:

            I += 1
            j -= 1

    return S, D, I


# ---------------------------------------------------------------------------
# Aggregate evaluation
# ---------------------------------------------------------------------------

def evaluate(
    path,
    report_path=REPORT_PATH,
    split_counts=None,
    title="Pasketti model evaluation"
):
    """
    Score reference vs predicted phones.

    Poor-audio clips are excluded from all aggregate scoring
    statistics, but remain in the CSV.
    """

    status_counts = Counter()
    poor_audio_status_counts = Counter()
    consonants = Counter()
    with_vowels = Counter()

    with open(path, newline="", encoding="utf-8") as f:
        reader = csv.DictReader(f)
        scoring_modes = [("", consonants)]
        if {"ref_phones_with_vowels", "stripped_pred_phones_with_vowels"}.issubset(
            reader.fieldnames or []
        ):
            scoring_modes.append(("_with_vowels", with_vowels))

        for row in reader:

            status_counts[row["status"]] += 1

            if row.get("audio_quality") == "poor_audio":
                poor_audio_status_counts[row["status"]] += 1
                continue

            if row["status"] != "assessed":
                continue

            for suffix, totals in scoring_modes:
                ref = split_phones(row[f"ref_phones{suffix}"])
                if not ref:
                    continue

                hyp = split_phones(row[f"stripped_pred_phones{suffix}"])
                S, D, I = edit_ops(ref, hyp)
                per = (S + D + I) / len(ref)
                totals["scored"] += 1
                totals["substitutions"] += S
                totals["deletions"] += D
                totals["insertions"] += I
                totals["reference_phones"] += len(ref)
                totals["clip_error_rate_sum"] += per
                totals["clip_accuracy_sum"] += max(0.0, 1 - per)
                totals["exact"] += ref == hyp
                totals["empty_predictions"] += not hyp

    # -----------------------------------------------------------
    # Summary
    # -----------------------------------------------------------

    rows_read = sum(status_counts.values())

    poor_audio_count = sum(poor_audio_status_counts.values())
    scored = consonants["scored"]
    eligible_assessed = status_counts["assessed"] - poor_audio_status_counts["assessed"]
    total_errors = consonants["substitutions"] + consonants["deletions"] + consonants["insertions"]

    lines = [
        f"=== {title} ===",
        f"{'Scoring scope':<30}: normalized consonants, excluding vowels",
        f"{'Rows read':<30}: {rows_read}"
    ]

    for status, count in status_counts.most_common():

        lines.append(
            f"  {status:<28}: {count}"
        )

    lines.append(
        f"{'Poor-audio clips excluded':<30}: {poor_audio_count}"
    )
    for status, count in poor_audio_status_counts.most_common():
        lines.append(f"  {status:<28}: {count}")

    lines.append(
        f"{'Assessed clips (eligible)':<30}: "
        f"{eligible_assessed}/{rows_read - poor_audio_count}"
    )

    lines.append(
        f"{'Scored clips':<30}: {scored}"
    )
    lines.extend([
        f"{'Assessed with empty reference':<30}: {eligible_assessed - scored}",
        f"{'Scored with empty prediction':<30}: {consonants['empty_predictions']}",
        f"{'Scored reference phones':<30}: {consonants['reference_phones']}",
        f"{'Substitutions':<30}: {consonants['substitutions']}",
        f"{'Deletions':<30}: {consonants['deletions']}",
        f"{'Insertions':<30}: {consonants['insertions']}",
    ])

    # -----------------------------------------------------------
    # Aggregate metrics
    # -----------------------------------------------------------

    if scored:

        lines.append(
            f"{'Corpus phone error rate':<30}: "
            f"{total_errors / consonants['reference_phones']:.2%}"
        )

        lines.append(
            f"{'Mean clip error rate':<30}: "
            f"{consonants['clip_error_rate_sum'] / scored:.2%}"
        )

        lines.append(
            f"{'Exact phone-seq match':<30}: "
            f"{consonants['exact'] / scored:.2%}"
        )

    else:

        lines.append(
            "No eligible assessed clips with a reference to score."
        )

    lines.extend(["", "Aggregate accuracy"])
    for suffix, totals in scoring_modes:
        scope = "with vowels" if suffix else "without vowels"
        if totals["scored"]:
            errors = totals["substitutions"] + totals["deletions"] + totals["insertions"]
            corpus_accuracy = max(0.0, 1 - errors / totals["reference_phones"])
            mean_accuracy = totals["clip_accuracy_sum"] / totals["scored"]
            lines.extend([
                f"Corpus accuracy ({scope}): {corpus_accuracy:.2%}",
                f"Mean clip accuracy ({scope}): {mean_accuracy:.2%}",
            ])
        else:
            lines.append(f"Accuracy ({scope}): N/A (no eligible assessed clips with a reference)")

    if split_counts:

        lines.append("")
        lines.append(
            "Tie-bar splits across all rows, reference and prediction (token -> phones : count)"
        )

        for tok, count in split_counts.most_common():

            parts = "|".join(
                p for p in TIE_RE.split(tok) if p
            )

            lines.append(
                f"  {tok} -> {parts} : {count}"
            )

    report = "\n".join(lines)

    print(report)

    with open(
        report_path,
        "w",
        encoding="utf-8"
    ) as out:

        out.write(report + "\n")


# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------

if __name__ == "__main__":

    if len(sys.argv) not in (3, 4, 5):

        print(
            f"Usage: {sys.argv[0]} input.csv output.csv "
            "[report.txt] [poor_audio.txt]"
        )

        sys.exit(1)

    input_file = sys.argv[1]
    output_file = sys.argv[2]

    report_file = (
        sys.argv[3]
        if len(sys.argv) >= 4
        else REPORT_PATH
    )

    poor_audio_file = (
        sys.argv[4]
        if len(sys.argv) == 5
        else None
    )
    if poor_audio_file is None:
        print("No poor-audio list supplied. No clips will be flagged for poor audio.", file=sys.stderr)

    split_counts = extract_columns(
        input_file,
        output_file,
        poor_audio_path=poor_audio_file
    )

    evaluate(
        output_file,
        report_file,
        split_counts
    )
