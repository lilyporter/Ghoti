"""Serve selected child speech clips and run the existing engine locally."""

from datetime import datetime, timezone
from functools import lru_cache
import json
from os import environ
from pathlib import Path
from tempfile import NamedTemporaryFile
from threading import Lock
from time import perf_counter
from typing import Literal, Optional
from unicodedata import category

from fastapi import FastAPI, HTTPException, Response
from fastapi.responses import FileResponse
from pydantic import BaseModel, ConfigDict, Field, field_validator

from pronouncedfish_engine import PhonemeRecognizer, analyze, create_recognizer, load_audio
from pronouncedfish_engine.recognizers import MODEL_DIRECTORIES


APP_DIR = Path(__file__).resolve().parents[1]
ROOT = APP_DIR.parent
SAMPLES = APP_DIR / "audio"
ANALYSIS = APP_DIR / "saved_results.json"
LATEST_SESSION = APP_DIR / "latest_session.json"
HISTORY = APP_DIR / "history.json"
TRANSCRIPTIONS = APP_DIR / "clinician_transcriptions.json"
app = FastAPI(title="PronouncedFish API")
_inference_lock = Lock()
_session_lock = Lock()


class SavedRecognition(BaseModel):
    model_config = ConfigDict(extra="allow")
    status: Literal["ok", "unassessable"]
    recognized_phones: list[str]


class SavedAlignmentRow(BaseModel):
    model_config = ConfigDict(extra="allow")
    kind: Literal["match", "substitution", "omission", "addition"]
    expected_phone: Optional[str]
    recognized_phone: Optional[str]


class SavedComparison(BaseModel):
    model_config = ConfigDict(extra="allow")
    status: Literal["ok", "unassessable"]
    expected_phones: list[str]
    matches_target: Optional[bool]
    alignment: list[SavedAlignmentRow]


class SavedAttempt(BaseModel):
    sample_id: str
    recognition: SavedRecognition
    analysis: SavedComparison


class ClinicianTranscription(BaseModel):
    session_key: str = Field(min_length=1, max_length=100)
    phones: Optional[list[str]] = Field(max_length=100)

    @field_validator("phones")
    @classmethod
    def validate_phones(cls, phones: Optional[list[str]]) -> Optional[list[str]]:
        if phones is not None and any(
            not 1 <= len(phone) <= 24
            or not phone[0].isalpha()
            or any(category(char)[0] not in "LM" for char in phone)
            for phone in phones
        ):
            raise ValueError("Use space-separated IPA phones.")
        return phones


@lru_cache(maxsize=1)
def _manifest():
    playlist = SAMPLES / "manifest.json"
    if not playlist.is_file():
        playlist = SAMPLES / "manifest.example.json"
    data = json.loads(playlist.read_text(encoding="utf-8"))
    return {item["id"]: item for item in data["samples"]}


@lru_cache(maxsize=1)
def get_recognizer(model: str = "pasketti") -> PhonemeRecognizer:
    if model not in MODEL_DIRECTORIES:
        choices = ", ".join(MODEL_DIRECTORIES)
        raise HTTPException(status_code=503, detail=f"GHOTI_PHONEME_MODEL must be one of {choices}")
    directory = ROOT / "engine" / MODEL_DIRECTORIES[model]
    if model == "pasketti":
        if not directory.is_dir():
            raise HTTPException(status_code=503, detail="Local recognition model is missing")
        return create_recognizer(model, directory)
    try:
        return create_recognizer(model, directory)
    except (OSError, ValueError, RuntimeError) as error:
        raise HTTPException(status_code=503, detail=str(error)) from error


def _sample(sample_id: str):
    item = _manifest().get(sample_id)
    if item is None:
        raise HTTPException(status_code=404, detail="Unknown sample")
    return item


@app.get("/api/samples")
def samples():
    return [
        {"id": item["id"], "label": item["label"],
         "target_word": item["target_word"],
         "audio_url": f"/api/samples/{item['id']}/audio"}
        for item in _manifest().values()
    ]


def _read_json(path: Path, default):
    try:
        return json.loads(path.read_bytes())
    except FileNotFoundError:
        return default


def _current_session():
    session = _read_json(LATEST_SESSION, None)
    if session is None:
        return "current:example", _read_json(ANALYSIS, {"results": []})
    return f"current:{session['completed_at']}", session


def _attach_transcriptions(attempts, transcriptions):
    for attempt in attempts:
        correction = transcriptions.get(attempt["sample_id"])
        if correction is not None:
            attempt["clinician_transcription"] = correction


@app.get("/api/analysis")
def saved_analysis(response: Response):
    response.headers["Cache-Control"] = "no-store"
    key, session = _current_session()
    _attach_transcriptions(session["results"], _read_json(TRANSCRIPTIONS, {}).get(key, {}))
    return {**session, "session_key": key}


@app.get("/api/history")
def session_history():
    sessions = _read_json(HISTORY, [])
    transcriptions = _read_json(TRANSCRIPTIONS, {})
    for session in sessions:
        key = f"history:{session['id']}"
        session["session_key"] = key
        _attach_transcriptions(session["attempts"], transcriptions.get(key, {}))
    return sessions


@app.get("/api/history/{sample_id}/audio")
def history_audio(sample_id: str):
    if any(attempt["sample_id"] == sample_id
           for session in _read_json(HISTORY, []) for attempt in session["attempts"]):
        path = SAMPLES / "penney" / f"{sample_id}.wav"
        if path.is_file():
            return FileResponse(path, media_type="audio/wav", headers={"Cache-Control": "no-store"})
    raise HTTPException(status_code=404, detail="History recording is missing")


def _write_json(path: Path, data, error_message: str):
    temporary = None
    try:
        with NamedTemporaryFile(mode="w", encoding="utf-8", dir=path.parent,
                                delete=False) as file:
            temporary = Path(file.name)
            json.dump(data, file, ensure_ascii=False)
        temporary.replace(path)
    except OSError as error:
        raise HTTPException(status_code=500, detail=error_message) from error
    finally:
        if temporary:
            temporary.unlink(missing_ok=True)


@app.post("/api/session")
def save_session(results: list[SavedAttempt]):
    if [result.sample_id for result in results] != list(_manifest()):
        raise HTTPException(status_code=422, detail="A complete session is required")
    with _session_lock:
        session = {
            "completed_at": datetime.now(timezone.utc).isoformat(),
            "results": [result.model_dump(mode="json") for result in results],
        }
        _write_json(LATEST_SESSION, session, "Could not save the session")
    return {"completed_at": session["completed_at"]}


@app.put("/api/attempts/{sample_id}/transcription")
def save_transcription(sample_id: str, transcription: ClinicianTranscription):
    with _session_lock:
        key = transcription.session_key
        if key.startswith("history:"):
            history = next((session for session in _read_json(HISTORY, [])
                            if f"history:{session['id']}" == key), None)
            attempts = history["attempts"] if history else []
        else:
            current_key, session = _current_session()
            if key != current_key:
                raise HTTPException(status_code=409, detail="A newer session is available.")
            attempts = session["results"]
        attempt = next((item for item in attempts if item["sample_id"] == sample_id), None)
        if attempt is None:
            raise HTTPException(status_code=404, detail="Attempt is unavailable.")

        phones = transcription.phones
        transcriptions = _read_json(TRANSCRIPTIONS, {})
        if phones is None:
            corrections = transcriptions.get(key, {})
            if sample_id in corrections:
                del corrections[sample_id]
                if not corrections:
                    del transcriptions[key]
                _write_json(TRANSCRIPTIONS, transcriptions, "Could not restore the model output.")
            return None

        correction = {
            "phones": phones,
            "analysis": analyze(
                {"status": "ok", "recognized_phones": phones},
                attempt["analysis"]["expected_phones"],
            ),
        }
        transcriptions.setdefault(key, {})[sample_id] = correction
        _write_json(TRANSCRIPTIONS, transcriptions, "Could not save the transcription.")
    return correction


@app.get("/api/samples/{sample_id}/audio")
def sample_audio(sample_id: str):
    item = _sample(sample_id)
    path = SAMPLES / item["filename"]
    if not path.is_file():
        raise HTTPException(status_code=503, detail="Sample audio is missing")
    return FileResponse(path, media_type="audio/wav", headers={"Cache-Control": "no-store"})


@app.post("/api/samples/{sample_id}/analyze")
def analyze_sample(sample_id: str):
    item = _sample(sample_id)
    path = SAMPLES / item["filename"]
    if not path.is_file():
        raise HTTPException(status_code=503, detail="Sample audio is missing")
    try:
        started = perf_counter()
        with _inference_lock:
            recognizer = get_recognizer(environ.get("GHOTI_PHONEME_MODEL", "pasketti"))
            model_ms = (perf_counter() - started) * 1000
            prepared = perf_counter()
            audio = load_audio(path)
            audio_ms = (perf_counter() - prepared) * 1000
            recognized = perf_counter()
            recognition = recognizer.recognize(audio)
            recognition_ms = (perf_counter() - recognized) * 1000
        compared = perf_counter()
        comparison = analyze(recognition, item["expected_phones"])
        comparison_ms = (perf_counter() - compared) * 1000
        total_ms = (perf_counter() - started) * 1000
        print(
            f"[{sample_id}] model load {model_ms:.0f} ms | audio prep {audio_ms:.0f} ms | "
            f"recognition {recognition_ms:.0f} ms | comparison {comparison_ms:.0f} ms | "
            f"total {total_ms:.0f} ms",
            flush=True,
        )
    except (OSError, ValueError, RuntimeError) as error:
        raise HTTPException(status_code=500, detail=f"Analysis failed: {error}") from error
    return {"sample_id": sample_id, "recognition": recognition, "analysis": comparison}
