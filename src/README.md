# PronouncedFish

This demo illustrates SLP-led guided practice. The iPad shows picture prompts,
and prerecorded responses stand in for a child speaking. The laptop runs
phoneme recognition with Pasketti by default and shows the SLP the target
phones, model output, and audio playback at `/slp`. The demo stores sessions in
local JSON.

The [SRS](../docs/SRS/SRS.tex) treats guided practice and standardized testing
as separate workflows. The dashboard's match counts compare model output
with the practice targets. Its Penney history uses recordings from different
speakers and illustrates session review.

## Setup

From `src/` in PowerShell:

```powershell
conda create -n phoneme-engine python=3.12 -y
conda activate phoneme-engine
python -m pip install -e "./engine[analysis]" -r demo/api/requirements.txt
python -m pronouncedfish_engine download-model --model-dir engine/models/pasketti-phonetic
npm --prefix demo/web ci
```

The [example playlist](demo/audio/manifest.example.json) lists the ten prompts,
target phones, and expected WAV paths under `demo/audio/`. The branch contains
the playlist but the recordings must be supplied separately. Use authorized
Penney clips under `penney/` and Paidologos clips under `real/`, or use your own
permitted recordings of the same words. To use different filenames, copy the
example to `demo/audio/manifest.json` and update its paths locally. An existing
local playlist takes precedence.

Optional past sessions can be generated from the Penney dataset export:

```powershell
python -m demo.prepare_history "C:/path/to/Penney/dataset.csv"
```

Recordings, generated results, and local playlist overrides are Git-ignored.

### Optional BabAR recognizer

[BabAR](https://github.com/MarvinLvn/BabAR) is a child-speech phoneme recognizer.
It runs on the server CPU using the engine's existing Python dependencies.
Put `best.ckpt` and `vocab-phoneme-tinyvox.json` from the [BabAR checkpoint](https://huggingface.co/MarvinLvn/BabAR/tree/206c9214880d805fd5d653973c976eb840c3bd71)
in `src/engine/models/babar/weights/`. The engine loads these files locally. You
can use the existing files if you already downloaded the checkpoint.

From `src/`:

```sh
python -m pronouncedfish_engine recognize demo/audio/real/e5bt16f122_u1.wav --model babar --model-dir engine/models/babar
```

Set `GHOTI_PHONEME_MODEL=babar` before starting the demo API to use BabAR from
the iPad. The single-model Pasketti remains the default. BabAR uses a multilingual
phone inventory, so its transcription can differ from Pasketti's IPA notation.

## Run

In separate terminals from `src/`:

```powershell
conda activate phoneme-engine
python -m uvicorn demo.api.main:app --host 127.0.0.1 --port 8000 --no-access-log
```

```powershell
npm --prefix demo/web run dev
```

Open Vite's Network URL on the iPad and
[the SLP dashboard](http://localhost:5173/slp) on the laptop. Tap **Play recording**
to begin. The dashboard updates when the playlist finishes. Inter and Nunito
load from Google Fonts when online.

## IPA keyboard app

The app in `PronouncedFish/` uses the same speech engine and keeps its audio,
session results, and clinician transcriptions in its own folder. From `src/`,
use the same setup with `PronouncedFish/` in the dependency and playlist paths.
To generate its history, run `python -m PronouncedFish.prepare_history` with the
Penney CSV. Stop any running demo servers before starting this app in separate
terminals.

```powershell
python -m uvicorn PronouncedFish.api.main:app --host 127.0.0.1 --port 8000 --no-access-log
npm --prefix PronouncedFish/web run dev
```

Open `/slp` to search the caseload. Open a client to see their session history
and practice plan, or use **All sessions** to find a recording across clients.
Opening a recording takes you to its own review page with a link back to the list.
The existing recordings belong to Maya's demo record. Other
fictional clients have their own goals and practice plans. Plan edits are
stored as JSON in the browser. The iPad recording playlist uses the local
playlist file.

In a session, use **Edit** beside an attempt to replay the recording and
correct its transcription. Type or click a key to enter IPA at the cursor.
Use Shift for more symbols, or paste IPA directly. **Restore model output**
clears a previous correction when saved.

### Live laptop and iPad sessions

Use the same local network. Start FastAPI on laptop loopback with proxy headers
enabled (Uvicorn's default). Vite forwards the device address so the clinician
controls and recording review stay on the laptop.

Safari needs trusted HTTPS for the iPad microphone. In the frontend terminal,
set these variables before running Vite with a certificate that the iPad trusts
and that covers the laptop's LAN address and `localhost` or `127.0.0.1`.

```powershell
$env:PRONOUNCEDFISH_TLS_CERT = 'C:\path\to\certificate.pem'
$env:PRONOUNCEDFISH_TLS_KEY = 'C:\path\to\private-key.pem'
$env:VITE_PRONOUNCEDFISH_TABLET_URL = 'https://<laptop LAN address>:5173/join'
npm --prefix PronouncedFish/web run dev
```

On the laptop, open `/slp` on loopback and select **New session** from a
client record or **All sessions**. Confirm the client and name the session.
For an unpaired iPad, select **Get pairing code**, then open the configured
pairing address on the iPad, enter the code, and enable its microphone.
When setup shows **Microphone ready**, select **Start session** to show the
first picture. Use **Resume session** in **All sessions** to reopen an
active session.

The iPad listens during each picture and proposes short clips. On the laptop,
play the proposed clip if needed, then choose **Save clip and next**. If there
are several clips, choose the child's response first. For a missed response,
**Review last 3 seconds** adds a clip you can play and choose before saving.
Use **Skip picture** to move on without saving a clip.
The app detects short sound segments and the clinician chooses which clip
contains the child's response.

The iPad keeps a rolling audio buffer in memory for the current picture.
Audio requested for playback is relayed through laptop memory, and listening
briefly pauses so the iPad does not capture playback. Only the accepted clip
is saved, with up to one second of context on either side where available.
Use **Trim** to adjust the portion sent for analysis.
Completed live sessions appear under the client and in **All sessions**. Open a
live session to rename it, or delete a completed session and its clips.
The original recordings and session metadata stay in the ignored
`PronouncedFish/live_sessions/` folder on the laptop. The `/` page still runs
the prerecorded demo.

## Sources

- [Pasketti checkpoint and model license](https://huggingface.co/drivendata/pasketti-phonetic/tree/675dfe392a2af7050f1374eeab4458cb1f003b3e)
- [Penney corpus](https://talkbank.org/phon/access/Eng-NA/Penney.html). Alyson Judd
  (2018), *Exploring Relationships between Phonological Awareness and Phonological
  Productive Abilities of Kindergarten-Aged Children*.
- [English Paidologos corpus](https://talkbank.org/phon/access/Eng-NA/PaidoEnglish.html).
  Edwards and Beckman (2008), *Methodological questions in studying consonant acquisition*.
  See [TalkBank's usage rules](https://talkbank.org/0share/rules.html).
