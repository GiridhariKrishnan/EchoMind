"""
EchoMind Phase 0 Live Capability Verification Script (Python google-genai SDK)

Usage:
  GEMINI_API_KEY=<key> LIVE_MODEL=gemini-4-live python3 scripts/verify_live_capabilities.py

Never claims pass when credentials or SDK are absent.
"""

import asyncio
import os
import sys


async def main() -> int:
    api_key = os.environ.get("GEMINI_API_KEY", "").strip()
    live_model = os.environ.get("LIVE_MODEL", "").strip()

    if not api_key:
        print("LIVE VERIFICATION: NOT RUN (GEMINI_API_KEY is not set).")
        return 0
    if not live_model:
        print("FAIL: LIVE_MODEL is required for live mode (e.g. gemini-4-live).", file=sys.stderr)
        return 1

    try:
        from google import genai
        from google.genai import types
    except ImportError:
        print("LIVE VERIFICATION: NOT RUN (google-genai Python SDK is not installed).")
        return 0

    client = genai.Client(api_key=api_key, http_options={"api_version": "v1beta"})
    config = types.LiveConnectConfig(
        response_modalities=["AUDIO"],
        input_audio_transcription=types.AudioTranscriptionConfig(),
        output_audio_transcription=types.AudioTranscriptionConfig(),
    )

    audio_bytes = 0
    async with client.aio.live.connect(model=live_model, config=config) as session:
        await session.send_realtime_input(
            text="Confirm connection in one short sentence."
        )
        async for response in session.receive():
            sc = getattr(response, "server_content", None)
            if sc and getattr(sc, "model_turn", None):
                for part in sc.model_turn.parts:
                    if getattr(part, "inline_data", None) and part.inline_data.data:
                        audio_bytes += len(part.inline_data.data)
            if sc and getattr(sc, "turn_complete", False):
                break

    print(f"PASS: Received {audio_bytes} PCM audio bytes from {live_model} (v1beta).")
    return 0 if audio_bytes > 0 else 1


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
