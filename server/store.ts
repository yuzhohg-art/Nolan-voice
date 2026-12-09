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
export const USERS_DATA_DIR = path.resolve(DATA_DIR, 'users');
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
  for (const dir of [DATA_DIR, USERS_DATA_DIR, UPLOADS_DIR, WORK_DIR, OUTPUTS_DIR]) {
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

export function validateUserId(uid: string): string {
  if (!/^[a-zA-Z0-9_-]{4,128}$/.test(uid)) {
    throw new Error('Invalid user identifier.');
  }
  return uid;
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
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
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

export function getProjectsForUser(uid: string): VideoProject[] {
  const safeUid = validateUserId(uid);
  return getAllProjects().filter((p) => p.ownerId === safeUid);
}

export function getProjectById(id: string): VideoProject | undefined {
  const safeId = validateProjectId(id);
  return getAllProjects().find((p) => p.id === safeId);
}

export function getProjectForUser(id: string, uid: string): VideoProject | undefined {
  const safeUid = validateUserId(uid);
  const project = getProjectById(id);
  if (!project || project.ownerId !== safeUid) return undefined;
  return project;
}

export function isUploadOwnedByUser(filename: string, uid: string): boolean {
  const safeUid = validateUserId(uid);
  const target = path.basename(filename);
  return getAllProjects().some(
    (p) =>
      p.ownerId === safeUid &&
      typeof p.videoUrl === 'string' &&
      p.videoUrl.startsWith('/media/uploads/') &&
      path.basename(p.videoUrl) === target
  );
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

function removeProjectArtifacts(existing: VideoProject): void {
  const projectWorkDir = resolveSafePath(WORK_DIR, existing.id);
  const projectOutDir = resolveSafePath(OUTPUTS_DIR, existing.id);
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
}

export function deleteProjectById(id: string): boolean {
  const safeId = validateProjectId(id);
  const list = getAllProjects();
  const existing = list.find((p) => p.id === safeId);
  if (!existing) return false;

  const filtered = list.filter((p) => p.id !== safeId);
  projectsCache = filtered;
  writeJsonAtomic(PROJECTS_FILE, filtered);
  removeProjectArtifacts(existing);
  return true;
}

export function deleteProjectForUser(id: string, uid: string): boolean {
  const safeId = validateProjectId(id);
  const safeUid = validateUserId(uid);
  const existing = getProjectById(safeId);
  if (!existing || existing.ownerId !== safeUid) return false;
  return deleteProjectById(safeId);
}

export function clearUserProjectsAndMedia(uid: string): void {
  const safeUid = validateUserId(uid);
  ensureDirectories();
  const list = getAllProjects();
  const owned = list.filter((p) => p.ownerId === safeUid);
  const remaining = list.filter((p) => p.ownerId !== safeUid);

  projectsCache = remaining;
  writeJsonAtomic(PROJECTS_FILE, remaining);
  for (const proj of owned) {
    removeProjectArtifacts(proj);
  }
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

function getUserSettingsFile(uid?: string): string {
  if (!uid) return SETTINGS_FILE;
  const safeUid = validateUserId(uid);
  return resolveSafePath(USERS_DATA_DIR, path.join(safeUid, 'settings.json'));
}

export function getSettings(uid?: string): AppSettings {
  ensureDirectories();
  const filePath = getUserSettingsFile(uid);
  const stored = readJsonFile<Partial<AppSettings>>(filePath, {});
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

export function saveSettings(next: AppSettings, uid?: string): AppSettings {
  const filePath = getUserSettingsFile(uid);
  const normalized: AppSettings = {
    ...next,
    glossary: Array.isArray(next.glossary) ? next.glossary : [],
  };
  writeJsonAtomic(filePath, normalized);
  return normalized;
}

export function getGlossary(uid?: string): GlossaryEntry[] {
  return getSettings(uid).glossary ?? [];
}

export function saveGlossary(entries: GlossaryEntry[], uid?: string): GlossaryEntry[] {
  const current = getSettings(uid);
  const saved = saveSettings({ ...current, glossary: entries }, uid);
  return saved.glossary ?? [];
}
