"""Pair one tablet and persist prompt-level recordings on the clinician laptop."""

from asyncio import sleep
from datetime import datetime, timezone
from io import BytesIO
from ipaddress import ip_address
from pathlib import Path
from secrets import compare_digest, randbelow, token_urlsafe
from tempfile import NamedTemporaryFile, TemporaryDirectory
from threading import Lock
from time import monotonic, time
from typing import Literal
from unicodedata import category
from uuid import UUID, uuid4
import wave

from fastapi import APIRouter, BackgroundTasks, Depends, Header, HTTPException, Request, Response
from fastapi.responses import FileResponse
import numpy as np
from pydantic import BaseModel, Field, field_validator


MAX_SECONDS = 25
MAX_BYTES = 3_000_000


class Pairing(BaseModel):
    code: str = Field(pattern=r"^[0-9]{6}$")


class SessionName(BaseModel):
    title: str = Field(min_length=1, max_length=80)

    @field_validator("title", mode="before")
    @classmethod
    def trim_name(cls, value):
        return value.strip() if isinstance(value, str) else value


class SessionStart(SessionName):
    client_id: str = Field(pattern=r"^[a-z0-9-]{1,60}$")
    title: str = Field(default="Sunny Reef", min_length=1, max_length=80)
    require_ready: bool = False


class Command(BaseModel):
    action: Literal["next", "skip", "finish", "discard", "capture", "recent", "retry", "cancel"]
    revision: int = Field(ge=0)
    candidate: int | None = Field(default=None, ge=1)
    suggested: bool = False


class CaptureReport(BaseModel):
    revision: int = Field(ge=0)
    sequence: int = Field(ge=0)
    candidates: list[int] = Field(max_length=4)
    recent: bool
    recovered: int | None = Field(default=None, ge=1)
    recovery_job: UUID | None = None
    speaking: bool
    settling: bool


class Trim(BaseModel):
    start: float = Field(ge=0, allow_inf_nan=False)
    end: float = Field(gt=0, allow_inf_nan=False)


class TranscriptionPhones(BaseModel):
    phones: list[str] | None = Field(max_length=100)

    @field_validator("phones")
    @classmethod
    def validate_phones(cls, phones):
        if phones is not None and any(
            not 1 <= len(phone) <= 24
            or not phone[0].isalpha()
            or any(category(char)[0] not in "LM" for char in phone)
            for phone in phones
        ):
            raise ValueError("Use space-separated IPA phones.")
        return phones


def clinician(request: Request):
    try:
        address = ip_address(request.client.host)
        allowed = getattr(address, "ipv4_mapped", None) or address
    except (AttributeError, ValueError):
        allowed = None
    if not allowed or not allowed.is_loopback:
        raise HTTPException(403, "Use the clinician view on the laptop.")


def read_wav(content):
    try:
        with wave.open(BytesIO(content), "rb") as stream:
            frames, rate = stream.getnframes(), stream.getframerate()
            if (stream.getnchannels(), stream.getsampwidth(), rate) != (1, 2, 16000):
                raise ValueError
            if not 0 < frames <= rate * MAX_SECONDS:
                raise ValueError
            data = stream.readframes(frames)
            if len(data) != frames * 2:
                raise ValueError
    except (EOFError, wave.Error, ValueError) as error:
        raise HTTPException(422, "The recording is empty or could not be read.") from error
    return data, rate


def waveform_peaks(data, count):
    samples = np.frombuffer(data, dtype="<i2").astype(np.float32)
    starts = np.linspace(0, len(samples), min(len(samples), count), endpoint=False, dtype=int)
    return (np.maximum.reduceat(np.abs(samples), starts) / 32768).round(5).tolist()


def trimmed_wav(path, trim, *, playback=False):
    data, rate = read_wav(path.read_bytes())
    return selected_wav(data, rate, trim, playback=playback)


def selected_wav(data, rate, trim, *, playback=False):
    begin, end = round(trim.start * rate), round(trim.end * rate)
    if not 0 <= begin < end <= len(data) // 2:
        raise HTTPException(422, "Choose a start and end within the recording.")
    data = data[begin * 2:end * 2]
    if playback:
        samples = np.frombuffer(data, dtype="<i2").astype(np.float32)
        peak = float(np.max(np.abs(samples)))
        if 0 < peak < 23000:
            # Raise quiet playback by up to 40 dB and leave headroom below full scale.
            gain = min(23000 / peak, 100)
            data = np.rint(samples * gain).astype("<i2").tobytes()
    output = BytesIO()
    with wave.open(output, "wb") as stream:
        stream.setparams((1, 2, rate, 0, "NONE", "not compressed"))
        stream.writeframes(data)
    return output.getvalue()


def live_router(directory, manifest, recognize, compare, read_json, write_json):
    router = APIRouter(prefix="/api/live")
    laptop = APIRouter(dependencies=[Depends(clinician)])
    lock = Lock()
    state_path = directory / "state.json"
    mic_ready_at = 0.0
    # Only the current picture has a draft. Preview audio stays in memory.
    capture = {}

    def picture_capture(session):
        key = (session["id"], session["revision"])
        if capture.get("key") != key:
            capture.clear()
            capture.update(key=key, candidates=[], recent=False, recovered=None, speaking=False, settling=False,
                           job=None, preview=None, error=None, sequence=-1, monitor_after=0)
        job = capture["job"]
        if job and monotonic() - job["started"] > 8:
            capture["job"] = None
            capture["error"] = "The clip could not be retrieved. Try again."
        return capture

    def advance(state, session, *, finish=False):
        if finish or session["index"] + 1 == len(session["prompts"]):
            session.update(phase="completed", completed_at=datetime.now(timezone.utc).isoformat())
            state["active"] = None
        else:
            session["index"] += 1
        session["revision"] += 1

    def load():
        return read_json(state_path, {"pairing": None, "active": None, "sessions": {}})

    def save(state):
        directory.mkdir(parents=True, exist_ok=True)
        write_json(state_path, state, "Could not save the live session.")

    def get_session(state, sid):
        session = state["sessions"].get(str(sid))
        if not session:
            raise HTTPException(404, "Session unavailable.")
        return session

    def get_attempt(sid, aid):
        session = get_session(load(), sid)
        attempt = next((item for item in session["attempts"] if item["id"] == str(aid)), None)
        if not attempt:
            raise HTTPException(404, "Recording unavailable.")
        return session, attempt

    def audio_path(sid, aid):
        return directory / f"{sid}-{aid}.wav"

    def authorize(state, token):
        expected = (state["pairing"] or {}).get("token")
        if not expected or not token or not compare_digest(expected, token):
            raise HTTPException(401, "Pair this iPad with the laptop.")

    @laptop.get("/controller")
    def controller():
        with lock:
            state = load()
            pairing = state["pairing"] or {}
            active = state["sessions"].get(state["active"])
            code = pairing.get("code") if pairing.get("expires", 0) > time() else None
            draft = picture_capture(active) if active else None
            status = {name: draft[name] for name in ("candidates", "recent", "recovered", "speaking", "settling", "error")} | {
                "saving": bool(draft["job"] and draft["job"]["action"] == "save"),
                "recovering": bool(draft["job"] and draft["job"]["action"] == "recent"),
                "revision": active["revision"],
                "previewing": draft["monitor_after"] > monotonic() or bool(draft["job"] and draft["job"]["action"] == "preview"),
            } if draft else None
            return {"paired": bool(pairing.get("token")), "ready": time() - mic_ready_at < 4,
                    "code": code, "session": active, "capture": status}

    @laptop.post("/pairing")
    def create_pairing():
        nonlocal mic_ready_at
        with lock:
            state = load()
            active = state["sessions"].get(state["active"])
            if active and active["phase"] != "ready":
                raise HTTPException(409, "Finish the recording before pairing another iPad.")
            state["pairing"] = {"code": f"{randbelow(1000000):06}", "expires": time() + 300, "tries": 0}
            save(state)
            mic_ready_at = 0
            capture.clear()
            return {"code": state["pairing"]["code"]}

    @router.post("/join")
    def join(body: Pairing):
        with lock:
            state = load()
            pairing = state["pairing"] or {}
            code = pairing.get("code")
            if not code or pairing["expires"] <= time() or pairing["tries"] >= 10:
                raise HTTPException(401, "Ask the SLP for a new code.")
            if not compare_digest(code, body.code):
                pairing["tries"] += 1
                save(state)
                raise HTTPException(401, "That code didn’t match.")
            token = token_urlsafe(32)
            state["pairing"] = {"token": token}
            save(state)
            return {"token": token}

    @router.get("/tablet")
    def tablet(ready: bool = False, x_tablet_token: str = Header(default="")):
        nonlocal mic_ready_at
        with lock:
            state = load()
            authorize(state, x_tablet_token)
            mic_ready_at = time() if ready else 0
            session = state["sessions"].get(state["active"])
            if not ready:
                capture.clear()
            if not session:
                return None
            draft = picture_capture(session)
            job = draft["job"] if ready else None
            prompt = session["prompts"][session["index"]]
            return {key: session[key] for key in ("id", "index", "phase", "revision")} | {
                "word": prompt["word"], "count": len(session["prompts"]), "job": job,
                "previewing": draft["monitor_after"] > monotonic() or bool(job and job["action"] == "preview"),
            }

    @router.put("/tablet/capture/{sid}")
    def report_capture(sid: UUID, body: CaptureReport, x_tablet_token: str = Header(default="")):
        with lock:
            state = load()
            authorize(state, x_tablet_token)
            session = get_session(state, sid)
            if state["active"] != str(sid) or session["revision"] != body.revision or session["phase"] != "ready":
                raise HTTPException(409, "This picture is no longer active.")
            draft = picture_capture(session)
            if body.sequence > draft["sequence"]:
                recovered = body.recovered if body.recovered in body.candidates else None
                draft.update(candidates=body.candidates, recent=body.recent, recovered=recovered,
                             speaking=body.speaking, settling=body.settling, sequence=body.sequence)
                job = draft["job"]
                if recovered and job and job["action"] == "recent" and job["id"] == str(body.recovery_job):
                    draft.update(job=None, error=None)
            return {"received": True}

    @laptop.get("/sessions")
    def sessions(client_id: str | None = None):
        with lock:
            return [
                {**{key: session[key] for key in ("id", "client_id", "completed_at")},
                 "title": session.get("title", "Sunny Reef"), "recordings": len(session["attempts"])}
                for session in reversed(list(load()["sessions"].values()))
                if session["completed_at"] and (client_id is None or client_id == session["client_id"])
            ]

    @laptop.post("/sessions")
    def start(body: SessionStart):
        with lock:
            state = load()
            if state["active"]:
                raise HTTPException(409, "Finish the current session first.")
            if body.require_ready and time() - mic_ready_at >= 4:
                raise HTTPException(409, "Reconnect the iPad microphone before starting.")
            prompts = [{"word": item["target_word"], "target": item["expected_phones"]} for item in manifest().values()]
            if not prompts:
                raise HTTPException(422, "No pictures are available.")
            sid = str(uuid4())
            session = {"id": sid, "client_id": body.client_id, "title": body.title, "completed_at": None, "index": 0,
                       "revision": 0, "phase": "ready", "attempt_id": None, "prompts": prompts, "attempts": []}
            state["sessions"][sid] = session
            state["active"] = sid
            save(state)
            return session

    @laptop.get("/sessions/{sid}")
    def details(sid: UUID):
        with lock:
            return {"title": "Sunny Reef", **get_session(load(), sid)}

    @laptop.patch("/sessions/{sid}")
    def rename(sid: UUID, body: SessionName):
        with lock:
            state = load()
            session = get_session(state, sid)
            session["title"] = body.title
            save(state)
            return session

    @laptop.delete("/sessions/{sid}")
    def delete(sid: UUID):
        with lock:
            state = load()
            session = get_session(state, sid)
            if not session["completed_at"]:
                raise HTTPException(409, "End the session before deleting it.")
            with TemporaryDirectory(dir=directory) as staging:
                moved = []
                try:
                    for attempt in session["attempts"]:
                        original = audio_path(sid, attempt["id"])
                        if original.exists():
                            archived = Path(staging) / original.name
                            original.replace(archived)
                            moved.append((original, archived))
                    del state["sessions"][str(sid)]
                    save(state)
                except (OSError, HTTPException):
                    for original, archived in reversed(moved):
                        archived.replace(original)
                    raise HTTPException(500, "Could not delete the session and its recordings.")
            return {"deleted": True}

    @laptop.post("/sessions/{sid}/command")
    def command(sid: UUID, body: Command):
        with lock:
            state = load()
            session = get_session(state, sid)
            if state["active"] != str(sid) or session["revision"] != body.revision:
                raise HTTPException(409, "The session changed. Try again.")
            draft = picture_capture(session)
            action = body.action
            if action == "discard" and session["phase"] in {"starting", "recording", "uploading"}:
                session.update(phase="ready", attempt_id=None, revision=session["revision"] + 1)
            elif session["phase"] != "ready":
                raise HTTPException(409, "That action is unavailable right now.")
            elif action == "cancel":
                draft.update(job=None, preview=None, error=None)
                return session
            elif draft["job"] and draft["job"]["action"] in {"save", "recent"}:
                raise HTTPException(409, "Wait for the clip or cancel.")
            elif action in {"capture", "recent"}:
                if time() - mic_ready_at >= 4:
                    raise HTTPException(409, "Reconnect the iPad to retrieve a clip.")
                if action == "recent" and not draft["recent"]:
                    raise HTTPException(409, "No recent audio is available.")
                if action == "capture" and body.candidate not in draft["candidates"]:
                    raise HTTPException(409, "That clip is unavailable. Choose another clip.")
                if body.suggested and (len(draft["candidates"]) != 1 or draft["recovered"]
                                       or draft["speaking"] or draft["settling"]):
                    raise HTTPException(409, "The suggestion changed. Check the clips and try again.")
                draft.update(job={"id": str(uuid4()), "candidate": body.candidate,
                                  "action": "recent" if action == "recent" else "save", "started": monotonic(),
                                  "source": "suggested" if body.suggested else "manual"}, preview=None, error=None)
                return session
            elif action == "retry":
                session["revision"] += 1
            elif action in {"next", "skip", "finish"}:
                has_attempt = any(attempt["index"] == session["index"] for attempt in session["attempts"])
                if action == "next" and not has_attempt:
                    raise HTTPException(409, "Choose a clip or skip the picture.")
                if action == "skip" and not has_attempt:
                    session.setdefault("skipped_indices", []).append(session["index"])
                advance(state, session, finish=action == "finish")
            else:
                raise HTTPException(409, "That action is unavailable right now.")
            save(state)
            capture.clear()
            return session

    @laptop.get("/sessions/{sid}/capture/{candidate}/audio")
    async def preview_capture(sid: UUID, candidate: int, revision: int, request: Request):
        with lock:
            state = load()
            session = get_session(state, sid)
            if state["active"] != str(sid) or session["revision"] != revision or time() - mic_ready_at >= 4:
                raise HTTPException(409, "This picture is no longer available.")
            draft = picture_capture(session)
            if candidate not in draft["candidates"] or draft["job"] and draft["job"]["action"] in {"save", "recent"}:
                raise HTTPException(409, "This clip is no longer available.")
            job = {"id": str(uuid4()), "candidate": candidate, "action": "preview", "started": monotonic()}
            draft.update(job=job, preview=None, error=None)
        try:
            while monotonic() - job["started"] < 6 and not await request.is_disconnected():
                with lock:
                    if capture.get("key") != (str(sid), revision):
                        break
                    preview = capture["preview"]
                    if preview and preview["id"] == job["id"]:
                        capture["preview"] = None
                        capture["monitor_after"] = monotonic() + (len(preview["audio"]) - 44) / 32000 + 0.8
                        return Response(preview["audio"], media_type="audio/wav", headers={"Cache-Control": "no-store"})
                    if capture["job"] != job:
                        break
                await sleep(0.05)
        finally:
            with lock:
                if capture.get("job") == job:
                    capture["job"] = None
                if (capture.get("preview") or {}).get("id") == job["id"]:
                    capture["preview"] = None
        raise HTTPException(409, "This clip is no longer available.")

    @router.delete("/tablet/capture/{sid}/{job_id}")
    def unavailable_capture(sid: UUID, job_id: UUID, x_tablet_token: str = Header(default="")):
        with lock:
            state = load()
            authorize(state, x_tablet_token)
            job = capture.get("job")
            if state["active"] == str(sid) and job and job["id"] == str(job_id):
                capture.update(job=None, error="This clip is unavailable. Choose another clip or try again.")
            return {"received": True}

    @router.put("/tablet/capture/{sid}/{job_id}")
    async def upload_capture(sid: UUID, job_id: UUID, start: float, end: float, request: Request,
                             background: BackgroundTasks, x_tablet_token: str = Header(default="")):
        with lock:
            authorize(load(), x_tablet_token)
        content = bytearray()
        async for chunk in request.stream():
            if len(content) + len(chunk) > MAX_BYTES:
                raise HTTPException(413, "The recording is too long.")
            content.extend(chunk)
        data, rate = read_wav(content)
        duration = len(data) / 2 / rate
        if not 0 <= start < end <= duration or round(start * rate) >= round(end * rate):
            raise HTTPException(422, "Choose a start and end within the recording.")
        trim = Trim(start=start, end=end)
        with lock:
            state = load()
            authorize(state, x_tablet_token)
            session = get_session(state, sid)
            if any(attempt["id"] == str(job_id) for attempt in session["attempts"]):
                return {"saved": True}
            if state["active"] != str(sid) or time() - mic_ready_at >= 4:
                raise HTTPException(409, "This picture is no longer active.")
            draft = picture_capture(session)
            job = draft["job"]
            if not job or job["id"] != str(job_id):
                raise HTTPException(409, "This clip is no longer requested.")
            if job["action"] == "preview":
                draft.update(preview={"id": job["id"], "candidate": job["candidate"], "audio": selected_wav(data, rate, trim, playback=True)}, job=None)
                return {"received": True}
            if job["action"] != "save":
                raise HTTPException(409, "This clip is not ready to save.")
            if job["source"] == "suggested" and (draft["candidates"] != [job["candidate"]]
                                                   or draft["speaking"] or draft["settling"]):
                draft.update(job=None, error="The suggested clip changed. Review the clips and try again.")
                raise HTTPException(409, draft["error"])
            path = audio_path(sid, job_id)
            with NamedTemporaryFile(dir=directory, delete=False) as temporary:
                temporary.write(content)
            temp_path = Path(temporary.name)
            try:
                temp_path.replace(path)
                session["attempts"].append({
                    "id": str(job_id), "index": session["index"], "duration": duration,
                    "peaks": waveform_peaks(data, 100), "trim": trim.model_dump(), "result": None,
                    "capture_source": job["source"],
                })
                advance(state, session)
                save(state)
            except Exception:
                path.unlink(missing_ok=True)
                raise
            finally:
                temp_path.unlink(missing_ok=True)
            capture.clear()
            background.add_task(analyze_original, sid, job_id, trim)
            return {"saved": True}

    @laptop.get("/sessions/{sid}/attempts/{aid}/audio")
    def audio(sid: UUID, aid: UUID, start: float | None = None, end: float | None = None, playback: bool = False):
        with lock:
            get_attempt(sid, aid)
        path = audio_path(sid, aid)
        headers = {"Cache-Control": "no-store"}
        if start is not None and end is not None:
            try:
                selection = Trim(start=start, end=end)
            except ValueError as error:
                raise HTTPException(422, "Choose a valid trim.") from error
            return Response(trimmed_wav(path, selection, playback=playback), media_type="audio/wav", headers=headers)
        return FileResponse(path, media_type="audio/wav", headers=headers)

    @laptop.get("/sessions/{sid}/attempts/{aid}/waveform")
    def waveform(sid: UUID, aid: UUID):
        with lock:
            get_attempt(sid, aid)
            data, _ = read_wav(audio_path(sid, aid).read_bytes())
        return {"peaks": waveform_peaks(data, 560)}

    @laptop.put("/sessions/{sid}/attempts/{aid}/analyze")
    def run_analysis(sid: UUID, aid: UUID, selection: Trim):
        with lock:
            session, attempt = get_attempt(sid, aid)
            prompt = session["prompts"][attempt["index"]]
            previous_version = attempt.get("version", 0)
        clip = trimmed_wav(audio_path(sid, aid), selection)
        with NamedTemporaryFile(dir=directory, suffix=".wav", delete=False) as temporary:
            temporary.write(clip)
        path = Path(temporary.name)
        try:
            result = recognize(path, prompt["target"], prompt["word"])
        finally:
            path.unlink(missing_ok=True)
        with lock:
            state = load()
            session = get_session(state, sid)
            attempt = next(item for item in session["attempts"] if item["id"] == str(aid))
            if attempt.get("version", 0) != previous_version:
                raise HTTPException(409, "The analysis changed. Try again.")
            attempt.update(result=result, trim=selection.model_dump(), version=previous_version + 1, analysis_error=False)
            save(state)
            return attempt

    @laptop.put("/sessions/{sid}/attempts/{aid}/transcription")
    def correct_transcription(sid: UUID, aid: UUID, body: TranscriptionPhones):
        with lock:
            state = load()
            session = get_session(state, sid)
            attempt = next((item for item in session["attempts"] if item["id"] == str(aid)), None)
            if not attempt or attempt["result"] is None:
                raise HTTPException(404, "The transcription is unavailable.")
            attempt["clinician_transcription"] = None if body.phones is None else {
                "phones": body.phones,
                "analysis": compare({"status": "ok", "recognized_phones": body.phones}, session["prompts"][attempt["index"]]["target"]),
            }
            save(state)
            return attempt["clinician_transcription"]

    def analyze_original(sid, aid, selection):
        try:
            run_analysis(sid, aid, selection)
        except HTTPException:
            with lock:
                state = load()
                session = state["sessions"].get(str(sid))
                if session is None:
                    return
                attempt = next(item for item in session["attempts"] if item["id"] == str(aid))
                if attempt["result"] is None:
                    attempt["analysis_error"] = True
                    save(state)

    router.include_router(laptop)
    return router
