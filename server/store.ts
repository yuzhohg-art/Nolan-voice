import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  AppSettings,
  GlossaryEntry,
  SubtitleStyle,
  UserPresenceRecord,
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
const PRESENCE_FILE = path.resolve(DATA_DIR, 'presence.json');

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
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${crypto.randomBytes(3).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf-8');
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    if (fs.existsSync(tmpPath)) {
      try {
        fs.rmSync(tmpPath, { force: true });
      } catch {
        // Ignore cleanup failure
      }
    }
    throw err;
  }
}

export function getAvailableDiskBytes(): number | null {
  try {
    const stat = fs.statfsSync(ROOT_DIR);
    return Number(stat.bavail) * Number(stat.bsize);
  } catch {
    return null;
  }
}

/**
 * Keeps only the most recent N bulky MP4 video exports per project on disk while preserving
 * all lightweight subtitle files (.srt, .vtt, .ass, .txt) and audio tracks.
 */
export function pruneOldProjectVideoExports(projectId: string, maxVideoExports = 2): number {
  const safeId = validateProjectId(projectId);
  const outDir = resolveSafePath(OUTPUTS_DIR, safeId);
  if (!fs.existsSync(outDir)) return 0;

  let removed = 0;
  try {
    const mp4Files = fs
      .readdirSync(outDir)
      .filter((f) => f.toLowerCase().endsWith('.mp4'))
      .map((name) => {
        const full = path.join(outDir, name);
        let mtimeMs = 0;
        try {
          mtimeMs = fs.statSync(full).mtimeMs;
        } catch {
          mtimeMs = 0;
        }
        return { name, full, mtimeMs };
      })
      .sort((a, b) => b.mtimeMs - a.mtimeMs);

    if (mp4Files.length <= maxVideoExports) return 0;

    const toRemove = mp4Files.slice(maxVideoExports);
    const removedNames = new Set(toRemove.map((f) => f.name));
    for (const file of toRemove) {
      try {
        fs.rmSync(file.full, { force: true });
        removed += 1;
      } catch {
        // Ignore busy file
      }
    }

    if (removed > 0) {
      const existing = getProjectById(safeId);
      if (existing && existing.exports.some((e) => removedNames.has(e.filename))) {
        updateProject(safeId, (cur) => ({
          ...cur,
          exports: cur.exports.filter((e) => !removedNames.has(e.filename)),
        }));
      }
    }
  } catch {
    // Ignore directory read errors
  }

  return removed;
}

/**
 * Automatic disk hygiene to prevent container storage from ever filling up:
 * 1) Cleans expired partial chunk uploads (>1h)
 * 2) Removes orphaned uploads not referenced by any project (>20m old)
 * 3) Removes orphaned work/ and outputs/ folders for deleted projects
 * 4) Removes stale temporary processing files (asr_chunks, mix_tmp_*, export_*.ass, *.tmp)
 * 5) Caps bulky MP4 export files per project to the latest 2 renders
 */
export function runServerStorageCleanup(activeIds: Set<string> = new Set()): {
  removedItems: number;
} {
  ensureDirectories();
  let removedItems = 0;
  const now = Date.now();

  const projects = getAllProjects();
  const knownIds = new Set(projects.map((p) => p.id));
  const referencedUploads = new Set(
    projects
      .map((p) => (p.videoUrl?.startsWith('/media/uploads/') ? path.basename(p.videoUrl) : ''))
      .filter(Boolean)
  );

  // 1) Expired chunked upload partials
  const chunkTmpDir = path.resolve(WORK_DIR, '_chunk_uploads');
  if (fs.existsSync(chunkTmpDir)) {
    for (const entry of fs.readdirSync(chunkTmpDir)) {
      const full = path.join(chunkTmpDir, entry);
      try {
        const st = fs.statSync(full);
        if (now - st.mtimeMs > 60 * 60 * 1000) {
          fs.rmSync(full, { recursive: true, force: true });
          removedItems += 1;
        }
      } catch {
        // Ignore
      }
    }
  }

  // 2) Orphaned uploads (>20 min old so active uploads are never touched)
  if (fs.existsSync(UPLOADS_DIR)) {
    for (const entry of fs.readdirSync(UPLOADS_DIR)) {
      if (referencedUploads.has(entry)) continue;
      const full = path.join(UPLOADS_DIR, entry);
      try {
        const st = fs.statSync(full);
        if (now - st.mtimeMs > 20 * 60 * 1000) {
          fs.rmSync(full, { recursive: true, force: true });
          removedItems += 1;
        }
      } catch {
        // Ignore
      }
    }
  }

  // 3) Orphaned work/ directories & stale temp folders
  if (fs.existsSync(WORK_DIR)) {
    for (const dirName of fs.readdirSync(WORK_DIR)) {
      if (dirName === '_chunk_uploads' || activeIds.has(dirName)) continue;
      const dirPath = path.join(WORK_DIR, dirName);
      if (!knownIds.has(dirName)) {
        try {
          fs.rmSync(dirPath, { recursive: true, force: true });
          removedItems += 1;
        } catch {
          // Ignore
        }
        continue;
      }

      try {
        if (!fs.statSync(dirPath).isDirectory()) continue;
        for (const sub of fs.readdirSync(dirPath)) {
          if (
            sub === 'asr_chunks' ||
            sub.startsWith('mix_tmp_') ||
            sub.startsWith('export_') ||
            sub.endsWith('.tmp')
          ) {
            fs.rmSync(path.join(dirPath, sub), { recursive: true, force: true });
            removedItems += 1;
          }
        }
      } catch {
        // Ignore
      }
    }
  }

  // 4) Orphaned outputs/ directories & cap bulky MP4 exports per project
  if (fs.existsSync(OUTPUTS_DIR)) {
    for (const dirName of fs.readdirSync(OUTPUTS_DIR)) {
      const dirPath = path.join(OUTPUTS_DIR, dirName);
      if (!knownIds.has(dirName)) {
        try {
          fs.rmSync(dirPath, { recursive: true, force: true });
          removedItems += 1;
        } catch {
          // Ignore
        }
        continue;
      }
      if (!activeIds.has(dirName)) {
        try {
          removedItems += pruneOldProjectVideoExports(dirName, 2);
        } catch {
          // Ignore
        }
      }
    }
  }

  return { removedItems };
}

export function ensureDiskCapacity(
  requiredBytes: number,
  activeIds: Set<string> = new Set()
): { ok: boolean; freeMb: number } {
  const MIN_SAFETY_BUFFER = 200 * 1024 * 1024; // Keep at least 200 MB headroom
  const targetBytes = Math.max(0, requiredBytes) + MIN_SAFETY_BUFFER;

  let freeBytes = getAvailableDiskBytes();
  if (freeBytes === null) return { ok: true, freeMb: -1 };

  if (freeBytes < targetBytes) {
    runServerStorageCleanup(activeIds);
    freeBytes = getAvailableDiskBytes() ?? freeBytes;
  }

  return {
    ok: freeBytes >= targetBytes,
    freeMb: Math.round(freeBytes / (1024 * 1024)),
  };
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

let presenceCache: Record<string, UserPresenceRecord> | null = null;

function readPresenceMap(): Record<string, UserPresenceRecord> {
  ensureDirectories();
  if (!presenceCache) {
    presenceCache = readJsonFile<Record<string, UserPresenceRecord>>(PRESENCE_FILE, {});
  }
  return presenceCache;
}

export function getAllServerPresences(): UserPresenceRecord[] {
  const map = readPresenceMap();
  return Object.values(map).sort((a, b) => (a.lastSeenAt < b.lastSeenAt ? 1 : -1));
}

export function upsertUserPresence(
  uid: string,
  patch: Partial<UserPresenceRecord> & { email: string; displayName: string }
): UserPresenceRecord {
  const safeUid = validateUserId(uid);
  const map = readPresenceMap();
  const prev = map[safeUid];
  const now = new Date().toISOString();

  const next: UserPresenceRecord = {
    uid: safeUid,
    email: patch.email,
    displayName: patch.displayName,
    photoUrl: patch.photoUrl ?? prev?.photoUrl,
    status: patch.status ?? prev?.status ?? 'online',
    currentTab: patch.currentTab ?? prev?.currentTab ?? 'home',
    currentActivity: patch.currentActivity ?? prev?.currentActivity ?? 'Active in Studio',
    activeProjectId:
      patch.activeProjectId !== undefined ? patch.activeProjectId : prev?.activeProjectId,
    activeProjectTitle:
      patch.activeProjectTitle !== undefined
        ? patch.activeProjectTitle
        : prev?.activeProjectTitle,
    hasActiveError: patch.hasActiveError ?? prev?.hasActiveError ?? false,
    lastErrorSummary:
      patch.lastErrorSummary !== undefined ? patch.lastErrorSummary : prev?.lastErrorSummary,
    locationPermission: patch.locationPermission ?? prev?.locationPermission ?? 'prompt',
    locationLabel: patch.locationLabel ?? prev?.locationLabel,
    latitude: patch.latitude ?? prev?.latitude,
    longitude: patch.longitude ?? prev?.longitude,
    timezone: patch.timezone ?? prev?.timezone,
    deviceInfo: patch.deviceInfo ?? prev?.deviceInfo,
    loginCount: Math.max(1, prev?.loginCount ?? patch.loginCount ?? 1),
    lastLoginAt: patch.lastLoginAt ?? prev?.lastLoginAt ?? now,
    lastSeenAt: now,
    lastLogoutAt: patch.lastLogoutAt ?? prev?.lastLogoutAt,
  };

  map[safeUid] = next;
  presenceCache = map;
  writeJsonAtomic(PRESENCE_FILE, map);
  return next;
}

export function markUserOffline(uid: string): UserPresenceRecord | null {
  const safeUid = validateUserId(uid);
  const map = readPresenceMap();
  const prev = map[safeUid];
  if (!prev) return null;
  const now = new Date().toISOString();
  const updated: UserPresenceRecord = {
    ...prev,
    status: 'offline',
    currentActivity: 'Signed out',
    lastLogoutAt: now,
    lastSeenAt: now,
  };
  map[safeUid] = updated;
  presenceCache = map;
  writeJsonAtomic(PRESENCE_FILE, map);
  return updated;
}
