export type SomaliDialect =
  | 'standard'
  | 'northern'
  | 'southern'
  | 'banaadiri';

export type SomaliVoiceId =
  | 'somali-male'
  | 'somali-female'
  | 'somali-young-male'
  | 'somali-mature-female'
  | 'somali-deep'
  | 'somali-soft';

export type VoiceProviderId = 'gemini-tts' | 'elevenlabs' | 'custom-http';

export type ExportMode =
  | 'subtitled-video'
  | 'srt'
  | 'vtt'
  | 'ass'
  | 'bilingual-srt'
  | 'txt'
  | 'dubbed-video'
  | 'dubbed-subtitled-video'
  | 'dubbed-audio';

export type SubtitlePolishMode = 'concise' | 'grammar' | 'natural';

export type ExportQuality = '480p' | '720p' | '1080p' | '4k';

export type ProjectStatus =
  | 'uploaded'
  | 'queued'
  | 'processing'
  | 'completed'
  | 'failed';

export type SubtitlePosition = 'bottom' | 'middle' | 'top';
export type SubtitlePlacement = 'below-video' | 'overlay';

export interface SubtitleStyle {
  fontFamily: string;
  fontSize: number;
  textColor: string;
  backgroundOpacity: number;
  position: SubtitlePosition;
  subtitlePlacement?: SubtitlePlacement;
  bold: boolean;
  outline: boolean;
  showOriginalText?: boolean;
  wordHighlight?: boolean;
}

export interface AudioMixConfig {
  removeOriginalDialogue: boolean;
  dubVolume: number; // 0 to 1.5
  bgVolume: number; // 0 to 1.5
}

export interface SpeakerProfile {
  id: string;
  label: string;
  genderHint: 'male' | 'female' | 'unknown';
  voiceId: SomaliVoiceId;
  lineCount: number;
}

export interface DialogueSegment {
  id: string;
  index: number;
  startSec: number;
  endSec: number;
  speakerId: string;
  speakerLabel: string;
  originalText: string;
  somaliText: string;
  emotion: string;
  dubAudioUrl?: string;
  dubDurationSec?: number;
  dubStatus: 'pending' | 'generating' | 'ready' | 'error';
  dubError?: string;
}

export interface ProcessingStepInfo {
  step: number; // 1 to 8
  totalSteps: number;
  label: string;
  detail: string;
  progress: number; // 0 to 100
}

export interface ExportArtifact {
  id: string;
  mode: ExportMode;
  quality: ExportQuality;
  filename: string;
  url: string;
  sizeBytes: number;
  createdAt: string;
}

export type ProcessingMode = 'subtitles-and-dub' | 'subtitles-only';
export type ProjectSourceType = 'upload' | 'youtube';

export interface StudioUserProfile {
  uid: string;
  email: string;
  displayName: string;
  photoURL?: string;
}

export interface VideoProject {
  id: string;
  ownerId?: string;
  title: string;
  sourceType?: ProjectSourceType;
  youtubeId?: string;
  youtubeUrl?: string;
  thumbnailUrl?: string;
  originalFilename: string;
  videoUrl: string;
  bgAudioUrl?: string;
  mixedDubUrl?: string;
  durationSec: number;
  width: number;
  height: number;
  fps: number;
  fileSizeBytes: number;
  hasAudioStream: boolean;
  detectedLanguage: string;
  dialect: SomaliDialect;
  defaultVoiceId: SomaliVoiceId;
  voiceProvider: VoiceProviderId;
  processingMode?: ProcessingMode;
  status: ProjectStatus;
  processing: ProcessingStepInfo;
  errorMessage?: string;
  speakers: SpeakerProfile[];
  segments: DialogueSegment[];
  subtitleStyle: SubtitleStyle;
  audioMix: AudioMixConfig;
  exports: ExportArtifact[];
  createdAt: string;
  updatedAt: string;
}

export interface VoiceOptionInfo {
  id: SomaliVoiceId;
  name: string;
  somaliTitle: string;
  gender: 'Male' | 'Female' | 'Neutral';
  tone: string;
  description: string;
  geminiVoiceName: string;
  stylePrompt: string;
}

export interface VoiceProviderStatus {
  id: VoiceProviderId;
  name: string;
  configured: boolean;
  supportsSomaliNatively: boolean;
  notes: string;
}

export type GlossaryCategory =
  | 'brand'
  | 'technical'
  | 'name'
  | 'religious'
  | 'general';

export interface GlossaryEntry {
  id: string;
  sourceTerm: string;
  somaliTerm: string;
  category: GlossaryCategory;
  notes?: string;
  caseSensitive?: boolean;
  createdAt: string;
}

export interface AppSettings {
  defaultDialect: SomaliDialect;
  defaultVoiceId: SomaliVoiceId;
  defaultVoiceProvider: VoiceProviderId;
  defaultQuality: ExportQuality;
  defaultSubtitleStyle: SubtitleStyle;
  glossary?: GlossaryEntry[];
}
