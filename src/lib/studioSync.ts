import {
  collection,
  deleteDoc,
  deleteField,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
  type Unsubscribe,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType, type User } from '../firebase';
import type {
  AppSettings,
  DialogueSegment,
  GlossaryEntry,
  LocationPermissionState,
  StudioAlertRecord,
  StudioAlertType,
  StudioTab,
  SubtitleStyle,
  UserPresenceRecord,
  VideoProject,
} from '../types';

export const ADMIN_EMAIL = 'yuzhohg@gmail.com';

export function isStudioAdminEmail(email?: string | null): boolean {
  return Boolean(email && email.trim().toLowerCase() === ADMIN_EMAIL);
}

const DEFAULT_STYLE: SubtitleStyle = {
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

function sanitizeSubtitleStyle(style?: Partial<SubtitleStyle>): SubtitleStyle {
  const rawFont = (style?.fontFamily || '').trim().slice(0, 80);
  const rawColor = (style?.textColor || '').trim().slice(0, 20);
  return {
    fontFamily: rawFont || 'Plus Jakarta Sans',
    fontSize: Math.min(72, Math.max(12, Number(style?.fontSize) || 28)),
    textColor: rawColor.length >= 4 ? rawColor : '#FFFFFF',
    backgroundOpacity: Math.min(1, Math.max(0, Number(style?.backgroundOpacity ?? 0.72))),
    position:
      style?.position === 'top' || style?.position === 'middle' ? style.position : 'bottom',
    subtitlePlacement:
      style?.subtitlePlacement === 'overlay' ? 'overlay' : 'below-video',
    bold: style?.bold !== false,
    outline: style?.outline !== false,
    showOriginalText: style?.showOriginalText !== false,
    wordHighlight: style?.wordHighlight !== false,
  };
}

function stripUndefinedDeep<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function toIsoString(value: unknown, fallback?: string): string {
  if (value instanceof Timestamp) return value.toDate().toISOString();
  if (typeof value === 'string' && value.trim()) return value;
  return fallback || new Date().toISOString();
}

function safeDocId(raw: string, prefix: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120);
  return cleaned || `${prefix}_${Date.now().toString(36)}`;
}

export async function ensureUserProfileAndLoadSettings(
  user: User,
  fallback: AppSettings
): Promise<AppSettings> {
  const uid = user.uid;
  const path = `users/${uid}`;
  const ref = doc(db, 'users', uid);

  const displayName = (user.displayName || user.email || 'Studio User').trim().slice(0, 120);
  const email = (user.email || '').trim().slice(0, 200);
  const photoUrl = user.photoURL ? user.photoURL.trim().slice(0, 500) : undefined;

  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      const payload: Record<string, unknown> = {
        uid,
        displayName,
        email,
        defaultDialect: fallback.defaultDialect,
        defaultVoiceId: fallback.defaultVoiceId,
        defaultVoiceProvider: fallback.defaultVoiceProvider,
        defaultQuality: fallback.defaultQuality,
        defaultSubtitleStyle: sanitizeSubtitleStyle(fallback.defaultSubtitleStyle),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      if (photoUrl) payload.photoUrl = photoUrl;

      await setDoc(ref, payload);
      return fallback;
    }

    const data = snap.data() as Record<string, unknown>;
    const needsProfileSync =
      data.displayName !== displayName ||
      data.email !== email ||
      (photoUrl && data.photoUrl !== photoUrl);

    if (needsProfileSync) {
      const patch: Record<string, unknown> = {
        displayName,
        email,
        updatedAt: serverTimestamp(),
      };
      if (photoUrl) patch.photoUrl = photoUrl;
      await updateDoc(ref, patch);
    }

    return {
      defaultDialect:
        (data.defaultDialect as AppSettings['defaultDialect']) || fallback.defaultDialect,
      defaultVoiceId:
        (data.defaultVoiceId as AppSettings['defaultVoiceId']) || fallback.defaultVoiceId,
      defaultVoiceProvider:
        (data.defaultVoiceProvider as AppSettings['defaultVoiceProvider']) ||
        fallback.defaultVoiceProvider,
      defaultQuality:
        (data.defaultQuality as AppSettings['defaultQuality']) || fallback.defaultQuality,
      defaultSubtitleStyle: sanitizeSubtitleStyle(
        (data.defaultSubtitleStyle as Partial<SubtitleStyle>) ?? fallback.defaultSubtitleStyle
      ),
      glossary: fallback.glossary ?? [],
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function saveUserSettingsToFirestore(
  uid: string,
  settings: AppSettings
): Promise<void> {
  const path = `users/${uid}`;
  const ref = doc(db, 'users', uid);
  try {
    await updateDoc(ref, {
      defaultDialect: settings.defaultDialect,
      defaultVoiceId: settings.defaultVoiceId,
      defaultVoiceProvider: settings.defaultVoiceProvider,
      defaultQuality: settings.defaultQuality,
      defaultSubtitleStyle: sanitizeSubtitleStyle(settings.defaultSubtitleStyle),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function loadUserGlossaryFromFirestore(uid: string): Promise<GlossaryEntry[]> {
  const path = `users/${uid}/glossary`;
  try {
    const q = query(
      collection(db, 'users', uid, 'glossary'),
      where('ownerId', '==', uid),
      limit(200)
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => {
      const data = d.data() as Record<string, unknown>;
      return {
        id: String(data.id || d.id),
        sourceTerm: String(data.sourceTerm || ''),
        somaliTerm: String(data.somaliTerm || ''),
        category: (data.category as GlossaryEntry['category']) || 'general',
        notes: typeof data.notes === 'string' && data.notes ? data.notes : undefined,
        caseSensitive: Boolean(data.caseSensitive),
        createdAt: toIsoString(data.createdAt),
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function syncGlossaryEntryToFirestore(
  uid: string,
  entry: GlossaryEntry
): Promise<void> {
  const id = safeDocId(entry.id, 'gls');
  const path = `users/${uid}/glossary/${id}`;
  const ref = doc(db, 'users', uid, 'glossary', id);
  const notes = entry.notes?.trim().slice(0, 300);

  try {
    const existing = await getDoc(ref);
    if (existing.exists()) {
      await updateDoc(ref, {
        sourceTerm: entry.sourceTerm.trim().slice(0, 160),
        somaliTerm: entry.somaliTerm.trim().slice(0, 160),
        category: entry.category,
        notes: notes ? notes : deleteField(),
        caseSensitive: Boolean(entry.caseSensitive),
        updatedAt: serverTimestamp(),
      });
    } else {
      const payload: Record<string, unknown> = {
        id,
        ownerId: uid,
        sourceTerm: entry.sourceTerm.trim().slice(0, 160),
        somaliTerm: entry.somaliTerm.trim().slice(0, 160),
        category: entry.category,
        caseSensitive: Boolean(entry.caseSensitive),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      if (notes) payload.notes = notes;
      await setDoc(ref, payload);
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function deleteGlossaryEntryFromFirestore(
  uid: string,
  entryId: string
): Promise<void> {
  const id = safeDocId(entryId, 'gls');
  const path = `users/${uid}/glossary/${id}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'glossary', id));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function loadProjectCuesFromFirestore(
  projectId: string,
  uid: string
): Promise<DialogueSegment[]> {
  const path = `projects/${projectId}/cueChunks`;
  try {
    const q = query(
      collection(db, 'projects', projectId, 'cueChunks'),
      where('ownerId', '==', uid),
      limit(100)
    );
    const snap = await getDocs(q);
    const chunks = snap.docs
      .map((d) => d.data() as { chunkIndex?: number; cues?: DialogueSegment[] })
      .sort((a, b) => (a.chunkIndex ?? 0) - (b.chunkIndex ?? 0));

    return chunks.flatMap((c) => (Array.isArray(c.cues) ? c.cues : []));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function loadUserProjectsFromFirestore(uid: string): Promise<VideoProject[]> {
  const path = 'projects';
  try {
    const q = query(collection(db, 'projects'), where('ownerId', '==', uid), limit(50));
    const snap = await getDocs(q);
    const projects: VideoProject[] = [];

    for (const d of snap.docs) {
      const data = d.data() as Record<string, unknown>;
      const projectId = String(data.id || d.id);
      const segments =
        Number(data.segmentCount || 0) > 0
          ? await loadProjectCuesFromFirestore(projectId, uid)
          : [];

      projects.push({
        id: projectId,
        ownerId: uid,
        title: String(data.title || 'Untitled Video'),
        sourceType: data.sourceType === 'youtube' ? 'youtube' : 'upload',
        youtubeId: typeof data.youtubeId === 'string' ? data.youtubeId : undefined,
        youtubeUrl: typeof data.youtubeUrl === 'string' ? data.youtubeUrl : undefined,
        thumbnailUrl: typeof data.thumbnailUrl === 'string' ? data.thumbnailUrl : undefined,
        originalFilename: String(data.originalFilename || `${projectId}.mp4`),
        videoUrl: String(data.videoUrl || ''),
        bgAudioUrl: typeof data.bgAudioUrl === 'string' ? data.bgAudioUrl : undefined,
        mixedDubUrl: typeof data.mixedDubUrl === 'string' ? data.mixedDubUrl : undefined,
        durationSec: Number(data.durationSec) || 0,
        width: Number(data.width) || 1280,
        height: Number(data.height) || 720,
        fps: Number(data.fps) || 30,
        fileSizeBytes: Number(data.fileSizeBytes) || 0,
        hasAudioStream: Boolean(data.hasAudioStream),
        detectedLanguage: String(data.detectedLanguage || 'Unknown'),
        dialect: (data.dialect as VideoProject['dialect']) || 'standard',
        defaultVoiceId: (data.defaultVoiceId as VideoProject['defaultVoiceId']) || 'somali-male',
        voiceProvider: (data.voiceProvider as VideoProject['voiceProvider']) || 'gemini-tts',
        processingMode:
          data.processingMode === 'subtitles-and-dub' ? 'subtitles-and-dub' : 'subtitles-only',
        status: (data.status as VideoProject['status']) || 'completed',
        processing: (data.processing as VideoProject['processing']) || {
          step: 6,
          totalSteps: 6,
          label: 'Somali subtitles ready',
          detail: 'Synced from your personal account.',
          progress: 100,
        },
        errorMessage: typeof data.errorMessage === 'string' ? data.errorMessage : undefined,
        speakers: Array.isArray(data.speakers)
          ? (data.speakers as VideoProject['speakers'])
          : [],
        segments,
        subtitleStyle: sanitizeSubtitleStyle(
          (data.subtitleStyle as Partial<SubtitleStyle>) ?? DEFAULT_STYLE
        ),
        audioMix: (data.audioMix as VideoProject['audioMix']) || {
          removeOriginalDialogue: true,
          dubVolume: 1.0,
          bgVolume: 0.45,
        },
        exports: Array.isArray(data.exports)
          ? (data.exports as VideoProject['exports'])
          : [],
        createdAt: toIsoString(data.createdAt),
        updatedAt: toIsoString(data.updatedAt),
      });
    }

    projects.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
    return projects;
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function syncProjectToFirestore(
  uid: string,
  project: VideoProject,
  options?: { isNew?: boolean }
): Promise<void> {
  const projectId = safeDocId(project.id, 'nv');
  const projPath = `projects/${projectId}`;
  const projRef = doc(db, 'projects', projectId);

  const cleanErr = project.errorMessage?.trim().slice(0, 1000);
  const cleanTitle = (project.title || '').trim().slice(0, 200) || 'Untitled Video';
  const cleanProcessing = {
    step: Math.min(12, Math.max(0, Number(project.processing?.step) || 1)),
    totalSteps: Math.min(12, Math.max(1, Number(project.processing?.totalSteps) || 6)),
    label: String(project.processing?.label || '').slice(0, 160),
    detail: String(project.processing?.detail || '').slice(0, 400),
    progress: Math.min(100, Math.max(0, Number(project.processing?.progress) || 0)),
  };
  const cleanAudioMix = {
    removeOriginalDialogue: Boolean(project.audioMix?.removeOriginalDialogue ?? true),
    dubVolume: Math.min(2, Math.max(0, Number(project.audioMix?.dubVolume ?? 1))),
    bgVolume: Math.min(2, Math.max(0, Number(project.audioMix?.bgVolume ?? 0.45))),
  };
  const cleanSpeakers = stripUndefinedDeep((project.speakers ?? []).slice(0, 50));
  const cleanExports = stripUndefinedDeep((project.exports ?? []).slice(0, 50));
  const cleanStyle = sanitizeSubtitleStyle(project.subtitleStyle);
  const segments = project.segments ?? [];

  const createPayload: Record<string, unknown> = {
    id: projectId,
    ownerId: uid,
    title: cleanTitle,
    sourceType: project.sourceType === 'youtube' ? 'youtube' : 'upload',
    originalFilename: (project.originalFilename || `${projectId}.mp4`).slice(0, 260),
    videoUrl: (project.videoUrl || '').slice(0, 500),
    durationSec: Math.min(15000, Math.max(0, Number(project.durationSec) || 0)),
    width: Math.min(16384, Math.max(0, Number(project.width) || 1280)),
    height: Math.min(16384, Math.max(0, Number(project.height) || 720)),
    fps: Math.min(240, Math.max(0, Number(project.fps) || 30)),
    fileSizeBytes: Math.max(0, Number(project.fileSizeBytes) || 0),
    hasAudioStream: Boolean(project.hasAudioStream),
    detectedLanguage: (project.detectedLanguage || 'Unknown').slice(0, 80),
    dialect: project.dialect || 'standard',
    defaultVoiceId: (project.defaultVoiceId || 'somali-male').slice(0, 40),
    voiceProvider: (project.voiceProvider || 'gemini-tts').slice(0, 40),
    processingMode:
      project.processingMode === 'subtitles-and-dub'
        ? 'subtitles-and-dub'
        : 'subtitles-only',
    status: project.status || 'uploaded',
    processing: cleanProcessing,
    speakers: cleanSpeakers,
    segmentCount: segments.length,
    subtitleStyle: cleanStyle,
    audioMix: cleanAudioMix,
    exports: cleanExports,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };
  if (project.youtubeId) createPayload.youtubeId = project.youtubeId.slice(0, 32);
  if (project.youtubeUrl) createPayload.youtubeUrl = project.youtubeUrl.slice(0, 300);
  if (project.thumbnailUrl) createPayload.thumbnailUrl = project.thumbnailUrl.slice(0, 500);
  if (project.bgAudioUrl) createPayload.bgAudioUrl = project.bgAudioUrl.slice(0, 500);
  if (project.mixedDubUrl) createPayload.mixedDubUrl = project.mixedDubUrl.slice(0, 500);
  if (cleanErr) createPayload.errorMessage = cleanErr;

  const updatePayload: Record<string, unknown> = {
    title: cleanTitle,
    dialect: project.dialect || 'standard',
    defaultVoiceId: (project.defaultVoiceId || 'somali-male').slice(0, 40),
    voiceProvider: (project.voiceProvider || 'gemini-tts').slice(0, 40),
    processingMode:
      project.processingMode === 'subtitles-and-dub'
        ? 'subtitles-and-dub'
        : 'subtitles-only',
    status: project.status || 'uploaded',
    processing: cleanProcessing,
    errorMessage: cleanErr ? cleanErr : deleteField(),
    detectedLanguage: (project.detectedLanguage || 'Unknown').slice(0, 80),
    speakers: cleanSpeakers,
    segmentCount: segments.length,
    subtitleStyle: cleanStyle,
    audioMix: cleanAudioMix,
    exports: cleanExports,
    durationSec: Math.min(15000, Math.max(0, Number(project.durationSec) || 0)),
    updatedAt: serverTimestamp(),
  };
  if (project.bgAudioUrl) updatePayload.bgAudioUrl = project.bgAudioUrl.slice(0, 500);
  if (project.mixedDubUrl) updatePayload.mixedDubUrl = project.mixedDubUrl.slice(0, 500);

  try {
    let createdNow = false;
    if (options?.isNew) {
      try {
        await setDoc(projRef, createPayload);
        createdNow = true;
      } catch {
        // If another tab or earlier sync already created the doc, fall back to update
        await updateDoc(projRef, updatePayload);
      }
    } else {
      const existing = await getDoc(projRef);
      if (!existing.exists()) {
        await setDoc(projRef, createPayload);
        createdNow = true;
      } else {
        await updateDoc(projRef, updatePayload);
      }
    }

    // Sync cueChunks in bounded batches of 150
    const CHUNK_SIZE = 150;
    const totalChunks = Math.ceil(segments.length / CHUNK_SIZE);

    if (createdNow && totalChunks === 0) {
      return;
    }

    const existingChunksSnap = createdNow
      ? null
      : await getDocs(
          query(
            collection(db, 'projects', projectId, 'cueChunks'),
            where('ownerId', '==', uid),
            limit(100)
          )
        );
    const existingIds = new Set(existingChunksSnap?.docs.map((d) => d.id) ?? []);

    for (let i = 0; i < totalChunks; i++) {
      const chunkId = `chunk_${i}`;
      const chunkRef = doc(db, 'projects', projectId, 'cueChunks', chunkId);
      const slice = stripUndefinedDeep(segments.slice(i * CHUNK_SIZE, (i + 1) * CHUNK_SIZE));
      if (existingIds.has(chunkId)) {
        await updateDoc(chunkRef, {
          chunkIndex: i,
          cues: slice,
          updatedAt: serverTimestamp(),
        });
      } else {
        await setDoc(chunkRef, {
          projectId,
          ownerId: uid,
          chunkIndex: i,
          cues: slice,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
    }

    // Delete any trailing chunks if the project now has fewer cues
    if (existingChunksSnap) {
      for (const d of existingChunksSnap.docs) {
        const idxMatch = /^chunk_(\d+)$/.exec(d.id);
        const idxNum = idxMatch ? Number(idxMatch[1]) : -1;
        if (idxNum >= totalChunks) {
          await deleteDoc(d.ref);
        }
      }
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, projPath);
  }
}

export async function deleteProjectFromFirestore(
  uid: string,
  projectId: string
): Promise<void> {
  const safeId = safeDocId(projectId, 'nv');
  const projPath = `projects/${safeId}`;
  const projRef = doc(db, 'projects', safeId);
  try {
    const snap = await getDoc(projRef);
    if (!snap.exists()) return;

    const chunksSnap = await getDocs(
      query(
        collection(db, 'projects', safeId, 'cueChunks'),
        where('ownerId', '==', uid),
        limit(100)
      )
    );
    if (!chunksSnap.empty) {
      const batch = writeBatch(db);
      for (const chunkDoc of chunksSnap.docs) {
        batch.delete(chunkDoc.ref);
      }
      await batch.commit();
    }
    await deleteDoc(projRef);
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, projPath);
  }
}

export async function clearUserProjectsFromFirestore(uid: string): Promise<void> {
  const path = 'projects';
  try {
    const snap = await getDocs(
      query(collection(db, 'projects'), where('ownerId', '==', uid), limit(50))
    );
    for (const d of snap.docs) {
      await deleteProjectFromFirestore(uid, d.id);
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

const sessionWriteLocks = new Map<string, Promise<void>>();

export async function upsertUserSessionInFirestore(
  user: User,
  payload: {
    isLoginEvent?: boolean;
    status: 'online' | 'offline';
    currentTab: StudioTab;
    currentActivity: string;
    activeProjectId?: string;
    activeProjectTitle?: string;
    hasActiveError: boolean;
    lastErrorSummary?: string;
    locationPermission: LocationPermissionState;
    locationLabel?: string;
    latitude?: number;
    longitude?: number;
    timezone?: string;
    deviceInfo?: string;
  }
): Promise<void> {
  const uid = user.uid;
  const path = `userSessions/${uid}`;
  const ref = doc(db, 'userSessions', uid);
  const displayName = (user.displayName || user.email || 'Studio User').trim().slice(0, 120);
  const email = (user.email || '').trim().slice(0, 200);
  const photoUrl = user.photoURL ? user.photoURL.trim().slice(0, 500) : undefined;

  const previous = sessionWriteLocks.get(uid) ?? Promise.resolve();
  const current = previous
    .catch(() => {})
    .then(async () => {
      try {
        await runTransaction(db, async (tx) => {
          const existing = await tx.get(ref);
          if (!existing.exists()) {
            const createData: Record<string, unknown> = {
              uid,
              email,
              displayName,
              status: payload.status,
              currentTab: payload.currentTab,
              currentActivity: (payload.currentActivity || 'Active in Studio').slice(0, 160),
              hasActiveError: Boolean(payload.hasActiveError),
              locationPermission: payload.locationPermission,
              loginCount: 1,
              lastLoginAt: serverTimestamp(),
              lastSeenAt: serverTimestamp(),
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            };
            if (photoUrl) createData.photoUrl = photoUrl;
            if (payload.activeProjectId) {
              createData.activeProjectId = payload.activeProjectId.slice(0, 64);
            }
            if (payload.activeProjectTitle) {
              createData.activeProjectTitle = payload.activeProjectTitle.slice(0, 200);
            }
            if (payload.lastErrorSummary) {
              createData.lastErrorSummary = payload.lastErrorSummary.slice(0, 400);
            }
            if (payload.locationLabel) {
              createData.locationLabel = payload.locationLabel.slice(0, 200);
            }
            if (
              typeof payload.latitude === 'number' &&
              Number.isFinite(payload.latitude) &&
              payload.latitude >= -90 &&
              payload.latitude <= 90
            ) {
              createData.latitude = payload.latitude;
            }
            if (
              typeof payload.longitude === 'number' &&
              Number.isFinite(payload.longitude) &&
              payload.longitude >= -180 &&
              payload.longitude <= 180
            ) {
              createData.longitude = payload.longitude;
            }
            if (payload.timezone) createData.timezone = payload.timezone.slice(0, 80);
            if (payload.deviceInfo) createData.deviceInfo = payload.deviceInfo.slice(0, 120);

            tx.set(ref, createData);
            return;
          }

          const prevData = existing.data() as Record<string, unknown>;
          const prevCount =
            typeof prevData.loginCount === 'number' &&
            Number.isFinite(prevData.loginCount) &&
            prevData.loginCount >= 1
              ? Math.floor(prevData.loginCount)
              : 0;
          const nextCount = Math.min(
            1_000_000,
            Math.max(1, prevCount + (payload.isLoginEvent ? 1 : 0))
          );

          const updateData: Record<string, unknown> = {
            displayName,
            email,
            status: payload.status,
            currentTab: payload.currentTab,
            currentActivity: (payload.currentActivity || 'Active in Studio').slice(0, 160),
            hasActiveError: Boolean(payload.hasActiveError),
            locationPermission: payload.locationPermission,
            loginCount: nextCount,
            lastSeenAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          };
          if (photoUrl) updateData.photoUrl = photoUrl;
          if (payload.isLoginEvent || !prevData.lastLoginAt) {
            updateData.lastLoginAt = serverTimestamp();
          }
          if (payload.status === 'offline') {
            updateData.lastLogoutAt = serverTimestamp();
          }
          if (payload.activeProjectId) {
            updateData.activeProjectId = payload.activeProjectId.slice(0, 64);
          } else if (payload.activeProjectId !== undefined && 'activeProjectId' in prevData) {
            updateData.activeProjectId = deleteField();
          }
          if (payload.activeProjectTitle) {
            updateData.activeProjectTitle = payload.activeProjectTitle.slice(0, 200);
          } else if (
            payload.activeProjectTitle !== undefined &&
            'activeProjectTitle' in prevData
          ) {
            updateData.activeProjectTitle = deleteField();
          }
          if (payload.lastErrorSummary) {
            updateData.lastErrorSummary = payload.lastErrorSummary.slice(0, 400);
          } else if (
            payload.lastErrorSummary !== undefined &&
            'lastErrorSummary' in prevData
          ) {
            updateData.lastErrorSummary = deleteField();
          }
          if (payload.locationLabel) {
            updateData.locationLabel = payload.locationLabel.slice(0, 200);
          }
          if (
            typeof payload.latitude === 'number' &&
            Number.isFinite(payload.latitude) &&
            payload.latitude >= -90 &&
            payload.latitude <= 90
          ) {
            updateData.latitude = payload.latitude;
          }
          if (
            typeof payload.longitude === 'number' &&
            Number.isFinite(payload.longitude) &&
            payload.longitude >= -180 &&
            payload.longitude <= 180
          ) {
            updateData.longitude = payload.longitude;
          }
          if (payload.timezone) updateData.timezone = payload.timezone.slice(0, 80);
          if (payload.deviceInfo) updateData.deviceInfo = payload.deviceInfo.slice(0, 120);

          tx.update(ref, updateData);
        });
      } catch (error) {
        handleFirestoreError(error, OperationType.WRITE, path);
      }
    });

  sessionWriteLocks.set(uid, current);
  await current;
}

export async function markUserSessionOfflineInFirestore(uid: string): Promise<void> {
  const path = `userSessions/${uid}`;
  const ref = doc(db, 'userSessions', uid);
  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) return;
    await updateDoc(ref, {
      status: 'offline',
      currentActivity: 'Signed out',
      lastLogoutAt: serverTimestamp(),
      lastSeenAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function emitStudioAlert(
  user: User,
  payload: {
    type: StudioAlertType;
    message: string;
    locationLabel?: string;
    projectId?: string;
    projectTitle?: string;
  }
): Promise<void> {
  const alertId = `alt_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  const path = `studioAlerts/${alertId}`;
  const ref = doc(db, 'studioAlerts', alertId);

  const data: Record<string, unknown> = {
    id: alertId,
    uid: user.uid,
    email: (user.email || '').trim().slice(0, 200),
    displayName: (user.displayName || user.email || 'Studio User').trim().slice(0, 120),
    type: payload.type,
    message: (payload.message || '').trim().slice(0, 500) || 'Activity logged',
    resolved: false,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  if (user.photoURL) data.photoUrl = user.photoURL.trim().slice(0, 500);
  if (payload.locationLabel) data.locationLabel = payload.locationLabel.trim().slice(0, 200);
  if (payload.projectId) data.projectId = payload.projectId.trim().slice(0, 64);
  if (payload.projectTitle) data.projectTitle = payload.projectTitle.trim().slice(0, 200);

  try {
    await setDoc(ref, data);
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export function subscribeAdminSessions(
  onData: (sessions: UserPresenceRecord[]) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  const q = query(
    collection(db, 'userSessions'),
    orderBy('lastSeenAt', 'desc'),
    limit(100)
  );
  return onSnapshot(
    q,
    (snap) => {
      const list: UserPresenceRecord[] = snap.docs.map((d) => {
        const data = d.data() as Record<string, unknown>;
        return {
          uid: String(data.uid || d.id),
          email: String(data.email || ''),
          displayName: String(data.displayName || 'Studio User'),
          photoUrl: typeof data.photoUrl === 'string' ? data.photoUrl : undefined,
          status: data.status === 'offline' ? 'offline' : 'online',
          currentTab: (data.currentTab as StudioTab) || 'home',
          currentActivity: String(data.currentActivity || 'Active'),
          activeProjectId:
            typeof data.activeProjectId === 'string' ? data.activeProjectId : undefined,
          activeProjectTitle:
            typeof data.activeProjectTitle === 'string' ? data.activeProjectTitle : undefined,
          hasActiveError: Boolean(data.hasActiveError),
          lastErrorSummary:
            typeof data.lastErrorSummary === 'string' ? data.lastErrorSummary : undefined,
          locationPermission:
            (data.locationPermission as LocationPermissionState) || 'prompt',
          locationLabel:
            typeof data.locationLabel === 'string' ? data.locationLabel : undefined,
          latitude: typeof data.latitude === 'number' ? data.latitude : undefined,
          longitude: typeof data.longitude === 'number' ? data.longitude : undefined,
          timezone: typeof data.timezone === 'string' ? data.timezone : undefined,
          deviceInfo: typeof data.deviceInfo === 'string' ? data.deviceInfo : undefined,
          loginCount: Number(data.loginCount) || 1,
          lastLoginAt: toIsoString(data.lastLoginAt),
          lastSeenAt: toIsoString(data.lastSeenAt),
          lastLogoutAt: data.lastLogoutAt ? toIsoString(data.lastLogoutAt) : undefined,
        };
      });
      onData(list);
    },
    (err) => {
      if (onError) onError(err);
      else handleFirestoreError(err, OperationType.LIST, 'userSessions');
    }
  );
}

export function subscribeAdminAlerts(
  onData: (alerts: StudioAlertRecord[]) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  const q = query(
    collection(db, 'studioAlerts'),
    orderBy('createdAt', 'desc'),
    limit(60)
  );
  return onSnapshot(
    q,
    (snap) => {
      const list: StudioAlertRecord[] = snap.docs.map((d) => {
        const data = d.data() as Record<string, unknown>;
        return {
          id: String(data.id || d.id),
          uid: String(data.uid || ''),
          email: String(data.email || ''),
          displayName: String(data.displayName || 'Studio User'),
          photoUrl: typeof data.photoUrl === 'string' ? data.photoUrl : undefined,
          type: (data.type as StudioAlertType) || 'login',
          message: String(data.message || ''),
          locationLabel:
            typeof data.locationLabel === 'string' ? data.locationLabel : undefined,
          projectId: typeof data.projectId === 'string' ? data.projectId : undefined,
          projectTitle:
            typeof data.projectTitle === 'string' ? data.projectTitle : undefined,
          resolved: Boolean(data.resolved),
          resolvedNote:
            typeof data.resolvedNote === 'string' ? data.resolvedNote : undefined,
          resolvedBy: typeof data.resolvedBy === 'string' ? data.resolvedBy : undefined,
          resolvedAt: data.resolvedAt ? toIsoString(data.resolvedAt) : undefined,
          createdAt: toIsoString(data.createdAt),
          updatedAt: toIsoString(data.updatedAt),
        };
      });
      onData(list);
    },
    (err) => {
      if (onError) onError(err);
      else handleFirestoreError(err, OperationType.LIST, 'studioAlerts');
    }
  );
}

export async function loadAllProjectsForAdmin(): Promise<VideoProject[]> {
  const path = 'projects';
  try {
    const snap = await getDocs(query(collection(db, 'projects'), limit(100)));
    const list: VideoProject[] = snap.docs.map((d) => {
      const data = d.data() as Record<string, unknown>;
      return {
        id: String(data.id || d.id),
        ownerId: typeof data.ownerId === 'string' ? data.ownerId : undefined,
        title: String(data.title || 'Untitled Video'),
        sourceType: data.sourceType === 'youtube' ? 'youtube' : 'upload',
        youtubeId: typeof data.youtubeId === 'string' ? data.youtubeId : undefined,
        youtubeUrl: typeof data.youtubeUrl === 'string' ? data.youtubeUrl : undefined,
        thumbnailUrl: typeof data.thumbnailUrl === 'string' ? data.thumbnailUrl : undefined,
        originalFilename: String(data.originalFilename || ''),
        videoUrl: String(data.videoUrl || ''),
        durationSec: Number(data.durationSec) || 0,
        width: Number(data.width) || 1280,
        height: Number(data.height) || 720,
        fps: Number(data.fps) || 30,
        fileSizeBytes: Number(data.fileSizeBytes) || 0,
        hasAudioStream: Boolean(data.hasAudioStream),
        detectedLanguage: String(data.detectedLanguage || 'Unknown'),
        dialect: (data.dialect as VideoProject['dialect']) || 'standard',
        defaultVoiceId: (data.defaultVoiceId as VideoProject['defaultVoiceId']) || 'somali-male',
        voiceProvider: (data.voiceProvider as VideoProject['voiceProvider']) || 'gemini-tts',
        processingMode:
          data.processingMode === 'subtitles-and-dub' ? 'subtitles-and-dub' : 'subtitles-only',
        status: (data.status as VideoProject['status']) || 'completed',
        processing: (data.processing as VideoProject['processing']) || {
          step: 6,
          totalSteps: 6,
          label: 'Ready',
          detail: '',
          progress: 100,
        },
        errorMessage: typeof data.errorMessage === 'string' ? data.errorMessage : undefined,
        speakers: Array.isArray(data.speakers)
          ? (data.speakers as VideoProject['speakers'])
          : [],
        segments: [],
        subtitleStyle: sanitizeSubtitleStyle(
          (data.subtitleStyle as Partial<SubtitleStyle>) ?? DEFAULT_STYLE
        ),
        audioMix: (data.audioMix as VideoProject['audioMix']) || {
          removeOriginalDialogue: true,
          dubVolume: 1,
          bgVolume: 0.45,
        },
        exports: Array.isArray(data.exports)
          ? (data.exports as VideoProject['exports'])
          : [],
        createdAt: toIsoString(data.createdAt),
        updatedAt: toIsoString(data.updatedAt),
      };
    });
    return list.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function resolveStudioAlertInFirestore(
  alertId: string,
  adminEmail: string,
  resolvedNote?: string
): Promise<void> {
  const safeId = safeDocId(alertId, 'alt');
  const path = `studioAlerts/${safeId}`;
  const ref = doc(db, 'studioAlerts', safeId);
  try {
    const patch: Record<string, unknown> = {
      resolved: true,
      resolvedBy: adminEmail.trim().slice(0, 200),
      resolvedAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    if (resolvedNote?.trim()) {
      patch.resolvedNote = resolvedNote.trim().slice(0, 300);
    }
    await updateDoc(ref, patch);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function syncAdminProjectRepairToFirestore(
  project: VideoProject
): Promise<void> {
  const safeId = safeDocId(project.id, 'nv');
  const path = `projects/${safeId}`;
  const ref = doc(db, 'projects', safeId);
  const cleanErr = project.errorMessage?.trim().slice(0, 1000);
  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) return;
    await updateDoc(ref, {
      status: project.status,
      processing: {
        step: Math.min(12, Math.max(0, Number(project.processing?.step) || 1)),
        totalSteps: Math.min(12, Math.max(1, Number(project.processing?.totalSteps) || 6)),
        label: String(project.processing?.label || '').slice(0, 160),
        detail: String(project.processing?.detail || '').slice(0, 400),
        progress: Math.min(100, Math.max(0, Number(project.processing?.progress) || 0)),
      },
      errorMessage: cleanErr ? cleanErr : deleteField(),
      segmentCount: project.segments.length,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

