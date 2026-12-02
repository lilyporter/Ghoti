"""Construct the local recognizer selected by the CLI or demo."""

from pathlib import Path
from typing import Optional, Union

from .babar import BabarRecognizer
from .fine_tuned_pasketti import FineTunedPaskettiRecognizer
from .pasketti import PaskettiRecognizer
from .recognition import PhonemeRecognizer


MODEL_DIRECTORIES = {
    "pasketti": Path("models/pasketti-phonetic"),
    "babar": Path("models/babar"),
    "fine_tuned_pasketti": Path("models/fine_tuned_pasketti"),
}


def create_recognizer(
    model: str = "pasketti",
    model_dir: Optional[Union[str, Path]] = None,
    *,
    device: str = "cpu",
) -> PhonemeRecognizer:
    if model not in MODEL_DIRECTORIES:
        raise ValueError(f"Unknown phoneme model {model!r}. Choose from {', '.join(MODEL_DIRECTORIES)}.")
    directory = MODEL_DIRECTORIES[model] if model_dir is None else model_dir
    if model == "babar":
        if device != "cpu":
            raise ValueError("BabAR uses the CPU device.")
        return BabarRecognizer(directory)
    if model == "fine_tuned_pasketti":
        return FineTunedPaskettiRecognizer(directory, device=device)
    return PaskettiRecognizer(directory, device=device)
