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

### Optional MFA recognizer

Pasketti is the default. To try the experimental MFA recognizer, install Kalpy
in the `phoneme-engine` environment and download the [English US ARPA v3.0.0
checkpoint](https://github.com/MontrealCorpusTools/mfa-models/releases/tag/acoustic-english_us_arpa-v3.0.0).
Extract `english_us_arpa.zip` and put the extracted directory at
`src/engine/models/mfa-english-us-arpa`. Its `meta.json` should be directly inside
that directory.

```powershell
conda install -n phoneme-engine -c conda-forge kalpy=0.10.4 numpy=1.26.4
python -m pronouncedfish_engine recognize demo/audio/real/e5bt16f122_u1.wav --model mfa --model-dir engine/models/mfa-english-us-arpa
```

To select MFA for the demo, set `$env:GHOTI_PHONEME_MODEL = "mfa"` in PowerShell
or `export GHOTI_PHONEME_MODEL=mfa` in Bash or Zsh before starting the API.
The first recognition in each process compiles MFA's phone graph and can take
tens of seconds. MFA runs locally with audio alone. It can misidentify phones
on the demo clips, and its predictions require clinician review. The Penney
history generator uses Pasketti.

The opt-in MFA integration test uses `GHOTI_TEST_MFA_MODEL_DIR` for the extracted
checkpoint and `GHOTI_TEST_SPEECH_COMMANDS_DIR` for the extracted
[`mini_speech_commands` recording set](https://www.tensorflow.org/tutorials/audio/simple_audio).
With both variables set and the engine's `analysis` and `dev` extras installed,
run `python -m pytest engine/tests -m integration` from `src/`.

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

## Sources

- [Pasketti checkpoint and model license](https://huggingface.co/drivendata/pasketti-phonetic/tree/675dfe392a2af7050f1374eeab4458cb1f003b3e)
- [Penney corpus](https://talkbank.org/phon/access/Eng-NA/Penney.html). Alyson Judd
  (2018), *Exploring Relationships between Phonological Awareness and Phonological
  Productive Abilities of Kindergarten-Aged Children*.
- [English Paidologos corpus](https://talkbank.org/phon/access/Eng-NA/PaidoEnglish.html).
  Edwards and Beckman (2008), *Methodological questions in studying consonant acquisition*.
  See [TalkBank's usage rules](https://talkbank.org/0share/rules.html).
