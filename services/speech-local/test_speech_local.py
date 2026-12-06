import http.client
import io
import json
import os
from pathlib import Path
import socket
import struct
import threading
import unittest
from unittest.mock import patch
import wave


def make_wave(frames=b"\x01\x00" * 160, rate=16_000, channels=1, width=2):
    with io.BytesIO() as output:
        with wave.open(output, "wb") as audio:
            audio.setparams((channels, width, rate, 0, "NONE", "not compressed"))
            audio.writeframes(frames)
        return output.getvalue()


class HTTPTestCase(unittest.TestCase):
    def start_server(self, stt, tts):
        from speech_local import SpeechServer

        server = SpeechServer(0, stt, tts)
        self.addCleanup(server.server_close)
        thread = threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.01})
        thread.start()
        self.addCleanup(thread.join)
        self.addCleanup(server.shutdown)
        self.host, self.port = server.server_address

    def request(self, method, target, body=None, headers=None):
        connection = http.client.HTTPConnection(self.host, self.port, timeout=30)
        try:
            connection.request(method, target, body=body, headers=headers or {})
            response = connection.getresponse()
            return response.status, response.headers, response.read()
        finally:
            connection.close()

    def synthesize(self, text, language):
        body = json.dumps({"text": text, "language": language}, ensure_ascii=False).encode("utf-8")
        return self.request("POST", "/synthesize", body, {"Content-Type": "application/json"})


class FakeSTT:
    languages = ("en",)

    def __init__(self):
        self.calls = []
        self.started = threading.Event()
        self.release = threading.Event()
        self.release.set()

    def transcribe(self, pcm, language):
        self.calls.append((pcm, language))
        self.started.set()
        if not self.release.wait(5):
            raise RuntimeError("fake timed out")
        return "Synthetic transcript"


class FakeTTS:
    languages = ("en", "hi")

    def __init__(self):
        self.calls = []

    def synthesize(self, text, language):
        self.calls.append((text, language))
        return make_wave(rate=22_050)


class ContractTests(HTTPTestCase):
    def setUp(self):
        self.stt = FakeSTT()
        self.tts = FakeTTS()
        self.start_server(self.stt, self.tts)

    def test_ready_reports_engine_languages_and_binds_only_loopback(self):
        self.assertEqual(self.host, "127.0.0.1")
        status, headers, body = self.request("GET", "/health")
        self.assertEqual(status, 200)
        self.assertEqual(headers["Cache-Control"], "no-store")
        self.assertEqual(json.loads(body), {
            "status": "ready",
            "stt": {"provider": "faster-whisper", "languages": ["en"]},
            "tts": {"provider": "espeak-ng", "languages": ["en", "hi"]},
        })

    def test_route_method_and_origin_are_checked(self):
        for target in ("/health/", "//health", "/%68ealth", "/health?", "/health#x"):
            with self.subTest(target=target):
                self.assertEqual(self.request("GET", target)[0], 404)
        self.assertEqual(self.request("POST", "/synthesize?ignored=1")[0], 404)
        status, headers, _ = self.request("GET", "/synthesize")
        self.assertEqual((status, headers["Allow"]), (405, "POST"))
        self.assertEqual(self.request("GET", "/health", headers={"Origin": "null"})[0], 403)
        self.assertEqual(self.request("GET", "/health", headers={"Host": "elsewhere.test"})[0], 403)

    def test_transcribe_delivers_only_validated_pcm_and_explicit_language(self):
        pcm = b"\x01\x02" * 160
        wav = make_wave(pcm)
        metadata = b"JUNK\x01\x00\x00\x00\x01\x00"
        wav = wav[:4] + struct.pack("<I", len(wav) + len(metadata) - 8) + wav[8:36] + metadata + wav[36:]
        status, headers, body = self.request("POST", "/transcribe?language=en", wav, {"Content-Type": "audio/wav"})
        self.assertEqual(status, 200)
        self.assertEqual(headers["Cache-Control"], "no-store")
        self.assertEqual(json.loads(body), {"text": "Synthetic transcript"})
        self.assertEqual(self.stt.calls, [(pcm, "en")])

    def test_wav_format_and_duration_errors_do_not_invoke_stt(self):
        for wav in (b"not a WAV", make_wave()[:-1], make_wave() + b"extra",
                    make_wave(rate=8_000), make_wave(channels=2), make_wave(width=1), make_wave(b"")):
            with self.subTest(size=len(wav)):
                self.assertEqual(self.request("POST", "/transcribe?language=en", wav, {"Content-Type": "audio/wav"})[0], 400)
        wav = make_wave(b"\x00\x00" * (30 * 16_000 + 1))
        self.assertEqual(self.request("POST", "/transcribe?language=en", wav, {"Content-Type": "audio/wav"})[0], 413)
        self.assertEqual(self.stt.calls, [])

    def test_invalid_framing_and_content_type_do_not_invoke_engines(self):
        bad_headers = (
            ({"Content-Type": "application/json", "Content-Length": "5000"}, 413),
            ({"Content-Type": "application/json", "Content-Length": "+2"}, 400),
            ({"Content-Type": "application/json", "Content-Length": "2, 2"}, 400),
            ({"Content-Type": "application/json", "Transfer-Encoding": "chunked"}, 400),
            ({"Content-Type": "application/json", "Content-Encoding": "gzip"}, 415),
            ({"Content-Type": "text/plain"}, 415),
        )
        for headers, expected in bad_headers:
            with self.subTest(headers=headers):
                self.assertEqual(self.request("POST", "/synthesize", b"{}", headers)[0], expected)
        self.assertEqual(self.tts.calls, [])

    def test_http_requires_one_content_length_before_reading_a_body(self):
        for framing, expected in ((b"", 411), (b"Content-Length: 2\r\nContent-Length: 2\r\n", 400)):
            with self.subTest(framing=framing), socket.create_connection((self.host, self.port), timeout=2) as connection:
                connection.sendall(
                    f"POST /synthesize HTTP/1.1\r\nHost: {self.host}:{self.port}\r\n".encode("ascii")
                    + b"Content-Type: application/json\r\n" + framing + b"\r\n"
                )
                with http.client.HTTPResponse(connection) as response:
                    response.begin()
                    self.assertEqual(response.status, expected)
        self.assertEqual(self.tts.calls, [])

    def test_incomplete_upload_is_disconnected_without_invoking_an_engine(self):
        with patch("speech_local.SOCKET_SECONDS", 0.25):
            with socket.create_connection((self.host, self.port), timeout=2) as connection:
                connection.sendall(
                    f"POST /synthesize HTTP/1.1\r\nHost: {self.host}:{self.port}\r\n".encode("ascii")
                    + b"Content-Type: application/json\r\nContent-Length: 4\r\n\r\n{"
                )
                self.assertEqual(connection.recv(1), b"")
        self.assertEqual(self.tts.calls, [])
        self.assertEqual(self.request("GET", "/health")[0], 200)

    def test_stt_requires_a_single_supported_language_code(self):
        for query in ("", "?language=EN", "?language=hi", "?language=en&language=en", "?language=%65n"):
            with self.subTest(query=query):
                self.assertEqual(self.request("POST", "/transcribe" + query, make_wave(), {"Content-Type": "audio/wav"})[0], 400)
        self.assertEqual(self.stt.calls, [])

    def test_synthesis_returns_complete_wave_and_does_not_guess_language(self):
        status, headers, wav = self.synthesize("\u0928\u092e\u0938\u094d\u0924\u0947", "hi")
        self.assertEqual((status, headers["Content-Type"]), (200, "audio/wav"))
        self.assertEqual(int(headers["Content-Length"]), len(wav))
        with wave.open(io.BytesIO(wav)) as audio:
            self.assertEqual((audio.getnchannels(), audio.getsampwidth(), audio.getframerate()), (1, 2, 22_050))
        self.assertEqual(self.tts.calls, [("\u0928\u092e\u0938\u094d\u0924\u0947", "hi")])

    def test_synthesis_rejects_invalid_fields_and_utf8(self):
        for body in (b"[]", b'{"text":"hello"}', b'{"text":"hi","language":[]}',
                     b'{"text":"hi","language":"en-US"}', b'{"text":" ","language":"en"}',
                     b'{"text":"hi","text":"bye","language":"en"}', b'{"text":"hi","language":"en","extra":1}',
                     b'{"text":"\xff","language":"en"}', b'{"text":"\\u0000","language":"en"}',
                     b'{"text":"\\ud800","language":"en"}'):
            with self.subTest(body=body):
                self.assertEqual(self.request("POST", "/synthesize", body, {"Content-Type": "application/json"})[0], 400)
        self.assertEqual(self.synthesize("x" * 501, "en")[0], 413)
        self.assertEqual(self.tts.calls, [])

    def test_busy_does_not_queue_and_health_remains_available(self):
        self.stt.release.clear()
        results = []
        thread = threading.Thread(target=lambda: results.append(self.request(
            "POST", "/transcribe?language=en", make_wave(), {"Content-Type": "audio/wav"})[0]))
        thread.start()
        try:
            self.assertTrue(self.stt.started.wait(2))
            self.assertEqual(self.synthesize("hello", "en")[0], 503)
            self.assertEqual(self.request("GET", "/health")[0], 200)
        finally:
            self.stt.release.set()
            thread.join()
        self.assertEqual(results, [200])
        self.assertEqual(self.synthesize("hello", "en")[0], 200)

    def test_engine_errors_do_not_expose_payload_and_release_the_slot(self):
        with patch.object(self.tts, "synthesize", side_effect=RuntimeError("private payload")):
            status, _, body = self.synthesize("private payload", "en")
        self.assertEqual((status, json.loads(body)), (502, {"error": "engine_failed"}))
        self.assertEqual(self.synthesize("hello", "en")[0], 200)


class StartupTests(unittest.TestCase):
    def test_missing_checkpoint_is_not_treated_as_a_download_id(self):
        from speech_engines import FasterWhisper

        with self.assertRaisesRegex(ValueError, "local checkpoint"):
            FasterWhisper(Path(__file__).parent / "missing-model", 2)

    def test_tokenizer_is_required_before_loading_an_engine(self):
        from tempfile import TemporaryDirectory
        from speech_engines import FasterWhisper

        with TemporaryDirectory() as directory:
            checkpoint = Path(directory)
            for name in ("config.json", "model.bin", "vocabulary.txt"):
                (checkpoint / name).touch()
            with self.assertRaisesRegex(ValueError, "tokenizer.json"):
                FasterWhisper(checkpoint, 2)

    def test_missing_tts_executable_fails_closed(self):
        from speech_engines import EspeakNG

        with self.assertRaisesRegex(ValueError, "eSpeak NG executable"):
            EspeakNG(str(Path(__file__).parent / "missing-espeak-ng"))


@unittest.skipUnless(os.environ.get("MEDICALL_SPEECH_TEST_ESPEAK"), "explicit executable required for standalone TTS smoke")
class RealTTSTests(unittest.TestCase):
    def test_espeak_produces_complete_non_silent_wav_for_english_and_hindi(self):
        from speech_engines import EspeakNG

        tts = EspeakNG(os.environ["MEDICALL_SPEECH_TEST_ESPEAK"])
        for text, language in (("Hello world.", "en"), ("\u0928\u092e\u0938\u094d\u0924\u0947", "hi")):
            with self.subTest(language=language):
                wav = tts.synthesize(text, language)
                self.assertEqual(struct.unpack_from("<I", wav, 4)[0] + 8, len(wav))
                with wave.open(io.BytesIO(wav)) as audio:
                    self.assertEqual((audio.getnchannels(), audio.getsampwidth()), (1, 2))
                    self.assertGreater(audio.getnframes(), audio.getframerate() // 4)
                    self.assertTrue(any(audio.readframes(audio.getnframes())))


@unittest.skipUnless(os.environ.get("MEDICALL_SPEECH_TEST_MODEL"), "explicit local checkpoint required for engine smoke")
class RealEngineTests(HTTPTestCase):
    def test_local_engines_over_http_with_synthetic_audio(self):
        import numpy
        from speech_engines import EspeakNG, FasterWhisper

        stt = FasterWhisper(Path(os.environ["MEDICALL_SPEECH_TEST_MODEL"]), 2)
        tts = EspeakNG(os.environ.get("MEDICALL_SPEECH_TEST_ESPEAK", "espeak-ng"))
        self.start_server(stt, tts)
        status, _, body = self.request("GET", "/health")
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(body)["stt"]["languages"], ["en", "ta", "hi", "auto"])
        self.assertEqual(json.loads(body)["tts"]["languages"], ["en", "ta", "hi"])
        status, _, body = self.request("POST", "/transcribe?language=ta", make_wave(), {"Content-Type": "audio/wav"})
        self.assertEqual((status, json.loads(body)), (200, {"text": ""}))

        for text, language in (("Hello world. This is a local speech test.", "en"), ("வணக்கம். கிளினிக் தொடர்பாக எப்படி உதவலாம்?", "ta"), ("नमस्ते दुनिया।", "hi")):
            with self.subTest(language=language):
                status, headers, wav = self.synthesize(text, language)
                self.assertEqual((status, headers["Content-Type"]), (200, "audio/wav"))
                self.assertEqual(struct.unpack_from("<I", wav, 4)[0] + 8, len(wav))
                with wave.open(io.BytesIO(wav)) as audio:
                    self.assertEqual((audio.getnchannels(), audio.getsampwidth()), (1, 2))
                    rate = audio.getframerate()
                    frames = audio.readframes(audio.getnframes())
                samples = numpy.frombuffer(frames, dtype="<i2")
                self.assertGreater(len(samples), rate // 4)
                self.assertTrue(numpy.any(samples))
                if language == "en":
                    resampled = numpy.interp(numpy.arange(0, len(samples), rate / 16_000), numpy.arange(len(samples)), samples)
                    utterance = make_wave(resampled.astype("<i2").tobytes())
                    status, _, body = self.request("POST", "/transcribe?language=en", utterance, {"Content-Type": "audio/wav"})
                    self.assertEqual(status, 200)
                    transcript = json.loads(body)["text"].lower()
                    self.assertIn("hello world", transcript)
                    self.assertIn("speech test", transcript)


if __name__ == "__main__":
    unittest.main()
