import csv
import sys
import unicodedata
from collections import Counter

COLUMNS = ["session_id", "utterance_id", "word", "actual_ipa", "status", "pred_phones"]
OUTPUT_COLUMNS = COLUMNS + ["ref_phones", "stripped_pred_phones", "accuracy", "phone_error_rate"]

TIE_BARS = {"\u0361", "\u035c"}  # ͡ and ͜
REPORT_PATH = "new.txt"

# Base IPA vowel symbols. Glides (w, j), rhotics (ɹ, r), h, etc. count as consonants.
VOWELS = set("aeiouyɪʏɨʉɯʊøɘɵɤəɛœɜɞʌɔæɐɶɑɒɚɝ")


# ---------------------------------------------------------------------------
# Phone building / cleanup
# ---------------------------------------------------------------------------

def ipa_to_phones(ipa):
    """Split an IPA string into phone tokens and join them with '|'.

    Raw split, no cleanup: every symbol is kept exactly as it appears
    (syllable dots, aspiration marks, etc.). The only grouping done is
    keeping diacritics attached to the symbol they modify, so e͡ɪ and kʰ
    stay as single tokens instead of being torn apart.
    """
    tokens = []
    join_next = False  # set after a tie bar so the next symbol joins the same token

    for ch in ipa:
        is_combining = unicodedata.category(ch) == "Mn"   # ͡ ̃ ̩ etc.
        is_modifier = unicodedata.category(ch) == "Lm"    # ʰ ʷ ʲ etc.

        if tokens and (join_next or is_combining or is_modifier):
            tokens[-1] += ch
            join_next = ch in TIE_BARS
        else:
            tokens.append(ch)
            join_next = ch in TIE_BARS

    return "|".join(tokens)


def _is_orphan_modifier(tok):
    """True if a token is made up only of modifier/combining marks."""
    return bool(tok) and all(unicodedata.category(c) in ("Mn", "Lm") for c in tok)


def strip_ref_phones(ref_phones):
    """Remove syllable dots (and related junk) from a '|'-joined ref_phones string.

    Handles:
      - standalone '.' tokens                      k|.|e      -> k|e
      - dots glued onto another token              .k|e       -> k|e
      - doubled / leading / trailing dots          .|.|k|e|.  -> k|e
      - whitespace-only or empty tokens            k||e| |k   -> k|e|k
      - a modifier left stranded by a removed dot  k|.ʰ|e     -> kʰ|e
    """
    cleaned = []
    for tok in ref_phones.split("|"):
        tok = tok.replace(".", "").strip()
        if not tok:
            continue
        if cleaned and _is_orphan_modifier(tok):
            cleaned[-1] += tok  # reattach to the phone it modifies
        else:
            cleaned.append(tok)
    return "|".join(cleaned)


def strip_pred_phones(pred_phones):
    """Normalize a '|'-joined pred_phones string: ɚ -> ə|r."""
    out = []
    for tok in pred_phones.split("|"):
        if tok == "ɚ":
            out.extend(["ə", "r"])
        elif tok:
            out.append(tok)
    return "|".join(out)


def is_vowel(token):
    """A token is a vowel if its first base symbol is one (so diphthongs like e͡ɪ count)."""
    for ch in token:
        if unicodedata.category(ch) in ("Mn", "Lm"):  # skip leading diacritics/modifiers
            continue
        return ch.lower() in VOWELS
    return False


def remove_vowels(phones):
    """Drop vowel tokens from a '|'-joined phone string, keeping consonants only."""
    return "|".join(t for t in phones.split("|") if t and not is_vowel(t))


# ---------------------------------------------------------------------------
# CSV rewrite
# ---------------------------------------------------------------------------

def extract_columns(input_path, output_path, columns=COLUMNS):
    # utf-8 matters here: the IPA symbols (ʃ, ɛ, e͡ɪ, etc.) are non-ASCII
    with open(input_path, newline="", encoding="utf-8") as infile:
        reader = csv.DictReader(infile)

        missing = [c for c in columns if c not in reader.fieldnames]
        if missing:
            raise KeyError(f"Input CSV is missing columns: {missing}")

        with open(output_path, "w", newline="", encoding="utf-8") as outfile:
            writer = csv.DictWriter(outfile, fieldnames=OUTPUT_COLUMNS, extrasaction="ignore")
            writer.writeheader()
            for row in reader:
                # pred_phones stays as the original; the stripped version is a new column
                row["ref_phones"] = remove_vowels(strip_ref_phones(ipa_to_phones(row["actual_ipa"])))
                row["stripped_pred_phones"] = remove_vowels(strip_pred_phones(row["pred_phones"]))
                row["accuracy"], row["phone_error_rate"] = "", ""

                # Only assessed rows with a reference get scored
                if row["status"] == "assessed":
                    ref = split_phones(row["ref_phones"])
                    hyp = split_phones(row["stripped_pred_phones"])
                    if ref:
                        S, D, I = edit_ops(ref, hyp)
                        per = (S + D + I) / len(ref)
                        row["phone_error_rate"] = f"{per:.4f}"
                        row["accuracy"] = f"{max(0.0, 1 - per):.4f}"

                writer.writerow(row)


# ---------------------------------------------------------------------------
# Scoring
# ---------------------------------------------------------------------------

def split_phones(s):
    return s.split("|") if s else []


def edit_ops(ref, hyp):
    """Return (S, D, I) from a Levenshtein alignment of two phone lists."""
    n, m = len(ref), len(hyp)
    dp = [[0] * (m + 1) for _ in range(n + 1)]
    for i in range(n + 1):
        dp[i][0] = i
    for j in range(m + 1):
        dp[0][j] = j
    for i in range(1, n + 1):
        for j in range(1, m + 1):
            sub = dp[i - 1][j - 1] + (ref[i - 1] != hyp[j - 1])
            dp[i][j] = min(sub, dp[i - 1][j] + 1, dp[i][j - 1] + 1)
    i, j, S, D, I = n, m, 0, 0, 0
    while i > 0 or j > 0:
        if i > 0 and j > 0 and dp[i][j] == dp[i - 1][j - 1] + (ref[i - 1] != hyp[j - 1]):
            S += ref[i - 1] != hyp[j - 1]
            i -= 1
            j -= 1
        elif i > 0 and dp[i][j] == dp[i - 1][j] + 1:
            D += 1
            i -= 1
        else:
            I += 1
            j -= 1
    return S, D, I


def evaluate(path, report_path=REPORT_PATH, title="Pasketti model evaluation"):
    """Score the output CSV (ref_phones vs stripped_pred_phones), print the
    summary, and also write it to report_path."""
    status_counts = Counter()
    total_errors = total_ref = 0
    clip_rates = []
    exact = 0

    with open(path, newline="", encoding="utf-8") as f:
        for row in csv.DictReader(f):
            status_counts[row["status"]] += 1
            if row["status"] != "assessed":
                continue

            ref = split_phones(row["ref_phones"])
            hyp = split_phones(row["stripped_pred_phones"])
            if not ref:  # nothing to score against
                continue

            S, D, I = edit_ops(ref, hyp)
            errors = S + D + I
            total_errors += errors
            total_ref += len(ref)
            clip_rates.append(errors / len(ref))
            exact += ref == hyp

    rows_read = sum(status_counts.values())
    assessed = status_counts["assessed"]
    scored = len(clip_rates)

    lines = [f"=== {title} ===", f"{'Rows read':<24}: {rows_read}"]
    for status, count in status_counts.most_common():
        lines.append(f"  {status:<22}: {count}")
    lines.append(f"{'Assessed clips':<24}: {assessed}/{rows_read}")
    if scored:
        lines.append(f"{'Corpus phone error rate':<24}: {total_errors / total_ref:.2%}")
        lines.append(f"{'Mean clip error rate':<24}: {sum(clip_rates) / scored:.2%}")
        lines.append(f"{'Exact phone-seq match':<24}: {exact / scored:.2%}")
    else:
        lines.append("No assessed clips with a reference to score.")

    report = "\n".join(lines)
    print(report)
    with open(report_path, "w", encoding="utf-8") as out:
        out.write(report + "\n")


if __name__ == "__main__":
    if len(sys.argv) not in (3, 4):
        print(f"Usage: {sys.argv[0]} input.csv output.csv [report.txt]")
        sys.exit(1)
    report_file = sys.argv[3] if len(sys.argv) == 4 else REPORT_PATH
    extract_columns(sys.argv[1], sys.argv[2])
    evaluate(sys.argv[2], report_file)