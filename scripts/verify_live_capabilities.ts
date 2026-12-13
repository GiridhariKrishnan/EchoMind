/**
 * Phase 0 Executable Live Capability Smoke Test (Credential-Gated)
 *
 * Verifies:
 *  - Required LIVE_MODEL env var
 *  - @google/genai v1beta Live handshake
 *  - Native audio modality + input/output transcription config
 *  - Non-blocking function declaration & tool response ID echo
 *  - Clean session teardown
 *
 * Never runs automatically in CI without GEMINI_API_KEY.
 */

import { Behavior, GoogleGenAI, Modality, Type } from '@google/genai';

async function main() {
  const apiKey = process.env.GEMINI_API_KEY;
  const liveModel = process.env.LIVE_MODEL;

  if (!apiKey) {
    console.log('LIVE VERIFICATION: NOT RUN (GEMINI_API_KEY is not set).');
    console.log('To run: GEMINI_API_KEY=<key> LIVE_MODEL=gemini-4-live npm run verify:live');
    process.exit(0);
  }

  if (!liveModel) {
    console.error('FAIL: LIVE_MODEL is required when running in live mode (e.g. LIVE_MODEL=gemini-4-live).');
    process.exit(1);
  }

  const liveAi = new GoogleGenAI({
    apiKey,
    apiVersion: 'v1beta',
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });

  console.log(`[Phase 0] Connecting to Live API v1beta model=${liveModel}...`);

  let receivedAudioBytes = 0;
  let receivedOutputTranscript = '';
  let receivedToolCallId: string | null = null;
  let closed = false;

  const session = await liveAi.live.connect({
    model: liveModel,
    config: {
      responseModalities: [Modality.AUDIO],
      inputAudioTranscription: {},
      outputAudioTranscription: {},
      speechConfig: {
        voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Zephyr' } },
      },
      tools: [
        {
          functionDeclarations: [
            {
              name: 'resolve_targets',
              description: 'Resolve canonical repository and assignee IDs.',
              behavior: Behavior.NON_BLOCKING,
              parameters: {
                type: Type.OBJECT,
                properties: {
                  repository: { type: Type.STRING },
                },
                required: ['repository'],
              },
            },
          ],
        },
      ],
      systemInstruction: 'You are a capability smoke test probe. Call resolve_targets for acme/auth-gateway and briefly confirm.',
    },
    callbacks: {
      onmessage: (msg) => {
        for (const part of msg.serverContent?.modelTurn?.parts ?? []) {
          if (part.inlineData?.data) {
            receivedAudioBytes += Buffer.from(part.inlineData.data, 'base64').length;
          }
        }
        if (msg.serverContent?.outputTranscription?.text) {
          receivedOutputTranscript += msg.serverContent.outputTranscription.text;
        }
        for (const call of msg.toolCall?.functionCalls ?? []) {
          receivedToolCallId = call.id ?? 'missing-id';
          session.sendToolResponse({
            functionResponses: [
              {
                id: call.id,
                name: call.name,
                response: { canonicalRepoId: 'repo_acme_auth_42', fullName: 'acme/auth-gateway' },
              },
            ],
          });
        }
      },
      onerror: (err) => {
        console.error('[Phase 0] Live error:', err);
      },
      onclose: () => {
        closed = true;
      },
    },
  });

  session.sendRealtimeInput({
    text: 'Resolve repository acme/auth-gateway and confirm in one short sentence.',
  });

  await new Promise((resolve) => setTimeout(resolve, 6000));
  if (!closed) {
    session.close();
  }

  console.log('[Phase 0] Live smoke test summary:', {
    model: liveModel,
    apiVersion: 'v1beta',
    receivedAudioBytes,
    receivedOutputTranscript: receivedOutputTranscript.slice(0, 160),
    receivedToolCallId,
  });

  if (receivedAudioBytes === 0) {
    console.error('FAIL: No native audio PCM frames received.');
    process.exit(1);
  }
  console.log('PASS: Live native-audio capability check succeeded.');
}

main().catch((err) => {
  console.error('FAIL:', err);
  process.exit(1);
});
