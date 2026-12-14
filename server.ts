import crypto from 'node:crypto';
import 'dotenv/config';
import express from 'express';
import fs from 'node:fs';
import multer from 'multer';
import path from 'node:path';
import type {
  AppSettings,
  DialogueSegment,
  ExportArtifact,
  ExportMode,
  ExportQuality,
  GlossaryCategory,
  GlossaryEntry,
  LocationPermissionState,
  ProcessingMode,
  SomaliDialect,
  SomaliVoiceId,
  SpeakerProfile,
  StudioTab,
  SubtitlePolishMode,
  VideoProject,
  VoiceProviderId,
} from './src/types.ts';
import {
  applyGlossaryInstantToText,
  polishSubtitleLines,
  refineSingleSubtitleLine,
  retranslateLinesToSomali,
  segmentMatchesGlossary,
} from './server/gemini.ts';
import {
  createMediaToken,
  requireAdmin,
  requireAuth,
  resolveMediaRequestUid,
} from './server/auth.ts';
import {
  enqueueProjectJob,
  getActiveJobProjectIds,
  recoverOrphanedJobsOnStartup,
  repairSingleProject,
  repairUserStudio,
} from './server/jobQueue.ts';
import {
  buildMixedDubAudio,
  createSilentBedAudio,
  fitAudioClipToWindow,
  normalizeAndOptimizeSubtitles,
  probeMedia,
  renderVideoExport,
} from './server/mediaProcessor.ts';
import {
  fetchYouTubeVideoInfo,
  MAX_MOVIE_DURATION_SEC,
} from './server/youtube.ts';
import {
  clearUserProjectsAndMedia,
  DEFAULT_SUBTITLE_STYLE,
  deleteProjectForUser,
  ensureDirectories,
  ensureDiskCapacity,
  getAllProjects,
  getAllServerPresences,
  getGlossary,
  getProjectById,
  getProjectForUser,
  getProjectsForUser,
  getSettings,
  isUploadOwnedByUser,
  markUserOffline,
  OUTPUTS_DIR,
  pruneOldProjectVideoExports,
  resolveSafePath,
  runServerStorageCleanup,
  saveGlossary,
  saveProject,
  saveSettings,
  UPLOADS_DIR,
  updateProject,
  upsertUserPresence,
  validateProjectId,
  validateUserId,
  WORK_DIR,
} from './server/store.ts';
import {
  getVoiceProviderStatuses,
  QuotaExhaustedError,
  synthesizeSomaliVoice,
  VOICE_OPTIONS,
} from './server/voiceEngine.ts';

process.on('unhandledRejection', (reason) => {
  console.error('[Server] Unhandled promise rejection:', reason);
});

process.on('uncaughtException', (err) => {
  console.error('[Server] Uncaught exception:', err);
});

ensureDirectories();

const app = express();
const PORT = Number(process.env.PORT) || 3000;

app.set('trust proxy', 1);
app.disable('x-powered-by');

// Chrome & Cloud Run compatibility headers (keeps Firebase Auth popups & YouTube embeds working cleanly)
app.use((_req, res, next) => {
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

app.use(express.json({ limit: '10mb' }));

// Allowed video extensions for secure uploads
const ALLOWED_VIDEO_EXTENSIONS = new Set([
  '.mp4',
  '.mov',
  '.mkv',
  '.webm',
  '.avi',
  '.m4v',
  '.mpeg',
  '.mpg',
]);

const uploadStorage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    ensureDirectories();
    cb(null, UPLOADS_DIR);
  },
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    const safeExt = ALLOWED_VIDEO_EXTENSIONS.has(ext) ? ext : '.mp4';
    const unique = `${Date.now()}_${crypto.randomBytes(6).toString('hex')}${safeExt}`;
    cb(null, unique);
  },
});

const upload = multer({
  storage: uploadStorage,
  limits: {
    fileSize: 10 * 1024 * 1024 * 1024, // 10 GB limit for full 3-hour movies
  },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    const isVideoMime = file.mimetype.startsWith('video/');
    if (ALLOWED_VIDEO_EXTENSIONS.has(ext) || isVideoMime) {
      cb(null, true);
    } else {
      cb(new Error('Unsupported file format. Please upload MP4, MOV, MKV, WEBM, or M4V.'));
    }
  },
});

// Confined & owner-verified media delivery routes with Range request support via res.sendFile
app.get('/media/uploads/:filename', async (req, res) => {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    const uid = await resolveMediaRequestUid(req);
    if (!uid) {
      res.status(401).json({ error: 'Authentication required for media access.' });
      return;
    }
    const safeName = path.basename(req.params.filename);
    if (!isUploadOwnedByUser(safeName, uid)) {
      res.status(403).json({ error: 'Access denied to this media file.' });
      return;
    }
    const filePath = resolveSafePath(UPLOADS_DIR, safeName);
    if (!fs.existsSync(filePath)) {
      res.status(404).json({ error: 'Media file not found.' });
      return;
    }
    res.sendFile(filePath);
  } catch {
    res.status(400).json({ error: 'Invalid media path.' });
  }
});

app.get('/media/work/:projectId/*', async (req, res) => {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    const uid = await resolveMediaRequestUid(req);
    if (!uid) {
      res.status(401).json({ error: 'Authentication required for media access.' });
      return;
    }
    const projectId = validateProjectId(req.params.projectId);
    if (!getProjectForUser(projectId, uid)) {
      res.status(403).json({ error: 'Access denied to project audio.' });
      return;
    }
    const wildcard = (req.params as Record<string, string>)[0] || '';
    const projectDir = resolveSafePath(WORK_DIR, projectId);
    const filePath = resolveSafePath(projectDir, wildcard);
    if (!fs.existsSync(filePath)) {
      res.status(404).json({ error: 'Working audio file not found.' });
      return;
    }
    res.sendFile(filePath);
  } catch {
    res.status(400).json({ error: 'Invalid work media path.' });
  }
});

app.get('/media/outputs/:projectId/:filename', async (req, res) => {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    const uid = await resolveMediaRequestUid(req);
    if (!uid) {
      res.status(401).json({ error: 'Authentication required for export download.' });
      return;
    }
    const projectId = validateProjectId(req.params.projectId);
    if (!getProjectForUser(projectId, uid)) {
      res.status(403).json({ error: 'Access denied to project export.' });
      return;
    }
    const projectOutDir = resolveSafePath(OUTPUTS_DIR, projectId);
    const filePath = resolveSafePath(projectOutDir, path.basename(req.params.filename));
    if (!fs.existsSync(filePath)) {
      res.status(404).json({ error: 'Export file not found.' });
      return;
    }
    if (req.query.download === '1') {
      res.download(filePath);
      return;
    }
    res.sendFile(filePath);
  } catch {
    res.status(400).json({ error: 'Invalid export path.' });
  }
});

// Health & auth session helpers
app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    geminiConfigured: Boolean(process.env.GEMINI_API_KEY),
  });
});

app.get('/api/auth/media-token', requireAuth, (req, res) => {
  const user = req.authUser!;
  const { token, expiresAt } = createMediaToken(user.uid);
  res.json({
    mediaToken: token,
    expiresAt,
    user: {
      uid: user.uid,
      email: user.email,
      displayName: user.name,
      photoURL: user.picture,
      isAdmin: user.isAdmin,
    },
  });
});

// Resolve human-readable city/country from browser geolocation coordinates
app.post('/api/location/resolve', requireAuth, async (req, res) => {
  try {
    const { latitude, longitude } = req.body as {
      latitude?: unknown;
      longitude?: unknown;
    };
    const lat = Number(latitude);
    const lon = Number(longitude);
    if (
      !Number.isFinite(lat) ||
      !Number.isFinite(lon) ||
      lat < -90 ||
      lat > 90 ||
      lon < -180 ||
      lon > 180
    ) {
      res.status(400).json({ error: 'Invalid coordinates.' });
      return;
    }

    const fallbackLabel = `${lat.toFixed(4)}, ${lon.toFixed(4)}`;
    try {
      const geoUrl = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${lat.toFixed(5)}&lon=${lon.toFixed(5)}&zoom=10`;
      const response = await fetch(geoUrl, {
        headers: {
          'User-Agent': 'NolanVoiceStudio/1.0',
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(3500),
      });
      if (response.ok) {
        const data = (await response.json()) as {
          address?: {
            city?: string;
            town?: string;
            village?: string;
            county?: string;
            state?: string;
            country?: string;
          };
          display_name?: string;
        };
        const addr = data.address;
        const locality =
          addr?.city || addr?.town || addr?.village || addr?.county || addr?.state || '';
        const country = addr?.country || '';
        const combined = [locality, country].filter(Boolean).join(', ');
        const label = combined || data.display_name?.slice(0, 120) || fallbackLabel;
        res.json({ label, city: locality, country });
        return;
      }
    } catch {
      // Fallback to formatted coordinates when reverse geocoder is unreachable
    }

    res.json({ label: fallbackLabel, city: '', country: '' });
  } catch {
    res.status(400).json({ error: 'Failed to resolve location.' });
  }
});

// Live user presence & activity heartbeats
app.post('/api/presence/heartbeat', requireAuth, (req, res) => {
  try {
    const user = req.authUser!;
    const body = (req.body ?? {}) as Record<string, unknown>;
    const validTabs = new Set<StudioTab>([
      'home',
      'upload',
      'subtitles',
      'glossary',
      'projects',
      'settings',
      'admin',
    ]);
    const rawTab = typeof body.currentTab === 'string' ? (body.currentTab as StudioTab) : 'home';
    const currentTab: StudioTab = validTabs.has(rawTab) ? rawTab : 'home';

    const validPerms = new Set<LocationPermissionState>([
      'prompt',
      'granted',
      'denied',
      'unavailable',
    ]);
    const rawPerm =
      typeof body.locationPermission === 'string'
        ? (body.locationPermission as LocationPermissionState)
        : undefined;
    const locationPermission = rawPerm && validPerms.has(rawPerm) ? rawPerm : undefined;

    const lat = typeof body.latitude === 'number' && Number.isFinite(body.latitude) && body.latitude >= -90 && body.latitude <= 90
      ? body.latitude
      : undefined;
    const lon = typeof body.longitude === 'number' && Number.isFinite(body.longitude) && body.longitude >= -180 && body.longitude <= 180
      ? body.longitude
      : undefined;

    const session = upsertUserPresence(user.uid, {
      email: user.email,
      displayName: user.name,
      photoUrl: user.picture,
      status: body.status === 'offline' ? 'offline' : 'online',
      currentTab,
      currentActivity:
        typeof body.currentActivity === 'string'
          ? body.currentActivity.trim().slice(0, 160)
          : undefined,
      activeProjectId:
        typeof body.activeProjectId === 'string'
          ? body.activeProjectId.trim().slice(0, 64)
          : undefined,
      activeProjectTitle:
        typeof body.activeProjectTitle === 'string'
          ? body.activeProjectTitle.trim().slice(0, 200)
          : undefined,
      hasActiveError:
        typeof body.hasActiveError === 'boolean' ? body.hasActiveError : undefined,
      lastErrorSummary:
        typeof body.lastErrorSummary === 'string'
          ? body.lastErrorSummary.trim().slice(0, 400)
          : undefined,
      locationPermission,
      locationLabel:
        typeof body.locationLabel === 'string'
          ? body.locationLabel.trim().slice(0, 200)
          : undefined,
      latitude: lat,
      longitude: lon,
      timezone:
        typeof body.timezone === 'string' ? body.timezone.trim().slice(0, 80) : undefined,
      deviceInfo:
        typeof body.deviceInfo === 'string' ? body.deviceInfo.trim().slice(0, 120) : undefined,
    });

    res.json({ session });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Failed to update presence.',
    });
  }
});

app.post('/api/presence/offline', requireAuth, (req, res) => {
  try {
    const updated = markUserOffline(req.authUser!.uid);
    res.json({ ok: true, session: updated });
  } catch {
    res.status(400).json({ error: 'Could not mark user offline.' });
  }
});

// Strict Admin Monitoring & Cross-User Troubleshooting Routes (yuzhohg@gmail.com only)
app.get('/api/admin/overview', requireAuth, requireAdmin, (_req, res) => {
  res.json({
    serverSessions: getAllServerPresences(),
    projects: getAllProjects(),
  });
});

app.post('/api/admin/projects/:id/repair', requireAuth, requireAdmin, async (req, res) => {
  try {
    const result = await repairSingleProject(req.params.id);
    res.json(result);
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Admin project repair failed.',
    });
  }
});

app.post('/api/admin/users/:uid/repair', requireAuth, requireAdmin, (req, res) => {
  try {
    const targetUid = validateUserId(req.params.uid);
    const result = repairUserStudio(targetUid);
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Admin user repair failed.',
    });
  }
});

// Voice library & real audition synthesis
app.get('/api/voices', requireAuth, (_req, res) => {
  res.json({
    voices: VOICE_OPTIONS,
    providers: getVoiceProviderStatuses(),
  });
});

app.post('/api/voices/preview', requireAuth, async (req, res) => {
  try {
    const { text, voiceId, dialect, emotion, provider } = req.body as {
      text?: string;
      voiceId?: SomaliVoiceId;
      dialect?: SomaliDialect;
      emotion?: string;
      provider?: VoiceProviderId;
    };

    const cleanText = (text ?? '').trim();
    if (!cleanText || cleanText.length > 600) {
      res.status(400).json({ error: 'Please provide Somali sample text between 1 and 600 characters.' });
      return;
    }

    const wavBuffer = await synthesizeSomaliVoice({
      text: cleanText,
      voiceId: voiceId ?? 'somali-male',
      dialect: dialect ?? 'standard',
      emotion: emotion ?? 'neutral',
      provider: provider ?? 'gemini-tts',
    });

    res.json({
      mimeType: 'audio/wav',
      base64Audio: wavBuffer.toString('base64'),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to synthesize voice preview.';
    res.status(500).json({ error: message });
  }
});

// App Settings (per authenticated user)
app.get('/api/settings', requireAuth, (req, res) => {
  res.json(getSettings(req.authUser!.uid));
});

app.put('/api/settings', requireAuth, (req, res) => {
  const uid = req.authUser!.uid;
  const incoming = req.body as Partial<AppSettings>;
  const current = getSettings(uid);
  const next: AppSettings = {
    defaultDialect: incoming.defaultDialect ?? current.defaultDialect,
    defaultVoiceId: incoming.defaultVoiceId ?? current.defaultVoiceId,
    defaultVoiceProvider: incoming.defaultVoiceProvider ?? current.defaultVoiceProvider,
    defaultQuality: incoming.defaultQuality ?? current.defaultQuality,
    defaultSubtitleStyle: {
      ...current.defaultSubtitleStyle,
      ...(incoming.defaultSubtitleStyle ?? {}),
    },
    glossary: incoming.glossary ?? current.glossary ?? [],
  };
  res.json(saveSettings(next, uid));
});

// Custom Glossary / Dictionary CRUD (per authenticated user)
const VALID_GLOSSARY_CATEGORIES = new Set<GlossaryCategory>([
  'brand',
  'technical',
  'name',
  'religious',
  'general',
]);

app.get('/api/glossary', requireAuth, (req, res) => {
  res.json({ glossary: getGlossary(req.authUser!.uid) });
});

app.post('/api/glossary', requireAuth, (req, res) => {
  const body = (req.body ?? {}) as {
    id?: string;
    sourceTerm?: string;
    somaliTerm?: string;
    category?: GlossaryCategory;
    notes?: string;
    caseSensitive?: boolean;
  };

  const sourceTerm = (body.sourceTerm ?? '').trim();
  const somaliTerm = (body.somaliTerm ?? '').trim();
  if (!sourceTerm || !somaliTerm) {
    res.status(400).json({ error: 'Both source term and Somali translation are required.' });
    return;
  }

  const category: GlossaryCategory = VALID_GLOSSARY_CATEGORIES.has(body.category as GlossaryCategory)
    ? (body.category as GlossaryCategory)
    : 'general';
  const notes = (body.notes ?? '').trim() || undefined;
  const caseSensitive = Boolean(body.caseSensitive);

  const uid = req.authUser!.uid;
  const current = getGlossary(uid);
  const existingIdx = body.id
    ? current.findIndex((item) => item.id === body.id)
    : current.findIndex(
        (item) => item.sourceTerm.toLowerCase() === sourceTerm.toLowerCase()
      );

  let updatedList: GlossaryEntry[];
  let savedEntry: GlossaryEntry;

  if (existingIdx >= 0) {
    savedEntry = {
      ...current[existingIdx],
      sourceTerm,
      somaliTerm,
      category,
      notes,
      caseSensitive,
    };
    updatedList = current.map((item, idx) => (idx === existingIdx ? savedEntry : item));
  } else {
    savedEntry = {
      id: `gls_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`,
      sourceTerm,
      somaliTerm,
      category,
      notes,
      caseSensitive,
      createdAt: new Date().toISOString(),
    };
    updatedList = [savedEntry, ...current];
  }

  const glossary = saveGlossary(updatedList, uid);
  res.status(existingIdx >= 0 ? 200 : 201).json({ entry: savedEntry, glossary });
});

app.put('/api/glossary', requireAuth, (req, res) => {
  const uid = req.authUser!.uid;
  const body = (req.body ?? {}) as { entries?: Array<Partial<GlossaryEntry>> };
  if (!Array.isArray(body.entries)) {
    res.status(400).json({ error: 'entries array is required.' });
    return;
  }

  const sanitized: GlossaryEntry[] = [];
  const seen = new Set<string>();
  for (const raw of body.entries) {
    const sourceTerm = (raw.sourceTerm ?? '').trim();
    const somaliTerm = (raw.somaliTerm ?? '').trim();
    if (!sourceTerm || !somaliTerm) continue;
    const dedupeKey = sourceTerm.toLowerCase();
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    sanitized.push({
      id:
        typeof raw.id === 'string' && raw.id.trim()
          ? raw.id.trim()
          : `gls_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`,
      sourceTerm,
      somaliTerm,
      category: VALID_GLOSSARY_CATEGORIES.has(raw.category as GlossaryCategory)
        ? (raw.category as GlossaryCategory)
        : 'general',
      notes: raw.notes?.trim() || undefined,
      caseSensitive: Boolean(raw.caseSensitive),
      createdAt: raw.createdAt || new Date().toISOString(),
    });
  }

  const glossary = saveGlossary(sanitized, uid);
  res.json({ glossary });
});

app.delete('/api/glossary/:entryId', requireAuth, (req, res) => {
  const uid = req.authUser!.uid;
  const current = getGlossary(uid);
  const next = current.filter((item) => item.id !== req.params.entryId);
  if (next.length === current.length) {
    res.status(404).json({ error: 'Glossary entry not found.' });
    return;
  }
  const glossary = saveGlossary(next, uid);
  res.json({ ok: true, glossary });
});

// Projects CRUD (strictly scoped per authenticated owner)
app.get('/api/projects', requireAuth, (req, res) => {
  res.json({ projects: getProjectsForUser(req.authUser!.uid) });
});

app.post('/api/projects/restore', requireAuth, (req, res) => {
  try {
    const uid = req.authUser!.uid;
    const incoming = (req.body ?? {}) as { project?: Partial<VideoProject> };
    const raw = incoming.project;
    if (!raw || typeof raw.id !== 'string') {
      res.status(400).json({ error: 'Project payload with valid id is required.' });
      return;
    }
    const safeId = validateProjectId(raw.id);
    const existing = getProjectById(safeId);
    if (existing) {
      if (existing.ownerId && existing.ownerId !== uid) {
        res.status(403).json({ error: 'Access denied to this project.' });
        return;
      }
      res.json({ project: existing });
      return;
    }

    const restored: VideoProject = {
      id: safeId,
      ownerId: uid,
      title: (raw.title ?? 'Untitled Video').trim() || 'Untitled Video',
      sourceType: raw.sourceType === 'youtube' ? 'youtube' : 'upload',
      youtubeId: raw.youtubeId,
      youtubeUrl: raw.youtubeUrl,
      thumbnailUrl: raw.thumbnailUrl,
      originalFilename: raw.originalFilename || `${safeId}.mp4`,
      videoUrl: raw.videoUrl || '',
      bgAudioUrl: raw.bgAudioUrl,
      mixedDubUrl: raw.mixedDubUrl,
      durationSec: Number(raw.durationSec) || 0,
      width: Number(raw.width) || 1280,
      height: Number(raw.height) || 720,
      fps: Number(raw.fps) || 30,
      fileSizeBytes: Number(raw.fileSizeBytes) || 0,
      hasAudioStream: Boolean(raw.hasAudioStream),
      detectedLanguage: raw.detectedLanguage || 'Unknown',
      dialect: raw.dialect ?? 'standard',
      defaultVoiceId: raw.defaultVoiceId ?? 'somali-male',
      voiceProvider: raw.voiceProvider ?? 'gemini-tts',
      processingMode: raw.processingMode ?? 'subtitles-only',
      status: raw.status ?? 'completed',
      processing: raw.processing ?? {
        step: 6,
        totalSteps: 6,
        label: 'Restored from cloud workspace',
        detail: 'Synced from your personal account.',
        progress: 100,
      },
      errorMessage: raw.errorMessage,
      speakers: Array.isArray(raw.speakers) ? raw.speakers : [],
      segments: Array.isArray(raw.segments) ? raw.segments : [],
      subtitleStyle: raw.subtitleStyle ?? { ...DEFAULT_SUBTITLE_STYLE },
      audioMix: raw.audioMix ?? {
        removeOriginalDialogue: true,
        dubVolume: 1.0,
        bgVolume: 0.45,
      },
      exports: Array.isArray(raw.exports) ? raw.exports : [],
      createdAt: raw.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    const saved = saveProject(restored);
    res.json({ project: saved });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Could not restore project.';
    res.status(400).json({ error: message });
  }
});

app.get('/api/projects/:id', requireAuth, (req, res) => {
  try {
    const project = getProjectForUser(req.params.id, req.authUser!.uid);
    if (!project) {
      res.status(404).json({ error: 'Project not found.' });
      return;
    }
    res.json({ project });
  } catch {
    res.status(400).json({ error: 'Invalid project id.' });
  }
});

app.delete('/api/projects/:id', requireAuth, (req, res) => {
  try {
    const removed = deleteProjectForUser(req.params.id, req.authUser!.uid);
    if (!removed) {
      res.status(404).json({ error: 'Project not found.' });
      return;
    }
    res.json({ ok: true });
  } catch {
    res.status(400).json({ error: 'Invalid project id.' });
  }
});

app.delete('/api/projects', requireAuth, (req, res) => {
  try {
    clearUserProjectsAndMedia(req.authUser!.uid);
    res.json({ ok: true });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to clear studio data.';
    res.status(500).json({ error: message });
  }
});

interface ChunkedUploadSession {
  uploadId: string;
  uid: string;
  originalFilename: string;
  safeExt: string;
  tempPath: string;
  totalChunks: number;
  receivedChunks: number;
  totalBytes: number;
  createdAt: number;
  title?: string;
  dialect?: SomaliDialect;
  voiceId?: SomaliVoiceId;
  voiceProvider?: VoiceProviderId;
  processingMode?: ProcessingMode;
}

const chunkedUploadSessions = new Map<string, ChunkedUploadSession>();
const CHUNK_TMP_DIR = path.resolve(WORK_DIR, '_chunk_uploads');
const MAX_UPLOAD_BYTES = 10 * 1024 * 1024 * 1024; // 10 GB

function cleanupExpiredChunkSessions(): void {
  const cutoff = Date.now() - 6 * 3600 * 1000;
  for (const [id, session] of chunkedUploadSessions.entries()) {
    if (session.createdAt < cutoff) {
      if (fs.existsSync(session.tempPath)) {
        fs.rmSync(session.tempPath, { force: true });
      }
      chunkedUploadSessions.delete(id);
    }
  }
}

async function createProjectFromUploadedFile(opts: {
  uid: string;
  filePath: string;
  storedFilename: string;
  originalFilename: string;
  fileSize: number;
  title?: string;
  dialect?: SomaliDialect;
  voiceId?: SomaliVoiceId;
  voiceProvider?: VoiceProviderId;
  processingMode?: ProcessingMode;
}): Promise<{ project?: VideoProject; statusCode: number; error?: string }> {
  const settings = getSettings(opts.uid);
  const projectId = `nv_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
  const meta = await probeMedia(opts.filePath);

  if (meta.durationSec > MAX_MOVIE_DURATION_SEC) {
    if (fs.existsSync(opts.filePath)) {
      fs.rmSync(opts.filePath, { force: true });
    }
    const mins = Math.round(meta.durationSec / 60);
    return {
      statusCode: 400,
      error: `This film is ${mins} minutes long, which exceeds the 3-hour (180-minute) maximum limit.`,
    };
  }

  const rawBaseTitle = path.basename(
    opts.originalFilename,
    path.extname(opts.originalFilename)
  );
  const title = (opts.title ?? '').trim() || rawBaseTitle || 'Untitled Video';

  const project: VideoProject = {
    id: projectId,
    ownerId: opts.uid,
    title,
    sourceType: 'upload',
    originalFilename: opts.originalFilename,
    videoUrl: `/media/uploads/${opts.storedFilename}`,
    durationSec: meta.durationSec,
    width: meta.width,
    height: meta.height,
    fps: meta.fps,
    fileSizeBytes: opts.fileSize,
    hasAudioStream: meta.hasAudioStream,
    detectedLanguage: 'Pending analysis',
    dialect: opts.dialect ?? settings.defaultDialect,
    defaultVoiceId: opts.voiceId ?? settings.defaultVoiceId,
    voiceProvider: opts.voiceProvider ?? settings.defaultVoiceProvider,
    processingMode: opts.processingMode ?? 'subtitles-only',
    status: 'uploaded',
    processing: {
      step: 1,
      totalSteps: 6,
      label: 'Video uploaded & inspected',
      detail: `${meta.width}x${meta.height} · ${Math.round(meta.durationSec)}s ready for Somali subtitles.`,
      progress: 100,
    },
    speakers: [],
    segments: [],
    subtitleStyle: { ...(settings.defaultSubtitleStyle ?? DEFAULT_SUBTITLE_STYLE) },
    audioMix: {
      removeOriginalDialogue: true,
      dubVolume: 1.0,
      bgVolume: 0.45,
    },
    exports: [],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  saveProject(project);
  return { statusCode: 201, project };
}

// Chunked video upload (bypasses Cloud Run 32 MB single-request ingress limit in live Chrome)
app.post('/api/projects/upload/init', requireAuth, (req, res) => {
  try {
    cleanupExpiredChunkSessions();
    const uid = req.authUser!.uid;
    const body = (req.body ?? {}) as {
      filename?: string;
      mimeType?: string;
      fileSize?: number;
      totalChunks?: number;
      title?: string;
      dialect?: SomaliDialect;
      voiceId?: SomaliVoiceId;
      voiceProvider?: VoiceProviderId;
      processingMode?: ProcessingMode;
    };

    const originalFilename = path.basename(String(body.filename || 'video.mp4')).slice(0, 240);
    const ext = path.extname(originalFilename).toLowerCase();
    const isVideoMime = typeof body.mimeType === 'string' && body.mimeType.startsWith('video/');
    if (!ALLOWED_VIDEO_EXTENSIONS.has(ext) && !isVideoMime) {
      res.status(400).json({
        error: 'Unsupported file format. Please upload MP4, MOV, MKV, WEBM, or M4V.',
      });
      return;
    }

    const fileSize = Number(body.fileSize);
    const totalChunks = Number(body.totalChunks);
    if (
      !Number.isFinite(fileSize) ||
      fileSize <= 0 ||
      fileSize > MAX_UPLOAD_BYTES ||
      !Number.isInteger(totalChunks) ||
      totalChunks < 1 ||
      totalChunks > 2048
    ) {
      res.status(400).json({ error: 'Invalid file size or chunk parameters.' });
      return;
    }

    const diskCheck = ensureDiskCapacity(fileSize, getActiveJobProjectIds());
    if (!diskCheck.ok) {
      res.status(507).json({
        error: `Server storage is currently low (${diskCheck.freeMb} MB free). Delete older projects in Projects tab and retry.`,
      });
      return;
    }

    ensureDirectories();
    fs.mkdirSync(CHUNK_TMP_DIR, { recursive: true });

    const uploadId = `upl_${Date.now().toString(36)}_${crypto.randomBytes(6).toString('hex')}`;
    const safeExt = ALLOWED_VIDEO_EXTENSIONS.has(ext) ? ext : '.mp4';
    const tempPath = resolveSafePath(CHUNK_TMP_DIR, `${uploadId}.part`);
    fs.writeFileSync(tempPath, Buffer.alloc(0));

    chunkedUploadSessions.set(uploadId, {
      uploadId,
      uid,
      originalFilename,
      safeExt,
      tempPath,
      totalChunks,
      receivedChunks: 0,
      totalBytes: 0,
      createdAt: Date.now(),
      title: body.title,
      dialect: body.dialect,
      voiceId: body.voiceId,
      voiceProvider: body.voiceProvider,
      processingMode: body.processingMode,
    });

    res.status(201).json({ uploadId });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to initialize video upload.';
    res.status(400).json({ error: message });
  }
});

app.post(
  '/api/projects/upload/chunk/:uploadId/:chunkIndex',
  requireAuth,
  express.raw({ type: 'application/octet-stream', limit: '12mb' }),
  async (req, res) => {
    try {
      const uploadId = String(req.params.uploadId || '');
      if (!/^upl_[a-zA-Z0-9_-]{8,64}$/.test(uploadId)) {
        res.status(400).json({ error: 'Invalid upload session identifier.' });
        return;
      }
      const session = chunkedUploadSessions.get(uploadId);
      if (!session || session.uid !== req.authUser!.uid) {
        res.status(404).json({ error: 'Upload session not found or expired. Please retry upload.' });
        return;
      }

      const chunkIndex = Number(req.params.chunkIndex);
      if (!Number.isInteger(chunkIndex) || chunkIndex < 0 || chunkIndex >= session.totalChunks) {
        res.status(400).json({ error: 'Invalid chunk index.' });
        return;
      }
      if (chunkIndex < session.receivedChunks) {
        // Idempotent retry for an already-accepted chunk
        res.json({ ok: true, receivedChunks: session.receivedChunks });
        return;
      }
      if (chunkIndex !== session.receivedChunks) {
        res.status(409).json({
          error: `Out-of-order upload chunk (expected ${session.receivedChunks}, got ${chunkIndex}).`,
        });
        return;
      }

      const buf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      if (buf.length === 0) {
        res.status(400).json({ error: 'Empty upload chunk received.' });
        return;
      }
      if (session.totalBytes + buf.length > MAX_UPLOAD_BYTES) {
        res.status(413).json({ error: 'Uploaded video exceeds the 10 GB limit.' });
        return;
      }

      await fs.promises.appendFile(session.tempPath, buf);
      session.receivedChunks += 1;
      session.totalBytes += buf.length;
      res.json({ ok: true, receivedChunks: session.receivedChunks });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to store upload chunk.';
      res.status(500).json({ error: message });
    }
  }
);

app.post('/api/projects/upload/complete/:uploadId', requireAuth, async (req, res) => {
  const uploadId = String(req.params.uploadId || '');
  const session = /^upl_[a-zA-Z0-9_-]{8,64}$/.test(uploadId)
    ? chunkedUploadSessions.get(uploadId)
    : undefined;

  if (!session || session.uid !== req.authUser!.uid) {
    res.status(404).json({ error: 'Upload session not found or expired.' });
    return;
  }

  try {
    if (session.receivedChunks !== session.totalChunks || !fs.existsSync(session.tempPath)) {
      res.status(400).json({
        error: `Upload incomplete (${session.receivedChunks}/${session.totalChunks} chunks received).`,
      });
      return;
    }

    ensureDirectories();
    const storedFilename = `${Date.now()}_${crypto.randomBytes(6).toString('hex')}${session.safeExt}`;
    const finalPath = resolveSafePath(UPLOADS_DIR, storedFilename);
    fs.renameSync(session.tempPath, finalPath);
    chunkedUploadSessions.delete(uploadId);

    const result = await createProjectFromUploadedFile({
      uid: session.uid,
      filePath: finalPath,
      storedFilename,
      originalFilename: session.originalFilename,
      fileSize: session.totalBytes,
      title: session.title,
      dialect: session.dialect,
      voiceId: session.voiceId,
      voiceProvider: session.voiceProvider,
      processingMode: session.processingMode,
    });

    if (result.error || !result.project) {
      res.status(result.statusCode).json({ error: result.error || 'Failed to inspect video.' });
      return;
    }

    res.status(201).json({ project: result.project });
  } catch (err) {
    if (fs.existsSync(session.tempPath)) {
      fs.rmSync(session.tempPath, { force: true });
    }
    chunkedUploadSessions.delete(uploadId);
    const message = err instanceof Error ? err.message : 'Failed to finalize uploaded video.';
    res.status(500).json({ error: message });
  }
});

app.delete('/api/projects/upload/:uploadId', requireAuth, (req, res) => {
  const uploadId = String(req.params.uploadId || '');
  const session = /^upl_[a-zA-Z0-9_-]{8,64}$/.test(uploadId)
    ? chunkedUploadSessions.get(uploadId)
    : undefined;
  if (session && session.uid === req.authUser!.uid) {
    if (fs.existsSync(session.tempPath)) {
      fs.rmSync(session.tempPath, { force: true });
    }
    chunkedUploadSessions.delete(uploadId);
  }
  res.json({ ok: true });
});

// Direct upload for small videos & inspect media metadata
app.post('/api/projects/upload', requireAuth, upload.single('video'), async (req, res) => {
  try {
    const uid = req.authUser!.uid;
    if (!req.file) {
      res.status(400).json({ error: 'No video file uploaded.' });
      return;
    }

    const body = req.body as {
      title?: string;
      dialect?: SomaliDialect;
      voiceId?: SomaliVoiceId;
      voiceProvider?: VoiceProviderId;
      processingMode?: ProcessingMode;
    };

    const result = await createProjectFromUploadedFile({
      uid,
      filePath: req.file.path,
      storedFilename: req.file.filename,
      originalFilename: req.file.originalname,
      fileSize: req.file.size,
      title: body.title,
      dialect: body.dialect,
      voiceId: body.voiceId,
      voiceProvider: body.voiceProvider,
      processingMode: body.processingMode,
    });

    if (result.error || !result.project) {
      res.status(result.statusCode).json({ error: result.error || 'Failed to inspect video.' });
      return;
    }

    res.status(201).json({ project: result.project });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to inspect uploaded video.';
    res.status(500).json({ error: message });
  }
});

// Import YouTube video link (up to 3 hours) & inspect metadata
app.post('/api/projects/youtube', requireAuth, async (req, res) => {
  try {
    const uid = req.authUser!.uid;
    const body = (req.body ?? {}) as {
      url?: string;
      title?: string;
      dialect?: SomaliDialect;
      voiceId?: SomaliVoiceId;
      voiceProvider?: VoiceProviderId;
      processingMode?: ProcessingMode;
    };

    const rawUrl = (body.url ?? '').trim();
    if (!rawUrl) {
      res.status(400).json({ error: 'Please provide a YouTube video link.' });
      return;
    }

    const info = await fetchYouTubeVideoInfo(rawUrl);
    const settings = getSettings(uid);
    const projectId = `nv_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
    const title = (body.title ?? '').trim() || info.title;

    const project: VideoProject = {
      id: projectId,
      ownerId: uid,
      title,
      sourceType: 'youtube',
      youtubeId: info.videoId,
      youtubeUrl: info.canonicalUrl,
      thumbnailUrl: info.thumbnailUrl,
      originalFilename: `${info.videoId}.youtube`,
      videoUrl: info.canonicalUrl,
      durationSec: info.durationSec,
      width: 1280,
      height: 720,
      fps: 30,
      fileSizeBytes: 0,
      hasAudioStream: true,
      detectedLanguage: 'Pending analysis',
      dialect: body.dialect ?? settings.defaultDialect,
      defaultVoiceId: body.voiceId ?? settings.defaultVoiceId,
      voiceProvider: body.voiceProvider ?? settings.defaultVoiceProvider,
      processingMode: body.processingMode ?? 'subtitles-only',
      status: 'uploaded',
      processing: {
        step: 1,
        totalSteps: 6,
        label: 'YouTube video linked & inspected',
        detail: `${info.author} · ${info.durationSec > 0 ? `${Math.round(info.durationSec)}s` : 'Ready'} for Somali subtitles.`,
        progress: 100,
      },
      speakers: [],
      segments: [],
      subtitleStyle: { ...(settings.defaultSubtitleStyle ?? DEFAULT_SUBTITLE_STYLE) },
      audioMix: {
        removeOriginalDialogue: true,
        dubVolume: 1.0,
        bgVolume: 0.45,
      },
      exports: [],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    saveProject(project);
    res.status(201).json({ project });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Could not import YouTube link.';
    res.status(400).json({ error: message });
  }
});

// Start AI transcription, Somali translation, and Somali voice dubbing job
app.post('/api/projects/:id/process', requireAuth, (req, res) => {
  try {
    const project = getProjectForUser(req.params.id, req.authUser!.uid);
    if (!project) {
      res.status(404).json({ error: 'Project not found.' });
      return;
    }

    const { dialect, defaultVoiceId, voiceProvider, processingMode } = (req.body ?? {}) as {
      dialect?: SomaliDialect;
      defaultVoiceId?: SomaliVoiceId;
      voiceProvider?: VoiceProviderId;
      processingMode?: ProcessingMode;
    };

    updateProject(project.id, (cur) => ({
      ...cur,
      dialect: dialect ?? cur.dialect,
      defaultVoiceId: defaultVoiceId ?? cur.defaultVoiceId,
      voiceProvider: voiceProvider ?? cur.voiceProvider,
      processingMode: processingMode ?? cur.processingMode ?? 'subtitles-only',
    }));

    enqueueProjectJob(project.id);
    res.json({ project: getProjectById(project.id) });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Could not enqueue processing job.';
    res.status(400).json({ error: message });
  }
});

// Auto-repair a project (reprocess failed/stuck job or repair missing dub clips & background audio mix)
app.post('/api/projects/:id/repair', requireAuth, async (req, res) => {
  try {
    const result = await repairSingleProject(req.params.id, req.authUser!.uid);
    res.json(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Auto-repair failed.';
    res.status(400).json({ error: message });
  }
});

// One-tap studio-wide repair for the signed-in user's workspace
app.post('/api/system/repair', requireAuth, (req, res) => {
  try {
    const result = repairUserStudio(req.authUser!.uid);
    res.json({ ok: true, ...result });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'System auto-repair failed.';
    res.status(500).json({ error: message });
  }
});

// Patch project metadata, subtitle style, segments, speakers, audioMix
app.patch('/api/projects/:id', requireAuth, (req, res) => {
  try {
    const existing = getProjectForUser(req.params.id, req.authUser!.uid);
    if (!existing) {
      res.status(404).json({ error: 'Project not found.' });
      return;
    }

    const body = req.body as Partial<{
      title: string;
      dialect: SomaliDialect;
      defaultVoiceId: SomaliVoiceId;
      voiceProvider: VoiceProviderId;
      subtitleStyle: VideoProject['subtitleStyle'];
      audioMix: VideoProject['audioMix'];
      speakers: SpeakerProfile[];
      segments: DialogueSegment[];
    }>;

    const updated = updateProject(existing.id, (cur) => ({
      ...cur,
      title: body.title !== undefined ? body.title.trim() || cur.title : cur.title,
      dialect: body.dialect ?? cur.dialect,
      defaultVoiceId: body.defaultVoiceId ?? cur.defaultVoiceId,
      voiceProvider: body.voiceProvider ?? cur.voiceProvider,
      subtitleStyle: body.subtitleStyle
        ? { ...cur.subtitleStyle, ...body.subtitleStyle }
        : cur.subtitleStyle,
      audioMix: body.audioMix ? { ...cur.audioMix, ...body.audioMix } : cur.audioMix,
      speakers: body.speakers ?? cur.speakers,
      segments: body.segments ?? cur.segments,
    }));

    res.json({ project: updated });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to update project.';
    res.status(400).json({ error: message });
  }
});

// Retranslate lines into chosen Somali dialect
app.post('/api/projects/:id/retranslate', requireAuth, async (req, res) => {
  try {
    const uid = req.authUser!.uid;
    const project = getProjectForUser(req.params.id, uid);
    if (!project) {
      res.status(404).json({ error: 'Project not found.' });
      return;
    }

    const { dialect } = req.body as { dialect?: SomaliDialect };
    const targetDialect = dialect ?? project.dialect;

    const translated = await retranslateLinesToSomali({
      dialect: targetDialect,
      glossary: getGlossary(uid),
      lines: project.segments.map((s) => ({
        id: s.id,
        originalText: s.originalText,
        speakerLabel: s.speakerLabel,
        currentSomali: s.somaliText,
      })),
    });

    const map = new Map(translated.map((t) => [t.id, t.somaliText]));
    const updated = updateProject(project.id, (cur) => ({
      ...cur,
      dialect: targetDialect,
      segments: cur.segments.map((s) => ({
        ...s,
        somaliText: map.get(s.id)?.trim() || s.somaliText,
      })),
    }));

    res.json({ project: updated });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Retranslation failed.';
    res.status(500).json({ error: message });
  }
});

// Apply custom glossary terms to an existing project's subtitles (AI grammar-aware or instant replace)
app.post('/api/projects/:id/apply-glossary', requireAuth, async (req, res) => {
  try {
    const uid = req.authUser!.uid;
    const project = getProjectForUser(req.params.id, uid);
    if (!project) {
      res.status(404).json({ error: 'Project not found.' });
      return;
    }

    const glossary = getGlossary(uid);
    if (glossary.length === 0) {
      res.status(400).json({ error: 'Your custom glossary is empty. Add terms first.' });
      return;
    }

    const { mode } = (req.body ?? {}) as { mode?: 'ai' | 'instant' };
    const applyMode = mode === 'instant' ? 'instant' : 'ai';

    if (applyMode === 'instant') {
      let updatedCount = 0;
      const updated = updateProject(project.id, (cur) => ({
        ...cur,
        segments: cur.segments.map((s) => {
          const nextSomali = applyGlossaryInstantToText(s.somaliText, glossary);
          if (nextSomali !== s.somaliText) updatedCount += 1;
          return { ...s, somaliText: nextSomali };
        }),
      }));
      res.json({ project: updated, updatedCount, mode: 'instant' });
      return;
    }

    const matchingLines = project.segments.filter((s) =>
      segmentMatchesGlossary(s.originalText, s.somaliText, glossary)
    );
    if (matchingLines.length === 0) {
      res.json({ project, updatedCount: 0, mode: 'ai' });
      return;
    }

    const translated = await retranslateLinesToSomali({
      dialect: project.dialect,
      glossary,
      lines: matchingLines.map((s) => ({
        id: s.id,
        originalText: s.originalText,
        speakerLabel: s.speakerLabel,
        currentSomali: s.somaliText,
      })),
    });

    const map = new Map(translated.map((t) => [t.id, t.somaliText]));
    let updatedCount = 0;
    const updated = updateProject(project.id, (cur) => ({
      ...cur,
      segments: cur.segments.map((s) => {
        const candidate = map.get(s.id)?.trim();
        if (candidate && candidate !== s.somaliText) {
          updatedCount += 1;
          return { ...s, somaliText: candidate };
        }
        return s;
      }),
    }));

    res.json({ project: updated, updatedCount, mode: 'ai' });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to apply glossary.';
    res.status(500).json({ error: message });
  }
});

// Auto-optimize subtitle timing: eliminate overlaps, snap flicker gaps, and split overly long lines
app.post('/api/projects/:id/subtitle-auto-sync', requireAuth, (req, res) => {
  try {
    const project = getProjectForUser(req.params.id, req.authUser!.uid);
    if (!project) {
      res.status(404).json({ error: 'Project not found.' });
      return;
    }

    const body = (req.body ?? {}) as { splitLong?: boolean };
    const splitLong = body.splitLong !== false;
    const result = normalizeAndOptimizeSubtitles(
      project.segments,
      project.durationSec,
      splitLong
    );

    const updated = updateProject(project.id, (cur) => ({
      ...cur,
      segments: result.segments,
    }));

    res.json({
      project: updated,
      fixedCount: result.fixedCount,
      splitCount: result.splitCount,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Subtitle auto-sync failed.';
    res.status(500).json({ error: message });
  }
});

// AI-polish Somali subtitles for reading speed (concise), Somali spelling/grammar, or natural idioms
app.post('/api/projects/:id/subtitle-ai-polish', requireAuth, async (req, res) => {
  try {
    const uid = req.authUser!.uid;
    const project = getProjectForUser(req.params.id, uid);
    if (!project) {
      res.status(404).json({ error: 'Project not found.' });
      return;
    }

    const body = (req.body ?? {}) as {
      mode?: SubtitlePolishMode;
      segmentIds?: string[];
    };
    const polishMode: SubtitlePolishMode =
      body.mode === 'concise' || body.mode === 'grammar' ? body.mode : 'natural';

    const targetIdSet =
      Array.isArray(body.segmentIds) && body.segmentIds.length > 0
        ? new Set(body.segmentIds)
        : null;

    const targetSegments = targetIdSet
      ? project.segments.filter((s) => targetIdSet.has(s.id))
      : project.segments;

    if (targetSegments.length === 0) {
      res.json({ project, updatedCount: 0, mode: polishMode });
      return;
    }

    const polished = await polishSubtitleLines({
      dialect: project.dialect,
      mode: polishMode,
      glossary: getGlossary(uid),
      lines: targetSegments.map((s) => ({
        id: s.id,
        originalText: s.originalText,
        currentSomali: s.somaliText,
        durationSec: Math.max(0.5, s.endSec - s.startSec),
      })),
    });

    const map = new Map(polished.map((p) => [p.id, p.somaliText]));
    let updatedCount = 0;
    const updated = updateProject(project.id, (cur) => ({
      ...cur,
      segments: cur.segments.map((s) => {
        const nextText = map.get(s.id)?.trim();
        if (nextText && nextText !== s.somaliText) {
          updatedCount += 1;
          return { ...s, somaliText: nextText };
        }
        return s;
      }),
    }));

    res.json({ project: updated, updatedCount, mode: polishMode });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Subtitle AI polish failed.';
    res.status(500).json({ error: message });
  }
});

// Refine a single subtitle line using full neighboring context and custom glossary
app.post('/api/projects/:id/segments/:segmentId/refine', requireAuth, async (req, res) => {
  try {
    const uid = req.authUser!.uid;
    const project = getProjectForUser(req.params.id, uid);
    if (!project) {
      res.status(404).json({ error: 'Project not found.' });
      return;
    }

    const idx = project.segments.findIndex((s) => s.id === req.params.segmentId);
    if (idx < 0) {
      res.status(404).json({ error: 'Subtitle line not found.' });
      return;
    }

    const seg = project.segments[idx];
    const body = (req.body ?? {}) as { instruction?: string; dialect?: SomaliDialect };
    const nextSomali = await refineSingleSubtitleLine({
      originalText: seg.originalText,
      currentSomali: seg.somaliText,
      speakerLabel: seg.speakerLabel,
      durationSec: Math.max(0.5, seg.endSec - seg.startSec),
      contextBefore: idx > 0 ? project.segments[idx - 1].somaliText : undefined,
      contextAfter:
        idx < project.segments.length - 1 ? project.segments[idx + 1].somaliText : undefined,
      dialect: body.dialect ?? project.dialect,
      instruction: body.instruction,
      glossary: getGlossary(uid),
    });

    const updated = updateProject(project.id, (cur) => ({
      ...cur,
      segments: cur.segments.map((item) =>
        item.id === seg.id ? { ...item, somaliText: nextSomali } : item
      ),
    }));

    const updatedSeg = updated.segments.find((s) => s.id === seg.id) ?? seg;
    res.json({ project: updated, segment: updatedSeg });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to refine subtitle line.';
    res.status(500).json({ error: message });
  }
});

// Regenerate a single sentence's Somali AI dubbing audio & rebuild mix
app.post('/api/projects/:id/segments/:segmentId/regenerate', requireAuth, async (req, res) => {
  try {
    const project = getProjectForUser(req.params.id, req.authUser!.uid);
    if (!project) {
      res.status(404).json({ error: 'Project not found.' });
      return;
    }

    const seg = project.segments.find((s) => s.id === req.params.segmentId);
    if (!seg) {
      res.status(404).json({ error: 'Dialogue segment not found.' });
      return;
    }

    const body = (req.body ?? {}) as {
      somaliText?: string;
      voiceId?: SomaliVoiceId;
      emotion?: string;
    };

    const nextText = (body.somaliText ?? seg.somaliText).trim();
    const spk = project.speakers.find((s) => s.id === seg.speakerId);
    const voiceId = body.voiceId ?? spk?.voiceId ?? project.defaultVoiceId;
    const emotion = body.emotion ?? seg.emotion;

    const projectWorkDir = resolveSafePath(WORK_DIR, project.id);
    const dubClipsDir = path.join(projectWorkDir, 'dub_clips');
    fs.mkdirSync(dubClipsDir, { recursive: true });

    const wavBuffer = await synthesizeSomaliVoice({
      text: nextText,
      voiceId,
      dialect: project.dialect,
      emotion,
      provider: project.voiceProvider,
    });

    const rawPath = path.join(dubClipsDir, `${seg.id}_raw.wav`);
    const fittedPath = path.join(dubClipsDir, `${seg.id}.wav`);
    fs.writeFileSync(rawPath, wavBuffer);

    const targetDur = Math.max(0.5, seg.endSec - seg.startSec);
    const finalDur = await fitAudioClipToWindow(rawPath, fittedPath, targetDur);
    if (fs.existsSync(rawPath)) fs.rmSync(rawPath, { force: true });

    const dubUrl = `/media/work/${project.id}/dub_clips/${seg.id}.wav?v=${Date.now()}`;

    const withClip = updateProject(project.id, (cur) => ({
      ...cur,
      segments: cur.segments.map((item) =>
        item.id === seg.id
          ? {
              ...item,
              somaliText: nextText,
              emotion,
              dubAudioUrl: dubUrl,
              dubDurationSec: Math.round(finalDur * 100) / 100,
              dubStatus: 'ready',
              dubError: undefined,
            }
          : item
      ),
    }));

    const isYouTube = withClip.sourceType === 'youtube';
    const videoPath = isYouTube
      ? undefined
      : resolveSafePath(UPLOADS_DIR, path.basename(withClip.videoUrl));
    const m4aBed = path.join(projectWorkDir, 'background_bed.m4a');
    const wavBed = path.join(projectWorkDir, 'background_bed.wav');
    const bgAudioPath = fs.existsSync(m4aBed)
      ? m4aBed
      : fs.existsSync(wavBed)
      ? wavBed
      : m4aBed;
    if (!fs.existsSync(bgAudioPath)) {
      await createSilentBedAudio(bgAudioPath, withClip.durationSec);
    }
    const mixedOutPath = path.join(projectWorkDir, 'mixed_dub.m4a');

    await buildMixedDubAudio({
      videoPath,
      bgAudioPath,
      segments: withClip.segments,
      workDir: projectWorkDir,
      outAudioPath: mixedOutPath,
      durationSec: withClip.durationSec,
      hasAudioStream: isYouTube ? false : withClip.hasAudioStream,
      audioMix: withClip.audioMix,
    });

    const finalProject = updateProject(project.id, (cur) => ({
      ...cur,
      mixedDubUrl: `/media/work/${project.id}/mixed_dub.m4a?v=${Date.now()}`,
    }));

    res.json({ project: finalProject });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to regenerate sentence audio.';
    res.status(500).json({ error: message });
  }
});

// Rebuild dubbing mix after audioMix slider changes or speaker voice updates
app.post('/api/projects/:id/remix', requireAuth, async (req, res) => {
  try {
    const project = getProjectForUser(req.params.id, req.authUser!.uid);
    if (!project) {
      res.status(404).json({ error: 'Project not found.' });
      return;
    }

    const body = (req.body ?? {}) as {
      audioMix?: VideoProject['audioMix'];
    };

    const nextMix = body.audioMix
      ? { ...project.audioMix, ...body.audioMix }
      : project.audioMix;

    const projectWorkDir = resolveSafePath(WORK_DIR, project.id);
    const isYouTube = project.sourceType === 'youtube';
    const videoPath = isYouTube
      ? undefined
      : resolveSafePath(UPLOADS_DIR, path.basename(project.videoUrl));
    const m4aBed = path.join(projectWorkDir, 'background_bed.m4a');
    const wavBed = path.join(projectWorkDir, 'background_bed.wav');
    const bgAudioPath = fs.existsSync(m4aBed)
      ? m4aBed
      : fs.existsSync(wavBed)
      ? wavBed
      : m4aBed;
    if (!fs.existsSync(bgAudioPath)) {
      await createSilentBedAudio(bgAudioPath, project.durationSec);
    }
    const mixedOutPath = path.join(projectWorkDir, 'mixed_dub.m4a');

    await buildMixedDubAudio({
      videoPath,
      bgAudioPath,
      segments: project.segments,
      workDir: projectWorkDir,
      outAudioPath: mixedOutPath,
      durationSec: project.durationSec,
      hasAudioStream: isYouTube ? false : project.hasAudioStream,
      audioMix: nextMix,
    });

    const updated = updateProject(project.id, (cur) => ({
      ...cur,
      audioMix: nextMix,
      mixedDubUrl: `/media/work/${project.id}/mixed_dub.m4a?v=${Date.now()}`,
    }));

    res.json({ project: updated });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to remix audio.';
    res.status(500).json({ error: message });
  }
});

// Regenerate Somali dub clips for a specific speaker or all pending/modified segments
app.post('/api/projects/:id/redub', requireAuth, async (req, res) => {
  try {
    const project = getProjectForUser(req.params.id, req.authUser!.uid);
    if (!project) {
      res.status(404).json({ error: 'Project not found.' });
      return;
    }

    const { speakerId } = (req.body ?? {}) as { speakerId?: string };
    const projectWorkDir = resolveSafePath(WORK_DIR, project.id);
    const dubClipsDir = path.join(projectWorkDir, 'dub_clips');
    fs.mkdirSync(dubClipsDir, { recursive: true });

    const updatedSegments = [...project.segments];
    let quotaErrMsg: string | null = null;

    for (let i = 0; i < updatedSegments.length; i++) {
      const seg = updatedSegments[i];
      if (speakerId && seg.speakerId !== speakerId) continue;

      if (quotaErrMsg) {
        updatedSegments[i] = {
          ...seg,
          dubStatus: 'error',
          dubError: quotaErrMsg,
        };
        continue;
      }

      const spk = project.speakers.find((s) => s.id === seg.speakerId);
      const voiceId = spk?.voiceId ?? project.defaultVoiceId;

      try {
        const wavBuffer = await synthesizeSomaliVoice({
          text: seg.somaliText,
          voiceId,
          dialect: project.dialect,
          emotion: seg.emotion,
          provider: project.voiceProvider,
        });

        const rawPath = path.join(dubClipsDir, `${seg.id}_raw.wav`);
        const fittedPath = path.join(dubClipsDir, `${seg.id}.wav`);
        fs.writeFileSync(rawPath, wavBuffer);
        const targetDur = Math.max(0.5, seg.endSec - seg.startSec);
        const finalDur = await fitAudioClipToWindow(rawPath, fittedPath, targetDur);
        if (fs.existsSync(rawPath)) fs.rmSync(rawPath, { force: true });

        updatedSegments[i] = {
          ...seg,
          dubAudioUrl: `/media/work/${project.id}/dub_clips/${seg.id}.wav?v=${Date.now()}`,
          dubDurationSec: Math.round(finalDur * 100) / 100,
          dubStatus: 'ready',
          dubError: undefined,
        };
        if (i < updatedSegments.length - 1) {
          await new Promise((r) => setTimeout(r, 650));
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'TTS generation failed';
        if (err instanceof QuotaExhaustedError) {
          quotaErrMsg = msg;
        }
        updatedSegments[i] = {
          ...seg,
          dubStatus: 'error',
          dubError: msg,
        };
      }
    }

    const isYouTube = project.sourceType === 'youtube';
    const videoPath = isYouTube
      ? undefined
      : resolveSafePath(UPLOADS_DIR, path.basename(project.videoUrl));
    const m4aBed = path.join(projectWorkDir, 'background_bed.m4a');
    const wavBed = path.join(projectWorkDir, 'background_bed.wav');
    const bgAudioPath = fs.existsSync(m4aBed)
      ? m4aBed
      : fs.existsSync(wavBed)
      ? wavBed
      : m4aBed;
    if (!fs.existsSync(bgAudioPath)) {
      await createSilentBedAudio(bgAudioPath, project.durationSec);
    }
    const mixedOutPath = path.join(projectWorkDir, 'mixed_dub.m4a');

    await buildMixedDubAudio({
      videoPath,
      bgAudioPath,
      segments: updatedSegments,
      workDir: projectWorkDir,
      outAudioPath: mixedOutPath,
      durationSec: project.durationSec,
      hasAudioStream: isYouTube ? false : project.hasAudioStream,
      audioMix: project.audioMix,
    });

    const hasRemainingErrors = updatedSegments.some((s) => s.dubStatus === 'error');
    const finalError =
      quotaErrMsg ?? (hasRemainingErrors ? 'Some voice lines failed to synthesize.' : undefined);

    const finalProject = updateProject(project.id, (cur) => ({
      ...cur,
      segments: updatedSegments,
      errorMessage: finalError,
      mixedDubUrl: `/media/work/${project.id}/mixed_dub.m4a?v=${Date.now()}`,
    }));

    res.json({ project: finalProject });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to regenerate Somali dubbing.';
    res.status(500).json({ error: message });
  }
});

// Export Video or Subtitle Files
app.post('/api/projects/:id/export', requireAuth, async (req, res) => {
  try {
    const project = getProjectForUser(req.params.id, req.authUser!.uid);
    if (!project) {
      res.status(404).json({ error: 'Project not found.' });
      return;
    }

    const { mode, quality } = req.body as {
      mode?: ExportMode;
      quality?: ExportQuality;
    };

    const exportMode: ExportMode = mode ?? 'subtitled-video';
    const exportQuality: ExportQuality = quality ?? '1080p';

    const projectWorkDir = resolveSafePath(WORK_DIR, project.id);
    const projectOutDir = resolveSafePath(OUTPUTS_DIR, project.id);
    fs.mkdirSync(projectWorkDir, { recursive: true });
    fs.mkdirSync(projectOutDir, { recursive: true });

    const safeBase = project.title
      .replace(/[^a-zA-Z0-9_-]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 40) || 'nolan_voice';

    const ext =
      exportMode === 'srt' || exportMode === 'bilingual-srt'
        ? 'srt'
        : exportMode === 'vtt'
        ? 'vtt'
        : exportMode === 'ass'
        ? 'ass'
        : exportMode === 'txt'
        ? 'txt'
        : exportMode === 'dubbed-audio'
        ? 'm4a'
        : 'mp4';
    const stamp = Date.now().toString(36);
    const filename = `${safeBase}_${exportMode}_${exportQuality}_${stamp}.${ext}`;
    const outFilePath = path.join(projectOutDir, filename);

    const isYouTube = project.sourceType === 'youtube';
    const videoPath = isYouTube
      ? undefined
      : resolveSafePath(UPLOADS_DIR, path.basename(project.videoUrl));
    const mixedDubAudioPath = path.join(projectWorkDir, 'mixed_dub.m4a');

    if (ext === 'mp4') {
      const estimatedBytes = Math.max(25 * 1024 * 1024, project.fileSizeBytes || 0);
      const diskCheck = ensureDiskCapacity(estimatedBytes, getActiveJobProjectIds());
      if (!diskCheck.ok) {
        res.status(507).json({
          error: `Server storage is currently low (${diskCheck.freeMb} MB free) for video rendering. Delete older projects or export lightweight SRT/VTT/ASS subtitles.`,
        });
        return;
      }
    }

    const sizeBytes = await renderVideoExport({
      videoPath,
      mixedDubAudioPath,
      segments: project.segments,
      subtitleStyle: project.subtitleStyle,
      mode: exportMode,
      quality: exportQuality,
      sourceWidth: project.width,
      sourceHeight: project.height,
      durationSec: project.durationSec,
      hasAudioStream: project.hasAudioStream,
      outFilePath,
      workDir: projectWorkDir,
      title: project.title,
      detectedLanguage: project.detectedLanguage,
    });

    const artifact: ExportArtifact = {
      id: `exp_${stamp}`,
      mode: exportMode,
      quality: exportQuality,
      filename,
      url: `/media/outputs/${project.id}/${filename}?download=1`,
      sizeBytes,
      createdAt: new Date().toISOString(),
    };

    updateProject(project.id, (cur) => ({
      ...cur,
      exports: [artifact, ...cur.exports],
    }));

    if (ext === 'mp4') {
      pruneOldProjectVideoExports(project.id, 2);
    }

    const updated = getProjectById(project.id) ?? project;
    res.json({ artifact, project: updated });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Export failed.';
    res.status(500).json({ error: message });
  }
});

app.use(
  (
    err: unknown,
    req: express.Request,
    res: express.Response,
    next: express.NextFunction
  ) => {
    if (res.headersSent) {
      next(err);
      return;
    }
    if (req.path.startsWith('/api/') || req.path.startsWith('/media/')) {
      const msg = err instanceof Error ? err.message : 'Unexpected server error.';
      res.status(400).json({ error: msg });
      return;
    }
    next(err);
  }
);

// Ensure unknown API/media endpoints return JSON 404 instead of SPA index.html
app.all('/api/*', (_req, res) => {
  res.status(404).json({ error: 'API endpoint not found.' });
});

app.all('/media/*', (_req, res) => {
  res.status(404).json({ error: 'Media resource not found.' });
});

// Vite / Static Frontend Hosting
async function startServer(): Promise<void> {
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(
      '/assets',
      express.static(path.join(distDir, 'assets'), {
        maxAge: '1y',
        immutable: true,
      })
    );
    app.use(
      express.static(distDir, {
        setHeaders: (res, filePath) => {
          if (filePath.endsWith('.html')) {
            res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
          }
        },
      })
    );
    app.get('*', (_req, res) => {
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const httpServer = app.listen(PORT, '0.0.0.0', () => {
    console.log(`NOLAN VOICE studio running on http://0.0.0.0:${PORT}`);
    const recovered = recoverOrphanedJobsOnStartup();
    if (recovered > 0) {
      console.log(`Recovered ${recovered} interrupted job(s) from previous session.`);
    }
    const { removedItems } = runServerStorageCleanup(getActiveJobProjectIds());
    if (removedItems > 0) {
      console.log(`Cleaned ${removedItems} stale server storage item(s) on startup.`);
    }
    const cleanupTimer = setInterval(() => {
      cleanupExpiredChunkSessions();
      runServerStorageCleanup(getActiveJobProjectIds());
    }, 10 * 60 * 1000);
    cleanupTimer.unref();
  });
  httpServer.requestTimeout = 0; // Allow multi-gigabyte 3-hour movie uploads & long exports
  httpServer.headersTimeout = 120_000;
  httpServer.keepAliveTimeout = 65_000;
}

void startServer();
