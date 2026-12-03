import http from 'node:http';
import crypto from 'node:crypto';
import { createToneWavBuffer } from '../../argos-lab/wav-fixtures.mjs';

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

function encodeWsFrame(opcode, payloadBuf) {
  const payload = Buffer.isBuffer(payloadBuf) ? payloadBuf : Buffer.from(payloadBuf || '', 'utf8');
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x80 | opcode;
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]);
}

function sendWsJson(socket, obj) {
  if (socket.destroyed) return;
  socket.write(encodeWsFrame(0x01, Buffer.from(JSON.stringify(obj), 'utf8')));
}

function closeWsWithCode(socket, code = 1000, reason = '') {
  if (socket.destroyed) return;
  const reasonBuf = Buffer.from(String(reason || ''), 'utf8');
  const payload = Buffer.alloc(2 + reasonBuf.length);
  payload.writeUInt16BE(code, 0);
  reasonBuf.copy(payload, 2);
  socket.write(encodeWsFrame(0x08, payload));
  socket.end();
}

function decodeWsFrames(chunkBuffer) {
  const frames = [];
  let offset = 0;

  while (offset + 2 <= chunkBuffer.length) {
    const b0 = chunkBuffer[offset];
    const b1 = chunkBuffer[offset + 1];
    const opcode = b0 & 0x0f;
    const masked = (b1 & 0x80) !== 0;
    let payloadLen = b1 & 0x7f;
    let cursor = offset + 2;

    if (payloadLen === 126) {
      if (cursor + 2 > chunkBuffer.length) break;
      payloadLen = chunkBuffer.readUInt16BE(cursor);
      cursor += 2;
    } else if (payloadLen === 127) {
      if (cursor + 8 > chunkBuffer.length) break;
      payloadLen = Number(chunkBuffer.readBigUInt64BE(cursor));
      cursor += 8;
    }

    const maskLen = masked ? 4 : 0;
    if (cursor + maskLen + payloadLen > chunkBuffer.length) break;

    let payload;
    if (masked) {
      const mask = chunkBuffer.subarray(cursor, cursor + 4);
      cursor += 4;
      payload = Buffer.alloc(payloadLen);
      for (let i = 0; i < payloadLen; i++) {
        payload[i] = chunkBuffer[cursor + i] ^ mask[i % 4];
      }
    } else {
      payload = Buffer.from(chunkBuffer.subarray(cursor, cursor + payloadLen));
    }

    frames.push({ opcode, payload });
    offset = cursor + payloadLen;
  }

  return { frames, remaining: chunkBuffer.subarray(offset) };
}

function readHttpBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function computePartialPrefix(fullText) {
  const words = String(fullText || '').trim().split(/\s+/).filter(Boolean);
  if (words.length <= 2) return words[0] || '';
  return words.slice(0, Math.max(2, Math.ceil(words.length / 2))).join(' ');
}

/**
 * Starts a loopback mock server for STT WS/HTTP, ElevenLabs HTTP TTS,
 * and OpenAI/xAI-compatible chat completions used by E2E and Lab tests.
 */
export async function startVoiceMockServer(options = {}) {
  let nextTranscript = options.initialTranscript || 'resumí el estado actual del proyecto';
  const transcriptQueue = [];
  let elevenLabsMode = options.elevenLabsMode || 'ok'; // 'ok' | '422-then-flash' | '401' | '500'
  let customPlannerHandler = options.plannerHandler || null;
  let nextPlannerPlan = options.initialPlannerPlan || {
    reply: 'Todo está en orden en el espacio de trabajo actual.',
    actions: [],
  };

  const requests = {
    sttWsConnections: 0,
    sttAudioBytes: 0,
    sttHttp: [],
    elevenlabs: [],
    planner: [],
    realtime: {
      connections: 0,
      headers: [],
      sessionUpdates: [],
      audioChunks: 0,
      toolOutputs: [],
    },
  };
  const openSockets = new Set();

  const takeTranscript = () => {
    if (transcriptQueue.length > 0) {
      return transcriptQueue.shift();
    }
    return nextTranscript;
  };

  const server = http.createServer(async (req, res) => {
    const urlObj = new URL(req.url || '/', 'http://127.0.0.1');
    const pathname = urlObj.pathname;

    if (req.method === 'GET' && pathname === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    if (req.method === 'POST' && pathname === '/v1/audio/transcriptions') {
      const bodyBuf = await readHttpBody(req);
      const text = takeTranscript();
      requests.sttHttp.push({
        ts: Date.now(),
        byteLength: bodyBuf.byteLength,
        transcript: text,
      });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ text }));
      return;
    }

    const ttsMatch = /^\/v1\/text-to-speech\/([^/]+)\/stream$/i.exec(pathname);
    if (req.method === 'POST' && ttsMatch) {
      const voiceId = decodeURIComponent(ttsMatch[1]);
      const rawBody = (await readHttpBody(req)).toString('utf8');
      let parsed = {};
      try {
        parsed = JSON.parse(rawBody);
      } catch {}

      const query = Object.fromEntries(urlObj.searchParams.entries());
      const modelId = parsed.model_id || '';
      const entry = {
        ts: Date.now(),
        voiceId,
        modelId,
        xiApiKey: req.headers['xi-api-key'] || '',
        text: parsed.text || '',
        voiceSettings: parsed.voice_settings || {},
        query,
        hasLegacyLatencyParam: urlObj.searchParams.has('optimize_streaming_latency'),
      };
      requests.elevenlabs.push(entry);

      if (elevenLabsMode === '401') {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ detail: { status: 'invalid_api_key', message: 'Unauthorized mock' } }));
        return;
      }
      if (elevenLabsMode === '500') {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ detail: 'internal_mock_error' }));
        return;
      }
      if (elevenLabsMode === '422-then-flash' && modelId !== 'eleven_flash_v2_5') {
        res.writeHead(422, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ detail: { status: 'model_not_found', message: `Unsupported ${modelId}` } }));
        return;
      }

      const wav = createToneWavBuffer(340, 440, 24000);
      res.writeHead(200, {
        'Content-Type': 'audio/wav',
        'Content-Length': String(wav.byteLength),
      });
      res.end(wav);
      return;
    }

    if (req.method === 'POST' && pathname.endsWith('/chat/completions')) {
      const rawBody = (await readHttpBody(req)).toString('utf8');
      let parsed = {};
      try {
        parsed = JSON.parse(rawBody);
      } catch {}

      const entry = {
        ts: Date.now(),
        model: parsed.model || '',
        stream: Boolean(parsed.stream),
        messages: Array.isArray(parsed.messages) ? parsed.messages : [],
      };
      requests.planner.push(entry);

      let planPayload = nextPlannerPlan;
      if (typeof customPlannerHandler === 'function') {
        planPayload = await customPlannerHandler(parsed, entry);
      }

      const content =
        typeof planPayload === 'string' ? planPayload : JSON.stringify(planPayload);

      if (parsed.stream) {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
        });
        res.write(
          `data: ${JSON.stringify({
            id: 'chatcmpl_mock_1',
            object: 'chat.completion.chunk',
            choices: [{ index: 0, delta: { role: 'assistant', content }, finish_reason: null }],
          })}\n\n`
        );
        res.write(
          `data: ${JSON.stringify({
            id: 'chatcmpl_mock_1',
            object: 'chat.completion.chunk',
            choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
          })}\n\n`
        );
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          id: 'chatcmpl_mock_1',
          object: 'chat.completion',
          choices: [
            {
              index: 0,
              message: { role: 'assistant', content },
              finish_reason: 'stop',
            },
          ],
        })
      );
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: `Unmatched mock route: ${req.method} ${pathname}` }));
  });

  server.on('upgrade', (req, socket) => {
    const key = req.headers['sec-websocket-key'];
    const urlObj = new URL(req.url || '/', 'http://127.0.0.1');
    const pathname = urlObj.pathname;
    if (!key || (!pathname.endsWith('/stt') && !pathname.endsWith('/realtime'))) {
      socket.destroy();
      return;
    }

    const accept = crypto
      .createHash('sha1')
      .update(`${key}${WS_GUID}`)
      .digest('base64');

    const headers = [
      'HTTP/1.1 101 Switching Protocols',
      'Upgrade: websocket',
      'Connection: Upgrade',
      `Sec-WebSocket-Accept: ${accept}`,
    ];
    const subProtoHeader = String(req.headers['sec-websocket-protocol'] || '');
    if (subProtoHeader) {
      const firstProto = subProtoHeader.split(',')[0].trim();
      if (firstProto) {
        headers.push(`Sec-WebSocket-Protocol: ${firstProto}`);
      }
    }
    headers.push('', '');
    socket.write(headers.join('\r\n'));

    openSockets.add(socket);
    const isStt = pathname.endsWith('/stt');
    const isRealtime = pathname.endsWith('/realtime');

    let pending = Buffer.alloc(0);
    let connAudioBytes = 0;
    let sentPartial = false;
    let sentFinal = false;
    const assignedText = isStt ? takeTranscript() : '';

    let rtAudioChunks = 0;
    let rtToolSent = false;
    let rtReplySent = false;

    if (isStt) {
      requests.sttWsConnections += 1;
    } else if (isRealtime) {
      requests.realtime.connections += 1;
      const requestedModel = urlObj.searchParams.get('model') || '';
      requests.realtime.headers.push({
        xiApiKey: Boolean(req.headers['xi-api-key']),
        authorization: Boolean(req.headers['authorization']),
        model: requestedModel,
      });
      sendWsJson(socket, {
        type: 'session.created',
        session: {
          id: 'sess_mock_el_1',
          type: 'realtime',
          model: requestedModel || 'eleven_realtime_v1_mini',
        },
      });
    }

    const finalizeSttTurn = () => {
      if (!isStt || sentFinal || socket.destroyed) return;
      sentFinal = true;
      sendWsJson(socket, { type: 'transcript', transcript: assignedText, is_final: true });
      sendWsJson(socket, { type: 'done', transcript: assignedText });
    };

    let autoFinalTimer = null;

    socket.on('data', (chunk) => {
      pending = Buffer.concat([pending, chunk]);
      const { frames, remaining } = decodeWsFrames(pending);
      pending = remaining;

      for (const frame of frames) {
        if (frame.opcode === 0x08) {
          socket.write(encodeWsFrame(0x08, Buffer.alloc(0)));
          socket.end();
          return;
        }
        if (frame.opcode === 0x09) {
          socket.write(encodeWsFrame(0x0a, frame.payload));
          continue;
        }
        if (frame.opcode === 0x02 && isStt) {
          connAudioBytes += frame.payload.length;
          requests.sttAudioBytes += frame.payload.length;

          if (!sentPartial && connAudioBytes >= 6400) {
            sentPartial = true;
            sendWsJson(socket, {
              type: 'transcript',
              transcript: computePartialPrefix(assignedText),
              is_final: false,
            });
          }

          if (connAudioBytes >= 16000 && !sentFinal) {
            if (autoFinalTimer) clearTimeout(autoFinalTimer);
            autoFinalTimer = setTimeout(finalizeSttTurn, 220);
          }
          continue;
        }
        if (frame.opcode === 0x01) {
          const textStr = frame.payload.toString('utf8');
          let msg = {};
          try {
            msg = JSON.parse(textStr);
          } catch {}

          if (isStt) {
            if (msg.type === 'audio.done' || msg.type === 'input_audio_buffer.commit' || msg.done) {
              if (autoFinalTimer) {
                clearTimeout(autoFinalTimer);
                autoFinalTimer = null;
              }
              finalizeSttTurn();
            }
          } else if (isRealtime) {
            if (msg.type === 'session.update') {
              const session = msg.session || {};
              const hasOutputRate = session?.audio?.output?.format?.rate !== undefined;
              requests.realtime.sessionUpdates.push({
                type: session?.type,
                model: session?.model,
                hasOutputRate,
                toolCount: Array.isArray(session?.tools) ? session.tools.length : 0,
              });
              if (hasOutputRate) {
                sendWsJson(socket, {
                  type: 'error',
                  error: { message: 'output format must not include rate' },
                });
                closeWsWithCode(socket, 1008, 'output format must not include rate');
                return;
              }
              sendWsJson(socket, { type: 'session.updated', session });
            } else if (msg.type === 'input_audio_buffer.append') {
              requests.realtime.audioChunks += 1;
              rtAudioChunks += 1;
              if (rtAudioChunks >= 4 && !rtToolSent) {
                rtToolSent = true;
                sendWsJson(socket, {
                  type: 'conversation.item.input_audio_transcription.completed',
                  transcript: takeTranscript(),
                });
                sendWsJson(socket, {
                  type: 'response.function_call_arguments.done',
                  call_id: 'call_el_rt_1',
                  name: 'peek_work_status',
                  arguments: JSON.stringify({ scope: 'all' }),
                });
              }
            } else if (
              msg.type === 'conversation.item.create' &&
              msg.item?.type === 'function_call_output'
            ) {
              requests.realtime.toolOutputs.push({
                callId: msg.item.call_id,
                output: msg.item.output,
              });
            } else if (msg.type === 'response.create' && !rtReplySent) {
              rtReplySent = true;
              const pcmBase64 = Buffer.alloc(2400).toString('base64');
              const replyText =
                (typeof nextPlannerPlan?.reply === 'string' && nextPlannerPlan.reply) ||
                'ElevenLabs Realtime ejecutó peek_work_status correctamente.';
              sendWsJson(socket, {
                type: 'response.output_audio.delta',
                response_id: 'resp_el_1',
                item_id: 'item_el_1',
                output_index: 0,
                content_index: 0,
                delta: pcmBase64,
              });
              sendWsJson(socket, {
                type: 'response.output_audio_transcript.delta',
                response_id: 'resp_el_1',
                item_id: 'item_el_1',
                output_index: 0,
                content_index: 0,
                delta: replyText,
              });
              sendWsJson(socket, {
                type: 'response.output_audio.done',
                response_id: 'resp_el_1',
                item_id: 'item_el_1',
              });
              sendWsJson(socket, {
                type: 'response.output_audio_transcript.done',
                response_id: 'resp_el_1',
                item_id: 'item_el_1',
                transcript: replyText,
              });
              sendWsJson(socket, {
                type: 'response.done',
                response: { id: 'resp_el_1', status: 'completed', output: [] },
              });
            }
          }
        }
      }
    });

    socket.on('close', () => {
      if (autoFinalTimer) clearTimeout(autoFinalTimer);
      openSockets.delete(socket);
    });
    socket.on('error', () => {
      if (autoFinalTimer) clearTimeout(autoFinalTimer);
      openSockets.delete(socket);
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  const baseUrl = `http://127.0.0.1:${port}`;

  return {
    port,
    baseUrl,
    v1BaseUrl: `${baseUrl}/v1`,
    wsV1BaseUrl: `ws://127.0.0.1:${port}/v1`,
    wsElevenLabsRealtimeUrl: `ws://127.0.0.1:${port}/v1/convai/realtime?model=eleven_realtime_v1_mini`,
    requests,
    setNextTranscript(t) {
      nextTranscript = String(t || '');
    },
    queueTranscripts(list) {
      transcriptQueue.push(...list);
    },
    setElevenLabsBehavior(mode) {
      elevenLabsMode = mode;
    },
    setNextPlannerPlan(plan) {
      nextPlannerPlan = plan;
    },
    setPlannerHandler(fn) {
      customPlannerHandler = fn;
    },
    resetRequests() {
      requests.sttWsConnections = 0;
      requests.sttAudioBytes = 0;
      requests.sttHttp.length = 0;
      requests.elevenlabs.length = 0;
      requests.planner.length = 0;
      requests.realtime.connections = 0;
      requests.realtime.headers.length = 0;
      requests.realtime.sessionUpdates.length = 0;
      requests.realtime.audioChunks = 0;
      requests.realtime.toolOutputs.length = 0;
    },
    async close() {
      for (const s of openSockets) {
        try {
          s.destroy();
        } catch {}
      }
      openSockets.clear();
      await new Promise((resolve) => server.close(() => resolve()));
    },
  };
}
