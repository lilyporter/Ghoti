"""FP32 local WavLM/CTC recognizer for the fine-tuned Pasketti phonetic checkpoint.

The checkpoint was exported from a CTC fine-tune of the Pasketti WavLM model and
ships its own tokenizer vocabulary (an extended IPA inventory). The feature
extractor config (preprocessor_config.json) is architecture-level, not trained,
and is supplied from the pinned base snapshot during model staging.
"""

import unicodedata
from pathlib import Path
from time import perf_counter
from typing import FrozenSet, Optional, Union

from .assets import _weights_digest
from .audio import MAX_DURATION_SECONDS, SAMPLE_RATE_HZ
from .recognition import AudioInput, PhonemeRecognizer, RecognitionResult

MODEL_VERSION = (
    "fine-tuned-pasketti-phonetic@6e62a4036eb503e727b09dbb7e7c4c3705d51bae"
)
_ASSETS = {
    "model.safetensors": "6e62a4036eb503e727b09dbb7e7c4c3705d51bae69138c0d4ec1ab26698f1570",
    "vocab.json": "297d8d43468c1d363b2217c59582a052610d64522c2f3ac65df4b60dfcb12174",
    "added_tokens.json": "526d0ea742b13c3469c6b4ed97e6371fa245d01b453d39dc153d5439c366101e",
    "config.json": "e6a1bb780d5468799153f25fd27b249a6099701837f70360a5b92bec6df49a5d",
}
_REQUIRED_FILES = (*_ASSETS, "preprocessor_config.json", "tokenizer_config.json")
TIE_BAR = "\u0361"
# IPA modifier letters (category Lm, not combining marks) this inventory uses as
# diacritics: length mark and secondary-articulation marks.
MODIFIER_LETTERS = frozenset({"\u02d0", "\u02b0", "\u02b2", "\u02b7"})


def verify_fine_tuned_model(model_dir: Union[str, Path]) -> Path:
    """Verify the staged checkpoint against the pinned digests, offline only."""
    directory = Path(model_dir).expanduser().resolve()
    if not directory.is_dir() or any(not (directory / f).is_file() for f in _REQUIRED_FILES):
        raise FileNotFoundError(
            "Fine-tuned Pasketti snapshot is incomplete. Extract the checkpoint "
            f"into {directory} and supply preprocessor_config.json from the base snapshot."
        )
    for filename, expected in _ASSETS.items():
        if _weights_digest(directory / filename) != expected:
            raise ValueError(f"Fine-tuned Pasketti asset checksum mismatch: {filename}")
    return directory


def tokenize_fine_tuned(
    transcription: str,
    base_symbols: FrozenSet[str],
    modifiers: FrozenSet[str],
) -> list[str]:
    """Attach length/secondary-articulation marks and join tied sounds.

    Mirrors tokenize_pasketti, but the inventory comes from the checkpoint's own
    vocabulary. Whitespace separates words. Dangling tie bars, dangling or
    repeated modifiers, and symbols outside the inventory fail explicitly.
    """
    phones: list[str] = []
    boundary = True
    pending_tie = False
    for symbol in transcription:
        if symbol.isspace():
            if pending_tie:
                raise ValueError("A tie bar cannot end a word.")
            boundary = True
        elif symbol == TIE_BAR:
            if boundary or pending_tie:
                raise ValueError("A tie bar must connect two sounds.")
            phones[-1] += symbol
            pending_tie = True
        elif symbol in modifiers:
            if boundary or pending_tie:
                raise ValueError("A modifier must follow a sound.")
            if phones[-1].endswith(symbol):
                raise ValueError("Repeated IPA modifier.")
            phones[-1] += symbol
        elif symbol in base_symbols:
            if pending_tie:
                phones[-1] += symbol
                pending_tie = False
            else:
                phones.append(symbol)
            boundary = False
        else:
            raise ValueError(
                "Decoded symbol is outside the fine-tuned Pasketti phone inventory."
            )
    if pending_tie:
        raise ValueError("A tie bar must connect two sounds.")
    return phones


class FineTunedPaskettiRecognizer(PhonemeRecognizer):
    """Load the staged fine-tuned WavLM/CTC checkpoint once, recognize one utterance.

    Construction verifies pinned digests and never downloads. All inference is
    FP32; WavLM's relative-position calculations can produce NaNs in half
    precision. The phone inventory is derived from the checkpoint's tokenizer
    vocabulary rather than hardcoded.
    """

    sample_rate_hz = SAMPLE_RATE_HZ

    def __init__(self, model_dir: Union[str, Path], *, device: str = "cpu") -> None:
        if device not in {"cpu", "cuda"}:
            raise ValueError("device must be 'cpu' or 'cuda'.")
        directory = verify_fine_tuned_model(model_dir)
        import torch
        from transformers import Wav2Vec2Processor, WavLMForCTC

        if device == "cuda" and not torch.cuda.is_available():
            raise ValueError("CUDA was requested but is not available.")
        self._device = torch.device(device)
        self._processor = Wav2Vec2Processor.from_pretrained(
            str(directory), local_files_only=True
        )
        self._model, loading_info = WavLMForCTC.from_pretrained(
            str(directory),
            local_files_only=True,
            use_safetensors=True,
            dtype=torch.float32,
            output_loading_info=True,
        )
        if any(loading_info.get(key) for key in (
            "missing_keys", "unexpected_keys", "mismatched_keys", "error_msgs"
        )):
            raise ValueError("Checkpoint did not load exactly; refusing incomplete weights.")
        if self._processor.feature_extractor.sampling_rate != self.sample_rate_hz:
            raise ValueError("Unexpected model sample rate.")
        if self._model.config.pad_token_id != self._processor.tokenizer.pad_token_id:
            raise ValueError("Model and tokenizer disagree on the CTC blank.")
        self._model.to(device=self._device, dtype=torch.float32).eval()

        vocabulary = self._processor.tokenizer.get_vocab()
        single = {token for token in vocabulary if len(token) == 1}
        self._base_symbols: FrozenSet[str] = frozenset(
            c for c in single if unicodedata.category(c) in {"Ll", "Lo"}
        )
        self._modifiers: FrozenSet[str] = frozenset(
            c for c in single
            if c in MODIFIER_LETTERS or unicodedata.category(c)[0] == "M"
        )

    @staticmethod
    def _result(
        phones: list[str],
        transcription: str,
        time_ms: Optional[float],
        reason: Optional[str] = None,
    ) -> RecognitionResult:
        return RecognitionResult(
            status="unassessable" if reason else "ok",
            recognized_phones=phones,
            phonetic_transcription=transcription,
            model_version=MODEL_VERSION,
            inference_time_ms=time_ms,
            confidence_status="uncalibrated" if time_ms is not None else "unavailable",
            requires_review=True,
            review_reason=reason or "Uncalibrated fine-tuned prediction; clinician review required.",
        )

    def recognize(self, audio: AudioInput) -> RecognitionResult:
        """Run local acoustic inference without target words or language correction."""
        import numpy as np
        import torch

        if audio.sample_rate_hz != self.sample_rate_hz:
            raise ValueError("Expected 16000 Hz mono PCM; use load_audio for resampling.")
        samples = np.asarray(audio.samples, dtype=np.float32)
        if samples.ndim != 1:
            raise ValueError("Expected a one-dimensional mono audio buffer.")
        if not np.isfinite(samples).all():
            raise ValueError("PCM samples must be finite.")
        if samples.size and np.max(np.abs(samples)) > 1.0:
            raise ValueError("PCM samples must lie in [-1, 1].")
        # The convolutional encoder requires at least 400 samples (25 ms).
        if samples.size < 400:
            return self._result([], "", None, "Audio is too short for the encoder.")
        if samples.size > MAX_DURATION_SECONDS * self.sample_rate_hz:
            return self._result([], "", None, "Audio exceeds the 30-second limit.")
        if float(np.sqrt(np.mean(samples.astype(np.float64) ** 2))) < 1e-5:
            return self._result([], "", None, "Audio is silent or nearly silent.")
        inputs = self._processor(
            samples, sampling_rate=self.sample_rate_hz, return_tensors="pt",
            # One unpadded utterance has no masked frames; omit the redundant
            # mask so WavLM does not mix a boolean padding mask with the FP32
            # position bias. A future padded-batch API must handle it explicitly.
            padding=False, return_attention_mask=False,
        ).to(self._device)
        if self._device.type == "cuda":
            torch.cuda.synchronize(self._device)
        started = perf_counter()
        with torch.inference_mode():
            logits = self._model(**inputs).logits
        if self._device.type == "cuda":
            torch.cuda.synchronize(self._device)
        time_ms = (perf_counter() - started) * 1000
        if not torch.isfinite(logits).all().item():
            return self._result([], "", time_ms, "Model produced non-finite logits.")
        # HF handles CTC repeat collapse, blank removal, and word delimiters.
        frame_ids = logits.argmax(dim=-1).cpu()
        transcription = self._processor.batch_decode(frame_ids)[0].strip()
        try:
            phones = tokenize_fine_tuned(
                transcription, self._base_symbols, self._modifiers
            )
        except ValueError as error:
            return self._result(
                [], transcription, time_ms,
                f"{error} Review raw transcription.",
            )
        if not phones:
            return self._result([], transcription, time_ms, "Model decoded no phones.")
        return self._result(phones, transcription, time_ms)
