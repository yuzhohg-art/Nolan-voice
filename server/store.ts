import fs from 'node:fs';
import path from 'node:path';
import type {
  AppSettings,
  GlossaryEntry,
  SubtitleStyle,
  VideoProject,
} from '../src/types.ts';

export const ROOT_DIR = process.cwd();
export const DATA_DIR = path.resolve(ROOT_DIR, 'data');
export const UPLOADS_DIR = path.resolve(ROOT_DIR, 'uploads');
export const WORK_DIR = path.resolve(ROOT_DIR, 'work');
export const OUTPUTS_DIR = path.resolve(ROOT_DIR, 'outputs');

const PROJECTS_FILE = path.resolve(DATA_DIR, 'projects.json');
const SETTINGS_FILE = path.resolve(DATA_DIR, 'settings.json');

export const DEFAULT_SUBTITLE_STYLE: SubtitleStyle = {
  fontFamily: 'Plus Jakarta Sans',
  fontSize: 28,
  textColor: '#FFFFFF',
  backgroundOpacity: 0.72,
  position: 'bottom',
  subtitlePlacement: 'below-video',
  bold: true,
  outline: true,
  showOriginalText: true,
  wordHighlight: true,
};

export const DEFAULT_SETTINGS: AppSettings = {
  defaultDialect: 'standard',
  defaultVoiceId: 'somali-male',
  defaultVoiceProvider: 'gemini-tts',
  defaultQuality: '1080p',
  defaultSubtitleStyle: { ...DEFAULT_SUBTITLE_STYLE },
  glossary: [],
};

export function ensureDirectories(): void {
  for (const dir of [DATA_DIR, UPLOADS_DIR, WORK_DIR, OUTPUTS_DIR]) {
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }
}

/**
 * Confinement helper: resolves a filename/path strictly inside baseDir.
 */
export function resolveSafePath(baseDir: string, unsafeRelative: string): string {
  const normalizedBase = path.resolve(baseDir);
  const cleaned = unsafeRelative.replace(/^[/\\]+/, '');
  const resolved = path.resolve(normalizedBase, cleaned);
  if (!resolved.startsWith(normalizedBase + path.sep) && resolved !== normalizedBase) {
    throw new Error('Invalid file path outside permitted storage directory.');
  }
  return resolved;
}

export function validateProjectId(id: string): string {
  if (!/^[a-zA-Z0-9_-]{6,64}$/.test(id)) {
    throw new Error('Invalid project identifier.');
  }
  return id;
}

function readJsonFile<T>(filePath: string, fallback: T): T {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    const raw = fs.readFileSync(filePath, 'utf-8');
    if (!raw.trim()) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function writeJsonAtomic(filePath: string, data: unknown): void {
  ensureDirectories();
  const tmpPath = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf-8');
  fs.renameSync(tmpPath, filePath);
}

let projectsCache: VideoProject[] | null = null;

export function getAllProjects(): VideoProject[] {
  ensureDirectories();
  if (!projectsCache) {
    projectsCache = readJsonFile<VideoProject[]>(PROJECTS_FILE, []);
  }
  return projectsCache;
}

export function getProjectById(id: string): VideoProject | undefined {
  const safeId = validateProjectId(id);
  return getAllProjects().find((p) => p.id === safeId);
}

export function saveProject(project: VideoProject): VideoProject {
  const list = getAllProjects();
  const idx = list.findIndex((p) => p.id === project.id);
  const updated = { ...project, updatedAt: new Date().toISOString() };
  if (idx >= 0) {
    list[idx] = updated;
  } else {
    list.unshift(updated);
  }
  projectsCache = list;
  writeJsonAtomic(PROJECTS_FILE, list);
  return updated;
}

export function updateProject(
  id: string,
  updater: (current: VideoProject) => VideoProject
): VideoProject {
  const safeId = validateProjectId(id);
  const current = getProjectById(safeId);
  if (!current) {
    throw new Error(`Project ${safeId} not found.`);
  }
  const next = updater(current);
  return saveProject(next);
}

export function deleteProjectById(id: string): boolean {
  const safeId = validateProjectId(id);
  const list = getAllProjects();
  const existing = list.find((p) => p.id === safeId);
  if (!existing) return false;

  const filtered = list.filter((p) => p.id !== safeId);
  projectsCache = filtered;
  writeJsonAtomic(PROJECTS_FILE, filtered);

  // Clean up associated directories/files safely
  const projectWorkDir = resolveSafePath(WORK_DIR, safeId);
  const projectOutDir = resolveSafePath(OUTPUTS_DIR, safeId);
  for (const dir of [projectWorkDir, projectOutDir]) {
    if (fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
  if (existing.videoUrl && existing.videoUrl.startsWith('/media/uploads/')) {
    try {
      const uploadedFile = resolveSafePath(UPLOADS_DIR, path.basename(existing.videoUrl));
      if (fs.existsSync(uploadedFile)) {
        fs.rmSync(uploadedFile, { force: true });
      }
    } catch {
      // Ignore cleanup errors
    }
  }
  return true;
}

export function clearAllProjectsAndMedia(): void {
  ensureDirectories();
  projectsCache = [];
  writeJsonAtomic(PROJECTS_FILE, []);
  for (const dir of [UPLOADS_DIR, WORK_DIR, OUTPUTS_DIR]) {
    if (fs.existsSync(dir)) {
      for (const entry of fs.readdirSync(dir)) {
        fs.rmSync(path.join(dir, entry), { recursive: true, force: true });
      }
    }
  }
}

export function getSettings(): AppSettings {
  ensureDirectories();
  const stored = readJsonFile<Partial<AppSettings>>(SETTINGS_FILE, {});
  return {
    ...DEFAULT_SETTINGS,
    ...stored,
    defaultSubtitleStyle: {
      ...DEFAULT_SUBTITLE_STYLE,
      ...(stored.defaultSubtitleStyle || {}),
    },
    glossary: Array.isArray(stored.glossary) ? stored.glossary : [],
  };
}

export function saveSettings(next: AppSettings): AppSettings {
  const normalized: AppSettings = {
    ...next,
    glossary: Array.isArray(next.glossary) ? next.glossary : [],
  };
  writeJsonAtomic(SETTINGS_FILE, normalized);
  return normalized;
}

export function getGlossary(): GlossaryEntry[] {
  return getSettings().glossary ?? [];
}

export function saveGlossary(entries: GlossaryEntry[]): GlossaryEntry[] {
  const current = getSettings();
  const saved = saveSettings({ ...current, glossary: entries });
  return saved.glossary ?? [];
}

