import csv
import sys
import unicodedata
from collections import Counter

COLUMNS = ["session_id", "utterance_id", "word", "actual_ipa", "status", "pred_phones"]
OUTPUT_COLUMNS = COLUMNS + ["ref_phones", "accuracy", "phone_error_rate"]

TIE_BARS = {"\u0361", "\u035c"}  # ͡ and ͜


def ipa_to_phones(ipa):
    """Split an IPA string into phone tokens and join them with '|'.

    No cleanup: every symbol is kept exactly as it appears (syllable dots,
    aspiration marks, odd characters, etc.). The only grouping done is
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
                row["ref_phones"] = ipa_to_phones(row["actual_ipa"])
                row["accuracy"], row["phone_error_rate"] = "", ""

                # Only assessed rows with a reference get scored
                if row["status"] == "assessed":
                    ref = split_phones(row["ref_phones"])
                    hyp = split_phones(row["pred_phones"])
                    if ref:
                        S, D, I = edit_ops(ref, hyp)
                        per = (S + D + I) / len(ref)
                        row["phone_error_rate"] = f"{per:.4f}"
                        row["accuracy"] = f"{max(0.0, 1 - per):.4f}"

                writer.writerow(row)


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


def evaluate(path, title="Pasketti model evaluation"):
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
            hyp = split_phones(row["pred_phones"])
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

    print(f"=== {title} ===")
    print(f"{'Rows read':<24}: {rows_read}")
    for status, count in status_counts.most_common():
        print(f"  {status:<22}: {count}")
    print(f"{'Assessed clips':<24}: {assessed}/{rows_read}")
    if scored:
        print(f"{'Corpus phone error rate':<24}: {total_errors / total_ref:.2%}")
        print(f"{'Mean clip error rate':<24}: {sum(clip_rates) / scored:.2%}")
        print(f"{'Exact phone-seq match':<24}: {exact / scored:.2%}")
    else:
        print("No assessed clips with a reference to score.")


if __name__ == "__main__":
    if len(sys.argv) != 3:
        print(f"Usage: {sys.argv[0]} input.csv output.csv")
        sys.exit(1)
    extract_columns(sys.argv[1], sys.argv[2])
    evaluate(sys.argv[2])