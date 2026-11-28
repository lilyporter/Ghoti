"""Audio-only phone decoding with the published English US ARPA MFA model."""

import json
from pathlib import Path
from time import perf_counter
from types import SimpleNamespace
from typing import Optional, Union

from .assets import _weights_digest
from .audio import MAX_DURATION_SECONDS, SAMPLE_RATE_HZ
from .recognition import AudioInput, PhonemeRecognizer, RecognitionResult


MODEL_VERSION = "mfa/english_us_arpa@3.0.0"
_ASSET_SHA256 = {
    "meta.json": "f29a723ae82f5803c1273b007fc9e0fbc393a88f5686ffe9136c61b780d6e885",
    "final.alimdl": "9901536577297e3eb6a1ea26a55ec3dbceef1d36a55ca4b558d164bff16b54e4",
    "tree": "c8b77b159b9ca2d96010f463c6efc38a167a72a0856da3c7910e63c1aff0fa5e",
    "lda.mat": "26bc42e752d04cfd17c56da43f39781df6d14ebc4b7b14bf85f25d1943357c31",
    "phone_lm.fst": "343b498da24edba22e8de4da4fb8e89769de4423bca421d4c222dc30c3720f40",
}
_MFCC_OPTIONS = (
    "use_energy", "frame_shift", "frame_length", "snip_edges", "low_frequency",
    "high_frequency", "sample_frequency", "dither", "energy_floor", "num_coefficients",
    "num_mel_bins", "cepstral_lifter", "preemphasis_coefficient",
)
_ARPA_TO_IPA = {
    "AA": "ɑ", "AE": "æ", "AH": "ʌ", "AH0": "ə", "AO": "ɔ", "AW": "a͡ʊ",
    "AY": "a͡ɪ", "B": "b", "CH": "t͡ʃ", "D": "d", "DH": "ð", "EH": "ɛ",
    "ER": "ɝ", "ER0": "ɚ", "EY": "e͡ɪ", "F": "f", "G": "ɡ", "HH": "h",
    "IH": "ɪ", "IY": "i", "JH": "d͡ʒ", "K": "k", "L": "l", "M": "m",
    "N": "n", "NG": "ŋ", "OW": "o͡ʊ", "OY": "ɔ͡ɪ", "P": "p", "R": "ɹ",
    "S": "s", "SH": "ʃ", "T": "t", "TH": "θ", "UH": "ʊ", "UW": "u",
    "V": "v", "W": "w", "Y": "j", "Z": "z", "ZH": "ʒ",
}


class MfaRecognizer(PhonemeRecognizer):
    """Decode phones independently of practice targets using local Kaldi assets."""

    def __init__(self, model_dir: Union[str, Path]) -> None:
        directory = Path(model_dir).expanduser().resolve()
        for name, digest in _ASSET_SHA256.items():
            asset = directory / name
            if not asset.is_file():
                raise FileNotFoundError(
                    f"MFA model is missing {name}. Extract english_us_arpa v3.0.0 to {directory}."
                )
            if _weights_digest(asset) != digest:
                raise ValueError(f"MFA model asset checksum mismatch: {name}.")

        try:
            from _kalpy.decoder import LatticeFasterDecoderConfig
            from _kalpy.fstext import VectorFst
            from _kalpy.matrix import FloatMatrix
            from kalpy.decoder.decode_graph import DecodeGraphCompiler
            from kalpy.feat.cmvn import CmvnComputer
            from kalpy.feat.mfcc import MfccComputer
            from kalpy.gmm.utils import read_gmm_model
            from kalpy.utils import read_kaldi_object
        except (ImportError, OSError) as error:
            raise RuntimeError(
                "MFA requires Kalpy and its native Kaldi libraries. "
                "Install kalpy=0.10.4 from conda-forge."
            ) from error

        metadata = json.loads((directory / "meta.json").read_text(encoding="utf-8"))
        self._phone_labels = {number: label for label, number in metadata["phone_mapping"].items()}
        features = metadata["features"]
        self._mfcc = MfccComputer(**{key: features[key] for key in _MFCC_OPTIONS}).mfcc_obj
        self._cmvn = CmvnComputer()
        self._lda = read_kaldi_object(FloatMatrix, str(directory / "lda.mat"))
        self._splice_context = (features["splice_left_context"], features["splice_right_context"])

        # shortcut: speaker-independent decoding for single clips, add adaptation with same-speaker session audio.
        acoustic_model = directory / "final.alimdl"
        # Kalpy expects a disambiguation list even though this graph has no word lexicon.
        compiler = DecodeGraphCompiler(
            acoustic_model, directory / "tree", SimpleNamespace(disambiguation_symbols=[])
        )
        compiler.lg_fst = VectorFst.Read(str(directory / "phone_lm.fst"))
        compiler.compile_hclg_fst(None)
        self._graph = compiler.hclg_fst
        self._transition_model, self._acoustic_model = read_gmm_model(acoustic_model)
        self._decoder_config = LatticeFasterDecoderConfig()
        self._decoder_config.beam = 16.0
        self._decoder_config.lattice_beam = 10.0
        self._decoder_config.min_active = 200

    def _decode(self, samples) -> list[int]:
        from _kalpy import feat, transform
        from _kalpy.decoder import LatticeFasterDecoder
        from _kalpy.fstext import GetLinearSymbolSequence
        from _kalpy.gmm import DecodableAmDiagGmmScaled

        # Kaldi's MFCCs use 16-bit PCM magnitude, and the model expects spliced LDA features.
        mfcc = self._mfcc.compute(samples * 32768)
        stats = self._cmvn.compute_cmvn_from_features([mfcc])
        normalized = transform.apply_cmvn(mfcc, stats, False, False)
        features = transform.apply_transform(
            feat.splice_frames(normalized, *self._splice_context), self._lda
        )
        decodable = DecodableAmDiagGmmScaled(
            self._acoustic_model, self._transition_model, features, 0.1
        )
        decoder = LatticeFasterDecoder(self._graph, self._decoder_config)
        if not decoder.Decode(decodable) or not decoder.ReachedFinal():
            return []
        found, path = decoder.GetBestPath()
        return GetLinearSymbolSequence(path)[1] if found else []

    @staticmethod
    def _result(
        phones: list[str], time_ms: Optional[float], reason: Optional[str] = None
    ) -> RecognitionResult:
        return RecognitionResult(
            status="unassessable" if reason else "ok",
            recognized_phones=phones,
            phonetic_transcription=" ".join(phones),
            model_version=MODEL_VERSION,
            inference_time_ms=time_ms,
            confidence_status="unavailable",
            requires_review=True,
            review_reason=reason or "Experimental MFA phone prediction; clinician review required.",
        )

    def recognize(self, audio: AudioInput) -> RecognitionResult:
        import numpy as np

        if audio.sample_rate_hz != SAMPLE_RATE_HZ:
            raise ValueError("Expected 16000 Hz mono PCM; use load_audio for resampling.")
        samples = np.asarray(audio.samples, dtype=np.float32)
        if samples.ndim != 1:
            raise ValueError("Expected a one-dimensional mono audio buffer.")
        if not np.isfinite(samples).all() or np.any(np.abs(samples) > 1.0):
            raise ValueError("PCM samples must be finite values in [-1, 1].")
        if samples.size < 400:
            return self._result([], None, "Audio is too short for MFA.")
        if samples.size > MAX_DURATION_SECONDS * SAMPLE_RATE_HZ:
            return self._result([], None, "Audio exceeds the 30-second recognition limit.")
        if float(np.sqrt(np.mean(samples.astype(np.float64) ** 2))) < 1e-5:
            return self._result([], None, "Audio is silent or nearly silent.")

        started = perf_counter()
        decoded = self._decode(samples)
        elapsed = (perf_counter() - started) * 1000
        phones = []
        try:
            for number in decoded:
                label = self._phone_labels[number]
                if label != "sil":
                    key = label if label in _ARPA_TO_IPA else label.rstrip("012")
                    phones.append(_ARPA_TO_IPA[key])
        except KeyError:
            return self._result([], elapsed, "MFA decoded unknown speech or an unsupported phone.")
        if not phones:
            return self._result([], elapsed, "MFA decoded no usable phones.")
        return self._result(phones, elapsed)
