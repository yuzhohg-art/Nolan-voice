import {
  collection,
  deleteDoc,
  deleteField,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType, type User } from '../firebase';
import type {
  AppSettings,
  DialogueSegment,
  GlossaryEntry,
  SubtitleStyle,
  VideoProject,
} from '../types';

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
  return {
    fontFamily: (style?.fontFamily || 'Plus Jakarta Sans').slice(0, 80),
    fontSize: Math.min(72, Math.max(12, Number(style?.fontSize) || 28)),
    textColor: (style?.textColor || '#FFFFFF').slice(0, 20),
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
  project: VideoProject
): Promise<void> {
  const projectId = safeDocId(project.id, 'nv');
  const projPath = `projects/${projectId}`;
  const projRef = doc(db, 'projects', projectId);

  const cleanErr = project.errorMessage?.trim().slice(0, 1000);
  const cleanTitle = (project.title || 'Untitled Video').trim().slice(0, 200);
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
  const cleanSpeakers = (project.speakers ?? []).slice(0, 50);
  const cleanExports = (project.exports ?? []).slice(0, 50);
  const cleanStyle = sanitizeSubtitleStyle(project.subtitleStyle);

  try {
    const existing = await getDoc(projRef);

    if (!existing.exists()) {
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
        segmentCount: project.segments.length,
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

      await setDoc(projRef, createPayload);
    } else {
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
        segmentCount: project.segments.length,
        subtitleStyle: cleanStyle,
        audioMix: cleanAudioMix,
        exports: cleanExports,
        durationSec: Math.min(15000, Math.max(0, Number(project.durationSec) || 0)),
        updatedAt: serverTimestamp(),
      };
      if (project.bgAudioUrl) updatePayload.bgAudioUrl = project.bgAudioUrl.slice(0, 500);
      if (project.mixedDubUrl) updatePayload.mixedDubUrl = project.mixedDubUrl.slice(0, 500);

      await updateDoc(projRef, updatePayload);
    }

    // Sync cueChunks in bounded batches of 150
    const CHUNK_SIZE = 150;
    const segments = project.segments ?? [];
    const totalChunks = Math.ceil(segments.length / CHUNK_SIZE);

    const existingChunksSnap = await getDocs(
      query(
        collection(db, 'projects', projectId, 'cueChunks'),
        where('ownerId', '==', uid),
        limit(100)
      )
    );
    const existingIds = new Set(existingChunksSnap.docs.map((d) => d.id));

    for (let i = 0; i < totalChunks; i++) {
      const chunkId = `chunk_${i}`;
      const chunkRef = doc(db, 'projects', projectId, 'cueChunks', chunkId);
      const slice = segments.slice(i * CHUNK_SIZE, (i + 1) * CHUNK_SIZE);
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
    for (const d of existingChunksSnap.docs) {
      const idxMatch = /^chunk_(\d+)$/.exec(d.id);
      const idxNum = idxMatch ? Number(idxMatch[1]) : -1;
      if (idxNum >= totalChunks) {
        await deleteDoc(d.ref);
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
  try {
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
    await deleteDoc(doc(db, 'projects', safeId));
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
