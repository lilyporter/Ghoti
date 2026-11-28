"""Construct the local recognizer selected by the CLI or demo."""

from pathlib import Path
from typing import Optional, Union

from .mfa import MfaRecognizer
from .pasketti import PaskettiRecognizer
from .recognition import PhonemeRecognizer


MODEL_DIRECTORIES = {
    "pasketti": Path("models/pasketti-phonetic"),
    "mfa": Path("models/mfa-english-us-arpa"),
}


def create_recognizer(
    model: str = "pasketti",
    model_dir: Optional[Union[str, Path]] = None,
    *,
    device: str = "cpu",
) -> PhonemeRecognizer:
    if model not in MODEL_DIRECTORIES:
        raise ValueError(f"Unknown phoneme model {model!r}. Choose pasketti or mfa.")
    directory = MODEL_DIRECTORIES[model] if model_dir is None else model_dir
    if model == "mfa":
        if device != "cpu":
            raise ValueError("MFA uses the CPU device.")
        return MfaRecognizer(directory)
    return PaskettiRecognizer(directory, device=device)
