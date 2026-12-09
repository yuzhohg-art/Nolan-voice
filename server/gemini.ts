import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import fs from 'node:fs';
import type { GlossaryEntry, SomaliDialect, SubtitlePolishMode } from '../src/types.ts';
import type { YouTubeCaptionCue } from './youtube.ts';

const betaAi = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  apiVersion: 'v1beta',
  httpOptions: {
    headers: {
      'User-Agent': 'aistudio-build',
    },
  },
});

const DIALECT_INSTRUCTIONS: Record<SomaliDialect, string> = {
  standard:
    'Authentic Standard Somali (Af-Maxaa-tiri): Write rich, idiomatic, heartfelt spoken Somali used by native Somali voice actors and storytellers. Never translate word-for-word; use genuine Somali grammar, double vowels (aa, ee, ii, oo, uu), natural emotional exclamations, and expressive punctuation (!, ..., ,).',
  northern:
    'Authentic Northern Somali (Af-Waqooyi / Hargeisa-Burco): Use natural Northern Somali vocabulary, idioms, and conversational rhythm with accurate Somali double-vowel spelling and expressive spoken punctuation.',
  southern:
    'Authentic Southern Somali (Af-Koonfur): Use warm, melodic Southern Somali idioms and natural everyday phrasing with accurate Somali orthography and expressive spoken cadence.',
  banaadiri:
    'Authentic Banaadiri (Xamar) Somali: Use lively coastal Banaadiri conversational warmth, authentic Xamar idioms, natural Somali orthography, and emotionally expressive phrasing.',
};

function buildGlossaryPromptBlock(glossary?: GlossaryEntry[]): string {
  if (!glossary || glossary.length === 0) return '';
  const valid = glossary
    .filter((g) => g.sourceTerm.trim() && g.somaliTerm.trim())
    .slice(0, 200);
  if (valid.length === 0) return '';

  const lines = valid.map((g) => {
    const note = g.notes?.trim() ? ` (Note: ${g.notes.trim()})` : '';
    const caseNote = g.caseSensitive ? ' [exact case]' : '';
    return `- "${g.sourceTerm.trim()}" => "${g.somaliTerm.trim()}" [${g.category}]${caseNote}${note}`;
  });

  return `\nCUSTOM GLOSSARY / MANDATORY TERMINOLOGY (whenever any of these source terms or concepts appear, you MUST use the specified Somali translation or exact brand spelling):\n${lines.join('\n')}\n`;
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function segmentMatchesGlossary(
  originalText: string,
  somaliText: string,
  glossary: GlossaryEntry[]
): boolean {
  for (const entry of glossary) {
    const term = entry.sourceTerm.trim();
    if (!term) continue;
    const flags = entry.caseSensitive ? '' : 'i';
    const regex = new RegExp(`(?<!\\p{L})${escapeRegExp(term)}(?!\\p{L})`, `${flags}u`);
    if (regex.test(originalText) || regex.test(somaliText)) {
      return true;
    }
  }
  return false;
}

export function applyGlossaryInstantToText(
  text: string,
  glossary: GlossaryEntry[]
): string {
  let out = text;
  const sorted = [...glossary]
    .filter((g) => g.sourceTerm.trim() && g.somaliTerm.trim())
    .sort((a, b) => b.sourceTerm.length - a.sourceTerm.length);

  for (const entry of sorted) {
    const term = entry.sourceTerm.trim();
    const replacement = entry.somaliTerm.trim();
    const flags = entry.caseSensitive ? 'g' : 'gi';
    const regex = new RegExp(`(?<!\\p{L})${escapeRegExp(term)}(?!\\p{L})`, `${flags}u`);
    out = out.replace(regex, replacement);
  }
  return out;
}

export interface AnalyzedSegmentRaw {
  startSec: number;
  endSec: number;
  speakerLabel: string;
  genderHint: 'male' | 'female' | 'unknown';
  originalText: string;
  somaliText: string;
  emotion: string;
}

export interface ChunkAnalysisResult {
  detectedLanguage: string;
  videoDurationSec?: number;
  segments: AnalyzedSegmentRaw[];
}

function isHighDemandOrTransientError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return (
    msg.includes('500') ||
    msg.includes('502') ||
    msg.includes('503') ||
    msg.includes('504') ||
    msg.includes('UNAVAILABLE') ||
    msg.includes('INTERNAL') ||
    msg.includes('Deadline') ||
    msg.includes('high demand') ||
    msg.includes('overloaded') ||
    msg.includes('temporarily') ||
    msg.includes('429') ||
    msg.includes('RESOURCE_EXHAUSTED') ||
    msg.includes('ECONNRESET') ||
    msg.includes('ETIMEDOUT') ||
    msg.includes('fetch failed')
  );
}

function safeParseJson<T>(rawText: string | undefined, fallback: T): T {
  const cleaned = (rawText ?? '')
    .trim()
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/```\s*$/i, '')
    .trim();
  if (!cleaned) return fallback;
  try {
    return JSON.parse(cleaned) as T;
  } catch {
    const firstBrace = cleaned.indexOf('{');
    const firstBracket = cleaned.indexOf('[');
    const startIdx =
      firstBrace >= 0 && (firstBracket < 0 || firstBrace < firstBracket)
        ? firstBrace
        : firstBracket;
    const endIdx =
      startIdx === firstBrace ? cleaned.lastIndexOf('}') : cleaned.lastIndexOf(']');
    if (startIdx >= 0 && endIdx > startIdx) {
      try {
        return JSON.parse(cleaned.slice(startIdx, endIdx + 1)) as T;
      } catch {
        return fallback;
      }
    }
    return fallback;
  }
}

async function withRetry<T>(fn: () => Promise<T>, retries = 3): Promise<T> {
  let lastErr: unknown;
  for (let i = 0; i <= retries; i++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      const msg = err instanceof Error ? err.message : String(err);
      if (
        msg.includes('API_KEY_INVALID') ||
        msg.includes('PERMISSION_DENIED') ||
        msg.includes('NOT_FOUND') ||
        msg.includes('404') ||
        msg.includes('INVALID_ARGUMENT')
      ) {
        throw err;
      }
      if (i < retries) {
        const delayMs = isHighDemandOrTransientError(err) ? 2000 * (i + 1) : 900 * (i + 1);
        await new Promise((r) => setTimeout(r, delayMs));
      }
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('Gemini API call failed.');
}

async function generateWithFallback(opts: {
  contents: Parameters<typeof betaAi.models.generateContent>[0]['contents'];
  responseMimeType?: string;
  responseSchema?: object;
}) {
  const callModel = async (model: string, useThinkingLow: boolean) => {
    return betaAi.models.generateContent({
      model,
      contents: opts.contents,
      config: {
        ...(useThinkingLow ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } } : {}),
        ...(opts.responseMimeType ? { responseMimeType: opts.responseMimeType } : {}),
        ...(opts.responseSchema ? { responseSchema: opts.responseSchema } : {}),
      },
    });
  };

  try {
    return await withRetry(() => callModel('gemini-4-hydrogen', true), 2);
  } catch (primaryErr) {
    if (isHighDemandOrTransientError(primaryErr)) {
      // Automatic fallback to gemini-3.1-flash-lite during transient demand spikes
      return await withRetry(() => callModel('gemini-3.1-flash-lite', false), 2);
    }
    throw primaryErr;
  }
}

const SEGMENT_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    detectedLanguage: {
      type: Type.STRING,
      description: 'Detected spoken language name in English (e.g. English, Arabic).',
    },
    videoDurationSec: {
      type: Type.NUMBER,
      description: 'Total duration of the full video in seconds if requested, otherwise 0.',
    },
    segments: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          startSec: { type: Type.NUMBER },
          endSec: { type: Type.NUMBER },
          speakerLabel: { type: Type.STRING },
          genderHint: { type: Type.STRING },
          originalText: { type: Type.STRING },
          somaliText: { type: Type.STRING },
          emotion: { type: Type.STRING },
        },
        required: [
          'startSec',
          'endSec',
          'speakerLabel',
          'genderHint',
          'originalText',
          'somaliText',
          'emotion',
        ],
      },
    },
  },
  required: ['detectedLanguage', 'segments'],
};

function normalizeSegments(
  rawSegments: Array<{
    startSec: number;
    endSec: number;
    speakerLabel: string;
    genderHint: string;
    originalText: string;
    somaliText: string;
    emotion: string;
  }>,
  windowDurationSec: number,
  windowStartOffsetSec = 0
): AnalyzedSegmentRaw[] {
  return rawSegments
    .filter((s) => s.somaliText?.trim() && s.originalText?.trim())
    .map((s) => {
      let rawStart = Number(s.startSec) || 0;
      let rawEnd = Number(s.endSec) || rawStart + 2;

      // If model emitted absolute movie timestamps instead of window-relative offsets, normalize to window-relative
      if (
        windowStartOffsetSec > 20 &&
        rawStart >= windowStartOffsetSec - 2 &&
        rawStart <= windowStartOffsetSec + windowDurationSec + 5
      ) {
        rawStart -= windowStartOffsetSec;
        rawEnd -= windowStartOffsetSec;
      }

      const start = Math.max(0, Math.min(windowDurationSec - 0.2, rawStart));
      const end = Math.max(start + 0.4, Math.min(windowDurationSec, rawEnd));
      const g = s.genderHint?.toLowerCase();
      const genderHint: 'male' | 'female' | 'unknown' =
        g === 'male' ? 'male' : g === 'female' ? 'female' : 'unknown';

      return {
        startSec: Math.round(start * 100) / 100,
        endSec: Math.round(end * 100) / 100,
        speakerLabel: s.speakerLabel?.trim() || 'Speaker 1',
        genderHint,
        originalText: s.originalText.trim(),
        somaliText: s.somaliText.trim(),
        emotion: s.emotion?.trim().toLowerCase() || 'neutral',
      };
    });
}

export async function analyzeAndTranslateAudioChunk(opts: {
  mp3Path: string;
  chunkDurationSec: number;
  dialect: SomaliDialect;
  previousTranscriptHint?: string;
  glossary?: GlossaryEntry[];
}): Promise<ChunkAnalysisResult> {
  if (!process.env.GEMINI_API_KEY) {
    throw new Error('GEMINI_API_KEY is not configured in server secrets.');
  }

  const audioBytes = fs.readFileSync(opts.mp3Path);
  const base64Audio = audioBytes.toString('base64');
  const audioPart = {
    inlineData: {
      mimeType: 'audio/mp3',
      data: base64Audio,
    },
  };

  const transcribePrompt =
    'Transcribe ALL human speech, narration, lectures, Quranic recitation (in accurate Arabic script), poetry, and vocals heard in this audio—even if accompanied by loud background music, reverb, sound effects, or melodic recitation tone. Do NOT skip melodic Quran recitation or speech behind music. Only respond with "[NO_SPEECH]" if there is strictly zero human voice anywhere in the audio.';

  let rawTranscript = '';
  try {
    rawTranscript = await withRetry(async () => {
      const res = await betaAi.models.generateContent({
        model: 'gemini-3.5-transcribe',
        contents: {
          parts: [audioPart, { text: transcribePrompt }],
        },
      });
      return (res.text ?? '').trim();
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes('NOT_FOUND') || msg.includes('404') || msg.includes('not found')) {
      const res = await generateWithFallback({
        contents: {
          parts: [audioPart, { text: transcribePrompt }],
        },
      });
      rawTranscript = (res.text ?? '').trim();
    } else if (!isHighDemandOrTransientError(err)) {
      throw err;
    }
  }

  // Note: If gemini-3.5-transcribe returns "[NO_SPEECH]" or empty (which can happen on melodic Quran recitation
  // or speech mixed with loud music), DO NOT give up early—let the multimodal model listen directly to the audio.
  const hasAsrText = Boolean(rawTranscript && rawTranscript !== '[NO_SPEECH]');
  const asrReferenceBlock = hasAsrText
    ? `Verbatim ASR transcript for reference:\n"""\n${rawTranscript}\n"""\n`
    : 'ASR pre-pass was uncertain (audio may contain melodic Quranic recitation, Arabic, or speech layered over loud music). Listen directly and carefully to the attached audio track itself.\n';

  const dialectRule = DIALECT_INSTRUCTIONS[opts.dialect];
  const contextLine = opts.previousTranscriptHint
    ? `Previous context from earlier in the video: "${opts.previousTranscriptHint}"\n`
    : '';
  const glossaryBlock = buildGlossaryPromptBlock(opts.glossary);

  const structuredPrompt = `You are an expert audiovisual translator, Quranic/Arabic specialist, speaker diarizer, and Somali dubbing director.
Listen carefully to the attached audio (duration: ${opts.chunkDurationSec.toFixed(2)} seconds).
${asrReferenceBlock}${contextLine}${glossaryBlock}
Your tasks:
1. Detect the primary spoken or recited language (e.g. "Arabic (Quran)", "Arabic", "English", "Turkish", "French", "Somali", etc.). Only return empty segments if there is genuinely zero human speech, narration, or recitation anywhere in the audio.
2. Extract ALL spoken dialogue, narration, voiceovers, and Quranic recitation—including vocals layered beneath loud background music, drums, ambient sound, or echo.
   - Break them into natural, well-paced subtitle/dubbing segments (typically 1.5 to 7.0 seconds each) with accurate startSec and endSec timestamps between 0 and ${opts.chunkDurationSec.toFixed(2)}.
3. Identify distinct speakers/reciters consistently ("Speaker 1", "Speaker 2", or "Reciter" for Quran) and estimate their genderHint ("male", "female", or "unknown").
4. Write accurate originalText with clean punctuation (use proper Arabic script for Arabic / Quranic verses).
5. Translate each segment into deeply natural, idiomatic, emotionally expressive spoken Somali following ${dialectRule}.
   - NEVER use stiff literal word-for-word translation; write how a real native Somali speaker/voice actor naturally expresses that emotion aloud (with accurate Somali orthography and punctuation like "!", "...", "," to guide emotional voice delivery).
   - For Quranic verses or Islamic recitation, provide a faithful, respectful, accurate Somali meaning translation (Tafsiir/macne sugan).
   - Keep Somali sentence length natural so a Somali voice actor can speak it comfortably with feeling within the segment's time window.
6. Tag each segment's emotional tone ("neutral", "warm", "urgent", "happy", "sad", "dramatic", or "calm").

Return JSON matching the schema.`;

  const res = await generateWithFallback({
    contents: {
      parts: [audioPart, { text: structuredPrompt }],
    },
    responseMimeType: 'application/json',
    responseSchema: SEGMENT_SCHEMA,
  });

  const analysis = safeParseJson<{
    detectedLanguage?: string;
    segments?: Array<{
      startSec: number;
      endSec: number;
      speakerLabel: string;
      genderHint: string;
      originalText: string;
      somaliText: string;
      emotion: string;
    }>;
  }>(res.text, {});

  return {
    detectedLanguage: analysis.detectedLanguage?.trim() || 'Detected Speech',
    segments: normalizeSegments(analysis.segments ?? [], opts.chunkDurationSec, 0),
  };
}

/**
 * Analyzes a time slice of a YouTube video using Gemini native YouTube fileUri + videoMetadata offsets.
 */
export async function analyzeAndTranslateYouTubeWindow(opts: {
  youtubeUrl: string;
  startSec: number;
  endSec: number;
  dialect: SomaliDialect;
  previousTranscriptHint?: string;
  detectDuration?: boolean;
  glossary?: GlossaryEntry[];
}): Promise<ChunkAnalysisResult> {
  if (!process.env.GEMINI_API_KEY) {
    throw new Error('GEMINI_API_KEY is not configured in server secrets.');
  }

  const windowDur = Math.max(5, opts.endSec - opts.startSec);
  const dialectRule = DIALECT_INSTRUCTIONS[opts.dialect];
  const contextLine = opts.previousTranscriptHint
    ? `Previous context from earlier in the video: "${opts.previousTranscriptHint}"\n`
    : '';
  const glossaryBlock = buildGlossaryPromptBlock(opts.glossary);
  const durationInstruction = opts.detectDuration
    ? '0. Also estimate the full video total duration in seconds as videoDurationSec (or 0 if unknown).\n'
    : '';

  const prompt = `You are an expert audiovisual translator, Quranic/Arabic specialist, speaker diarizer, and Somali dubbing director.
Analyze ONLY the video window from ${opts.startSec}s to ${opts.endSec}s (window length: ${windowDur.toFixed(1)} seconds).
${contextLine}${glossaryBlock}
Your tasks:
${durationInstruction}1. Detect the primary spoken or recited language (e.g. "Arabic (Quran)", "Arabic", "English", "Turkish", "Hindi", etc.). Listen carefully to ALL human speech, narration, voiceovers, lectures, and Quranic recitation—even when accompanied by loud background music, reverb, or sound effects. Only return empty segments if there is genuinely zero spoken or recited human voice in this window.
2. Transcribe every spoken sentence or recited verse in this window (in accurate original script such as Arabic for Quran/Arabic) and break it into well-paced subtitle/dubbing segments (1.5 to 7.0 seconds each) with startSec and endSec in seconds RELATIVE to the start of this window (between 0 and ${windowDur.toFixed(1)}).
3. Identify distinct speakers/reciters consistently ("Speaker 1", "Speaker 2", or "Reciter") and estimate genderHint ("male", "female", or "unknown").
4. Translate each segment into deeply natural, idiomatic, emotionally expressive spoken Somali following ${dialectRule}. Never use robotic word-for-word translation; capture real Somali emotion and natural punctuation ("!", "...", ",") for voice acting. For Quranic recitation, provide a faithful, respectful, accurate Somali meaning translation.
5. Tag each segment's emotional tone ("neutral", "warm", "urgent", "happy", "sad", "dramatic", or "calm").

Return JSON matching the schema.`;

  const res = await generateWithFallback({
    contents: {
      parts: [
        {
          fileData: { fileUri: opts.youtubeUrl },
          videoMetadata: {
            startOffset: `${Math.floor(opts.startSec)}s`,
            endOffset: `${Math.ceil(opts.endSec)}s`,
            fps: 0.5,
          },
        },
        { text: prompt },
      ],
    },
    responseMimeType: 'application/json',
    responseSchema: SEGMENT_SCHEMA,
  });

  const analysis = safeParseJson<{
    detectedLanguage?: string;
    videoDurationSec?: number;
    segments?: Array<{
      startSec: number;
      endSec: number;
      speakerLabel: string;
      genderHint: string;
      originalText: string;
      somaliText: string;
      emotion: string;
    }>;
  }>(res.text, {});

  const reportedDuration = Number(analysis.videoDurationSec);
  return {
    detectedLanguage: analysis.detectedLanguage?.trim() || 'Detected Speech',
    videoDurationSec:
      Number.isFinite(reportedDuration) && reportedDuration > 0
        ? Math.round(reportedDuration)
        : undefined,
    segments: normalizeSegments(analysis.segments ?? [], windowDur, opts.startSec),
  };
}

/**
 * Fallback/hybrid translator for YouTube videos with caption tracks when direct YouTube media inspection
 * is unavailable or restricted. Groups raw cues into natural dialogue lines and translates to Somali.
 */
export async function translateYouTubeCaptionsWindow(opts: {
  cues: YouTubeCaptionCue[];
  windowStartSec: number;
  windowDurationSec: number;
  dialect: SomaliDialect;
  languageHint?: string;
  glossary?: GlossaryEntry[];
}): Promise<ChunkAnalysisResult> {
  if (!process.env.GEMINI_API_KEY) {
    throw new Error('GEMINI_API_KEY is not configured in server secrets.');
  }
  if (opts.cues.length === 0) {
    return { detectedLanguage: 'No speech detected', segments: [] };
  }

  const relativeCues = opts.cues.map((c) => ({
    startSec: Math.max(0, Math.round((c.startSec - opts.windowStartSec) * 100) / 100),
    endSec: Math.max(0.4, Math.round((c.endSec - opts.windowStartSec) * 100) / 100),
    text: c.text,
  }));

  const dialectRule = DIALECT_INSTRUCTIONS[opts.dialect];
  const glossaryBlock = buildGlossaryPromptBlock(opts.glossary);
  const prompt = `You are an expert audiovisual translator and Somali dubbing director.
Below are timecoded caption cues from a video segment (language hint: ${opts.languageHint ?? 'unknown'}, window duration: ${opts.windowDurationSec.toFixed(1)}s).
${glossaryBlock}
Merge fragmented short caption fragments into complete, natural spoken sentences when appropriate, keeping startSec and endSec strictly within [0, ${opts.windowDurationSec.toFixed(1)}].
Infer distinct speakers ("Speaker 1", "Speaker 2", ...) and genderHint ("male", "female", "unknown") from dialogue context.
Translate each sentence into deeply natural, idiomatic, emotionally expressive spoken Somali following ${dialectRule} (avoid stiff word-for-word translation, use accurate Somali double-vowel spelling and expressive punctuation), and tag emotional tone ("neutral", "warm", "urgent", "happy", "sad", "dramatic", or "calm").

Caption cues JSON:
${JSON.stringify(relativeCues)}`;

  const res = await generateWithFallback({
    contents: prompt,
    responseMimeType: 'application/json',
    responseSchema: SEGMENT_SCHEMA,
  });

  const analysis = safeParseJson<{
    detectedLanguage?: string;
    segments?: Array<{
      startSec: number;
      endSec: number;
      speakerLabel: string;
      genderHint: string;
      originalText: string;
      somaliText: string;
      emotion: string;
    }>;
  }>(res.text, {});

  return {
    detectedLanguage: analysis.detectedLanguage?.trim() || opts.languageHint || 'Detected Speech',
    segments: normalizeSegments(analysis.segments ?? [], opts.windowDurationSec, 0),
  };
}

export async function retranslateLinesToSomali(opts: {
  lines: Array<{ id: string; originalText: string; speakerLabel: string; currentSomali: string }>;
  dialect: SomaliDialect;
  glossary?: GlossaryEntry[];
}): Promise<Array<{ id: string; somaliText: string }>> {
  if (!process.env.GEMINI_API_KEY) {
    throw new Error('GEMINI_API_KEY is not configured in server secrets.');
  }
  if (opts.lines.length === 0) return [];

  const dialectRule = DIALECT_INSTRUCTIONS[opts.dialect];
  const glossaryBlock = buildGlossaryPromptBlock(opts.glossary);
  const BATCH_SIZE = 75;
  const allResults: Array<{ id: string; somaliText: string }> = [];

  for (let i = 0; i < opts.lines.length; i += BATCH_SIZE) {
    const batch = opts.lines.slice(i, i + BATCH_SIZE);
    const prompt = `Translate and refine the following dialogue lines into deeply natural, authentic, emotionally expressive spoken Somali using ${dialectRule}.
${glossaryBlock}
Avoid stiff literal translations—rewrite each line the way a talented native Somali voice actor naturally speaks it with feeling, proper Somali spelling, and expressive punctuation ("!", "...", ","), while staying concise for dubbing synchronization.

Input lines JSON:
${JSON.stringify(batch)}
`;

    const res = await generateWithFallback({
      contents: prompt,
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            id: { type: Type.STRING },
            somaliText: { type: Type.STRING },
          },
          required: ['id', 'somaliText'],
        },
      },
    });
    const response = safeParseJson<Array<{
      id: string;
      somaliText: string;
    }>>(res.text, []);

    allResults.push(...response);
  }

  return allResults;
}

export async function polishSubtitleLines(opts: {
  lines: Array<{
    id: string;
    originalText: string;
    currentSomali: string;
    durationSec: number;
  }>;
  dialect: SomaliDialect;
  mode: SubtitlePolishMode;
  glossary?: GlossaryEntry[];
}): Promise<Array<{ id: string; somaliText: string }>> {
  if (!process.env.GEMINI_API_KEY) {
    throw new Error('GEMINI_API_KEY is not configured in server secrets.');
  }
  if (opts.lines.length === 0) return [];

  const dialectRule = DIALECT_INSTRUCTIONS[opts.dialect];
  const glossaryBlock = buildGlossaryPromptBlock(opts.glossary);

  const modeInstruction =
    opts.mode === 'concise'
      ? 'SUBTITLE READING-SPEED MODE: Condense each Somali subtitle so viewers can read it comfortably inside its durationSec (aim for <= 18 characters per second and <= 80 total characters, keeping a crisp 1-2 line rhythm) while preserving the exact meaning, tone, and any Glossary terms.'
      : opts.mode === 'grammar'
      ? 'SOMALI ORTHOGRAPHY & GRAMMAR MODE: Fix Somali spelling strictly—correct doubled vowels (aa, ee, ii, oo, uu), proper Somali consonants (dh, kh, c, x, q), clear punctuation, and clean phrasing without omitting meaning.'
      : 'NATURAL IDIOMATIC SOMALI MODE: Upgrade stiff or literal phrasing into smooth, natural, vivid Somali subtitles matching the chosen dialect and preserving all Glossary terms.';

  const BATCH_SIZE = 70;
  const results: Array<{ id: string; somaliText: string }> = [];

  for (let i = 0; i < opts.lines.length; i += BATCH_SIZE) {
    const batch = opts.lines.slice(i, i + BATCH_SIZE);
    const prompt = `You are a master Somali audiovisual subtitle editor.
Dialect guide: ${dialectRule}
Task: ${modeInstruction}
${glossaryBlock}
Return JSON array of { id, somaliText } for every input line. Keep IDs identical.

Lines JSON:
${JSON.stringify(batch)}`;

    const res = await generateWithFallback({
      contents: prompt,
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            id: { type: Type.STRING },
            somaliText: { type: Type.STRING },
          },
          required: ['id', 'somaliText'],
        },
      },
    });

    const parsed = safeParseJson<Array<{
      id: string;
      somaliText: string;
    }>>(res.text, []);
    results.push(...parsed);
  }

  return results;
}

export async function refineSingleSubtitleLine(opts: {
  originalText: string;
  currentSomali: string;
  speakerLabel: string;
  durationSec: number;
  contextBefore?: string;
  contextAfter?: string;
  dialect: SomaliDialect;
  instruction?: string;
  glossary?: GlossaryEntry[];
}): Promise<string> {
  if (!process.env.GEMINI_API_KEY) {
    throw new Error('GEMINI_API_KEY is not configured in server secrets.');
  }

  const dialectRule = DIALECT_INSTRUCTIONS[opts.dialect];
  const glossaryBlock = buildGlossaryPromptBlock(opts.glossary);
  const userGoal = opts.instruction?.trim()
    ? `Specific editor instruction: ${opts.instruction.trim()}`
    : 'Make this Somali subtitle natural, accurate to the original line, properly spelled (with accurate Somali double vowels), and easy to read within the cue window.';

  const prompt = `You are a senior Somali subtitle editor.
Dialect: ${dialectRule}
${glossaryBlock}
${userGoal}

Context before: "${opts.contextBefore ?? ''}"
Original dialogue (${opts.speakerLabel}, ${opts.durationSec.toFixed(1)}s): "${opts.originalText}"
Current Somali subtitle: "${opts.currentSomali}"
Context after: "${opts.contextAfter ?? ''}"

Return ONLY JSON with { "somaliText": "..." }.`;

  const res = await generateWithFallback({
    contents: prompt,
    responseMimeType: 'application/json',
    responseSchema: {
      type: Type.OBJECT,
      properties: {
        somaliText: { type: Type.STRING },
      },
      required: ['somaliText'],
    },
  });

  const parsed = safeParseJson<{ somaliText?: string }>(res.text, {});
  return (parsed.somaliText ?? opts.currentSomali).trim() || opts.currentSomali;
}

