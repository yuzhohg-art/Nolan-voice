import { GoogleGenAI } from '@google/genai';
import type {
  SomaliDialect,
  SomaliVoiceId,
  VoiceOptionInfo,
  VoiceProviderId,
  VoiceProviderStatus,
} from '../src/types.ts';

// Dedicated v1beta client for Gemini 3.8 TTS as required by speech_and_audio guidelines
const ttsAi = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  apiVersion: 'v1beta',
  httpOptions: {
    headers: {
      'User-Agent': 'aistudio-build',
    },
  },
});

export const VOICE_OPTIONS: VoiceOptionInfo[] = [
  {
    id: 'somali-male',
    name: 'Somali Male Voice',
    somaliTitle: 'Codka Raga Soomaaliyeed',
    gender: 'Male',
    tone: 'Warm Baritone · Broadcast',
    description: 'Clear, grounded adult Somali male voice suited for documentaries, narration, and lead characters.',
    geminiVoiceName: 'Charon',
    stylePrompt: 'Natural, expressive adult Somali male speaker with warm cadence, authentic Somali vowel clarity, and conversational pacing.',
  },
  {
    id: 'somali-female',
    name: 'Somali Female Voice',
    somaliTitle: 'Codka Haweenka Soomaaliyeed',
    gender: 'Female',
    tone: 'Expressive · Articulated',
    description: 'Bright, natural adult Somali female voice with balanced emotion and crisp pronunciation.',
    geminiVoiceName: 'Kore',
    stylePrompt: 'Natural, expressive adult Somali female speaker with warm human intonation, smooth pacing, and authentic Somali rhythm.',
  },
  {
    id: 'somali-young-male',
    name: 'Somali Young Male Voice',
    somaliTitle: 'Codka Dhallinyarada Wiilasha',
    gender: 'Male',
    tone: 'Energetic · Conversational',
    description: 'Lively young Somali male voice ideal for dialogue, interviews, tutorials, and youth characters.',
    geminiVoiceName: 'Puck',
    stylePrompt: 'Lively, natural young Somali male speaker with dynamic energy and genuine conversational cadence.',
  },
  {
    id: 'somali-mature-female',
    name: 'Somali Mature Female Voice',
    somaliTitle: 'Codka Hooyada / Haweenka Waaweyn',
    gender: 'Female',
    tone: 'Poised · Authoritative',
    description: 'Calm, dignified mature Somali female voice suited for storytelling, news, and senior roles.',
    geminiVoiceName: 'Zephyr',
    stylePrompt: 'Calm, poised mature Somali female speaker with measured wisdom, clear pauses, and dignified warmth.',
  },
  {
    id: 'somali-deep',
    name: 'Somali Deep Voice',
    somaliTitle: 'Codka Qoto-dheer',
    gender: 'Male',
    tone: 'Deep Bass · Cinematic',
    description: 'Rich, deep Somali bass voice crafted for dramatic trailers, cinema narration, and authoritative roles.',
    geminiVoiceName: 'Fenrir',
    stylePrompt: 'Deep, resonant cinematic Somali male bass voice with deliberate dramatic pauses and rich presence.',
  },
  {
    id: 'somali-soft',
    name: 'Somali Soft Voice',
    somaliTitle: 'Codka Jilicsan ee Deggan',
    gender: 'Female',
    tone: 'Gentle · Intimate',
    description: 'Soft-spoken, soothing Somali voice suited for reflective scenes, calm narration, and gentle dialogue.',
    geminiVoiceName: 'Kore',
    stylePrompt: 'Soft-spoken, gentle, soothing Somali speaker with calm breathing, subtle warmth, and unhurried rhythm.',
  },
];

export function getVoiceOption(id: SomaliVoiceId): VoiceOptionInfo {
  return VOICE_OPTIONS.find((v) => v.id === id) ?? VOICE_OPTIONS[0];
}

export function getVoiceProviderStatuses(): VoiceProviderStatus[] {
  return [
    {
      id: 'gemini-tts',
      name: 'Gemini 3.8 Neural Voice Engine',
      configured: Boolean(process.env.GEMINI_API_KEY),
      supportsSomaliNatively: true,
      notes: 'Built-in multilingual neural TTS with emotion & style prompting for Somali dialogue.',
    },
    {
      id: 'elevenlabs',
      name: 'ElevenLabs Multilingual Adapter',
      configured: Boolean(process.env.ELEVENLABS_API_KEY),
      supportsSomaliNatively: false,
      notes: 'Optional adapter (requires ELEVENLABS_API_KEY in server secrets). Note: Somali support depends on selected ElevenLabs model.',
    },
    {
      id: 'custom-http',
      name: 'Custom Somali TTS Endpoint',
      configured: Boolean(process.env.CUSTOM_SOMALI_TTS_URL),
      supportsSomaliNatively: true,
      notes: 'Modular HTTP POST TTS adapter (configured via CUSTOM_SOMALI_TTS_URL) for dedicated Somali voice models.',
    },
  ];
}

const DIALECT_SPEECH_CUE: Record<SomaliDialect, string> = {
  standard:
    'authentic Standard Somali (Af-Maxaa-tiri) with natural Mogadishu/Hargeisa broadcast & cinema intonation, warm expressive phrasing, and genuine Somali rhythm',
  northern:
    'authentic Northern Somali (Af-Waqooyi / Hargeisa-Burco) with characteristic northern Somali melodic pitch contour, brisk storytelling emphasis, and traditional warmth',
  southern:
    'authentic Southern Somali (Af-Koonfur) with warm, soulful melodic inflection and gentle rhythmic conversational flow',
  banaadiri:
    'authentic Banaadiri (Xamar) coastal Somali with lively urban warmth, expressive melodic rises, and friendly conversational charm',
};

const EMOTION_ACTING_CUE: Record<string, string> = {
  warm: 'Perform with heartfelt Somali warmth, affectionate tenderness, smiling tone, and caring human closeness.',
  urgent: 'Perform with intense urgency, heightened pitch energy, brisk breathless momentum, and immediate high-stakes tension.',
  happy: 'Perform with radiant joy, bright celebratory energy, audible smile, and enthusiastic uplifting cadence.',
  sad: 'Perform with genuine sorrow and emotional weight, softer tender breath, aching sincerity, and gentle reflective pauses.',
  dramatic: 'Perform with powerful cinematic gravity, commanding chest resonance, deep conviction, and dramatic emotional emphasis.',
  calm: 'Perform with serene reassuring calm, unhurried steady breathing, peaceful warmth, and composed dignity.',
  neutral: 'Perform with natural, engaging human presence—warm, expressive, and conversational, never flat or robotic.',
};

const SOMALI_PHONETIC_RULES =
  'Speak strictly as a native Somali speaker with authentic Somali Cushitic phonetics: pronounce pharyngeal "c" and "x", uvular "q", retroflex "dh", and "kh" accurately; honor doubled long vowels (aa, ee, ii, oo, uu) vs short vowels; never use English vowel reduction or robotic monotone.';

export interface SynthesizeSpeechParams {
  text: string;
  voiceId: SomaliVoiceId;
  dialect: SomaliDialect;
  emotion?: string;
  provider?: VoiceProviderId;
}

export interface VoiceProvider {
  id: VoiceProviderId;
  synthesize(params: SynthesizeSpeechParams): Promise<Buffer>;
}

export class QuotaExhaustedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'QuotaExhaustedError';
  }
}

function parseGeminiError(err: unknown): {
  status429: boolean;
  isDailyLimit: boolean;
  retryDelayMs: number;
  message: string;
} {
  const raw = err instanceof Error ? err.message : String(err);
  let cleanMsg = raw;
  try {
    const parsed = JSON.parse(raw) as { error?: { message?: string; code?: number; status?: string } };
    if (parsed?.error?.message) {
      cleanMsg = parsed.error.message;
    }
  } catch {
    // Keep raw
  }
  const lower = cleanMsg.toLowerCase();
  const status429 =
    lower.includes('429') ||
    lower.includes('resource_exhausted') ||
    lower.includes('quota exceeded');
  const isDailyLimit =
    lower.includes('per day') ||
    lower.includes('perday') ||
    lower.includes('daily');

  let retryDelayMs = 4500;
  const match = cleanMsg.match(/retry in\s+([\d.]+)s/i);
  if (match) {
    const sec = Number(match[1]);
    if (Number.isFinite(sec) && sec > 0) {
      retryDelayMs = Math.min(18_000, Math.ceil(sec * 1000) + 500);
    }
  }

  return { status429, isDailyLimit, retryDelayMs, message: cleanMsg };
}

class GeminiVoiceProvider implements VoiceProvider {
  id: VoiceProviderId = 'gemini-tts';

  private async callTtsModel(
    model: string,
    text: string,
    styleInstruction: string,
    voiceName: string
  ): Promise<Buffer> {
    const response = await ttsAi.models.generateContent({
      model,
      contents: [
        {
          role: 'user',
          parts: [
            {
              text: text.trim(),
              speechMetadata: {
                style: styleInstruction,
              },
            },
          ],
        },
      ],
      config: {
        responseModalities: ['AUDIO'],
        speechConfig: {
          voiceConfig: {
            prebuiltVoiceConfig: {
              voiceName,
            },
          },
        },
      },
    });

    const base64Audio =
      response.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
    if (!base64Audio) {
      throw new Error('TTS engine returned empty audio data.');
    }
    return Buffer.from(base64Audio, 'base64');
  }

  async synthesize(params: SynthesizeSpeechParams): Promise<Buffer> {
    if (!process.env.GEMINI_API_KEY) {
      throw new Error('GEMINI_API_KEY is not configured in server secrets.');
    }

    const voice = getVoiceOption(params.voiceId);
    const dialectCue = DIALECT_SPEECH_CUE[params.dialect];
    const emotionKey = (params.emotion ?? 'neutral').trim().toLowerCase();
    const emotionCue =
      EMOTION_ACTING_CUE[emotionKey] ??
      `Perform with genuine ${emotionKey} emotion, natural human inflection, and expressive emphasis.`;

    const styleInstruction = `${voice.stylePrompt} Speak in ${dialectCue}. ${SOMALI_PHONETIC_RULES} ${emotionCue} Pause naturally at commas and punctuation so every Somali word sounds vivid, emotional, and alive.`;

    // Use flagship expressive gemini-3.8-flash-tts first for richer Somali emotion & acting,
    // falling back cleanly to gemini-3.8-flash-lite-tts if needed.
    const modelOrder = ['gemini-3.8-flash-tts', 'gemini-3.8-flash-lite-tts'];
    let lastQuotaHit = false;
    let lastErrorMsg = 'TTS synthesis failed.';

    for (const model of modelOrder) {
      try {
        return await this.callTtsModel(
          model,
          params.text,
          styleInstruction,
          voice.geminiVoiceName
        );
      } catch (err) {
        const info = parseGeminiError(err);
        lastErrorMsg = info.message;
        if (
          info.message.includes('API_KEY_INVALID') ||
          info.message.includes('PERMISSION_DENIED')
        ) {
          throw new Error(info.message);
        }

        if (info.status429) {
          lastQuotaHit = true;
          // If it's a short per-minute RPM limit (not daily), pause once and retry same model
          if (!info.isDailyLimit && info.retryDelayMs <= 12_000) {
            await new Promise((r) => setTimeout(r, info.retryDelayMs));
            try {
              return await this.callTtsModel(
                model,
                params.text,
                styleInstruction,
                voice.geminiVoiceName
              );
            } catch (retryErr) {
              const rInfo = parseGeminiError(retryErr);
              lastErrorMsg = rInfo.message;
              if (!rInfo.status429) {
                lastQuotaHit = false;
              }
            }
          }
          continue;
        }

        // Single retry for transient non-quota error
        await new Promise((r) => setTimeout(r, 800));
        try {
          return await this.callTtsModel(
            model,
            params.text,
            styleInstruction,
            voice.geminiVoiceName
          );
        } catch (retryErr) {
          const rInfo = parseGeminiError(retryErr);
          lastErrorMsg = rInfo.message;
          if (rInfo.status429) {
            lastQuotaHit = true;
          }
        }
      }
    }

    if (lastQuotaHit) {
      throw new QuotaExhaustedError(
        'Gemini Free Tier TTS quota reached. Open Settings > Secrets to switch to a billing-enabled API key for higher limits, or use Subtitles Only mode.'
      );
    }
    throw new Error(lastErrorMsg);
  }
}

class ElevenLabsVoiceProvider implements VoiceProvider {
  id: VoiceProviderId = 'elevenlabs';

  async synthesize(params: SynthesizeSpeechParams): Promise<Buffer> {
    const apiKey = process.env.ELEVENLABS_API_KEY;
    if (!apiKey) {
      throw new Error(
        'ElevenLabs adapter is selected, but ELEVENLABS_API_KEY is not set in server environment secrets. Switch to Gemini 3.8 Neural Voice Engine or configure ELEVENLABS_API_KEY.'
      );
    }

    // Honest compatibility check: ElevenLabs does not natively verify Somali language support
    throw new Error(
      `ElevenLabs provider does not verify native Somali pronunciation for "${params.voiceId}". Use Gemini 3.8 Neural Voice Engine or a dedicated Custom Somali TTS Endpoint.`
    );
  }
}

class CustomHttpVoiceProvider implements VoiceProvider {
  id: VoiceProviderId = 'custom-http';

  async synthesize(params: SynthesizeSpeechParams): Promise<Buffer> {
    const endpoint = process.env.CUSTOM_SOMALI_TTS_URL;
    if (!endpoint) {
      throw new Error(
        'Custom Somali TTS Endpoint is selected, but CUSTOM_SOMALI_TTS_URL is not configured in server secrets.'
      );
    }

    let parsed: URL;
    try {
      parsed = new URL(endpoint);
    } catch {
      throw new Error('CUSTOM_SOMALI_TTS_URL is not a valid URL.');
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      throw new Error('CUSTOM_SOMALI_TTS_URL must use http or https.');
    }

    const res = await fetch(parsed.toString(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: params.text,
        voiceId: params.voiceId,
        dialect: params.dialect,
        emotion: params.emotion ?? 'neutral',
      }),
    });

    if (!res.ok) {
      throw new Error(`Custom Somali TTS endpoint failed with HTTP ${res.status}.`);
    }

    const arr = await res.arrayBuffer();
    return Buffer.from(arr);
  }
}

const PROVIDERS: Record<VoiceProviderId, VoiceProvider> = {
  'gemini-tts': new GeminiVoiceProvider(),
  elevenlabs: new ElevenLabsVoiceProvider(),
  'custom-http': new CustomHttpVoiceProvider(),
};

export async function synthesizeSomaliVoice(params: SynthesizeSpeechParams): Promise<Buffer> {
  const providerId: VoiceProviderId = params.provider ?? 'gemini-tts';
  const provider = PROVIDERS[providerId] ?? PROVIDERS['gemini-tts'];
  return provider.synthesize(params);
}
