# EchoMind Phase 0 — Gemini Live SDK & Model Capability Matrix

**Verification Timestamp:** 2026-12-05  
**Workspace SDK Inspected:** `@google/genai@2.32.0` (Node `v22.23.5`)  
**Live Credential Status:** `GEMINI_API_KEY` **UNSET** in sandbox environment  
**Live Smoke Verification Result:** **NOT RUN** (credentials not present; mock/fake-event verification runs locally without paid credentials)

> **Policy:** Never claim live provider verification passed when credentials are absent. Execute `npm run verify:live` (or `python scripts/verify_live_capabilities.py` in the Python environment) with `GEMINI_API_KEY` and `LIVE_MODEL` set before enabling live voice mode in staging or production.

---

## 1. Verified SDK & Endpoint Capability Matrix

| Capability | Target Contract | Inspected SDK / Official Doc Status | Live Run Status | EchoMind Enforcement / Fallback |
|---|---|---|---|---|
| **Model ID (`LIVE_MODEL`)** | Required env var in live mode; primary model `gemini-4-live` | Verified in `@google/genai` >= `2.29.1` (`2.32.0` installed) | **NOT RUN** | Startup fails fast in live mode if `LIVE_MODEL` is unset. |
| **API Version & Endpoint** | `apiVersion: "v1beta"` (`BidiGenerateContent` / `BidiGenerateContentConstrained`) | Verified: `v1` returns HTTP 404 for Live API | **NOT RUN** | Dedicated server-side `liveAi` client pinned to `apiVersion: "v1beta"`. |
| **Native Bidirectional Audio** | Raw 16-bit PCM LE: `16 kHz` mono input (`audio/pcm;rate=16000`), `24 kHz` mono output | Verified: `responseModalities: [Modality.AUDIO]` | **NOT RUN** | Browser uses AudioWorklet capture + explicit linear resampling to 16 kHz and queued 24 kHz playback (`nextStartTime`). No LiveKit or separate ASR/TTS on critical path. |
| **Input & Output Transcription** | `inputAudioTranscription: {}`, `outputAudioTranscription: {}` | Verified: emits `serverContent.inputTranscription` & `outputTranscription` | **NOT RUN** | Drives UI transcript, audit excerpts, and deterministic read-back coverage check (not primary inference). |
| **Function Declarations & Tool IDs** | `FunctionDeclaration` in setup; `toolCall.functionCalls[].id` echoed in `sendToolResponse` | Verified: when `thinkingLevel` is `LOW`/`MEDIUM`/`HIGH`, all tools MUST use `Behavior.NON_BLOCKING` and omit `scheduling` | **NOT RUN** | Only read/draft/lifecycle tools exposed. Zero external write tools exposed to model. |
| **Interruption & Cancellation** | Barge-in emits `serverContent.interrupted` and `toolCallCancellation` | Verified in Live API schema | **NOT RUN** | Immediately flushes playback queue, marks active read-back `INTERRUPTED`, invalidates pending confirmation eligibility; never claims transaction rollback. |
| **Session Resumption & `GoAway`** | `SessionResumptionUpdate` handle + `GoAway.timeLeft` | Verified in Live API docs | **NOT RUN** | Persists opaque handle server-side with TTL; revalidates actor identity on reconnect; idempotency keys block duplicate writes (T12). |
| **Constrained Ephemeral Tokens** | Backend `/api/live/session-grant` mints short-lived token for direct browser WSS | Verified in official docs (`BidiGenerateContentConstrained?access_token=...`); server WSS bridge supported as parity fallback | **NOT RUN** | Long-lived `GEMINI_API_KEY` stays strictly server-side. Browser tool-call relays are treated as untrusted proposals. |
| **Structured JSON (`responseSchema`)** | Not assumed supported on Live endpoint | Confirmed limitation on Live audio sessions | Verified N/A | Use Zod/Pydantic-validated tool arguments + optional separate structured planner call (`gemini-4-hydrogen`). |
| **Typed Text Fallback** | Full workflow operable without mic/Live socket | Implemented & verified | **PASS (Mock)** | Seamless downgrade when mic denied or Live unavailable; never fakes voice success (T16). |

---

## 2. Exact Commands to Execute Live Verification

### Node / TypeScript Smoke Test
```bash
export GEMINI_API_KEY="<your-key>"
export LIVE_MODEL="gemini-4-live"
npm run verify:live
```

### Python FastAPI Stack Smoke Test (Local Environment with `google-genai`)
```bash
export GEMINI_API_KEY="<your-key>"
export LIVE_MODEL="gemini-4-live"
python3 scripts/verify_live_capabilities.py
```

---

## 3. Known SDK & Platform Caveats
1. Ephemeral tokens are constrained and short-lived, **not** enterprise write authorization; they are extractable from browser memory and must never authorize backend mutations.
2. Live `toolCallCancellation` signals only model generation cancellation; once a backend connector call is dispatched, cancellation triggers reconciliation rather than rollback.
3. Spoken playback completion + output transcription matching improves safety UX but does **not** prove the human heard or authenticated the request. Voice-only confirmation is forbidden for external/sensitive writes.
