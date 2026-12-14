import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import type {
  AudioMixConfig,
  DialogueSegment,
  ExportMode,
  ExportQuality,
  SubtitleStyle,
} from '../src/types.ts';

const execFileAsync = promisify(execFile);
const LARGE_EXEC_OPTS = { maxBuffer: 50 * 1024 * 1024, timeout: 15 * 60 * 1000 };
const SHORT_EXEC_OPTS = { maxBuffer: 10 * 1024 * 1024, timeout: 90 * 1000 };

// Serialize heavy libx264 video renders so concurrent exports never spike CPU/RAM and crash the server
let videoExportChain: Promise<unknown> = Promise.resolve();
function runWithVideoExportSlot<T>(task: () => Promise<T>): Promise<T> {
  const run = videoExportChain.catch(() => {}).then(task);
  videoExportChain = run.catch(() => {});
  return run;
}

export interface MediaMetadata {
  durationSec: number;
  width: number;
  height: number;
  fps: number;
  hasAudioStream: boolean;
  audioChannels: number;
  videoCodec: string;
}

export async function probeMedia(filePath: string): Promise<MediaMetadata> {
  const { stdout } = await execFileAsync(
    'ffprobe',
    [
      '-v',
      'quiet',
      '-print_format',
      'json',
      '-show_format',
      '-show_streams',
      filePath,
    ],
    SHORT_EXEC_OPTS
  );

  const parsed = JSON.parse(stdout) as {
    format?: { duration?: string };
    streams?: Array<{
      codec_type?: string;
      codec_name?: string;
      width?: number;
      height?: number;
      r_frame_rate?: string;
      channels?: number;
      duration?: string;
    }>;
  };

  const streams = parsed.streams ?? [];
  const videoStream = streams.find((s) => s.codec_type === 'video');
  const audioStream = streams.find((s) => s.codec_type === 'audio');

  let fps = 30;
  if (videoStream?.r_frame_rate) {
    const parts = videoStream.r_frame_rate.split('/');
    const num = Number(parts[0]);
    const den = Number(parts[1] || 1);
    if (Number.isFinite(num) && Number.isFinite(den) && den > 0) {
      fps = Math.round((num / den) * 100) / 100;
    }
  }

  const durationRaw =
    Number(parsed.format?.duration) ||
    Number(videoStream?.duration) ||
    Number(audioStream?.duration) ||
    0;

  return {
    durationSec: Math.max(0, Math.round(durationRaw * 1000) / 1000),
    width: videoStream?.width ?? 1280,
    height: videoStream?.height ?? 720,
    fps: fps > 0 ? fps : 30,
    hasAudioStream: Boolean(audioStream),
    audioChannels: audioStream?.channels ?? 0,
    videoCodec: videoStream?.codec_name ?? 'h264',
  };
}

export async function probeAudioDuration(filePath: string): Promise<number> {
  const { stdout } = await execFileAsync(
    'ffprobe',
    [
      '-v',
      'error',
      '-show_entries',
      'format=duration',
      '-of',
      'default=noprint_wrappers=1:nokey=1',
      filePath,
    ],
    SHORT_EXEC_OPTS
  );
  const val = Number(stdout.trim());
  return Number.isFinite(val) ? val : 0;
}

/**
 * Extracts compact mono MP3 for ASR/Gemini analysis.
 * Uses 300-second (5 min) chunks at 32kbps for long movies (up to 3 hours) and 180s chunks for shorter videos.
 */
export async function extractAudioForAnalysis(
  videoPath: string,
  workDir: string,
  durationSec = 0
): Promise<Array<{ path: string; offsetSec: number }>> {
  const chunksDir = path.join(workDir, 'asr_chunks');
  if (fs.existsSync(chunksDir)) {
    fs.rmSync(chunksDir, { recursive: true, force: true });
  }
  fs.mkdirSync(chunksDir, { recursive: true });

  const isLongMovie = durationSec >= 1800; // 30+ minutes
  const segmentTime = isLongMovie ? '300' : '180';
  const bitrate = isLongMovie ? '48k' : '64k';

  // Vocal-clarity filter: attenuates heavy sub-bass/drums, boosts speech & recitation presence (2.2kHz-3.4kHz),
  // and dynamically lifts soft voices buried under background music or reverberant spaces.
  const vocalClarityFilter =
    'highpass=f=85,lowpass=f=7600,equalizer=f=2200:t=q:w=1.0:g=4,equalizer=f=3400:t=q:w=1.2:g=3,dynaudnorm=f=150:g=11:p=0.9';

  const chunkPattern = path.join(chunksDir, 'chunk_%04d.mp3');
  await execFileAsync(
    'ffmpeg',
    [
      '-y',
      '-threads',
      '2',
      '-i',
      videoPath,
      '-vn',
      '-ac',
      '1',
      '-ar',
      '16000',
      '-af',
      vocalClarityFilter,
      '-b:a',
      bitrate,
      '-f',
      'segment',
      '-segment_time',
      segmentTime,
      '-reset_timestamps',
      '1',
      chunkPattern,
    ],
    LARGE_EXEC_OPTS
  );

  const files = fs
    .readdirSync(chunksDir)
    .filter((f) => f.endsWith('.mp3'))
    .sort();

  const results: Array<{ path: string; offsetSec: number }> = [];
  let runningOffset = 0;
  for (const file of files) {
    const fullPath = path.join(chunksDir, file);
    const dur = await probeAudioDuration(fullPath);
    results.push({ path: fullPath, offsetSec: runningOffset });
    runningOffset += dur;
  }
  return results;
}

/**
 * Creates a compact silent stereo audio bed (.m4a or .wav) matching project duration.
 */
export async function createSilentBedAudio(
  outAudioPath: string,
  durationSec: number
): Promise<void> {
  const isWav = outAudioPath.toLowerCase().endsWith('.wav');
  await execFileAsync(
    'ffmpeg',
    [
      '-y',
      '-f',
      'lavfi',
      '-i',
      'anullsrc=r=44100:cl=stereo',
      '-t',
      String(Math.max(1, durationSec)),
      ...(isWav ? ['-c:a', 'pcm_s16le'] : ['-c:a', 'aac', '-b:a', '96k']),
      outAudioPath,
    ],
    LARGE_EXEC_OPTS
  );
}

/**
 * Extracts background music & SFX bed by attenuating center-panned speech (stereo)
 * and applying speech-band attenuation so background ambience/music stays intact.
 * Encodes to AAC .m4a by default so 3-hour movies stay lightweight and stream quickly.
 */
export async function extractBackgroundAudio(
  videoPath: string,
  outAudioPath: string,
  audioChannels: number,
  hasAudioStream: boolean,
  durationSec: number
): Promise<void> {
  if (!hasAudioStream) {
    await createSilentBedAudio(outAudioPath, durationSec);
    return;
  }

  const filterChain =
    audioChannels >= 2
      ? 'pan=stereo|c0=0.85*c0-0.65*c1|c1=0.85*c1-0.65*c0,equalizer=f=1200:t=q:w=1.2:g=-7,aresample=44100'
      : 'equalizer=f=1200:t=q:w=1.0:g=-12,equalizer=f=2400:t=q:w=1.2:g=-9,aresample=44100';

  const isWav = outAudioPath.toLowerCase().endsWith('.wav');
  await execFileAsync(
    'ffmpeg',
    [
      '-y',
      '-i',
      videoPath,
      '-vn',
      '-af',
      filterChain,
      '-ac',
      '2',
      '-ar',
      '44100',
      ...(isWav ? ['-c:a', 'pcm_s16le'] : ['-c:a', 'aac', '-b:a', '192k']),
      outAudioPath,
    ],
    LARGE_EXEC_OPTS
  );
}

/**
 * Adjusts generated TTS WAV clip tempo smoothly if it runs noticeably longer than the speaker window,
 * avoiding unnatural chipmunk speeds (capped between 1.0x and 1.32x).
 */
export async function fitAudioClipToWindow(
  inputWav: string,
  outputWav: string,
  targetDurationSec: number
): Promise<number> {
  const actualDuration = await probeAudioDuration(inputWav);
  if (actualDuration <= 0 || targetDurationSec <= 0.25) {
    fs.copyFileSync(inputWav, outputWav);
    return actualDuration;
  }

  const ratio = actualDuration / targetDurationSec;
  const levelFilter = 'dynaudnorm=f=100:g=9:p=0.92,volume=1.2';
  if (ratio > 1.06) {
    const tempo = Math.min(1.32, Math.max(1.0, ratio));
    await execFileAsync('ffmpeg', [
      '-y',
      '-i',
      inputWav,
      '-af',
      `atempo=${tempo.toFixed(3)},${levelFilter},aresample=44100`,
      '-ac',
      '2',
      '-ar',
      '44100',
      '-c:a',
      'pcm_s16le',
      outputWav,
    ]);
  } else {
    await execFileAsync('ffmpeg', [
      '-y',
      '-i',
      inputWav,
      '-af',
      `${levelFilter},aresample=44100`,
      '-ac',
      '2',
      '-ar',
      '44100',
      '-c:a',
      'pcm_s16le',
      outputWav,
    ]);
  }

  return await probeAudioDuration(outputWav);
}

interface TimedAudioTrack {
  filePath: string;
  startSec: number;
  endSec: number;
}

async function mixAudioTrackGroup(opts: {
  tracks: TimedAudioTrack[];
  outPath: string;
  baseStartSec: number;
  maxDurationSec: number;
  gain: number;
}): Promise<void> {
  const { tracks, outPath, baseStartSec, maxDurationSec, gain } = opts;
  const inputs: string[] = [];
  const filterParts: string[] = [];
  const labels: string[] = [];

  tracks.forEach((t, idx) => {
    inputs.push('-i', t.filePath);
    const delayMs = Math.max(0, Math.round((t.startSec - baseStartSec) * 1000));
    const label = `[t${idx}]`;
    const gainExpr = gain !== 1 ? `,volume=${gain.toFixed(2)}` : '';
    filterParts.push(
      `[${idx}:a]aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo${gainExpr},adelay=${delayMs}|${delayMs}${label}`
    );
    labels.push(label);
  });

  if (labels.length === 1) {
    filterParts.push(`${labels[0]}anull[outa]`);
  } else {
    filterParts.push(
      `${labels.join('')}amix=inputs=${labels.length}:duration=longest:dropout_transition=0:normalize=0[outa]`
    );
  }

  const isWav = outPath.toLowerCase().endsWith('.wav');
  await execFileAsync(
    'ffmpeg',
    [
      '-y',
      ...inputs,
      '-filter_complex',
      filterParts.join(';'),
      '-map',
      '[outa]',
      '-t',
      Math.max(1, maxDurationSec).toFixed(2),
      ...(isWav ? ['-c:a', 'pcm_s16le'] : ['-c:a', 'aac', '-b:a', '192k']),
      outPath,
    ],
    LARGE_EXEC_OPTS
  );
}

/**
 * Mixes all ready Somali dub segments at exact millisecond offsets with either the
 * dialogue-removed background track or the original audio bed, honoring volume sliders.
 * Uses hierarchical batched mixing so full 3-hour movies with thousands of lines mix cleanly.
 */
export async function buildMixedDubAudio(opts: {
  videoPath?: string;
  bgAudioPath: string;
  segments: DialogueSegment[];
  workDir: string;
  outAudioPath: string;
  durationSec: number;
  hasAudioStream: boolean;
  audioMix: AudioMixConfig;
}): Promise<void> {
  const {
    videoPath,
    bgAudioPath,
    segments,
    workDir,
    outAudioPath,
    durationSec,
    hasAudioStream,
    audioMix,
  } = opts;

  const readySegments = segments
    .filter((s) => s.dubStatus === 'ready' && s.dubAudioUrl)
    .map((s) => {
      const cleanUrl = s.dubAudioUrl!.split('?')[0];
      const filename = path.basename(cleanUrl);
      const fullPath = path.join(workDir, 'dub_clips', filename);
      return { seg: s, fullPath };
    })
    .filter((item) => fs.existsSync(item.fullPath))
    .sort((a, b) => a.seg.startSec - b.seg.startSec);

  const bgVol = Math.max(0, Math.min(1.5, audioMix.bgVolume));
  const dubVol = Math.max(0, Math.min(1.8, audioMix.dubVolume * 1.15));

  const useOriginalVideoAudio =
    !audioMix.removeOriginalDialogue && hasAudioStream && videoPath && fs.existsSync(videoPath);
  const baseInputPath = useOriginalVideoAudio ? videoPath! : bgAudioPath;

  const safeDur = Math.max(1, durationSec || (readySegments.at(-1)?.seg.endSec ?? 10));
  const baseFilter =
    !audioMix.removeOriginalDialogue && !hasAudioStream
      ? `[0:a]volume=0[base]`
      : `[0:a]aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo,volume=${bgVol.toFixed(2)}[base]`;

  if (readySegments.length === 0) {
    await execFileAsync(
      'ffmpeg',
      [
        '-y',
        '-i',
        baseInputPath,
        '-filter_complex',
        `${baseFilter};[base]apad=whole_dur=${safeDur.toFixed(2)}[outa]`,
        '-map',
        '[outa]',
        '-t',
        safeDur.toFixed(2),
        '-c:a',
        'aac',
        '-b:a',
        '192k',
        outAudioPath,
      ],
      LARGE_EXEC_OPTS
    );
    return;
  }

  const tempFiles: string[] = [];
  const tempDir = path.join(workDir, `mix_tmp_${Date.now()}`);

  try {
    let activeTracks: TimedAudioTrack[] = readySegments.map((item) => ({
      filePath: item.fullPath,
      startSec: item.seg.startSec,
      endSec: Math.max(item.seg.startSec + 0.5, item.seg.endSec + 1.5),
    }));

    // Reduce in batches of 20 until <= 20 tracks remain for final pass with [base]
    let level = 0;
    while (activeTracks.length > 20) {
      fs.mkdirSync(tempDir, { recursive: true });
      const nextTracks: TimedAudioTrack[] = [];
      const BATCH_SIZE = 20;

      for (let i = 0; i < activeTracks.length; i += BATCH_SIZE) {
        const batch = activeTracks.slice(i, i + BATCH_SIZE);
        const batchStart = Math.max(0, batch[0].startSec);
        const batchEnd = Math.max(...batch.map((t) => t.endSec)) + 1.5;
        const batchPath = path.join(tempDir, `lvl${level}_batch_${i}.wav`);
        tempFiles.push(batchPath);

        await mixAudioTrackGroup({
          tracks: batch,
          outPath: batchPath,
          baseStartSec: batchStart,
          maxDurationSec: Math.max(1, batchEnd - batchStart),
          gain: level === 0 ? dubVol : 1,
        });

        nextTracks.push({
          filePath: batchPath,
          startSec: batchStart,
          endSec: batchEnd,
        });
      }
      activeTracks = nextTracks;
      level++;
    }

    const inputs: string[] = ['-i', baseInputPath];
    const filterParts: string[] = [baseFilter];
    const mixLabels: string[] = ['[base]'];
    const applyDubGain = level === 0 ? dubVol : 1;

    activeTracks.forEach((track, idx) => {
      const inputIdx = idx + 1;
      inputs.push('-i', track.filePath);
      const delayMs = Math.max(0, Math.round(track.startSec * 1000));
      const label = `[seg${idx}]`;
      const gainStr = applyDubGain !== 1 ? `,volume=${applyDubGain.toFixed(2)}` : '';
      filterParts.push(
        `[${inputIdx}:a]aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo${gainStr},adelay=${delayMs}|${delayMs}${label}`
      );
      mixLabels.push(label);
    });

    filterParts.push(
      `${mixLabels.join('')}amix=inputs=${mixLabels.length}:duration=longest:dropout_transition=0:normalize=0,alimiter=limit=0.95[outa]`
    );

    await execFileAsync(
      'ffmpeg',
      [
        '-y',
        ...inputs,
        '-filter_complex',
        filterParts.join(';'),
        '-map',
        '[outa]',
        '-t',
        safeDur.toFixed(2),
        '-c:a',
        'aac',
        '-b:a',
        '192k',
        outAudioPath,
      ],
      LARGE_EXEC_OPTS
    );
  } finally {
    if (fs.existsSync(tempDir)) {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  }
}

function formatSrtTime(sec: number): string {
  const safe = Math.max(0, sec);
  const hours = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = Math.floor(safe % 60);
  const ms = Math.round((safe - Math.floor(safe)) * 1000);
  const pad = (n: number, len = 2) => String(n).padStart(len, '0');
  return `${pad(hours)}:${pad(mins)}:${pad(secs)},${pad(ms === 1000 ? 999 : ms, 3)}`;
}

function formatVttTime(sec: number): string {
  return formatSrtTime(sec).replace(',', '.');
}

function formatAssTime(sec: number): string {
  const safe = Math.max(0, sec);
  const hours = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = Math.floor(safe % 60);
  const cs = Math.min(99, Math.round((safe - Math.floor(safe)) * 100));
  const pad = (n: number, len = 2) => String(n).padStart(len, '0');
  return `${hours}:${pad(mins)}:${pad(secs)}.${pad(cs)}`;
}

export function generateSrtContent(segments: DialogueSegment[]): string {
  return segments
    .map((seg, i) => {
      const start = formatSrtTime(seg.startSec);
      const end = formatSrtTime(Math.max(seg.startSec + 0.3, seg.endSec));
      return `${i + 1}\n${start} --> ${end}\n${seg.somaliText.trim()}`;
    })
    .join('\n\n')
    .concat('\n');
}

export function generateBilingualSrtContent(segments: DialogueSegment[]): string {
  return segments
    .map((seg, i) => {
      const start = formatSrtTime(seg.startSec);
      const end = formatSrtTime(Math.max(seg.startSec + 0.3, seg.endSec));
      const orig = seg.originalText.trim();
      const textBlock = orig ? `${seg.somaliText.trim()}\n${orig}` : seg.somaliText.trim();
      return `${i + 1}\n${start} --> ${end}\n${textBlock}`;
    })
    .join('\n\n')
    .concat('\n');
}

export function generateVttContent(segments: DialogueSegment[]): string {
  const body = segments
    .map((seg) => {
      const start = formatVttTime(seg.startSec);
      const end = formatVttTime(Math.max(seg.startSec + 0.3, seg.endSec));
      return `${start} --> ${end}\n${seg.somaliText.trim()}`;
    })
    .join('\n\n');
  return `WEBVTT\n\n${body}\n`;
}

export function generateTxtTranscript(
  segments: DialogueSegment[],
  title?: string,
  detectedLanguage?: string
): string {
  const headerLines = [
    title ? `${title}` : 'NOLAN VOICE Somali Transcript',
    detectedLanguage ? `Source Language: ${detectedLanguage} -> Somali` : '',
    `Total Lines: ${segments.length}`,
    '----------------------------------------',
  ].filter(Boolean);

  const body = segments
    .map((seg) => {
      const start = formatVttTime(seg.startSec).replace(/\.\d{3}$/, '');
      const speaker = seg.speakerLabel ? `${seg.speakerLabel}: ` : '';
      return `[${start}] ${speaker}${seg.somaliText.trim()}`;
    })
    .join('\n');

  return `${headerLines.join('\n')}\n\n${body}\n`;
}

function splitLongTextPair(text: string): [string, string] | null {
  const clean = text.trim().replace(/\s+/g, ' ');
  if (clean.length < 48) return null;
  const words = clean.split(' ');
  if (words.length < 6) return null;

  const mid = clean.length / 2;
  let bestIdx = -1;
  let bestScore = Infinity;
  let cursor = 0;

  for (let i = 0; i < words.length - 1; i++) {
    cursor += words[i].length + (i > 0 ? 1 : 0);
    const endsPunct = /[.,!?;:]$/.test(words[i]);
    const dist = Math.abs(cursor - mid) - (endsPunct ? 18 : 0);
    if (dist < bestScore && cursor >= 14 && clean.length - cursor >= 14) {
      bestScore = dist;
      bestIdx = i;
    }
  }

  if (bestIdx < 0) return null;
  const first = words.slice(0, bestIdx + 1).join(' ').trim();
  const second = words.slice(bestIdx + 1).join(' ').trim();
  if (!first || !second) return null;
  return [first, second];
}

/**
 * Optimizes subtitle timing and readability:
 * 1) Sorts chronologically & eliminates overlaps
 * 2) Enforces minimum readable duration (0.9s) and snaps micro-gaps (< 0.12s)
 * 3) Splits overly long subtitles (> 88 chars or > 7.5s) into two timed cues
 */
export function normalizeAndOptimizeSubtitles(
  segments: DialogueSegment[],
  maxDurationSec = 0,
  splitLong = true
): { segments: DialogueSegment[]; fixedCount: number; splitCount: number } {
  const sorted = [...segments]
    .filter((s) => s.somaliText.trim().length > 0 || s.originalText.trim().length > 0)
    .sort((a, b) => a.startSec - b.startSec);

  let fixedCount = 0;
  let splitCount = 0;
  const expanded: DialogueSegment[] = [];

  for (const seg of sorted) {
    const dur = Math.max(0.4, seg.endSec - seg.startSec);
    const shouldSplit =
      splitLong &&
      (seg.somaliText.trim().length > 88 || dur > 7.5) &&
      dur >= 2.2;

    if (shouldSplit) {
      const splitSomali = splitLongTextPair(seg.somaliText);
      if (splitSomali) {
        const splitOrig = splitLongTextPair(seg.originalText);
        const ratio = Math.max(
          0.32,
          Math.min(0.68, splitSomali[0].length / Math.max(1, splitSomali[0].length + splitSomali[1].length))
        );
        const midSec = Math.round((seg.startSec + dur * ratio) * 100) / 100;
        expanded.push({
          ...seg,
          endSec: midSec,
          somaliText: splitSomali[0],
          originalText: splitOrig ? splitOrig[0] : seg.originalText,
        });
        expanded.push({
          ...seg,
          id: `${seg.id}_b_${expanded.length}`,
          startSec: Math.round((midSec + 0.04) * 100) / 100,
          somaliText: splitSomali[1],
          originalText: splitOrig ? splitOrig[1] : '',
        });
        splitCount += 1;
        continue;
      }
    }
    expanded.push({ ...seg });
  }

  const ceiling = maxDurationSec > 0 ? maxDurationSec : Number.POSITIVE_INFINITY;
  const finalized: DialogueSegment[] = [];

  for (let i = 0; i < expanded.length; i++) {
    const cur = { ...expanded[i] };
    const next = expanded[i + 1];
    let start = Math.max(0, Math.round(cur.startSec * 100) / 100);
    let end = Math.max(start + 0.9, Math.round(cur.endSec * 100) / 100);

    if (finalized.length > 0) {
      const prev = finalized[finalized.length - 1];
      if (start < prev.endSec + 0.04) {
        start = Math.round((prev.endSec + 0.04) * 100) / 100;
        if (end < start + 0.6) {
          end = Math.round((start + 0.6) * 100) / 100;
        }
        fixedCount += 1;
      } else if (start - prev.endSec > 0.04 && start - prev.endSec < 0.14) {
        // Snap tiny awkward flicker gaps cleanly
        prev.endSec = Math.round((start - 0.04) * 100) / 100;
        fixedCount += 1;
      }
    }

    if (next && end > next.startSec - 0.04) {
      const clamped = Math.round((next.startSec - 0.04) * 100) / 100;
      if (clamped >= start + 0.5) {
        end = clamped;
        fixedCount += 1;
      }
    }

    if (Number.isFinite(ceiling)) {
      start = Math.min(Math.max(0, ceiling - 0.5), start);
      end = Math.min(ceiling, Math.max(start + 0.4, end));
    }

    if (
      Math.abs(start - cur.startSec) > 0.01 ||
      Math.abs(end - cur.endSec) > 0.01
    ) {
      fixedCount += 1;
    }

    finalized.push({
      ...cur,
      index: i + 1,
      startSec: start,
      endSec: end,
    });
  }

  return { segments: finalized, fixedCount, splitCount };
}

function hexToAssColor(hex: string, alphaZeroToOne = 1): string {
  const clean = hex.replace('#', '');
  const full =
    clean.length === 3
      ? clean
          .split('')
          .map((c) => c + c)
          .join('')
      : clean.padEnd(6, 'F').slice(0, 6);
  const r = full.slice(0, 2).toUpperCase();
  const g = full.slice(2, 4).toUpperCase();
  const b = full.slice(4, 6).toUpperCase();
  const alphaByte = Math.round((1 - Math.max(0, Math.min(1, alphaZeroToOne))) * 255)
    .toString(16)
    .padStart(2, '0')
    .toUpperCase();
  return `&H${alphaByte}${b}${g}${r}`;
}

function formatAssKaraokeLine(text: string, durationSec: number): string {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length <= 1) return text;
  const totalCs = Math.max(30, Math.round(durationSec * 100));
  const weights = words.map((w) => {
    const letters = Math.max(2, w.replace(/[^\p{L}\p{N}]/gu, '').length);
    const pause = /[.!?،؛]$/.test(w) ? 2.5 : /[,;:]$/.test(w) ? 1.2 : 0;
    return letters + pause;
  });
  const totalWeight = weights.reduce((sum, x) => sum + x, 0) || words.length;
  let allocated = 0;
  return words
    .map((word, idx) => {
      const cs =
        idx === words.length - 1
          ? Math.max(5, totalCs - allocated)
          : Math.max(5, Math.round((weights[idx] / totalWeight) * totalCs));
      allocated += cs;
      return `{\\kf${cs}}${word}`;
    })
    .join(' ');
}

export function generateAssContent(
  segments: DialogueSegment[],
  style: SubtitleStyle,
  videoWidth: number,
  videoHeight: number,
  belowBandHeight = 0
): string {
  const isBelowBand = belowBandHeight > 0;
  const alignment = isBelowBand
    ? 2
    : style.position === 'top'
    ? 8
    : style.position === 'middle'
    ? 5
    : 2;
  const primaryColor = hexToAssColor(style.textColor, 1);
  const secondaryPrimary = hexToAssColor(style.textColor, 0.55);
  const secondaryTextColor = hexToAssColor('#E2E8F7', 0.96);
  const secondaryOrigFill = hexToAssColor('#8D95B0', 0.65);
  const backColor = hexToAssColor('#000000', isBelowBand ? 0 : style.backgroundOpacity);
  const outlineColor = hexToAssColor('#000000', 0.92);
  const boldFlag = style.bold ? -1 : 0;
  const borderStyle = !isBelowBand && style.backgroundOpacity > 0.05 ? 3 : 1;
  const outlineWidth = style.outline ? 2 : 0;
  const totalHeight = videoHeight + belowBandHeight;
  const scaledFontSize = Math.max(16, Math.round(style.fontSize * (videoHeight / 720)));
  const origFontSize = Math.max(13, Math.round(scaledFontSize * 0.68));
  const showOriginal = style.showOriginalText !== false;
  const wordHighlight = style.wordHighlight !== false;
  const marginV = isBelowBand
    ? Math.max(14, Math.round(belowBandHeight * 0.22))
    : Math.round(videoHeight * 0.06);

  const header = `[Script Info]
ScriptType: v4.00+
PlayResX: ${videoWidth}
PlayResY: ${totalHeight}
WrapStyle: 0
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,${style.fontFamily},${scaledFontSize},${primaryColor},${secondaryPrimary},${outlineColor},${backColor},${boldFlag},0,0,0,100,100,0,0,${borderStyle},${outlineWidth},1,${alignment},40,40,${marginV},1
Style: Original,${style.fontFamily},${origFontSize},${secondaryTextColor},${secondaryOrigFill},${outlineColor},${backColor},0,0,0,0,100,100,0,0,${borderStyle},${outlineWidth},1,${alignment},40,40,${marginV},1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text`;

  const events = segments.map((seg) => {
    const startSec = seg.startSec;
    const endSec = Math.max(startSec + 0.3, seg.endSec);
    const durSec = endSec - startSec;
    const start = formatAssTime(startSec);
    const end = formatAssTime(endSec);
    const safeSomali = seg.somaliText
      .replace(/\r?\n/g, ' ')
      .replace(/[{}]/g, '')
      .trim();
    const safeOrig = seg.originalText
      .replace(/\r?\n/g, ' ')
      .replace(/[{}]/g, '')
      .trim();

    const somaliFormatted = wordHighlight
      ? formatAssKaraokeLine(safeSomali, durSec)
      : safeSomali;
    const origFormatted =
      wordHighlight && safeOrig
        ? formatAssKaraokeLine(safeOrig, durSec)
        : safeOrig;

    const lineText =
      showOriginal && origFormatted
        ? `{\\fad(120,80)}${somaliFormatted}\\N{\\rOriginal}${origFormatted}`
        : `{\\fad(120,80)}${somaliFormatted}`;
    return `Dialogue: 0,${start},${end},Default,${seg.speakerLabel},0,0,0,,${lineText}`;
  });

  return `${header}\n${events.join('\n')}\n`;
}

function getScaleHeight(quality: ExportQuality): number {
  switch (quality) {
    case '480p':
      return 480;
    case '720p':
      return 720;
    case '1080p':
      return 1080;
    case '4k':
      return 2160;
  }
}

export async function renderVideoExport(opts: {
  videoPath?: string;
  mixedDubAudioPath?: string;
  segments: DialogueSegment[];
  subtitleStyle: SubtitleStyle;
  mode: ExportMode;
  quality: ExportQuality;
  sourceWidth: number;
  sourceHeight: number;
  durationSec?: number;
  hasAudioStream: boolean;
  outFilePath: string;
  workDir: string;
  title?: string;
  detectedLanguage?: string;
}): Promise<number> {
  const {
    videoPath,
    mixedDubAudioPath,
    segments,
    subtitleStyle,
    mode,
    quality,
    sourceWidth,
    sourceHeight,
    durationSec = 0,
    hasAudioStream,
    outFilePath,
    workDir,
    title,
    detectedLanguage,
  } = opts;

  if (mode === 'srt') {
    fs.writeFileSync(outFilePath, generateSrtContent(segments), 'utf-8');
    return fs.statSync(outFilePath).size;
  }

  if (mode === 'bilingual-srt') {
    fs.writeFileSync(outFilePath, generateBilingualSrtContent(segments), 'utf-8');
    return fs.statSync(outFilePath).size;
  }

  if (mode === 'vtt') {
    fs.writeFileSync(outFilePath, generateVttContent(segments), 'utf-8');
    return fs.statSync(outFilePath).size;
  }

  if (mode === 'ass') {
    const assText = generateAssContent(
      segments,
      subtitleStyle,
      sourceWidth || 1280,
      sourceHeight || 720,
      0
    );
    fs.writeFileSync(outFilePath, assText, 'utf-8');
    return fs.statSync(outFilePath).size;
  }

  if (mode === 'txt') {
    fs.writeFileSync(
      outFilePath,
      generateTxtTranscript(segments, title, detectedLanguage),
      'utf-8'
    );
    return fs.statSync(outFilePath).size;
  }

  if (mode === 'dubbed-audio') {
    if (!mixedDubAudioPath || !fs.existsSync(mixedDubAudioPath)) {
      throw new Error('Somali dubbed audio track has not been synthesized yet.');
    }
    fs.copyFileSync(mixedDubAudioPath, outFilePath);
    return fs.statSync(outFilePath).size;
  }

  if (!videoPath || !fs.existsSync(videoPath)) {
    throw new Error(
      'MP4 video export is only available for uploaded video files. For YouTube links, export SRT, Bilingual SRT, VTT, ASS, or Transcript TXT.'
    );
  }

  const targetH = getScaleHeight(quality);
  const needsScale = targetH !== sourceHeight;
  const needsBurnSubs = mode === 'subtitled-video' || mode === 'dubbed-subtitled-video';
  const needsDubAudio = mode === 'dubbed-video' || mode === 'dubbed-subtitled-video';
  const useBelowBand =
    needsBurnSubs && (subtitleStyle.subtitlePlacement ?? 'below-video') === 'below-video';

  const effectiveH = needsScale ? targetH : sourceHeight;
  const effectiveW = needsScale
    ? Math.round(((sourceWidth / Math.max(1, sourceHeight)) * targetH) / 2) * 2
    : sourceWidth;
  const showOriginal = subtitleStyle.showOriginalText !== false;
  const belowBandH = useBelowBand
    ? Math.max(showOriginal ? 118 : 96, Math.round((effectiveH * (showOriginal ? 0.21 : 0.16)) / 2) * 2)
    : 0;

  return runWithVideoExportSlot(async () => {
    const assPath = path.join(workDir, `export_${Date.now()}_${Math.random().toString(36).slice(2, 6)}.ass`);
    try {
      if (needsBurnSubs) {
        fs.writeFileSync(
          assPath,
          generateAssContent(segments, subtitleStyle, effectiveW, effectiveH, belowBandH),
          'utf-8'
        );
      }

      const args: string[] = ['-y', '-threads', '2', '-i', videoPath];
      const useDubFile = Boolean(needsDubAudio && mixedDubAudioPath && fs.existsSync(mixedDubAudioPath));

      if (useDubFile && mixedDubAudioPath) {
        args.push('-i', mixedDubAudioPath);
      }

      const vfChain: string[] = [];
      if (needsScale) {
        vfChain.push(`scale=-2:${targetH}`);
      }
      if (useBelowBand && belowBandH > 0) {
        vfChain.push(`pad=${effectiveW}:${effectiveH + belowBandH}:0:0:color=#090A0F`);
      }
      if (needsBurnSubs) {
        const escapedAss = assPath.replace(/\\/g, '/').replace(/:/g, '\\:');
        vfChain.push(`ass=${escapedAss}`);
      }

      if (vfChain.length > 0) {
        const preset = durationSec >= 600 ? 'ultrafast' : 'veryfast';
        args.push('-vf', vfChain.join(','));
        args.push('-c:v', 'libx264', '-preset', preset, '-crf', '21', '-pix_fmt', 'yuv420p');
      } else {
        args.push('-c:v', 'copy');
      }

      if (useDubFile) {
        args.push('-map', '0:v:0', '-map', '1:a:0', '-c:a', 'aac', '-b:a', '160k', '-shortest');
      } else if (hasAudioStream) {
        args.push('-map', '0:v:0', '-map', '0:a:0', '-c:a', 'aac', '-b:a', '160k');
      } else {
        args.push('-map', '0:v:0', '-an');
      }

      args.push('-movflags', '+faststart', outFilePath);

      await execFileAsync('ffmpeg', args, LARGE_EXEC_OPTS);
      return fs.statSync(outFilePath).size;
    } finally {
      if (fs.existsSync(assPath)) {
        fs.rmSync(assPath, { force: true });
      }
    }
  });
}
