"""Local recognition and descriptive target analysis; weights load on construction."""

from .audio import load_audio
from .analysis import analyze
from .fine_tuned_pasketti import FineTunedPaskettiRecognizer
from .pasketti import PaskettiRecognizer
from .recognition import AudioInput, PhonemeRecognizer, RecognitionResult
from .recognizers import create_recognizer

__all__ = ["AudioInput", "RecognitionResult", "PhonemeRecognizer", "PaskettiRecognizer",
           "FineTunedPaskettiRecognizer", "create_recognizer", "load_audio", "analyze"]
