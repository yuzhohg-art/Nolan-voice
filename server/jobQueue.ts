import fs from 'node:fs';
import path from 'node:path';
import type {
  DialogueSegment,
  SomaliVoiceId,
  SpeakerProfile,
  VideoProject,
} from '../src/types.ts';
import {
  analyzeAndTranslateAudioChunk,
  analyzeAndTranslateYouTubeWindow,
  type ChunkAnalysisResult,
  translateYouTubeCaptionsWindow,
} from './gemini.ts';
import {
  buildMixedDubAudio,
  createSilentBedAudio,
  extractAudioForAnalysis,
  extractBackgroundAudio,
  fitAudioClipToWindow,
  normalizeAndOptimizeSubtitles,
  probeAudioDuration,
} from './mediaProcessor.ts';
import {
  ensureDirectories,
  getAllProjects,
  getGlossary,
  getProjectById,
  getProjectForUser,
  getProjectsForUser,
  resolveSafePath,
  UPLOADS_DIR,
  updateProject,
  WORK_DIR,
} from './store.ts';
import { QuotaExhaustedError, synthesizeSomaliVoice } from './voiceEngine.ts';
import {
  fetchYouTubeCaptions,
  fetchYouTubeVideoInfo,
  MAX_MOVIE_DURATION_SEC,
  type YouTubeCaptionCue,
} from './youtube.ts';

const queue: string[] = [];
const activeProjectIds = new Set<string>();
const MAX_CONCURRENT_JOBS = 2;
const CHUNK_CONCURRENCY = 3;

export function getActiveJobProjectIds(): Set<string> {
  return new Set([...activeProjectIds, ...queue]);
}

function setProgress(
  projectId: string,
  step: number,
  label: string,
  detail: string,
  progress: number,
  extra?: Partial<VideoProject>
): void {
  updateProject(projectId, (current) => ({
    ...current,
    ...extra,
    processing: {
      step,
      totalSteps: 6,
      label,
      detail,
      progress,
    },
  }));
}

function chooseDefaultVoiceForGender(
  genderHint: 'male' | 'female' | 'unknown',
  speakerIndex: number,
  fallbackVoice: SomaliVoiceId
): SomaliVoiceId {
  if (speakerIndex === 0) return fallbackVoice;
  if (genderHint === 'female') {
    return speakerIndex % 2 === 1 ? 'somali-female' : 'somali-mature-female';
  }
  if (genderHint === 'male') {
    return speakerIndex % 2 === 1 ? 'somali-young-male' : 'somali-deep';
  }
  return speakerIndex % 2 === 1 ? 'somali-female' : 'somali-male';
}

function formatClockRange(startSec: number, endSec: number): string {
  const fmt = (sec: number) => {
    const s = Math.max(0, Math.round(sec));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const rem = s % 60;
    const pad = (n: number) => String(n).padStart(2, '0');
    return h > 0 ? `${h}:${pad(m)}:${pad(rem)}` : `${pad(m)}:${pad(rem)}`;
  };
  return `${fmt(startSec)}–${fmt(endSec)}`;
}

async function runPipeline(projectId: string): Promise<void> {
  const project = getProjectById(projectId);
  if (!project) return;

  if (project.durationSec > MAX_MOVIE_DURATION_SEC) {
    throw new Error('Video exceeds the maximum supported duration of 3 hours (180 minutes).');
  }

  const projectWorkDir = resolveSafePath(WORK_DIR, projectId);
  const dubClipsDir = path.join(projectWorkDir, 'dub_clips');
  const asrChunksDir = path.join(projectWorkDir, 'asr_chunks');
  fs.mkdirSync(dubClipsDir, { recursive: true });

  try {
    await runPipelineBody(project, projectWorkDir, dubClipsDir);
  } finally {
    // Always remove temporary ASR MP3 chunks so server disk never fills up
    if (fs.existsSync(asrChunksDir)) {
      fs.rmSync(asrChunksDir, { recursive: true, force: true });
    }
  }
}

async function runPipelineBody(
  project: VideoProject,
  projectWorkDir: string,
  dubClipsDir: string
): Promise<void> {
  const projectId = project.id;

  const isYouTube = project.sourceType === 'youtube' && Boolean(project.youtubeUrl);
  const bgBedPath = path.join(projectWorkDir, 'background_bed.m4a');
  let videoPath: string | undefined;

  const allSegments: DialogueSegment[] = [];
  const speakerMap = new Map<string, SpeakerProfile>();
  const glossary = getGlossary(project.ownerId);
  let detectedLanguage = 'Unknown';
  let previousHint = '';

  const appendChunkResult = (result: ChunkAnalysisResult, offsetSec: number) => {
    if (
      result.detectedLanguage &&
      result.detectedLanguage !== 'No speech detected' &&
      detectedLanguage === 'Unknown'
    ) {
      detectedLanguage = result.detectedLanguage;
    }

    for (const raw of result.segments) {
      const speakerKey = raw.speakerLabel.toLowerCase();
      let speaker = speakerMap.get(speakerKey);
      if (!speaker) {
        const spIdx = speakerMap.size;
        const speakerId = `spk_${spIdx + 1}`;
        speaker = {
          id: speakerId,
          label: raw.speakerLabel,
          genderHint: raw.genderHint,
          voiceId: chooseDefaultVoiceForGender(
            raw.genderHint,
            spIdx,
            project.defaultVoiceId
          ),
          lineCount: 0,
        };
        speakerMap.set(speakerKey, speaker);
      }
      speaker.lineCount += 1;

      const absStart = Math.round((offsetSec + raw.startSec) * 100) / 100;
      const absEnd = Math.round((offsetSec + raw.endSec) * 100) / 100;
      const maxDur = project.durationSec > 0 ? project.durationSec : absEnd;

      allSegments.push({
        id: `seg_${allSegments.length + 1}_${Date.now().toString(36)}`,
        index: allSegments.length + 1,
        startSec: absStart,
        endSec: Math.min(maxDur, Math.max(absStart + 0.4, absEnd)),
        speakerId: speaker.id,
        speakerLabel: speaker.label,
        originalText: raw.originalText,
        somaliText: raw.somaliText,
        emotion: raw.emotion,
        dubStatus: 'pending',
      });
    }

    if (result.segments.length > 0) {
      previousHint = result.segments
        .slice(-2)
        .map((s) => `${s.speakerLabel}: ${s.originalText}`)
        .join(' | ');
    }
  };

  if (isYouTube && project.youtubeUrl) {
    // Step 2 (YouTube): Inspect metadata & prepare timing bed
    setProgress(
      projectId,
      2,
      'Analyzing YouTube video & preparing timeline',
      'Inspecting YouTube stream metadata and caption tracks (up to 3 hours).',
      14,
      { status: 'processing', errorMessage: undefined }
    );

    const ytInfo = await fetchYouTubeVideoInfo(project.youtubeUrl);
    let totalDur = ytInfo.durationSec > 0 ? ytInfo.durationSec : project.durationSec;
    const unknownDuration = totalDur <= 0;
    const initialDurForBed = totalDur > 0 ? totalDur : 300;
    if (project.processingMode === 'subtitles-and-dub') {
      await createSilentBedAudio(bgBedPath, initialDurForBed);
    }

    let cachedCues: YouTubeCaptionCue[] | null = null;
    let cachedLangHint: string | undefined;
    let preferCaptionFallback = false;

    const loadCaptionFallback = async () => {
      if (cachedCues !== null) return cachedCues;
      if (ytInfo.captionTracks.length === 0) {
        cachedCues = [];
        return cachedCues;
      }
      const primaryTrack = ytInfo.captionTracks[0];
      cachedLangHint = primaryTrack.name || primaryTrack.languageCode;
      cachedCues = await fetchYouTubeCaptions(primaryTrack.baseUrl);
      return cachedCues;
    };

    const WINDOW_SEC = 300; // 5-minute slices (up to 36 slices for a 3-hour movie)
    const windows: Array<{ startSec: number; endSec: number }> = [];
    if (totalDur > 0) {
      for (let s = 0; s < totalDur; s += WINDOW_SEC) {
        windows.push({ startSec: s, endSec: Math.min(totalDur, s + WINDOW_SEC) });
      }
    } else {
      windows.push({ startSec: 0, endSec: WINDOW_SEC });
    }

    setProgress(
      projectId,
      3,
      'Transcribing YouTube dialogue & detecting speakers',
      `Analyzing ${windows.length} time segment${windows.length > 1 ? 's' : ''} from YouTube.`,
      24,
      {
        durationSec: initialDurForBed,
        bgAudioUrl: `/media/work/${projectId}/background_bed.m4a`,
      }
    );

    let consecutiveEmptyWindows = 0;
    for (let wIdx = 0; wIdx < windows.length; wIdx++) {
      const win = windows[wIdx];
      const winDur = Math.max(5, win.endSec - win.startSec);

      setProgress(
        projectId,
        4,
        'Translating YouTube dialogue into Somali',
        `Window ${wIdx + 1}/${windows.length} (${formatClockRange(win.startSec, win.endSec)}) → Somali.`,
        28 + Math.round(((wIdx + 0.5) / windows.length) * 26)
      );

      let result: ChunkAnalysisResult;

      if (!preferCaptionFallback) {
        try {
          result = await analyzeAndTranslateYouTubeWindow({
            youtubeUrl: ytInfo.canonicalUrl,
            startSec: win.startSec,
            endSec: win.endSec,
            dialect: project.dialect,
            previousTranscriptHint: previousHint,
            detectDuration: unknownDuration && wIdx === 0,
            glossary,
          });
          // Rescue zero-segment windows using YouTube caption tracks when available
          if (result.segments.length === 0) {
            const cues = await loadCaptionFallback();
            const windowCues = cues.filter(
              (c) => c.startSec >= win.startSec - 1 && c.startSec < win.endSec + 1
            );
            if (windowCues.length > 0) {
              const rescued = await translateYouTubeCaptionsWindow({
                cues: windowCues,
                windowStartSec: win.startSec,
                windowDurationSec: winDur,
                dialect: project.dialect,
                languageHint: cachedLangHint,
                glossary,
              });
              if (rescued.segments.length > 0) {
                result = {
                  ...rescued,
                  videoDurationSec: result.videoDurationSec,
                };
              }
            }
          }
        } catch (err) {
          const cues = await loadCaptionFallback();
          if (cues.length > 0) {
            preferCaptionFallback = true;
            const windowCues = cues.filter(
              (c) => c.startSec >= win.startSec - 1 && c.startSec < win.endSec + 1
            );
            result = await translateYouTubeCaptionsWindow({
              cues: windowCues,
              windowStartSec: win.startSec,
              windowDurationSec: winDur,
              dialect: project.dialect,
              languageHint: cachedLangHint,
              glossary,
            });
          } else {
            throw err;
          }
        }
      } else {
        const cues = await loadCaptionFallback();
        const windowCues = cues.filter(
          (c) => c.startSec >= win.startSec - 1 && c.startSec < win.endSec + 1
        );
        result = await translateYouTubeCaptionsWindow({
          cues: windowCues,
          windowStartSec: win.startSec,
          windowDurationSec: winDur,
          dialect: project.dialect,
          languageHint: cachedLangHint,
          glossary,
        });
      }

      // If watch HTML lacked duration, expand remaining windows using Gemini's detected duration
      if (unknownDuration && wIdx === 0 && result.videoDurationSec && result.videoDurationSec > 0) {
        if (result.videoDurationSec > MAX_MOVIE_DURATION_SEC) {
          const mins = Math.round(result.videoDurationSec / 60);
          throw new Error(
            `This YouTube video is ~${mins} minutes long, which exceeds the 3-hour (180-minute) maximum limit.`
          );
        }
        totalDur = result.videoDurationSec;
        for (let s = WINDOW_SEC; s < totalDur; s += WINDOW_SEC) {
          windows.push({ startSec: s, endSec: Math.min(totalDur, s + WINDOW_SEC) });
        }
        await createSilentBedAudio(bgBedPath, totalDur);
        updateProject(projectId, (cur) => ({ ...cur, durationSec: totalDur }));
      } else if (unknownDuration && totalDur <= 0) {
        if (result.segments.length === 0) {
          consecutiveEmptyWindows++;
        } else {
          consecutiveEmptyWindows = 0;
        }
        const lastEnd = result.segments.at(-1)?.endSec ?? 0;
        const mightHaveMore =
          consecutiveEmptyWindows < 2 &&
          win.endSec < MAX_MOVIE_DURATION_SEC &&
          (lastEnd >= winDur - 30 || wIdx === 0);
        if (mightHaveMore && result.segments.length > 0 && lastEnd > winDur - 45) {
          windows.push({
            startSec: win.endSec,
            endSec: Math.min(MAX_MOVIE_DURATION_SEC, win.endSec + WINDOW_SEC),
          });
        }
      }

      appendChunkResult(result, win.startSec);

      const finalObservedDur = Math.max(
        totalDur,
        allSegments.at(-1)?.endSec ?? 0
      );

      // Persist partial segments after each 5-min window for long movies
      updateProject(projectId, (cur) => ({
        ...cur,
        durationSec: unknownDuration && finalObservedDur > 0 ? Math.ceil(finalObservedDur) : cur.durationSec,
        detectedLanguage,
        speakers: Array.from(speakerMap.values()),
        segments: [...allSegments],
      }));
    }
  } else {
    videoPath = resolveSafePath(UPLOADS_DIR, path.basename(project.videoUrl));
    if (!fs.existsSync(videoPath)) {
      throw new Error('Uploaded video file could not be found on server.');
    }

    // Step 2: Extract vocal-clarity audio chunks for fast speech recognition
    setProgress(
      projectId,
      2,
      'Analyzing video & extracting speech audio',
      'Applying vocal clarity filters to isolate speech, Quran recitation, and dialogue from background noise.',
      16,
      { status: 'processing', errorMessage: undefined }
    );

    if (!project.hasAudioStream) {
      throw new Error('This video has no audio track to transcribe.');
    }

    if (project.processingMode === 'subtitles-and-dub') {
      await extractBackgroundAudio(
        videoPath,
        bgBedPath,
        2,
        project.hasAudioStream,
        project.durationSec
      );
    }

    const audioChunks = await extractAudioForAnalysis(
      videoPath,
      projectWorkDir,
      project.durationSec
    );
    if (audioChunks.length === 0) {
      throw new Error('Could not extract audio stream from the uploaded video.');
    }

    // Step 3 & Step 4: Transcribe, diarize, and translate audio chunks in bounded parallel batches (up to 3x faster)
    setProgress(
      projectId,
      3,
      'Transcribing dialogue & detecting speakers',
      `Processing ${audioChunks.length} audio segment${audioChunks.length > 1 ? 's' : ''} with fast multilingual AI.`,
      30
    );

    const chunkResults: Array<ChunkAnalysisResult | null> = new Array(audioChunks.length).fill(null);
    let completedChunks = 0;

    for (let batchStart = 0; batchStart < audioChunks.length; batchStart += CHUNK_CONCURRENCY) {
      const batch = audioChunks.slice(batchStart, batchStart + CHUNK_CONCURRENCY);
      const batchStartHint = previousHint;

      await Promise.all(
        batch.map(async (chunk, offsetInBatch) => {
          const cIdx = batchStart + offsetInBatch;
          const chunkDur = await probeAudioDuration(chunk.path);

          try {
            const result = await analyzeAndTranslateAudioChunk({
              mp3Path: chunk.path,
              chunkDurationSec: chunkDur > 0 ? chunkDur : 60,
              dialect: project.dialect,
              previousTranscriptHint: offsetInBatch === 0 ? batchStartHint : '',
              glossary,
            });
            chunkResults[cIdx] = result;
          } finally {
            // Free disk space immediately after each chunk is transcribed
            if (fs.existsSync(chunk.path)) {
              fs.rmSync(chunk.path, { force: true });
            }
          }

          completedChunks += 1;
          setProgress(
            projectId,
            4,
            'Translating dialogue into Somali',
            `Translated ${completedChunks}/${audioChunks.length} audio segments (${formatClockRange(chunk.offsetSec, chunk.offsetSec + (chunkDur || 60))}).`,
            30 + Math.round((completedChunks / audioChunks.length) * 48)
          );
        })
      );

      // Append completed batch in strict chronological order
      for (let offsetInBatch = 0; offsetInBatch < batch.length; offsetInBatch++) {
        const cIdx = batchStart + offsetInBatch;
        const res = chunkResults[cIdx];
        if (res) {
          appendChunkResult(res, batch[offsetInBatch].offsetSec);
        }
      }

      // Persist partial progress after each parallel batch
      updateProject(projectId, (cur) => ({
        ...cur,
        detectedLanguage,
        speakers: Array.from(speakerMap.values()),
        segments: [...allSegments],
      }));
    }
  }

  const speakers = Array.from(speakerMap.values());
  const latestDur = getProjectById(projectId)?.durationSec ?? project.durationSec;

  // Step 5: Optimize timing, eliminate overlaps, split long lines, and synchronize subtitles
  const optimized = normalizeAndOptimizeSubtitles(allSegments, latestDur, true);
  const finalSegments = optimized.segments;

  setProgress(
    projectId,
    5,
    'Optimizing & synchronizing Somali subtitles',
    `Synchronized ${finalSegments.length} readable Somali subtitle cues across ${speakers.length} speaker${speakers.length === 1 ? '' : 's'}.`,
    85,
    {
      detectedLanguage,
      speakers,
      segments: finalSegments,
    }
  );

  const skipTts = project.processingMode !== 'subtitles-and-dub';
  let quotaErrorMessage: string | null = null;

  // Step 6: Generate Somali AI voices for each segment (unless Subtitles Only mode)
  if (!skipTts && allSegments.length > 0) {
    for (let i = 0; i < allSegments.length; i++) {
      const seg = allSegments[i];
      if (quotaErrorMessage) {
        seg.dubStatus = 'error';
        seg.dubError = quotaErrorMessage;
        continue;
      }

      const spk = speakers.find((s) => s.id === seg.speakerId);
      const voiceId = spk?.voiceId ?? project.defaultVoiceId;

      setProgress(
        projectId,
        6,
        'Generating Somali AI voices',
        `Synthesizing line ${i + 1} of ${allSegments.length} (${spk?.label ?? 'Speaker'}).`,
        58 + Math.round((i / allSegments.length) * 28)
      );

      seg.dubStatus = 'generating';
      updateProject(projectId, (cur) => ({ ...cur, segments: [...allSegments] }));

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

        seg.dubAudioUrl = `/media/work/${projectId}/dub_clips/${seg.id}.wav?v=${Date.now()}`;
        seg.dubDurationSec = Math.round(finalDur * 100) / 100;
        seg.dubStatus = 'ready';
        seg.dubError = undefined;
      } catch (err) {
        seg.dubStatus = 'error';
        if (err instanceof QuotaExhaustedError) {
          quotaErrorMessage = err.message;
          seg.dubError = err.message;
        } else {
          seg.dubError = formatPipelineError(err);
        }
      }

      updateProject(projectId, (cur) => ({ ...cur, segments: [...allSegments] }));

      if (!quotaErrorMessage && i < allSegments.length - 1) {
        await new Promise((r) => setTimeout(r, 650));
      }
    }
  }

  // Step 6: Ready to preview and export subtitles
  if (skipTts) {
    setProgress(
      projectId,
      6,
      'Somali subtitles ready to edit & export',
      `Generated ${finalSegments.length} time-synced Somali subtitle lines ready for customization and export.`,
      100,
      {
        status: 'completed',
      }
    );
    return;
  }

  setProgress(
    projectId,
    7,
    'Mixing Somali dub & background audio',
    'Synchronizing Somali speech clips with preserved music and sound effects.',
    90
  );

  const latest = getProjectById(projectId) ?? project;
  const mixedOutPath = path.join(projectWorkDir, 'mixed_dub.m4a');
  await buildMixedDubAudio({
    videoPath,
    bgAudioPath: bgBedPath,
    segments: latest.segments,
    workDir: projectWorkDir,
    outAudioPath: mixedOutPath,
    durationSec: latest.durationSec,
    hasAudioStream: isYouTube ? false : latest.hasAudioStream,
    audioMix: latest.audioMix,
  });

  // Step 8: Ready to preview and export
  setProgress(
    projectId,
    8,
    'Ready to preview & export',
    quotaErrorMessage
      ? `Somali subtitles completed. Voice dubbing paused: ${quotaErrorMessage}`
      : 'Somali subtitles and AI dubbing track are synchronized and ready.',
    100,
    {
      status: 'completed',
      errorMessage: quotaErrorMessage ?? undefined,
      mixedDubUrl: `/media/work/${projectId}/mixed_dub.m4a?v=${Date.now()}`,
    }
  );
}

function formatPipelineError(err: unknown): string {
  const raw = err instanceof Error ? err.message : 'Processing pipeline failed.';
  try {
    const parsed = JSON.parse(raw) as { error?: { message?: string } };
    if (parsed?.error?.message) return parsed.error.message;
  } catch {
    // Not raw JSON
  }
  return raw;
}

async function runWorkerSlot(nextId: string): Promise<void> {
  activeProjectIds.add(nextId);

  try {
    await runPipeline(nextId);
  } catch (err) {
    const message = formatPipelineError(err);
    try {
      updateProject(nextId, (cur) => ({
        ...cur,
        status: 'failed',
        errorMessage: message,
        processing: {
          ...cur.processing,
          label: 'Processing failed',
          detail: message,
        },
      }));
    } catch {
      // Project may have been deleted
    }
  } finally {
    activeProjectIds.delete(nextId);
    pumpQueue();
  }
}

function pumpQueue(): void {
  while (activeProjectIds.size < MAX_CONCURRENT_JOBS && queue.length > 0) {
    const nextId = queue.shift()!;
    if (activeProjectIds.has(nextId)) continue;
    void runWorkerSlot(nextId);
  }
}

export function enqueueProjectJob(projectId: string): void {
  updateProject(projectId, (cur) => ({
    ...cur,
    status: 'queued',
    errorMessage: undefined,
    processing: {
      step: 1,
      totalSteps: 6,
      label: 'Queued for Somali subtitle AI',
      detail: 'Starting fast background subtitle worker.',
      progress: 8,
    },
  }));

  if (!queue.includes(projectId) && !activeProjectIds.has(projectId)) {
    queue.push(projectId);
  }
  pumpQueue();
}

export function isProjectQueuedOrActive(projectId: string): boolean {
  return activeProjectIds.has(projectId) || queue.includes(projectId);
}

export function cleanupStaleWorkArtifacts(targetProjectId?: string): number {
  ensureDirectories();
  let cleaned = 0;

  if (!fs.existsSync(WORK_DIR)) return cleaned;
  const dirs = targetProjectId
    ? [targetProjectId]
    : fs.readdirSync(WORK_DIR);

  for (const dirName of dirs) {
    if (dirName === '_chunk_uploads' || activeProjectIds.has(dirName)) continue;
    const dirPath = path.join(WORK_DIR, dirName);
    let stat: fs.Stats;
    try {
      stat = fs.statSync(dirPath);
    } catch {
      continue;
    }
    if (!stat.isDirectory()) continue;

    for (const entry of fs.readdirSync(dirPath)) {
      if (
        entry.startsWith('mix_tmp_') ||
        entry === 'asr_chunks' ||
        entry.startsWith('export_') ||
        entry.endsWith('.tmp')
      ) {
        fs.rmSync(path.join(dirPath, entry), { recursive: true, force: true });
        cleaned += 1;
      }
    }
  }
  return cleaned;
}

export async function repairSingleProject(
  projectId: string,
  uid?: string
): Promise<{
  project: VideoProject;
  action: 'already-running' | 'reprocessed' | 'repaired-audio';
}> {
  const project = uid ? getProjectForUser(projectId, uid) : getProjectById(projectId);
  if (!project) {
    throw new Error('Project not found.');
  }

  if (isProjectQueuedOrActive(project.id)) {
    return { project, action: 'already-running' };
  }

  cleanupStaleWorkArtifacts(project.id);

  const isYouTube = project.sourceType === 'youtube' && Boolean(project.youtubeUrl);
  const videoPath = isYouTube
    ? undefined
    : resolveSafePath(UPLOADS_DIR, path.basename(project.videoUrl));

  const needsFullReprocess =
    project.status === 'failed' ||
    project.status === 'queued' ||
    project.status === 'processing' ||
    project.segments.length === 0;

  if (needsFullReprocess) {
    if (!isYouTube && (!videoPath || !fs.existsSync(videoPath))) {
      throw new Error('Original video file is missing from server storage. Please upload it again.');
    }
    enqueueProjectJob(project.id);
    return {
      project: getProjectById(project.id) ?? project,
      action: 'reprocessed',
    };
  }

  const optimized = normalizeAndOptimizeSubtitles(
    project.segments,
    project.durationSec,
    true
  );
  const repaired = updateProject(project.id, (cur) => ({
    ...cur,
    status: 'completed',
    errorMessage: undefined,
    segments: optimized.segments,
    processing: {
      step: 6,
      totalSteps: 6,
      label: 'Somali subtitles verified & synced',
      detail: `Verified ${optimized.segments.length} subtitle cues and resolved timing overlaps.`,
      progress: 100,
    },
  }));
  return { project: repaired, action: 'repaired-audio' };
}

function repairProjectList(list: VideoProject[]): number {
  let repairedCount = 0;

  for (const project of list) {
    const stuck =
      (project.status === 'queued' || project.status === 'processing') &&
      !isProjectQueuedOrActive(project.id);

    if (stuck) {
      if (project.segments.length > 0) {
        const optimized = normalizeAndOptimizeSubtitles(
          project.segments,
          project.durationSec,
          true
        );
        updateProject(project.id, (cur) => ({
          ...cur,
          status: 'completed',
          errorMessage: undefined,
          segments: optimized.segments,
          processing: {
            step: 6,
            totalSteps: 6,
            label: 'Somali subtitles ready to edit & export',
            detail: `Recovered ${optimized.segments.length} synchronized Somali subtitle lines.`,
            progress: 100,
          },
        }));
      } else {
        const canRetry =
          project.sourceType === 'youtube' ||
          fs.existsSync(resolveSafePath(UPLOADS_DIR, path.basename(project.videoUrl)));
        if (canRetry) {
          enqueueProjectJob(project.id);
        } else {
          updateProject(project.id, (cur) => ({
            ...cur,
            status: 'failed',
            errorMessage: 'Original media file could not be found. Please upload again.',
          }));
        }
      }
      repairedCount += 1;
    } else if (project.status === 'failed' && project.segments.length === 0) {
      const canRetry =
        project.sourceType === 'youtube' ||
        fs.existsSync(resolveSafePath(UPLOADS_DIR, path.basename(project.videoUrl)));
      if (canRetry) {
        enqueueProjectJob(project.id);
        repairedCount += 1;
      }
    }
  }

  return repairedCount;
}

export function repairUserStudio(uid: string): {
  repairedCount: number;
  cleanedArtifacts: number;
  projects: VideoProject[];
} {
  ensureDirectories();
  const userProjects = getProjectsForUser(uid);
  let cleanedArtifacts = 0;
  for (const proj of userProjects) {
    cleanedArtifacts += cleanupStaleWorkArtifacts(proj.id);
  }
  const repairedCount = repairProjectList(userProjects);
  return {
    repairedCount,
    cleanedArtifacts,
    projects: getProjectsForUser(uid),
  };
}

export function repairAllStudio(): {
  repairedCount: number;
  cleanedArtifacts: number;
  projects: VideoProject[];
} {
  ensureDirectories();
  const cleanedArtifacts = cleanupStaleWorkArtifacts();
  const repairedCount = repairProjectList(getAllProjects());

  return {
    repairedCount,
    cleanedArtifacts,
    projects: getAllProjects(),
  };
}

export function recoverOrphanedJobsOnStartup(): number {
  const { repairedCount } = repairAllStudio();
  return repairedCount;
}

