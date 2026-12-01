"""
Build a Preston TalkBank dataset using the existing talkbank_auth.json.

Output: talkbank_preston/{transcripts,audio,clips,Preston.zip,dataset.csv}
"""
import csv
import io
import re
import wave
import zipfile
import shutil
import requests
from pathlib import Path
from urllib.parse import quote
import xml.etree.ElementTree as ET

from playwright.sync_api import sync_playwright
from auth.talkbank_auth import authenticate
from util.talkbank_parse_utilities import contains_speech


BASE_DIR = Path(__file__).resolve().parent
AUTH_STATE = BASE_DIR / "auth/talkbank_auth.json"
OUTPUT_DIR = BASE_DIR / "talkbank_preston"
TRANSCRIPTS_DIR = OUTPUT_DIR / "transcripts"
AUDIO_DIR = OUTPUT_DIR / "audio"
CLIPS_DIR = OUTPUT_DIR / "clips"
ZIP_PATH = OUTPUT_DIR / "Preston.zip"
CSV_PATH = OUTPUT_DIR / "dataset.csv"
DISCARDED_CSV_PATH = OUTPUT_DIR / "discarded.csv"

TRANSCRIPT_URL = "https://talkbank.org/data/phon/Clinical/Preston?f=zip"
AUDIO_BASE_URL = "https://media.talkbank.org/phon/Clinical/Preston/CHAT"

CSV_COLUMNS = [
    "session_id", "utterance_id", "age", "sex",
    "word", "target_ipa", "actual_ipa", "start_ms", "end_ms",
    "source_xml", "source_audio", "clip_file",
]



def lname(tag):
    return tag.rsplit("}", 1)[-1]


def descendants(element, name):
    return [node for node in element.iter() if lname(node.tag) == name]


def text_of(element, name):
    nodes = descendants(element, name)
    return (nodes[0].text or "").strip() if nodes else ""


def tier_word(utterance, tier_name, form=None):
    for tier in utterance.iter():
        if lname(tier.tag) == tier_name and (
            form is None or tier.attrib.get("form") == form
        ):
            words = descendants(tier, "w")
            if words:
                return (words[0].text or "").strip()
    return ""


def format_age(value):
    match = re.search(r"P(?:(\d+)Y)?(?:(\d+)M)?", value or "")
    if not match:
        return value or ""
    return f'{int(match.group(1) or 0)};{int(match.group(2) or 0):02d}'


def participant_metadata(root):
    participants = descendants(root, "participant")
    for participant in participants:
        role = text_of(participant, "role").lower()
        pid = participant.attrib.get("id", "")
        if "target" in role or pid.upper() == "CHI":
            return (
                pid,
                format_age(text_of(participant, "age")),
                text_of(participant, "sex"),
                text_of(participant, "language"),
            )
    if participants:
        p = participants[0]
        return (
            p.attrib.get("id", ""),
            format_age(text_of(p, "age")),
            text_of(p, "sex"),
            text_of(p, "language"),
        )
    return "", "", "", ""


def download_transcript_zip(context):
    OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
    if ZIP_PATH.exists() and zipfile.is_zipfile(ZIP_PATH):
        print(f"Using existing ZIP: {ZIP_PATH}")
        return
    if ZIP_PATH.exists():
        ZIP_PATH.unlink()

    print("Downloading Preston transcript ZIP...")
    response = context.request.get(TRANSCRIPT_URL, timeout=180000)
    if not response.ok:
        raise RuntimeError(f"Transcript ZIP download failed: HTTP {response.status}")

    data = response.body()
    if not zipfile.is_zipfile(io.BytesIO(data)):
        preview = data[:250].decode("utf-8", errors="replace")
        raise RuntimeError(f"Response is not a valid ZIP. Preview: {preview}")

    ZIP_PATH.write_bytes(data)
    print(f"Saved {ZIP_PATH}")


def extract_zip_safely():
    TRANSCRIPTS_DIR.mkdir(parents=True, exist_ok=True)
    base = TRANSCRIPTS_DIR.resolve()
    with zipfile.ZipFile(ZIP_PATH) as archive:
        for member in archive.infolist():
            destination = (TRANSCRIPTS_DIR / member.filename).resolve()
            if destination != base and base not in destination.parents:
                raise RuntimeError(f"Unsafe ZIP path: {member.filename}")
        archive.extractall(TRANSCRIPTS_DIR)
    print(f"Extracted transcripts to {TRANSCRIPTS_DIR}")



def download_audio(context, filename):
    filename = Path(filename).name
    path = AUDIO_DIR / filename
    temp_path = path.with_suffix(path.suffix + ".part")

    # Reuse an existing valid WAV.
    if path.exists():
        try:
            with wave.open(str(path), "rb"):
                return path
        except (wave.Error, EOFError):
            path.unlink()

    url = f"{AUDIO_BASE_URL}/{quote(filename)}?f=save"

    # Transfer the authenticated Playwright cookies to requests.
    session = requests.Session()

    for cookie in context.cookies():
        session.cookies.set(
            cookie["name"],
            cookie["value"],
            domain=cookie.get("domain"),
            path=cookie.get("path", "/")
        )

    try:
        with session.get(
            url,
            stream=True,
            timeout=(30, 180)
        ) as response:

            if not response.ok:
                print(
                    f"Audio download failed for {filename}: "
                    f"HTTP {response.status_code}"
                )
                return None

            first_chunk = None

            # Find the first non-empty chunk.
            for chunk in response.iter_content(
                chunk_size=1024 * 1024
            ):
                if chunk:
                    first_chunk = chunk
                    break

            if first_chunk is None:
                print(f"Empty audio response for {filename}")
                return None

            # Verify that the response is a WAV file.
            if (
                not first_chunk.startswith(b"RIFF")
                or b"WAVE" not in first_chunk[:16]
            ):
                preview = first_chunk[:120].decode(
                    "utf-8",
                    errors="replace"
                )
                print(
                    f"{filename} was not returned as WAV. "
                    f"Response: {preview}"
                )
                return None

            # Stream the audio to disk in chunks.
            with temp_path.open("wb") as file:
                file.write(first_chunk)

                for chunk in response.iter_content(
                    chunk_size=1024 * 1024
                ):
                    if chunk:
                        file.write(chunk)

        # Validate the completed WAV.
        try:
            with wave.open(str(temp_path), "rb"):
                pass
        except (wave.Error, EOFError) as error:
            print(f"Invalid WAV {filename}: {error}")
            temp_path.unlink(missing_ok=True)
            return None

        # Only move the completed file into the audio directory.
        temp_path.replace(path)

        print(f"Downloaded {filename}")
        return path

    except requests.RequestException as error:
        print(f"Audio download failed for {filename}: {error}")
        temp_path.unlink(missing_ok=True)
        return None

    finally:
        session.close()



def crop_audio(audio_path, start_ms, end_ms, output_path):
    try:
        with wave.open(str(audio_path), "rb") as source:
            params = source.getparams()
            rate = source.getframerate()
            first = max(0, int(float(start_ms) * rate / 1000))
            last = min(source.getnframes(), int(float(end_ms) * rate / 1000))
            if last <= first:
                return False
            source.setpos(first)
            frames = source.readframes(last - first)
        with wave.open(str(output_path), "wb") as output:
            output.setparams(params)
            output.writeframes(frames)
        return True
    except (wave.Error, EOFError, OSError, ValueError) as error:
        print(f"Could not crop {audio_path.name}: {error}")
        return False


def parse_xml(xml_path):
    root = ET.parse(xml_path).getroot()
    session_id = root.attrib.get("id", xml_path.stem)
    header = next((n for n in root.iter() if lname(n.tag) == "header"), root)
    audio_path = BASE_DIR / AUDIO_DIR / Path(text_of(header, "media") or f"{session_id}.wav")
    audio_name = audio_path.name
    pid, age, sex, participant_language = participant_metadata(root)
    languages = participant_language or text_of(header, "language")

    records = []
    for number, utterance in enumerate(descendants(root, "u"), start=1):
        segment = next(
            (n for n in utterance.iter() if lname(n.tag) == "segment"), None
        )
        start_ms = end_ms = ""
        if segment is not None:
            try:
                start = float(segment.attrib["startTime"])
                duration = float(segment.attrib["duration"])
                start_ms = round(start, 3)
                end_ms = round(start + duration, 3)
            except (KeyError, TypeError, ValueError):
                pass

        records.append({
            "session_id": session_id,
            "utterance_id": f"u{number - 1}",
            "age": age,
            "sex": sex,
            "word": tier_word(utterance, "orthography"),
            "target_ipa": tier_word(utterance, "ipaTier", "model"),
            "actual_ipa": tier_word(utterance, "ipaTier", "actual"),
            "start_ms": start_ms,
            "end_ms": end_ms,
            "source_xml": str(xml_path.relative_to(OUTPUT_DIR)),
            "source_audio": str(audio_path.relative_to(OUTPUT_DIR)),
            "clip_file": "",
        })
    return session_id, audio_name, records



def build_dataset(context):
    xml_files = sorted(TRANSCRIPTS_DIR.glob("Preston/Phon/Preston/*.xml"))
    if not xml_files:
        xml_files = sorted(TRANSCRIPTS_DIR.glob("Phon/Preston/*.xml"))

    if not xml_files:
        raise FileNotFoundError(
            "No XML files found. Expected Preston/Phon/Preston/P##.xml "
            "inside the extracted ZIP."
        )

    print(f"Found {len(xml_files)} XML files.")

    valid_records = []
    discarded_records = []

    for xml_path in xml_files:
        print(f"\nProcessing {xml_path.name}...")

        try:
            session_id, audio_name, records = parse_xml(xml_path)
        except (ET.ParseError, OSError) as error:
            print(f"Skipping {xml_path.name}: {error}")
            continue

        audio_path = download_audio(context, audio_name)

        # Create a folder for this session's clips.
        session_clip_dir = CLIPS_DIR / session_id
        session_clip_dir.mkdir(parents=True, exist_ok=True)

        for record in records:
            record["clip_file"] = ""

            # Record the source audio path, even if downloading failed.
            record["source_audio"] = str(
                (AUDIO_DIR / audio_name).relative_to(OUTPUT_DIR)
            )

            # Cannot create a clip without source audio and timestamps.
            if (
                audio_path is None
                or record["start_ms"] == ""
                or record["end_ms"] == ""
            ):
                discarded_records.append(record)
                continue

            clip_name = f'{session_id}_{record["utterance_id"]}.wav'
            clip_path = session_clip_dir / clip_name

            # Reuse an existing clip, or create it.
            if not clip_path.exists():
                created = crop_audio(
                    audio_path,
                    record["start_ms"],
                    record["end_ms"],
                    clip_path
                )

                if not created:
                    discarded_records.append(record)
                    continue

            # Keep the clip path in BOTH CSVs.
            record["clip_file"] = str(
                clip_path.relative_to(OUTPUT_DIR)
            )

            # Only classify the clip; never delete it.
            if contains_speech(clip_path):
                valid_records.append(record)
            else:
                print(f"No speech detected: {record['clip_file']}")
                discarded_records.append(record)

        print(f"Processed {len(records)} utterances from {session_id}.")

    # Write clips that passed the speech check.
    with CSV_PATH.open("w", newline="", encoding="utf-8-sig") as file:
        writer = csv.DictWriter(file, fieldnames=CSV_COLUMNS)
        writer.writeheader()
        writer.writerows(valid_records)

    # Write clips that failed the speech check or could not be created.
    with DISCARDED_CSV_PATH.open(
        "w", newline="", encoding="utf-8-sig"
    ) as file:
        writer = csv.DictWriter(file, fieldnames=CSV_COLUMNS)
        writer.writeheader()
        writer.writerows(discarded_records)

    print("\nPreston extraction finished.")
    print(f"Sessions: {len(xml_files)}")
    print(f"Valid utterances: {len(valid_records)}")
    print(f"Discarded utterances: {len(discarded_records)}")
    print(f"Clips retained: {sum(bool(r['clip_file']) for r in valid_records + discarded_records)}")
    print(f"Dataset CSV: {CSV_PATH}")
    print(f"Discarded CSV: {DISCARDED_CSV_PATH}")

    return valid_records



def main():
    if not AUTH_STATE.exists():
        authenticate()

    # start w/ fresh clips directory every run
    if CLIPS_DIR.exists():
        shutil.rmtree(CLIPS_DIR)

    OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
    AUDIO_DIR.mkdir(parents=True, exist_ok=True)
    CLIPS_DIR.mkdir(parents=True, exist_ok=True)

    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        context = browser.new_context(storage_state=str(AUTH_STATE))
        try:
            download_transcript_zip(context)
            extract_zip_safely()
            build_dataset(context)
        finally:
            context.close()
            browser.close()


if __name__ == "__main__":
    main()
