import csv
import sys

COLUMNS = ["session_id", "utterance_id", "word", "actual_ipa", "status", "pred_phones"]


def extract_columns(input_path, output_path, columns=COLUMNS):
    # utf-8 matters here: the IPA symbols (ʃ, ɛ, e͡ɪ, etc.) are non-ASCII
    with open(input_path, newline="", encoding="utf-8") as infile:
        reader = csv.DictReader(infile)

        missing = [c for c in columns if c not in reader.fieldnames]
        if missing:
            raise KeyError(f"Input CSV is missing columns: {missing}")

        with open(output_path, "w", newline="", encoding="utf-8") as outfile:
            writer = csv.DictWriter(outfile, fieldnames=columns, extrasaction="ignore")
            writer.writeheader()
            for row in reader:
                writer.writerow(row)


if __name__ == "__main__":
    if len(sys.argv) != 3:
        print(f"Usage: {sys.argv[0]} input.csv output.csv")
        sys.exit(1)
    extract_columns(sys.argv[1], sys.argv[2])