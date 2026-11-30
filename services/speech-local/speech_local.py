import argparse
from contextlib import suppress
from http.server import BaseHTTPRequestHandler
import json
from pathlib import Path
import re
import socket
from socketserver import TCPServer, ThreadingMixIn
import struct
import sys
from threading import BoundedSemaphore, Lock, Timer

from speech_engines import EspeakNG, FasterWhisper, SAMPLE_RATE


HOST = "127.0.0.1"
DEFAULT_PORT = 8765
MAX_WAV_BYTES = 1_000_000
MAX_PCM_BYTES = 30 * SAMPLE_RATE * 2
MAX_JSON_BYTES = 4096
MAX_TEXT_LENGTH = 500
SOCKET_SECONDS = 5


class RequestError(Exception):
    def __init__(self, status, code):
        super().__init__(code)
        self.status = status
        self.code = code


def read_pcm(wav):
    invalid = RequestError(400, "invalid_wav")
    if (len(wav) < 12 or wav[:4] != b"RIFF" or wav[8:12] != b"WAVE"
            or struct.unpack_from("<I", wav, 4)[0] != len(wav) - 8):
        raise invalid

    offset, has_format, pcm = 12, False, None
    while offset + 8 <= len(wav):
        chunk, size = struct.unpack_from("<4sI", wav, offset)
        start = offset + 8
        end = start + size
        offset = end + (size % 2)
        if offset > len(wav):
            raise invalid
        if chunk == b"fmt ":
            if has_format or size not in (16, 18) or (size == 18 and wav[end - 2:end] != b"\0\0"):
                raise invalid
            if struct.unpack_from("<HHIIHH", wav, start) != (1, 1, SAMPLE_RATE, SAMPLE_RATE * 2, 2, 16):
                raise invalid
            has_format = True
        elif chunk == b"data":
            if not has_format or pcm is not None or not size or size % 2:
                raise invalid
            if size > MAX_PCM_BYTES:
                raise RequestError(413, "audio_too_long")
            pcm = wav[start:end]
    if offset != len(wav) or pcm is None:
        raise invalid
    return pcm


def unique_fields(pairs):
    fields = dict(pairs)
    if len(fields) != len(pairs):
        raise ValueError("duplicate key")
    return fields


def read_synthesis(body, languages):
    try:
        payload = json.loads(body.decode("utf-8"), object_pairs_hook=unique_fields)
    except (ValueError, RecursionError):
        raise RequestError(400, "invalid_json") from None
    if not isinstance(payload, dict) or payload.keys() != {"text", "language"}:
        raise RequestError(400, "invalid_json")
    text, language = payload["text"], payload["language"]
    if language not in languages:
        raise RequestError(400, "unsupported_language")
    if not isinstance(text, str) or not text.strip():
        raise RequestError(400, "invalid_text")
    if len(text) > MAX_TEXT_LENGTH:
        raise RequestError(413, "text_too_long")
    if any((ord(char) < 32 and char not in "\t\r\n") or 0xD800 <= ord(char) <= 0xDFFF for char in text):
        raise RequestError(400, "invalid_text")
    return text, language


class SpeechHandler(BaseHTTPRequestHandler):
    def handle(self):
        self.connection.settimeout(SOCKET_SECONDS)
        self.read_deadline = Timer(SOCKET_SECONDS, self.abort_read)
        self.read_deadline.start()
        try:
            super().handle()
        except OSError:
            pass
        finally:
            self.read_deadline.cancel()

    def abort_read(self):
        with suppress(OSError):
            self.connection.shutdown(socket.SHUT_RDWR)

    def log_message(self, *args):
        pass

    def send_error(self, code, message=None, explain=None):
        self.respond_json(code, {"error": "invalid_http_request"})

    def respond(self, status, content_type, body, *, allow=None):
        self.read_deadline.cancel()
        self.close_connection = True
        self.send_response_only(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Connection", "close")
        if allow:
            self.send_header("Allow", allow)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def respond_json(self, status, payload, **kwargs):
        self.respond(status, "application/json", json.dumps(payload, ensure_ascii=False).encode("utf-8"), **kwargs)

    def validate_headers(self):
        expected_host = f"{HOST}:{self.server.server_address[1]}"
        if self.headers.get_all("Host") != [expected_host] or "Origin" in self.headers:
            raise RequestError(403, "forbidden")
        if self.headers.defects or "Transfer-Encoding" in self.headers:
            raise RequestError(400, "invalid_framing")
        if "Expect" in self.headers:
            raise RequestError(417, "expectation_failed")

    def content_length(self, limit, allowed_types):
        lengths = self.headers.get_all("Content-Length", [])
        if not lengths:
            raise RequestError(411, "length_required")
        if len(lengths) != 1 or not re.fullmatch(r"[0-9]{1,10}", lengths[0]):
            raise RequestError(400, "invalid_framing")
        length = int(lengths[0])
        if not 0 < length <= limit:
            raise RequestError(413 if length else 400, "body_too_large" if length else "empty_body")
        types = self.headers.get_all("Content-Type", [])
        if len(types) != 1 or types[0].lower() not in allowed_types or "Content-Encoding" in self.headers:
            raise RequestError(415, "unsupported_media_type")
        return length

    def dispatch(self):
        try:
            self.validate_headers()
            target = self.requestline.split()[1]
            route, separator, query = target.partition("?")
            if route not in {"/health", "/transcribe", "/synthesize"} or (separator and route != "/transcribe"):
                raise RequestError(404, "not_found")
            allowed = "GET" if route == "/health" else "POST"
            if self.command != allowed:
                self.respond_json(405, {"error": "method_not_allowed"}, allow=allowed)
                return
            if route == "/health":
                if self.headers.get_all("Content-Length", []) not in ([], ["0"]):
                    raise RequestError(400, "unexpected_body")
                self.respond_json(200, self.server.health)
                return

            if route == "/transcribe":
                language = query.removeprefix("language=")
                if query != f"language={language}" or language not in self.server.stt.languages:
                    raise RequestError(400, "unsupported_language")
                length = self.content_length(MAX_WAV_BYTES, ("audio/wav",))
            else:
                length = self.content_length(MAX_JSON_BYTES, ("application/json", "application/json; charset=utf-8"))

            if not self.server.engine_slot.acquire(blocking=False):
                raise RequestError(503, "busy")
            try:
                body = self.rfile.read(length)
                self.read_deadline.cancel()
                if len(body) != length:
                    raise RequestError(400, "incomplete_body")
                if route == "/transcribe":
                    params, engine = (read_pcm(body), language), self.server.stt.transcribe
                else:
                    params, engine = read_synthesis(body, self.server.tts.languages), self.server.tts.synthesize
                try:
                    result = engine(*params)
                except Exception:
                    raise RequestError(502, "engine_failed") from None
            finally:
                self.server.engine_slot.release()

            if route == "/transcribe":
                self.respond_json(200, {"text": result})
            else:
                self.respond(200, "audio/wav", result)
        except RequestError as error:
            self.respond_json(error.status, {"error": error.code})

    do_GET = do_POST = do_HEAD = do_PUT = do_PATCH = do_DELETE = do_OPTIONS = do_TRACE = do_CONNECT = dispatch


class SpeechServer(ThreadingMixIn, TCPServer):
    request_queue_size = 8

    def __init__(self, port, stt, tts):
        self.stt = stt
        self.tts = tts
        self.health = {
            "status": "ready",
            "stt": {"provider": "faster-whisper", "languages": stt.languages},
            "tts": {"provider": "espeak-ng", "languages": tts.languages},
        }
        self.engine_slot = Lock()
        self.connections = BoundedSemaphore(4)
        super().__init__((HOST, port), SpeechHandler)

    def process_request(self, request, client_address):
        if not self.connections.acquire(blocking=False):
            self.shutdown_request(request)
            return
        try:
            super().process_request(request, client_address)
        except BaseException:
            self.connections.release()
            raise

    def process_request_thread(self, request, client_address):
        try:
            super().process_request_thread(request, client_address)
        finally:
            self.connections.release()

    def handle_error(self, request, client_address):
        pass


def main():
    parser = argparse.ArgumentParser(description="Run Medicall's offline, loopback-only speech sidecar")
    parser.add_argument("--model-dir", type=Path, required=True, help="local CTranslate2 Whisper checkpoint directory")
    parser.add_argument("--espeak-ng", default="espeak-ng", help="eSpeak NG executable or name on PATH")
    parser.add_argument("--port", type=int, default=DEFAULT_PORT)
    parser.add_argument("--cpu-threads", type=int, default=2, choices=range(1, 9))
    args = parser.parse_args()
    if not 1 <= args.port <= 65535:
        parser.error("--port must be between 1 and 65535")
    try:
        stt = FasterWhisper(args.model_dir, args.cpu_threads)
        tts = EspeakNG(args.espeak_ng)
    except (ValueError, RuntimeError) as error:
        parser.exit(1, f"Local speech startup failed: {error}\n")
    try:
        with SpeechServer(args.port, stt, tts) as server:
            print(f"Local speech ready on http://{HOST}:{args.port}", file=sys.stderr, flush=True)
            server.serve_forever()
    except KeyboardInterrupt:
        pass
    except OSError:
        parser.exit(1, f"Could not serve local speech on {HOST}:{args.port}\n")


if __name__ == "__main__":
    main()
