import type {
  AppSettings,
  ExportArtifact,
  ExportMode,
  ExportQuality,
  GlossaryCategory,
  GlossaryEntry,
  ProcessingMode,
  SomaliDialect,
  SomaliVoiceId,
  StudioUserProfile,
  SubtitlePolishMode,
  VideoProject,
  VoiceOptionInfo,
  VoiceProviderId,
  VoiceProviderStatus,
} from '../types';

let authTokenProvider: (() => Promise<string | null>) | null = null;
let cachedMediaToken: string | null = null;

export function setAuthTokenProvider(provider: (() => Promise<string | null>) | null): void {
  authTokenProvider = provider;
}

export function setMediaToken(token: string | null): void {
  cachedMediaToken = token;
}

export function withMediaToken(rawUrl?: string): string {
  if (!rawUrl) return '';
  if (!rawUrl.startsWith('/media/')) return rawUrl;
  if (!cachedMediaToken) return rawUrl;
  const sep = rawUrl.includes('?') ? '&' : '?';
  return `${rawUrl}${sep}mt=${encodeURIComponent(cachedMediaToken)}`;
}

async function authFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const headers = new Headers(init?.headers ?? {});
  if (authTokenProvider) {
    const token = await authTokenProvider();
    if (token) {
      headers.set('Authorization', `Bearer ${token}`);
    }
  }
  return fetch(input, { ...init, headers });
}

export async function fetchMediaTokenSession(): Promise<{
  mediaToken: string;
  expiresAt: number;
  user: StudioUserProfile;
}> {
  const res = await authFetch('/api/auth/media-token');
  const data = await parseJson<{
    mediaToken: string;
    expiresAt: number;
    user: StudioUserProfile;
  }>(res);
  setMediaToken(data.mediaToken);
  return data;
}

export const PUBLIC_APP_URL =
  'https://ais-pre-srsw7i2tbye2l6if6h6nrm-805009836739.europe-west2.run.app';

export function getPublicShareUrl(projectId?: string): string {
  const host = typeof window !== 'undefined' ? window.location.hostname : '';
  const isDevHost =
    !host ||
    host.includes('ais-dev-') ||
    host === 'localhost' ||
    host === '127.0.0.1';
  const base = isDevHost ? PUBLIC_APP_URL : window.location.origin;
  return projectId ? `${base}/?project=${encodeURIComponent(projectId)}` : base;
}

export const GLOSSARY_CATEGORIES: Array<{ id: GlossaryCategory; label: string }> = [
  { id: 'brand', label: 'Brand & Product' },
  { id: 'technical', label: 'Technical & IT' },
  { id: 'name', label: 'Character & Person Name' },
  { id: 'religious', label: 'Islamic & Religious' },
  { id: 'general', label: 'General Term' },
];

export const DIALECT_OPTIONS: Array<{
  id: SomaliDialect;
  label: string;
  somaliName: string;
  description: string;
}> = [
  {
    id: 'standard',
    label: 'Standard Somali (Af-Maxaa-tiri)',
    somaliName: 'Af-Maxaa-tiri',
    description: 'Broadcast-standard Somali understood across all Somali regions.',
  },
  {
    id: 'northern',
    label: 'Northern Somali',
    somaliName: 'Af-Waqooyi',
    description: 'Northern phrasing, lexical cadence, and natural expression.',
  },
  {
    id: 'southern',
    label: 'Southern Somali',
    somaliName: 'Af-Koonfur',
    description: 'Warm Southern Somali idioms and rhythmic phrasing.',
  },
  {
    id: 'banaadiri',
    label: 'Banaadiri Somali',
    somaliName: 'Af-Banaadiri',
    description: 'Coastal Banaadiri conversational tone and natural idioms.',
  },
];

export const EMOTION_OPTIONS = [
  'neutral',
  'warm',
  'urgent',
  'happy',
  'calm',
  'dramatic',
  'sad',
];

export function formatTimecode(seconds: number): string {
  const safe = Math.max(0, seconds);
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = Math.floor(safe % 60);
  const tenths = Math.floor((safe - Math.floor(safe)) * 10);
  const pad = (n: number) => String(n).padStart(2, '0');
  if (hrs > 0) return `${hrs}:${pad(mins)}:${pad(secs)}.${tenths}`;
  return `${pad(mins)}:${pad(secs)}.${tenths}`;
}

export function formatDurationCompact(seconds: number): string {
  const safe = Math.max(0, Math.round(seconds));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  if (hrs > 0) return `${hrs}:${pad(mins)}:${pad(secs)}`;
  return `${pad(mins)}:${pad(secs)}`;
}

export function formatBytes(bytes: number): string {
  if (bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const idx = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const val = bytes / 1024 ** idx;
  return `${val >= 100 ? Math.round(val) : val.toFixed(1)} ${units[idx]}`;
}

async function parseJson<T>(res: Response): Promise<T> {
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

export async function fetchProjects(): Promise<VideoProject[]> {
  const res = await authFetch('/api/projects');
  const data = await parseJson<{ projects: VideoProject[] }>(res);
  return data.projects;
}

export async function restoreProjectToServer(project: VideoProject): Promise<VideoProject> {
  const res = await authFetch('/api/projects/restore', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ project }),
  });
  const data = await parseJson<{ project: VideoProject }>(res);
  return data.project;
}

export async function fetchProject(id: string): Promise<VideoProject> {
  const res = await authFetch(`/api/projects/${encodeURIComponent(id)}`);
  const data = await parseJson<{ project: VideoProject }>(res);
  return data.project;
}

export async function deleteProject(id: string): Promise<void> {
  const res = await authFetch(`/api/projects/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
  await parseJson<{ ok: boolean }>(res);
}

export async function clearAllProjects(): Promise<void> {
  const res = await authFetch('/api/projects', {
    method: 'DELETE',
  });
  await parseJson<{ ok: boolean }>(res);
}

export function uploadVideoWithProgress(opts: {
  file: File;
  title: string;
  dialect: SomaliDialect;
  voiceId?: SomaliVoiceId;
  voiceProvider?: VoiceProviderId;
  processingMode?: ProcessingMode;
  onProgress: (pct: number) => void;
}): Promise<VideoProject> {
  return (async () => {
    const token = authTokenProvider ? await authTokenProvider() : null;
    return await new Promise<VideoProject>((resolve, reject) => {
      const form = new FormData();
      form.append('video', opts.file);
      form.append('title', opts.title);
      form.append('dialect', opts.dialect);
      if (opts.voiceId) form.append('voiceId', opts.voiceId);
      if (opts.voiceProvider) form.append('voiceProvider', opts.voiceProvider);
      form.append('processingMode', opts.processingMode ?? 'subtitles-only');

      const xhr = new XMLHttpRequest();
      xhr.open('POST', '/api/projects/upload');
      if (token) {
        xhr.setRequestHeader('Authorization', `Bearer ${token}`);
      }

      xhr.upload.onprogress = (ev) => {
        if (ev.lengthComputable) {
          opts.onProgress(Math.round((ev.loaded / ev.total) * 100));
        }
      };

      xhr.onload = () => {
        try {
          const parsed = JSON.parse(xhr.responseText) as {
            project?: VideoProject;
            error?: string;
          };
          if (xhr.status >= 200 && xhr.status < 300 && parsed.project) {
            resolve(parsed.project);
          } else {
            reject(new Error(parsed.error || `Upload failed (${xhr.status})`));
          }
        } catch {
          reject(new Error('Invalid server response during upload.'));
        }
      };

      xhr.onerror = () => reject(new Error('Network error while uploading video.'));
      xhr.send(form);
    });
  })();
}

export async function importYouTubeProject(opts: {
  url: string;
  title?: string;
  dialect: SomaliDialect;
  voiceId?: SomaliVoiceId;
  voiceProvider?: VoiceProviderId;
  processingMode?: ProcessingMode;
}): Promise<VideoProject> {
  const res = await authFetch('/api/projects/youtube', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ...opts,
      processingMode: opts.processingMode ?? 'subtitles-only',
    }),
  });
  const data = await parseJson<{ project: VideoProject }>(res);
  return data.project;
}

export async function startProjectProcessing(
  projectId: string,
  config?: {
    dialect?: SomaliDialect;
    defaultVoiceId?: SomaliVoiceId;
    voiceProvider?: VoiceProviderId;
    processingMode?: ProcessingMode;
  }
): Promise<VideoProject> {
  const res = await authFetch(`/api/projects/${encodeURIComponent(projectId)}/process`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ...(config ?? {}),
      processingMode: config?.processingMode ?? 'subtitles-only',
    }),
  });
  const data = await parseJson<{ project: VideoProject }>(res);
  return data.project;
}

export async function repairProject(projectId: string): Promise<{
  project: VideoProject;
  action: 'already-running' | 'reprocessed' | 'repaired-audio';
}> {
  const res = await authFetch(`/api/projects/${encodeURIComponent(projectId)}/repair`, {
    method: 'POST',
  });
  return parseJson<{
    project: VideoProject;
    action: 'already-running' | 'reprocessed' | 'repaired-audio';
  }>(res);
}

export async function repairStudioSystem(): Promise<{
  ok: boolean;
  repairedCount: number;
  cleanedArtifacts: number;
  projects: VideoProject[];
}> {
  const res = await authFetch('/api/system/repair', {
    method: 'POST',
  });
  return parseJson<{
    ok: boolean;
    repairedCount: number;
    cleanedArtifacts: number;
    projects: VideoProject[];
  }>(res);
}

export async function patchProject(
  projectId: string,
  patch: Partial<VideoProject>
): Promise<VideoProject> {
  const res = await authFetch(`/api/projects/${encodeURIComponent(projectId)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  });
  const data = await parseJson<{ project: VideoProject }>(res);
  return data.project;
}

export async function retranslateProject(
  projectId: string,
  dialect: SomaliDialect
): Promise<VideoProject> {
  const res = await authFetch(`/api/projects/${encodeURIComponent(projectId)}/retranslate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ dialect }),
  });
  const data = await parseJson<{ project: VideoProject }>(res);
  return data.project;
}

export async function autoSyncSubtitles(
  projectId: string,
  splitLong = true
): Promise<{ project: VideoProject; fixedCount: number; splitCount: number }> {
  const res = await authFetch(`/api/projects/${encodeURIComponent(projectId)}/subtitle-auto-sync`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ splitLong }),
  });
  return parseJson<{ project: VideoProject; fixedCount: number; splitCount: number }>(res);
}

export async function aiPolishSubtitles(
  projectId: string,
  mode: SubtitlePolishMode,
  segmentIds?: string[]
): Promise<{ project: VideoProject; updatedCount: number; mode: SubtitlePolishMode }> {
  const res = await authFetch(`/api/projects/${encodeURIComponent(projectId)}/subtitle-ai-polish`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ mode, segmentIds }),
  });
  return parseJson<{ project: VideoProject; updatedCount: number; mode: SubtitlePolishMode }>(
    res
  );
}

export async function refineSubtitleSegment(
  projectId: string,
  segmentId: string,
  opts?: { instruction?: string; dialect?: SomaliDialect }
): Promise<{ project: VideoProject; segment: VideoProject['segments'][number] }> {
  const res = await authFetch(
    `/api/projects/${encodeURIComponent(projectId)}/segments/${encodeURIComponent(segmentId)}/refine`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(opts ?? {}),
    }
  );
  return parseJson<{ project: VideoProject; segment: VideoProject['segments'][number] }>(res);
}

export async function regenerateSegmentDub(
  projectId: string,
  segmentId: string,
  payload?: { somaliText?: string; voiceId?: SomaliVoiceId; emotion?: string }
): Promise<VideoProject> {
  const res = await authFetch(
    `/api/projects/${encodeURIComponent(projectId)}/segments/${encodeURIComponent(segmentId)}/regenerate`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload ?? {}),
    }
  );
  const data = await parseJson<{ project: VideoProject }>(res);
  return data.project;
}

export async function redubProject(
  projectId: string,
  speakerId?: string
): Promise<VideoProject> {
  const res = await authFetch(`/api/projects/${encodeURIComponent(projectId)}/redub`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ speakerId }),
  });
  const data = await parseJson<{ project: VideoProject }>(res);
  return data.project;
}

export async function remixProjectAudio(
  projectId: string,
  audioMix: VideoProject['audioMix']
): Promise<VideoProject> {
  const res = await authFetch(`/api/projects/${encodeURIComponent(projectId)}/remix`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ audioMix }),
  });
  const data = await parseJson<{ project: VideoProject }>(res);
  return data.project;
}

export async function exportProjectMedia(
  projectId: string,
  mode: ExportMode,
  quality: ExportQuality
): Promise<{ artifact: ExportArtifact; project: VideoProject }> {
  const res = await authFetch(`/api/projects/${encodeURIComponent(projectId)}/export`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ mode, quality }),
  });
  return parseJson<{ artifact: ExportArtifact; project: VideoProject }>(res);
}

export async function fetchVoices(): Promise<{
  voices: VoiceOptionInfo[];
  providers: VoiceProviderStatus[];
}> {
  const res = await authFetch('/api/voices');
  return parseJson<{ voices: VoiceOptionInfo[]; providers: VoiceProviderStatus[] }>(res);
}

export async function previewSomaliVoice(opts: {
  text: string;
  voiceId: SomaliVoiceId;
  dialect: SomaliDialect;
  emotion?: string;
  provider?: VoiceProviderId;
}): Promise<string> {
  const res = await authFetch('/api/voices/preview', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(opts),
  });
  const data = await parseJson<{ mimeType: string; base64Audio: string }>(res);
  return `data:${data.mimeType};base64,${data.base64Audio}`;
}

export async function fetchSettings(): Promise<AppSettings> {
  const res = await authFetch('/api/settings');
  return parseJson<AppSettings>(res);
}

export async function updateSettings(settings: AppSettings): Promise<AppSettings> {
  const res = await authFetch('/api/settings', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(settings),
  });
  return parseJson<AppSettings>(res);
}

export async function fetchGlossary(): Promise<GlossaryEntry[]> {
  const res = await authFetch('/api/glossary');
  const data = await parseJson<{ glossary: GlossaryEntry[] }>(res);
  return data.glossary;
}

export async function saveGlossaryEntry(payload: {
  id?: string;
  sourceTerm: string;
  somaliTerm: string;
  category: GlossaryCategory;
  notes?: string;
  caseSensitive?: boolean;
}): Promise<{ entry: GlossaryEntry; glossary: GlossaryEntry[] }> {
  const res = await authFetch('/api/glossary', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return parseJson<{ entry: GlossaryEntry; glossary: GlossaryEntry[] }>(res);
}

export async function replaceGlossaryEntries(
  entries: Array<Partial<GlossaryEntry>>
): Promise<GlossaryEntry[]> {
  const res = await authFetch('/api/glossary', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ entries }),
  });
  const data = await parseJson<{ glossary: GlossaryEntry[] }>(res);
  return data.glossary;
}

export async function deleteGlossaryEntry(entryId: string): Promise<GlossaryEntry[]> {
  const res = await authFetch(`/api/glossary/${encodeURIComponent(entryId)}`, {
    method: 'DELETE',
  });
  const data = await parseJson<{ ok: boolean; glossary: GlossaryEntry[] }>(res);
  return data.glossary;
}

export async function applyGlossaryToProject(
  projectId: string,
  mode: 'ai' | 'instant'
): Promise<{ project: VideoProject; updatedCount: number; mode: 'ai' | 'instant' }> {
  const res = await authFetch(
    `/api/projects/${encodeURIComponent(projectId)}/apply-glossary`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode }),
    }
  );
  return parseJson<{
    project: VideoProject;
    updatedCount: number;
    mode: 'ai' | 'instant';
  }>(res);
}
