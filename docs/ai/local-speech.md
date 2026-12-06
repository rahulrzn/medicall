# Optional local speech sidecar

Medicall does not start or call this service by default. It is a same-host, server-to-server adapter for completed utterances. Node still owns the public HTTP API, policy, the LLM, and all application workflows. Do not call the sidecar from React or expose it through a proxy, published port, or tunnel. No credentials, runtime downloads, cloud fallback, or speech streaming are built in.

## Install and run

Use 64-bit Python 3.12 and a CPU supported by [CTranslate2](https://opennmt.net/CTranslate2/installation.html). Windows requires its Visual C++ runtime. Separately provision the [eSpeak NG executable and voice data](https://github.com/espeak-ng/espeak-ng/releases/tag/1.52.0) (for example, the `espeak-ng` package on Debian). On Windows, keep the accompanying DLL and `espeak-ng-data` directory with the extracted executable. Pass its path with `--espeak-ng` if it is not on `PATH`. No GPU, microphone, playback device, or system `ffmpeg` executable is needed by the sidecar.

Provision a trusted **CTranslate2 Whisper checkpoint directory** before launch, including `config.json`, `model.bin`, `tokenizer.json`, the model's vocabulary, and `preprocessor_config.json` when supplied. For example, stage the four checkpoint files from [Systran/faster-whisper-tiny at revision `d90ca5f`](https://huggingface.co/Systran/faster-whisper-tiny/tree/d90ca5fe260221311c53c58e660288d3deb8d356) into `services/speech-local/.cache/whisper-tiny`. Its `model.bin` SHA-256 is `dcb76c6586fc06cbdac6dd21f14cfd129cc4cdd9dce19bf4ffa62e59cbe6e6d1`. Transfer the wheels, checkpoint, and eSpeak assets ahead of time if the host is offline. Do not pass a Hub model ID in place of the directory. Missing or invalid assets fail startup before the service listens.

From the repo root on POSIX:

```sh
python3.12 -m venv services/speech-local/.venv
services/speech-local/.venv/bin/python -m pip install --only-binary=:all: -r services/speech-local/requirements.txt
services/speech-local/.venv/bin/python -B services/speech-local/speech_local.py --model-dir services/speech-local/.cache/whisper-tiny
```

On Windows (PowerShell), set the executable path to match your installation:

```powershell
py -3.12 -m venv services/speech-local/.venv
$python = '.\services\speech-local\.venv\Scripts\python.exe'
$espeak = 'C:\path\to\eSpeak NG\espeak-ng.exe'
& $python -m pip install --only-binary=:all: -r services/speech-local/requirements.txt
& $python -B services/speech-local/speech_local.py --model-dir services/speech-local/.cache/whisper-tiny --espeak-ng $espeak
```

The listener is always `127.0.0.1` (IPv4). `--port` defaults to `8765`; `--cpu-threads` defaults to `2` and allows `1` to `8`. Ctrl+C stops the process.

## Enable local transcription in Voice Demo

After starting the sidecar, build the app with `npm run build`. Start the regular Node server in a second terminal. Use an in-memory database for a disposable preview:

```powershell
$env:HOST = '127.0.0.1'
$env:PUBLIC_ORIGIN = ''
$env:DB_PATH = ':memory:'
$env:MEDICALL_LOCAL_SPEECH_URL = 'http://127.0.0.1:8765'
npm start
```

On POSIX: `HOST=127.0.0.1 PUBLIC_ORIGIN= DB_PATH=:memory: MEDICALL_LOCAL_SPEECH_URL=http://127.0.0.1:8765 npm start`. Adjust the sidecar port in both terminals if needed. This is an environment variable for Node, not a Vite build setting. The app still starts without a `.env` file, keys, or the sidecar when the variable is unset. Do not set it for Docker Compose, Render, a reverse proxy, or a tunnel.

Open `http://127.0.0.1:8080/#demo` directly (use the literal address, not a LAN hostname) and select **Use local English transcription**. Choose **Record locally**, speak one fictional English message, then choose **Finish recording**. The default limit is 12 seconds. Review or edit the draft, then press **Send**. To use the separate local voice, select **Read replies aloud locally**. It reads the latest receptionist reply, then new replies in the same session until turned off. **Stop audio**, **Start over**, or leaving local mode cancels any in-progress audio; stopping cannot undo processing already done. Standard browser speech is still available outside local mode. A local failure leaves the reply readable and does not switch to a browser or cloud voice.

With the option enabled, the app posts a 16 kHz mono PCM16 WAV to its own loopback server, which forwards it to the same-host sidecar. The transcript is returned to the composer only. The guided conversation or an independently enabled AI preview only receives the draft after **Send**, under its existing rules. Local read-aloud sends the displayed reply text, not raw visitor input or booking codes, to eSpeak through the Node route and plays the returned WAV in Chromium. Neither route persists speech data. Use fictional information only. This is turn-based speech with complete WAVs, not streaming, telephony, or full-duplex voice. The demo read-aloud UI uses English only.

If the browser blocks automatic playback, select **Play reply** to use the WAV already generated. When the local engine is busy, **Retry reply audio** requests the current reply again; there is no background retry or vendor fallback. **Stop audio** also turns off read-aloud so a pending reply will not start speaking later.

## HTTP contract

| Request | Success | Limits |
| --- | --- | --- |
| `GET /health` | `200 application/json`. `{"status":"ready","stt":{"provider":"faster-whisper","languages":["en"]},"tts":{"provider":"espeak-ng","languages":["en","hi"]}}`. Ready means the checkpoint loaded and eSpeak produced WAV for both startup probes, not that an inference slot is free. | No query or body. |
| `POST /transcribe?language=en` | `200 application/json` with `{"text":"Hello world."}`, for example. Empty text is a valid result. | `audio/wav`: one complete little-endian RIFF/WAVE file, 16,000 Hz, mono, integer PCM16. At most 1,000,000 WAV bytes and 30 seconds of audio. One exact `language` query using a code listed in `stt.languages`. No multipart, compressed audio, auto-detection, or translation. |
| `POST /synthesize` | `200 audio/wav`: one complete mono PCM16 WAV, at the engine sample rate (22,050 Hz with the tested eSpeak NG 1.52.0 build). | UTF-8 `application/json` with only `text` and `language` (for example, `{"text":"Hello world.","language":"en"}`). At most 4,096 request bytes and 500 Unicode code points of nonblank text. A code listed in `tts.languages` is required. Output is capped at 30 seconds. |

Use `Host: 127.0.0.1:<port>` and omit `Origin`. Each POST requires one `Content-Length`; chunked or content-encoded requests are not supported. Responses set `Cache-Control: no-store`. One request reserves the engine slot at a time, including upload. There is no inference queue. Headers and body must arrive within five seconds; the service closes the connection on timeout. At most four connections are handled at once; surplus connections are closed.

Errors use `{"error":"<code>"}` when HTTP framing permits a response. Handle `400` for invalid input or language, `403` for host/origin rejection, `404` for unknown routes, `405` for known routes with the wrong standard method, `411` for missing length, `413` for request limits, `415` for unsupported content types/encodings, `417` for `Expect`, `502` for engine failures (including eSpeak timeout or output limit), and `503` with `busy` for an occupied inference slot. Use a caller deadline. Closing the client connection does not cancel running Whisper inference; it has bounded input and decoding work, not a hard wall-clock cutoff. The eSpeak subprocess has a ten-second time limit.

For a manual check, use synthetic audio and text only:

```sh
curl http://127.0.0.1:8765/health
curl -H 'Content-Type: audio/wav' --data-binary @synthetic-utterance.wav 'http://127.0.0.1:8765/transcribe?language=en'
curl -H 'Content-Type: application/json' --data-binary '{"text":"Hello world.","language":"en"}' --output synthetic-reply.wav http://127.0.0.1:8765/synthesize
```

The service keeps payloads in memory and does not save or log text, transcripts, or audio. eSpeak receives text over stdin, not as a command-line argument or a temporary file. Local processes can call the service; this is not a security boundary against other users on the same machine or a guarantee against OS-level capture such as crash dumps or swapping.

## Node adapter

Import `createLocalSpeechProvider` from `server/voice/local.mjs` in server code. The adapter does not start the sidecar or register routes. Pass a complete WAV `Buffer` or `Uint8Array` to `transcribe`; pass text to `synthesize`. Both require an explicit language and accept an optional `AbortSignal` supplied by the caller.

```js
import { createLocalSpeechProvider } from './server/voice/local.mjs';

const speech = createLocalSpeechProvider({ timeoutMs: 10_000 });
const { text } = await speech.transcribe({ audio: wavBuffer, language: 'en', signal });
const wav = await speech.synthesize({ text: 'Hello world.', language: 'en', signal });
```

`baseUrl` defaults to `http://127.0.0.1:8765`; overrides must be a bare `http://127.0.0.1` origin with an optional decimal port, without a trailing slash. The default transport connects directly, bypasses environment HTTP proxies, and does not follow redirects, retry, or fall back. Leave `fetchImpl` unset in production; it is a trusted transport override for tests. The adapter fixes the allowlist to the sidecar's current `en` STT and `en`/`hi` TTS contract; it does not probe health or infer capabilities on each request.

The adapter checks request format and limits before sending and caps response bodies at 64 KiB for transcript JSON and 2,880,044 bytes for WAV. `timeoutMs` defaults to 10,000 and accepts 1 to 30,000 milliseconds; the deadline covers transport and body reading. Errors expose generic `LOCAL_SPEECH_*` codes, including distinct `LOCAL_SPEECH_CANCELLED`, `LOCAL_SPEECH_TIMEOUT`, and `LOCAL_SPEECH_UPSTREAM_FAILED` codes, without sidecar response text. Aborting Node's request does not guarantee that the sidecar stops inference.

## Quality and licenses

- **STT:** [Faster-Whisper](https://github.com/SYSTRAN/faster-whisper/tree/v1.2.1) and [CTranslate2](https://github.com/OpenNMT/CTranslate2) are MIT-licensed. The example checkpoint is marked MIT upstream; check the license and provenance for any replacement. Inference is CPU `int8`. This slice accepts only `en`, even with a multilingual checkpoint: the tiny model recovered key phrases in a synthetic English utterance but produced inaccurate transcriptions on exploratory Hindi probes. Transcripts can be wrong or contain hallucinations; noise, accent, and code-switching are untested.
- **TTS:** [eSpeak NG](https://github.com/espeak-ng/espeak-ng/tree/1.52.0#license-information) is GPL-3.0-or-later and is run as a separately provisioned executable. It uses formant synthesis, not a neural voice. Only `en` and Hindi `hi` (Devanagari) are exposed. Do not assume natural prosody, correct medical pronunciation, or support for other Indic languages or mixed-language input.
- No binaries, wheels, voice data, or model weights are vendored. Review the applicable checkpoint, eSpeak NG, and transitive dependency licenses before redistributing a bundle.

## Tests

`python -B -m unittest discover -s services/speech-local -v` runs HTTP contract tests with fake engines and startup validation without requiring third-party libraries. It skips real-engine tests unless their assets are explicitly selected.

To run the real smoke tests from the repo root, use the installed sidecar environment. Set `MEDICALL_SPEECH_TEST_ESPEAK` to the executable for the standalone TTS test, and `MEDICALL_SPEECH_TEST_MODEL` to the local checkpoint for the combined HTTP test. The combined test generates WAV in both TTS languages, resamples the English clip in memory, and checks for key phrases in Whisper's response over loopback. This ran on Windows x64 with CPython 3.12, Faster-Whisper 1.2.1, CTranslate2 4.6.3, the pinned tiny checkpoint, and eSpeak NG 1.52.0. No fixture audio, remote service, or real data is needed. This is a smoke test, not an accuracy, intelligibility, or latency benchmark.

```powershell
$env:MEDICALL_SPEECH_TEST_ESPEAK = $espeak
$env:MEDICALL_SPEECH_TEST_MODEL = 'services/speech-local/.cache/whisper-tiny'
& $python -B -m unittest discover -s services/speech-local -v
```

For the Node adapter, run `node --test tests/local-speech-provider.test.mjs` for loopback HTTP fixtures and injected-transport checks. To include the real-engine smoke test, start the provisioned Python sidecar and set `MEDICALL_LOCAL_SPEECH_SMOKE_URL` to its bare loopback origin before running that command; stop the sidecar afterward. The Node smoke passed on Windows x64 with the cached engines above: it checks English and Hindi synthesis and recovers key phrases from an in-memory English round trip. It does not exercise microphones, speakers, hardware latency, or streaming.

After `npm run build`, run `npm run test:e2e -- local-speech.spec.mjs`. The normal tests use synthetic oscillator audio and injected sidecar responses to check capture, WAV framing, explicit submission, playback, and cancellation. With `MEDICALL_LOCAL_SPEECH_SMOKE_URL` set, separate checks use Chromium's AudioWorklet and actual Faster-Whisper inference and play live eSpeak output for fictional receptionist replies. Playback checks the browser media event with the element muted, not a physical speaker. Transcription checks routing and correction, not word accuracy: the tiny checkpoint misheard “clinic hours” as “cleaning cows” in an initial smoke. Physical microphones, speakers, accented speech and real clinic conditions still need separate evaluation.
