import type { IncomingMessage, Server as HttpServer } from 'node:http';
import type { Duplex } from 'node:stream';
import { Modality } from '@google/genai';
import type { LiveConnectConfig, LiveServerMessage, Session } from '@google/genai';
import { WebSocket, WebSocketServer } from 'ws';
import { GEMINI_LIVE_MODEL, isGeminiConfigured } from './config.ts';
import { cleanAsrRepetitions } from './acoustics.ts';
import { getLiveAi } from './gemini.ts';

const MAX_SESSION_ROLLOVERS = 8; // Supports 60+ minute continuous simultaneous shadowing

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
  const clampedSilence = Math.max(
    250,
    Math.min(2000, Number.isFinite(silenceMs) ? silenceMs : 650)
  );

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

  wss.on('connection', (ws: WebSocket, req: IncomingMessage) => {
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
    let stopping = false;
    let reconnecting = false;
    let rolloverCount = 0;
    let committedText = '';
    let latestInterim = '';
    let stopTimer: ReturnType<typeof setTimeout> | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    const pendingAudioFrames: Buffer[] = [];

    const joinTranscript = (committed: string, interim: string): string => {
      const sep = language === 'ja' ? '' : ' ';
      const pieces = [committed.trim(), interim.trim()].filter(Boolean);
      return cleanAsrRepetitions(pieces.join(sep));
    };

    const appendCommitted = (piece: string) => {
      const trimmed = piece.trim();
      if (!trimmed) return;
      const sep =
        language === 'ja' || !committedText || committedText.endsWith(' ')
          ? ''
          : ' ';
      committedText = `${committedText}${sep}${trimmed}`;
    };

    const closeUpstream = () => {
      if (liveSession) {
        const ref = liveSession;
        liveSession = null;
        try {
          ref.close();
        } catch {
          // Ignore close errors
        }
      }
    };

    const finalizeAndClose = () => {
      if (closed) return;
      closed = true;
      if (stopTimer) {
        clearTimeout(stopTimer);
        stopTimer = null;
      }
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      const finalText = joinTranscript(committedText, latestInterim);
      safeSend(ws, {
        type: 'complete',
        text: finalText,
        model: GEMINI_LIVE_MODEL,
      });
      closeUpstream();
      if (ws.readyState === WebSocket.OPEN) {
        ws.close(1000, 'complete');
      }
    };

    const connectUpstream = async () => {
      if (closed || stopping || reconnecting) return;
      reconnecting = true;
      try {
        const liveAi = getLiveAi();
        const config = buildLiveConfig(language, silenceMs);

        const session = await liveAi.live.connect({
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
                appendCommitted(delta);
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
              // Commit any interim text before rollover so nothing is lost
              if (latestInterim) {
                appendCommitted(latestInterim);
                latestInterim = '';
              }
              if (rolloverCount >= MAX_SESSION_ROLLOVERS || stopping) {
                safeSend(ws, {
                  type: 'status',
                  state: 'error',
                  message: detail,
                });
              }
            },
            onclose: () => {
              if (liveSession === session) {
                liveSession = null;
              }
              if (closed) return;
              if (latestInterim) {
                appendCommitted(latestInterim);
                latestInterim = '';
              }
              if (stopping) {
                finalizeAndClose();
                return;
              }
              // Seamlessly roll over long (>10 min) Live sessions while preserving transcript
              if (rolloverCount < MAX_SESSION_ROLLOVERS && ws.readyState === WebSocket.OPEN) {
                rolloverCount += 1;
                reconnectTimer = setTimeout(() => {
                  reconnectTimer = null;
                  void connectUpstream();
                }, 400);
                return;
              }
              safeSend(ws, {
                type: 'status',
                state: 'disconnected',
                model: GEMINI_LIVE_MODEL,
              });
            },
          },
        });

        if (closed) {
          try {
            session.close();
          } catch {
            // Ignore
          }
          return;
        }

        liveSession = session;

        // Flush buffered PCM frames captured during connect or rollover
        if (pendingAudioFrames.length > 0) {
          for (const frame of pendingAudioFrames.splice(0)) {
            try {
              session.sendRealtimeInput({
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
        if (closed) return;
        const message =
          err instanceof Error
            ? err.message
            : 'Could not open Gemini Live voice recognition session.';
        safeSend(ws, {
          type: 'status',
          state: 'error',
          message,
        });
        if (ws.readyState === WebSocket.OPEN && rolloverCount === 0) {
          ws.close(1011, 'Gemini Live connection failed');
        }
      } finally {
        reconnecting = false;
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
          if (pendingAudioFrames.length < 60) {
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
          // Buffer briefly if session is rolling over
          if (pendingAudioFrames.length < 60) {
            pendingAudioFrames.push(chunk);
          }
        }
        return;
      }

      const rawText =
        typeof data === 'string' ? data : Buffer.from(data as Buffer).toString('utf8');
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(rawText) as Record<string, unknown>;
      } catch {
        return;
      }

      if (parsed.type === 'stop') {
        stopping = true;
        if (liveSession) {
          try {
            liveSession.sendRealtimeInput({ audioStreamEnd: true });
          } catch {
            // Ignore
          }
        }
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
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      closeUpstream();
    });

    ws.on('error', () => {
      closed = true;
      if (stopTimer) {
        clearTimeout(stopTimer);
        stopTimer = null;
      }
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      closeUpstream();
    });

    void connectUpstream();
  });

  return wss;
}
