import type { IncomingMessage, ServerResponse } from 'node:http';
import { once } from 'node:events';
import { z } from 'zod';
import { BRAND } from '../../shared/brand.ts';
import { speechDefaults, languages, firstSpeaker, validSpeaker, type SpeechPreferences } from '../../shared/voice.ts';

type Request = IncomingMessage & { body?: unknown };
const schema = z.object({
  text: z.string().trim().min(1).max(1200),
  language: z.enum(languages).optional(),
  speaker: z.string().regex(/^[a-z0-9_]{1,64}$/).optional(),
  pace: z.number().min(.6).max(1.8).optional(),
}).strict();

export function voiceDefaults(): SpeechPreferences {
  const lang = languages.find(l => l === process.env.SARVAM_TTS_LANGUAGE) ?? 'en-IN';
  const pace = Number(process.env.SARVAM_TTS_PACE);
  const speaker = process.env.SARVAM_TTS_SPEAKER?.trim();
  return { ...speechDefaults, sarvamLanguage: lang,
    sarvamSpeaker: speaker && /^[a-z0-9_]{1,64}$/.test(speaker) ? speaker : firstSpeaker(lang),
    sarvamRate: pace >= .6 && pace <= 1.8 ? pace : 1 };
}

// Hosted deployments must explicitly opt in behind an authenticated gateway.
// A reverse proxy must overwrite Host and never forward a public request as loopback.
function trustedOrigin(req: Request) {
  const host = req.headers.host ?? '';
  if (!process.env.VERCEL && /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(host) &&
      ['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? '') &&
      !req.headers['x-forwarded-for'] && !req.headers.forwarded) {
    return (req.socket as {encrypted?: boolean}).encrypted ? 'https://' + host : 'http://' + host;
  }
  const origin = process.env.ZYON_PROTECTED_ORIGIN;
  return origin && origin === 'https://' + host ? origin : null;
}

export function speechStatus(req: Request) {
  return { configured: Boolean(process.env.SARVAM_API_KEY?.trim() && trustedOrigin(req)), defaults: voiceDefaults() };
}

const publicPhrases = new Set<string>([BRAND.camera, BRAND.returning, BRAND.welcome, BRAND.wakeResponse,
  `${BRAND.returningIntroduction} ${BRAND.welcomeChoices}`,
  BRAND.saved, BRAND.confirmMemory, BRAND.nameAnswer, BRAND.identityAnswer, "I'm here.", "Could you say that again?"]);
const cache = new Map<string, Buffer>();
let budget = { until: 0, calls: 0, chars: 0 };
let active = 0;

export async function serveSpeech(req: Request, res: ServerResponse) {
  const fail = (status: number) => {
    if (res.destroyed || res.writableEnded) return;
    if (res.headersSent) return void res.destroy();
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Natural voice unavailable. Use browser speech.' }));
  };
  res.setHeader('Cache-Control','private, no-store, no-transform');
  res.setHeader('X-Content-Type-Options','nosniff');
  if (req.method !== 'POST') return fail(405);
  const origin = trustedOrigin(req);
  if (!origin || req.headers.origin !== origin || req.headers['x-zyon-voice'] !== '1' ||
      (req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin')) return fail(403);
  if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] ?? '')) return fail(415);
  if (Number(req.headers['content-length']) > 8192) return fail(413);
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return fail(400);
  const defaults = voiceDefaults();
  const {text, speaker = defaults.sarvamSpeaker, language = defaults.sarvamLanguage, pace = defaults.sarvamRate} = parsed.data;
  if (!validSpeaker(language, speaker, defaults)) return fail(400);
  const apiKey = process.env.SARVAM_API_KEY?.trim();
  if (!apiKey) return fail(503);
  const defaultPair = language === defaults.sarvamLanguage && speaker === defaults.sarvamSpeaker;
  const model = (defaultPair && process.env.SARVAM_TTS_MODEL?.trim()) ||
    (language === 'te-IN' ? 'bulbul:v3' : 'bulbul:v4-flash');
  const key = publicPhrases.has(text) ? JSON.stringify([text, model, speaker, language, pace]) : null;
  const hit = key && cache.get(key);
  if (hit) {
    res.writeHead(200, { 'Content-Type':'audio/mpeg' });
    res.end(hit);
    return;
  }
  const now = Date.now();
  if (now >= budget.until) budget = {until:now + 60_000, calls:0, chars:0};
  if (active >= 3 || budget.calls >= 40 || budget.chars + text.length > 14000) {
    res.setHeader('Retry-After','15');
    return fail(429);
  }
  active++;
  budget.calls++;
  budget.chars += text.length;
  const abort = new AbortController();
  const cancel = () => abort.abort();
  const timeout = setTimeout(cancel, 30000);
  res.once('close', cancel);
  try {
    const response = await fetch('https://api.sarvam.ai/text-to-speech/stream', {
      method:'POST', redirect:'error', signal:abort.signal,
      headers:{ 'Content-Type':'application/json', 'api-subscription-key':apiKey, Accept:'audio/mpeg' },
      body:JSON.stringify({text:text.replace(/\bzyon\b/gi, BRAND.pronunciation), model, speaker,
        language_code:language, pace, pitch:0, speech_sample_rate:24000, output_audio_codec:'mp3'}),
    });
    if (!response.ok || !response.body || !/^(audio\/(mpeg|mp3)|application\/octet-stream)\b/i.test(response.headers.get('content-type') ?? '')) {
      await response.body?.cancel();
      return fail(response.status === 429 ? 429 : 502);
    }
    const reader = response.body.getReader();
    abort.signal.addEventListener('abort', () => { void reader.cancel().catch(() => {}); }, {once:true});
    const saved: Buffer[] = [];
    let bytes = 0;
    while (!abort.signal.aborted) {
      const {value, done} = await reader.read();
      if (done) break;
      if (!value?.length) continue;
      if (!bytes) {
        res.setHeader('Server-Timing', 'synthesis;dur=' + (Date.now()-now));
        res.setHeader('Content-Type','audio/mpeg');
        res.setHeader('X-Accel-Buffering','no');
      }
      bytes += value.length;
      if (bytes > 5_000_000) throw Error('Audio exceeds limit');
      if (key && bytes <= 512000) saved.push(Buffer.from(value));
      if (!res.write(value)) await once(res, 'drain', {signal:abort.signal});
    }
    if (abort.signal.aborted || bytes < 4) return fail(502);
    if (key && bytes <= 512000) {
      if (cache.size >= 32) cache.delete(cache.keys().next().value!);
      cache.set(key, Buffer.concat(saved));
    }
    res.end();
  } catch {
    fail(abort.signal.aborted ? 504 : 502);
  } finally {
    active--;
    clearTimeout(timeout);
    res.off('close', cancel);
    cancel();
  }
}
