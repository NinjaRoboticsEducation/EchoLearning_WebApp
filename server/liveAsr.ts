import type { IncomingMessage, Server as HttpServer } from 'node:http';
import type { Duplex } from 'node:stream';
import { Modality } from '@google/genai';
import type { LiveConnectConfig, LiveServerMessage, Session } from '@google/genai';
import { WebSocket, WebSocketServer } from 'ws';
import { GEMINI_LIVE_MODEL, isGeminiConfigured } from './config.ts';
import { cleanAsrRepetitions } from './acoustics.ts';
import { getLiveAi } from './gemini.ts';

function safeSend(ws: WebSocket, payload: Record<string, unknown>): void {
  if (ws.readyState === WebSocket.OPEN) {
    try {
      ws.send(JSON.stringify(payload));
    } catch {
      // Ignore closed socket races
    }
  }
}

function buildLiveConfig(language: 'en' | 'ja', silenceMs: number): LiveConnectConfig {
  const isTranscribeModel = GEMINI_LIVE_MODEL.toLowerCase().includes('transcribe');
  const clampedSilence = Math.max(250, Math.min(2000, Number.isFinite(silenceMs) ? silenceMs : 650));

  if (isTranscribeModel) {
    return {
      responseModalities: [Modality.TEXT],
      inputAudioTranscription: {
        languageCodes: [language === 'ja' ? 'ja-JP' : 'en-US'],
      },
      realtimeInputConfig: {
        automaticActivityDetection: {
          silenceDurationMs: clampedSilence,
        },
      },
    };
  }

  // Fallback for gemini-4-live (requires Modality.AUDIO; server silently drops model audio output)
  return {
    responseModalities: [Modality.AUDIO],
    inputAudioTranscription: {},
    systemInstruction:
      'You are a silent speech recognition listener during a language shadowing drill. Do not speak or interrupt the learner.',
    realtimeInputConfig: {
      automaticActivityDetection: {
        silenceDurationMs: clampedSilence,
      },
    },
  };
}

export function attachLiveAsrWebSocket(httpServer: HttpServer): WebSocketServer {
  const wss = new WebSocketServer({ noServer: true });

  httpServer.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const reqUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    if (reqUrl.pathname !== '/api/shadowing/live') {
      return;
    }

    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws, req);
    });
  });

  wss.on('connection', async (ws: WebSocket, req: IncomingMessage) => {
    const reqUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const language: 'en' | 'ja' = reqUrl.searchParams.get('language') === 'ja' ? 'ja' : 'en';
    const silenceMs = Number(reqUrl.searchParams.get('silence_ms') || '650');

    if (!isGeminiConfigured()) {
      safeSend(ws, {
        type: 'status',
        state: 'error',
        message:
          'GEMINI_API_KEY is not configured. Live ASR is unavailable; add your key in Settings > Secrets.',
      });
      ws.close(1011, 'GEMINI_API_KEY not configured');
      return;
    }

    let liveSession: Session | null = null;
    let closed = false;
    let committedText = '';
    let latestInterim = '';
    let stopTimer: ReturnType<typeof setTimeout> | null = null;
    const pendingAudioFrames: Buffer[] = [];

    const joinTranscript = (committed: string, interim: string): string => {
      const sep = language === 'ja' ? '' : ' ';
      const pieces = [committed.trim(), interim.trim()].filter(Boolean);
      return cleanAsrRepetitions(pieces.join(sep));
    };

    const finalizeAndClose = () => {
      if (closed) return;
      closed = true;
      if (stopTimer) {
        clearTimeout(stopTimer);
        stopTimer = null;
      }
      const finalText = joinTranscript(committedText, latestInterim);
      safeSend(ws, {
        type: 'complete',
        text: finalText,
        model: GEMINI_LIVE_MODEL,
      });
      if (liveSession) {
        try {
          liveSession.close();
        } catch {
          // Ignore close errors
        }
        liveSession = null;
      }
      if (ws.readyState === WebSocket.OPEN) {
        ws.close(1000, 'complete');
      }
    };

    ws.on('message', (data, isBinary) => {
      if (closed) return;

      if (isBinary) {
        const chunk = Buffer.isBuffer(data)
          ? data
          : Array.isArray(data)
          ? Buffer.concat(data)
          : Buffer.from(data as ArrayBuffer);
        if (chunk.length === 0) return;

        if (!liveSession) {
          if (pendingAudioFrames.length < 40) {
            pendingAudioFrames.push(chunk);
          }
          return;
        }
        try {
          liveSession.sendRealtimeInput({
            audio: {
              data: chunk.toString('base64'),
              mimeType: 'audio/pcm;rate=16000',
            },
          });
        } catch {
          // Ignore transient send error
        }
        return;
      }

      // Control message (JSON)
      const rawText = typeof data === 'string' ? data : Buffer.from(data as Buffer).toString('utf8');
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(rawText) as Record<string, unknown>;
      } catch {
        return;
      }

      if (parsed.type === 'stop') {
        if (liveSession) {
          try {
            liveSession.sendRealtimeInput({ audioStreamEnd: true });
          } catch {
            // Ignore
          }
        }
        // Give Gemini Live a short window to flush trailing inputTranscription
        stopTimer = setTimeout(() => {
          finalizeAndClose();
        }, 900);
      }
    });

    ws.on('close', () => {
      closed = true;
      if (stopTimer) {
        clearTimeout(stopTimer);
        stopTimer = null;
      }
      if (liveSession) {
        try {
          liveSession.close();
        } catch {
          // Ignore
        }
        liveSession = null;
      }
    });

    ws.on('error', () => {
      closed = true;
      if (liveSession) {
        try {
          liveSession.close();
        } catch {
          // Ignore
        }
        liveSession = null;
      }
    });

    try {
      const liveAi = getLiveAi();
      const config = buildLiveConfig(language, silenceMs);

      liveSession = await liveAi.live.connect({
        model: GEMINI_LIVE_MODEL,
        config,
        callbacks: {
          onopen: () => {
            safeSend(ws, {
              type: 'status',
              state: 'connected',
              model: GEMINI_LIVE_MODEL,
            });
          },
          onmessage: (msg: LiveServerMessage) => {
            if (closed) return;
            const sc = msg.serverContent as
              | {
                  inputTranscription?: { text?: string };
                  interimInputTranscription?: { text?: string };
                  turnComplete?: boolean;
                }
              | undefined;
            if (!sc) return;

            if (sc.inputTranscription?.text) {
              const delta = sc.inputTranscription.text;
              const sep =
                language === 'ja' || !committedText || committedText.endsWith(' ') || delta.startsWith(' ')
                  ? ''
                  : ' ';
              committedText = `${committedText}${sep}${delta}`;
              latestInterim = '';
              const full = joinTranscript(committedText, '');
              safeSend(ws, {
                type: 'transcript',
                delta,
                text: full,
                isFinal: true,
              });
            } else if (sc.interimInputTranscription?.text) {
              latestInterim = sc.interimInputTranscription.text;
              const full = joinTranscript(committedText, latestInterim);
              safeSend(ws, {
                type: 'transcript',
                delta: latestInterim,
                text: full,
                isFinal: false,
              });
            }

            if (stopTimer && sc.turnComplete) {
              finalizeAndClose();
            }
          },
          onerror: (errEvent) => {
            if (closed) return;
            const detail =
              errEvent && typeof errEvent === 'object' && 'message' in errEvent
                ? String((errEvent as { message?: unknown }).message || 'Gemini Live stream error')
                : 'Gemini Live stream error';
            safeSend(ws, {
              type: 'status',
              state: 'error',
              message: detail,
            });
          },
          onclose: () => {
            if (!closed) {
              safeSend(ws, {
                type: 'status',
                state: 'disconnected',
                model: GEMINI_LIVE_MODEL,
              });
            }
          },
        },
      });

      // Flush buffered frames received while Live session was handshaking
      if (!closed && liveSession && pendingAudioFrames.length > 0) {
        for (const frame of pendingAudioFrames.splice(0)) {
          try {
            liveSession.sendRealtimeInput({
              audio: {
                data: frame.toString('base64'),
                mimeType: 'audio/pcm;rate=16000',
              },
            });
          } catch {
            break;
          }
        }
      }
    } catch (err) {
      const message =
        err instanceof Error
          ? err.message
          : 'Could not open Gemini Live voice recognition session.';
      safeSend(ws, {
        type: 'status',
        state: 'error',
        message,
      });
      if (ws.readyState === WebSocket.OPEN) {
        ws.close(1011, 'Gemini Live connection failed');
      }
    }
  });

  return wss;
}
