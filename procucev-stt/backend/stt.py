"""Open-source speech-to-text (faster-whisper), loaded lazily and run on CPU."""
import os
import threading

_model, _lock = None, threading.Lock()

# mode -> (language code or None for auto-detect, prompt that biases Hindi/English code-switching)
PROMPTS = {
    "auto": (None, "Hello, नमस्ते. How are you? मैं ठीक हूँ, thank you."),
    "hinglish": ("hi", "Haan bhai, kal meeting hai, main office jaa raha hoon. Please report bhej dena."),
    "hi": ("hi", "यह हिंदी है, with some English words like meeting."),
    "en": ("en", None),
}


def get_model():
    global _model
    with _lock:
        if _model is None:
            from faster_whisper import WhisperModel
            _model = WhisperModel(os.getenv("WHISPER_MODEL", "base"), device="cpu",
                                  compute_type="int8", cpu_threads=int(os.getenv("CPU_THREADS", "4")))
    return _model


def transcribe(audio, mode="auto"):
    lang, prompt = PROMPTS.get(mode, PROMPTS["auto"])
    segs, _ = get_model().transcribe(audio, language=lang, initial_prompt=prompt, beam_size=1,
                                     vad_filter=True, condition_on_previous_text=False)
    return " ".join(s.text.strip() for s in segs).strip()
