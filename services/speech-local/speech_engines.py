import io
import logging
import os
from pathlib import Path
import shutil
import struct
import subprocess
from threading import Timer
import wave


SAMPLE_RATE = 16_000
TTS_SECONDS = 10
MAX_TTS_AUDIO_SECONDS = 30
MAX_TTS_WAV_BYTES = 44 + MAX_TTS_AUDIO_SECONDS * 48_000 * 2


class FasterWhisper:
    languages = ("en",)

    def __init__(self, checkpoint, threads):
        checkpoint = checkpoint.resolve()
        if not checkpoint.is_dir():
            raise ValueError("provide a local checkpoint directory, not a model ID")
        for name in ("config.json", "model.bin", "tokenizer.json"):
            if not (checkpoint / name).is_file():
                raise ValueError(f"local checkpoint is missing {name}")

        os.environ["HF_HUB_OFFLINE"] = "1"
        os.environ["HF_HUB_DISABLE_TELEMETRY"] = "1"
        try:
            import numpy
            from faster_whisper import WhisperModel
        except (ImportError, OSError) as error:
            raise RuntimeError("install the sidecar requirements and their CPU runtime dependencies") from error

        logging.getLogger("faster_whisper").disabled = True
        self.numpy = numpy
        try:
            self.model = WhisperModel(str(checkpoint), device="cpu", compute_type="int8", cpu_threads=threads,
                                      num_workers=1, local_files_only=True)
        except Exception as error:
            raise RuntimeError("could not load the local Whisper checkpoint in CPU int8 mode") from error
        if "en" not in self.model.supported_languages:
            raise ValueError("the local checkpoint must support English")

    def transcribe(self, pcm, language):
        samples = self.numpy.frombuffer(pcm, dtype="<i2").astype(self.numpy.float32) / 32768.0
        segments, _ = self.model.transcribe(samples, language=language, task="transcribe", beam_size=1,
                                            temperature=0.0, condition_on_previous_text=False,
                                            max_new_tokens=256, vad_filter=False, without_timestamps=True)
        return "".join(segment.text for segment in segments).strip()


def complete_espeak_wave(wav):
    if len(wav) <= 44 or wav[:4] != b"RIFF" or wav[8:16] != b"WAVEfmt " or wav[36:40] != b"data":
        raise ValueError("invalid eSpeak NG WAV header")
    fmt_size, encoding, channels, rate, byte_rate, alignment, bits = struct.unpack_from("<IHHIIHH", wav, 16)
    if ((fmt_size, encoding, channels, byte_rate, alignment, bits) != (16, 1, 1, rate * 2, 2, 16)
            or not 8000 <= rate <= 48_000):
        raise ValueError("unsupported eSpeak NG WAV format")
    pcm = wav[44:]
    if len(pcm) % 2 or len(pcm) > MAX_TTS_AUDIO_SECONDS * byte_rate:
        raise ValueError("invalid eSpeak NG audio length")
    with io.BytesIO() as output:
        with wave.open(output, "wb") as audio:
            audio.setparams((1, 2, rate, 0, "NONE", "not compressed"))
            audio.writeframes(pcm)
        return output.getvalue()


class EspeakNG:
    languages = ("en", "hi")

    def __init__(self, executable):
        found = shutil.which(executable)
        if found is None:
            raise ValueError("provide an installed eSpeak NG executable with its voice data")
        program = Path(found).resolve()
        self.command = [str(program)]
        if (program.parent / "espeak-ng-data").is_dir():
            self.command.append(f"--path={program.parent}")
        try:
            for text, language in (("Hello", "en"), ("\u0928\u092e\u0938\u094d\u0924\u0947", "hi")):
                self.synthesize(text, language)
        except (OSError, ValueError, RuntimeError) as error:
            raise RuntimeError("eSpeak NG failed its startup synthesis probes (en and hi)") from error

    def synthesize(self, text, language):
        command = [*self.command, "-b", "1", "-v", language, "--stdin", "--stdout"]
        with subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL) as child:
            timer = Timer(TTS_SECONDS, child.kill)
            timer.start()
            try:
                with child.stdin as source:
                    source.write(text.encode("utf-8"))
                wav = child.stdout.read(MAX_TTS_WAV_BYTES + 1)
                if len(wav) > MAX_TTS_WAV_BYTES or child.wait() != 0:
                    raise RuntimeError("eSpeak NG synthesis failed or exceeded its limits")
            finally:
                if child.poll() is None:
                    child.kill()
                timer.cancel()
        return complete_espeak_wave(wav)
