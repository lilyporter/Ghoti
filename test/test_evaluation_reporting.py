import csv
import json
from unittest.mock import patch

from fine_tuned_pasketti import evaluate_fine_tuned_pasketti as evaluator
from reanalyze_csv import evaluate, extract_columns


def test_exclusions_and_phone_totals_survive_reanalysis(tmp_path, monkeypatch):
    clips = tmp_path / "clips"
    clips.mkdir()
    for name in ("scored.wav", "blank.wav"):
        (clips / name).touch()
    dataset = tmp_path / "dataset.csv"
    dataset.write_text(
        "session_id,utterance_id,clip_file,actual_ipa\n"
        "s,u1,scored.wav,kat\n"
        "s,u2,blank.wav,kat\n"
        "s,u3,missing.wav,kat\n",
        encoding="utf-8",
    )

    model = {
        "model_version": "checkpoint-test",
        "inference_time_ms": 12.0,
        "review_reason": "Review required.",
    }
    with patch.object(evaluator, "_load_recognizer") as load_recognizer:
        load_recognizer.return_value.recognize.side_effect = [
            dict(model, status="ok", phonetic_transcription="kak"),
            dict(model, status="unassessable", phonetic_transcription="",
                 review_reason="Model decoded no phones."),
        ]
        monkeypatch.setattr(evaluator, "load_audio", lambda _: object())
        assert evaluator.main([
            "--csv", str(dataset), "--clips-dir", str(clips), "--out-dir", str(tmp_path),
        ]) == 0

    summary_path = tmp_path / "fine_tuned_pasketti_evaluation_summary.json"
    summary = json.loads(summary_path.read_text(encoding="utf-8"))
    assert summary["counts"] == {"assessed": 1, "unassessable_model": 1, "missing_audio": 1}
    assert summary["scored_clips"] == 1
    assert summary["scored_reference_phones"] == 3
    assert summary["total_phone_edits"] == 1
    assert summary["phone_error_rate"] == 1 / 3
    assert summary["model_versions"] == ["checkpoint-test"]

    evaluated_csv = tmp_path / "fine_tuned_pasketti_evaluation_results.csv"
    reanalyzed_csv = tmp_path / "reanalyzed.csv"
    extract_columns(evaluated_csv, reanalyzed_csv)
    with reanalyzed_csv.open(encoding="utf-8", newline="") as stream:
        scored, blank, missing = csv.DictReader(stream)
    assert scored["decoded_ipa"] == "kak"
    assert scored["exclusion_reason"] == ""
    assert float(scored["phone_error_rate"]) == 0.5
    assert blank["exclusion_reason"] == "Model decoded no phones."
    assert missing["exclusion_reason"]

    report = tmp_path / "report.txt"
    evaluate(reanalyzed_csv, report)
    fields = dict(line.split(":", 1) for line in report.read_text(encoding="utf-8").splitlines()
                  if ":" in line)
    fields = {label.strip(): value.strip() for label, value in fields.items()}
    assert fields["Scored reference phones"] == "2"
    assert fields["Substitutions"] == "1"
    assert fields["Deletions"] == fields["Insertions"] == "0"
