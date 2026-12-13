import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';

export type LiveConnectionState =
  | 'disconnected'
  | 'connecting'
  | 'connected_live'
  | 'connected_mock'
  | 'text_fallback';

interface LiveCallbacks {
  onInputTranscript?: (text: string) => void;
  onOutputTranscript?: (text: string, readbackId?: string) => void;
  onTurnComplete?: () => void;
  onInterrupted?: () => void;
  onPlaybackCompleted?: (readbackId?: string) => void;
}

function arrayBufferToBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function base64Pcm16ToFloat32(base64: string): Float32Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  const int16 = new Int16Array(bytes.buffer);
  const float32 = new Float32Array(int16.length);
  for (let i = 0; i < int16.length; i++) float32[i] = int16[i] / 32768;
  return float32;
}

/**
 * Manages Gemini Live native-audio AudioWorklet capture (16 kHz PCM),
 * queued 24 kHz playback with instant barge-in flush, WebSocket lifecycle,
 * and automatic typed text fallback when mic or live credentials are unavailable.
 */
export function useLiveAudio(callbacks: LiveCallbacks) {
  const [state, setState] = useState<LiveConnectionState>('disconnected');
  const [micActive, setMicActive] = useState(false);
  const [muted, setMuted] = useState(false);
  const [notice, setNotice] = useState<string>(
    'Typed text ready · Connect Live Audio for 16 kHz PCM or mock read-back.'
  );
  const [resumptionHandle, setResumptionHandle] = useState<string | null>(null);

  const wsRef = useRef<WebSocket | null>(null);
  const inputCtxRef = useRef<AudioContext | null>(null);
  const outputCtxRef = useRef<AudioContext | null>(null);
  const playbackNodeRef = useRef<AudioWorkletNode | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const mutedRef = useRef(false);
  const cbRef = useRef(callbacks);
  cbRef.current = callbacks;

  useEffect(() => {
    mutedRef.current = muted;
  }, [muted]);

  const flushPlayback = useCallback(() => {
    playbackNodeRef.current?.port.postMessage({ type: 'flush' });
  }, []);

  const disconnect = useCallback(() => {
    flushPlayback();
    if (wsRef.current) {
      wsRef.current.close();
      wsRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (inputCtxRef.current) {
      void inputCtxRef.current.close();
      inputCtxRef.current = null;
    }
    if (outputCtxRef.current) {
      void outputCtxRef.current.close();
      outputCtxRef.current = null;
    }
    playbackNodeRef.current = null;
    setMicActive(false);
    setState('disconnected');
  }, [flushPlayback]);

  useEffect(() => () => disconnect(), [disconnect]);

  const connect = useCallback(async (enableMic: boolean) => {
    setState('connecting');
    try {
      const grant = await api.requestLiveSessionGrant();
      setNotice(grant.notice);

      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(`${protocol}//${window.location.host}${grant.wsUrl}`);
      wsRef.current = ws;

      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data as string) as {
            type: string;
            mode?: string;
            text?: string;
            data?: string;
            readbackId?: string;
            resumptionHandle?: string;
            message?: string;
            notice?: string;
          };
          if (msg.type === 'ready') {
            setState(msg.mode === 'live' ? 'connected_live' : 'connected_mock');
            if (msg.resumptionHandle) setResumptionHandle(msg.resumptionHandle);
            if (msg.notice) setNotice(msg.notice);
          } else if (msg.type === 'live_unavailable') {
            setState('text_fallback');
            setNotice(msg.message || 'Live audio unavailable; using typed text fallback.');
          } else if (msg.type === 'input_transcript' && msg.text) {
            cbRef.current.onInputTranscript?.(msg.text);
          } else if (msg.type === 'output_transcript' && msg.text) {
            cbRef.current.onOutputTranscript?.(msg.text, msg.readbackId);
          } else if (msg.type === 'audio_pcm24k' && msg.data) {
            const samples = base64Pcm16ToFloat32(msg.data);
            playbackNodeRef.current?.port.postMessage({ type: 'enqueue', samples }, [samples.buffer]);
          } else if (msg.type === 'interrupted') {
            flushPlayback();
            cbRef.current.onInterrupted?.();
          } else if (msg.type === 'turn_complete') {
            cbRef.current.onTurnComplete?.();
          } else if (msg.type === 'playback_completed') {
            cbRef.current.onPlaybackCompleted?.(msg.readbackId);
          }
        } catch {
          // ignore malformed messages
        }
      };

      ws.onerror = () => {
        setState('text_fallback');
        setNotice('Live WebSocket error; downgraded to typed text fallback (T16).');
      };

      ws.onclose = () => {
        setMicActive(false);
        setState((prev) => (prev === 'text_fallback' ? 'text_fallback' : 'disconnected'));
      };

      // Initialize 24 kHz AudioWorklet playback when supported
      if (typeof AudioContext !== 'undefined' && AudioContext.prototype.audioWorklet !== undefined) {
        try {
          const outCtx = new AudioContext({ sampleRate: 24000 });
          await outCtx.audioWorklet.addModule('/worklets/pcm-playback-processor.js');
          const playNode = new AudioWorkletNode(outCtx, 'pcm-playback-processor');
          playNode.connect(outCtx.destination);
          outputCtxRef.current = outCtx;
          playbackNodeRef.current = playNode;
        } catch {
          // Fallback silently in headless browsers without audio hardware
        }
      }

      if (enableMic) {
        if (!navigator.mediaDevices?.getUserMedia) {
          setNotice('Microphone API unavailable in this browser; operating in typed text fallback.');
          return;
        }
        try {
          const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
          streamRef.current = stream;
          const inCtx = new AudioContext();
          await inCtx.audioWorklet.addModule('/worklets/pcm-capture-processor.js');
          const srcNode = inCtx.createMediaStreamSource(stream);
          const capNode = new AudioWorkletNode(inCtx, 'pcm-capture-processor', {
            processorOptions: { targetSampleRate: 16000 },
          });
          capNode.port.onmessage = (e) => {
            if (mutedRef.current) return;
            if (e.data?.type === 'pcm16' && wsRef.current?.readyState === WebSocket.OPEN) {
              wsRef.current.send(
                JSON.stringify({ type: 'audio_pcm16k', data: arrayBufferToBase64(e.data.buffer) })
              );
            }
          };
          srcNode.connect(capNode);
          inputCtxRef.current = inCtx;
          setMicActive(true);
        } catch {
          setNotice('Microphone permission denied or unavailable; typed text fallback active (T16).');
        }
      }
    } catch (err) {
      setState('text_fallback');
      setNotice(
        `Live session unavailable (${err instanceof Error ? err.message : 'network error'}); using typed text fallback.`
      );
    }
  }, [flushPlayback]);

  const sendBargeIn = useCallback(() => {
    flushPlayback();
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'barge_in' }));
    }
  }, [flushPlayback]);

  const speakReadback = useCallback((readbackId: string, canonicalText: string) => {
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(
        JSON.stringify({ type: 'readback_speak', readbackId, text: canonicalText })
      );
      return true;
    }
    return false;
  }, []);

  const simulateHeardSpeech = useCallback((text: string) => {
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'simulate_heard', text }));
      return true;
    }
    return false;
  }, []);

  return {
    state,
    micActive,
    muted,
    setMuted,
    notice,
    resumptionHandle,
    connect,
    disconnect,
    sendBargeIn,
    speakReadback,
    simulateHeardSpeech,
    flushPlayback,
  };
}
