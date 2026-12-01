"""CPU phoneme recognition for pre-segmented audio using the BabAR checkpoint."""

import json
from pathlib import Path
from time import perf_counter
from typing import Optional, Union

from .assets import _weights_digest
from .audio import MAX_DURATION_SECONDS, SAMPLE_RATE_HZ
from .recognition import AudioInput, PhonemeRecognizer, RecognitionResult


MODEL_VERSION = "MarvinLvn/BabAR@206c9214880d805fd5d653973c976eb840c3bd71"
_ASSETS = {
    "best.ckpt": "0036bac2f09a4e40c4dd996e1d41aea004c938d0e77a8c3e5f14f72a3d4a22b8",
    "vocab-phoneme-tinyvox.json": "9c2e5ca38f09769ab57563d7619f897c243741d42f35cece7b7ba69905affa6b",
}


class BabarRecognizer(PhonemeRecognizer):
    sample_rate_hz = SAMPLE_RATE_HZ

    def __init__(self, model_dir: Union[str, Path]) -> None:
        directory = Path(model_dir).expanduser().resolve() / "weights"
        for name, digest in _ASSETS.items():
            path = directory / name
            if not path.is_file():
                raise FileNotFoundError(f"BabAR is missing weights/{name} under the model directory.")
            if _weights_digest(path) != digest:
                raise ValueError(f"BabAR asset checksum mismatch: {name}")

        import torch
        from transformers import HubertConfig, HubertModel, Wav2Vec2FeatureExtractor

        vocabulary = json.loads((directory / "vocab-phoneme-tinyvox.json").read_bytes())
        self._blank = vocabulary["<blank>"]
        self._phones = {index: phone for phone, index in vocabulary.items()}
        self._processor = Wav2Vec2FeatureExtractor(
            sampling_rate=self.sample_rate_hz, do_normalize=True, return_attention_mask=False,
        )
        # BabAR uses the BabyHuBERT base encoder with a two-layer CTC head.
        config = HubertConfig(apply_spec_augment=False, mask_time_prob=0.0, final_dropout=0.0)
        with torch.device("meta"):
            self._model = torch.nn.ModuleDict({
                "encoder": HubertModel(config),
                "phoneme_head": torch.nn.Sequential(
                    torch.nn.Linear(768, 384), torch.nn.ReLU(), torch.nn.Dropout(0.1),
                    torch.nn.Linear(384, len(vocabulary)),
                ),
            })
        checkpoint = torch.load(directory / "best.ckpt", map_location="cpu", weights_only=True, mmap=True)
        state = {key.removeprefix("model."): value for key, value in checkpoint["state_dict"].items()}
        self._model.load_state_dict(state, strict=True, assign=True)
        self._model.eval()

    @staticmethod
    def _result(phones: list[str], elapsed: Optional[float], reason: Optional[str] = None) -> RecognitionResult:
        return RecognitionResult(
            status="unassessable" if reason else "ok", recognized_phones=phones,
            phonetic_transcription=" ".join(phones), model_version=MODEL_VERSION,
            inference_time_ms=elapsed, confidence_status="unavailable", requires_review=True,
            review_reason=reason or "Uncalibrated BabAR prediction; clinician review required.",
        )

    def recognize(self, audio: AudioInput) -> RecognitionResult:
        import numpy as np
        import torch

        if audio.sample_rate_hz != self.sample_rate_hz:
            raise ValueError("Expected 16000 Hz mono PCM; use load_audio for resampling.")
        samples = np.asarray(audio.samples, dtype=np.float32)
        if samples.ndim != 1 or not np.isfinite(samples).all() or np.any(np.abs(samples) > 1.0):
            raise ValueError("Expected a mono buffer of finite PCM samples in [-1, 1].")
        if samples.size < 400:
            return self._result([], None, "Audio is too short for the encoder.")
        if samples.size > MAX_DURATION_SECONDS * self.sample_rate_hz:
            return self._result([], None, "Audio exceeds the 30-second limit.")
        if float(np.sqrt(np.mean(samples.astype(np.float64) ** 2))) < 1e-5:
            return self._result([], None, "Audio is silent or nearly silent.")

        started = perf_counter()
        inputs = self._processor(samples, sampling_rate=self.sample_rate_hz, return_tensors="pt")
        with torch.inference_mode():
            features = self._model["encoder"](**inputs).last_hidden_state
            logits = self._model["phoneme_head"](features)[0]
        elapsed = (perf_counter() - started) * 1000
        if not torch.isfinite(logits).all().item():
            return self._result([], elapsed, "BabAR produced non-finite logits.")
        ids = logits.argmax(dim=-1).unique_consecutive().tolist()
        phones = [self._phones[index] for index in ids if index != self._blank]
        return self._result(phones, elapsed, None if phones else "BabAR decoded no phones.")
