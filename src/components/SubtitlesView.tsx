import {
  BookOpen,
  Captions,
  Check,
  Clock,
  Download,
  Loader2,
  Merge,
  Plus,
  Redo2,
  RefreshCw,
  Replace,
  Save,
  Scissors,
  Search,
  Share2,
  Sparkles,
  Trash2,
  Undo2,
  Wand2,
  Wrench,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  aiPolishSubtitles,
  applyGlossaryToProject,
  autoSyncSubtitles,
  DIALECT_OPTIONS,
  formatTimecode,
  getPublicShareUrl,
  patchProject,
  refineSubtitleSegment,
  repairProject,
  retranslateProject,
} from '../lib/api';
import type {
  DialogueSegment,
  GlossaryEntry,
  SomaliDialect,
  SubtitlePlacement,
  SubtitlePolishMode,
  SubtitlePosition,
  SubtitleStyle,
  VideoProject,
} from '../types';
import { ExportModal } from './ExportModal';
import type { NavTab } from './HomeView';
import { VideoStudioPlayer } from './VideoStudioPlayer';

interface SubtitlesViewProps {
  project: VideoProject | null;
  glossary?: GlossaryEntry[];
  onProjectUpdated: (project: VideoProject) => void;
  onNavigate: (tab: NavTab) => void;
}

const FONT_CHOICES = [
  'Plus Jakarta Sans',
  'DM Sans',
  'Arial',
  'Verdana',
  'Georgia',
  'JetBrains Mono',
];

const COLOR_SWATCHES = [
  '#FFFFFF',
  '#22D3EE',
  '#F472B6',
  '#FDE047',
  '#93C5FD',
  '#C4B5FD',
  '#86EFAC',
];

const STYLE_PRESETS: Array<{
  id: string;
  label: string;
  swatch: string;
  patch: Partial<SubtitleStyle>;
}> = [
  {
    id: 'tiktok-neon',
    label: 'TikTok Neon',
    swatch: '#22D3EE',
    patch: {
      fontFamily: 'Plus Jakarta Sans',
      fontSize: 32,
      subtitlePlacement: 'overlay',
      position: 'middle',
      textColor: '#22D3EE',
      backgroundOpacity: 0.72,
      bold: true,
      outline: true,
      wordHighlight: true,
    },
  },
  {
    id: 'cinematic-clean',
    label: 'Cinematic Clean',
    swatch: '#FFFFFF',
    patch: {
      fontFamily: 'Georgia',
      fontSize: 26,
      subtitlePlacement: 'below-video',
      position: 'bottom',
      textColor: '#FFFFFF',
      backgroundOpacity: 0.9,
      bold: false,
      outline: true,
      showOriginalText: true,
      wordHighlight: false,
    },
  },
  {
    id: 'cyberpunk-bold',
    label: 'Cyberpunk Bold',
    swatch: '#F472B6',
    patch: {
      fontFamily: 'JetBrains Mono',
      fontSize: 30,
      subtitlePlacement: 'overlay',
      position: 'bottom',
      textColor: '#F472B6',
      backgroundOpacity: 0.85,
      bold: true,
      outline: true,
      wordHighlight: true,
    },
  },
  {
    id: 'cinema',
    label: 'Cinema Band',
    swatch: '#C4B5FD',
    patch: {
      fontFamily: 'Plus Jakarta Sans',
      fontSize: 28,
      subtitlePlacement: 'below-video',
      position: 'bottom',
      textColor: '#FFFFFF',
      backgroundOpacity: 0.85,
      bold: true,
      outline: true,
      wordHighlight: true,
    },
  },
  {
    id: 'yellow',
    label: 'Broadcast Yellow',
    swatch: '#FDE047',
    patch: {
      fontFamily: 'DM Sans',
      fontSize: 28,
      subtitlePlacement: 'overlay',
      position: 'bottom',
      textColor: '#FDE047',
      backgroundOpacity: 0.65,
      bold: true,
      outline: true,
    },
  },
  {
    id: 'contrast',
    label: 'High Contrast',
    swatch: '#93C5FD',
    patch: {
      fontFamily: 'Verdana',
      fontSize: 30,
      subtitlePlacement: 'below-video',
      position: 'bottom',
      textColor: '#93C5FD',
      backgroundOpacity: 0.95,
      bold: true,
      outline: true,
    },
  },
];

function isPresetActive(
  style: SubtitleStyle,
  patch: Partial<SubtitleStyle>
): boolean {
  return (Object.keys(patch) as Array<keyof SubtitleStyle>).every((key) => {
    if (key === 'textColor') {
      return style.textColor.toUpperCase() === String(patch.textColor).toUpperCase();
    }
    if (key === 'subtitlePlacement') {
      return (style.subtitlePlacement ?? 'below-video') === patch.subtitlePlacement;
    }
    return style[key] === patch[key];
  });
}

const PAGE_SIZE = 50;

function getSegmentCps(seg: DialogueSegment): number {
  const dur = Math.max(0.4, seg.endSec - seg.startSec);
  return Math.round(seg.somaliText.trim().length / dur);
}

function needsAttention(
  seg: DialogueSegment,
  nextSeg?: DialogueSegment
): boolean {
  const len = seg.somaliText.trim().length;
  const cps = getSegmentCps(seg);
  const overlapsNext = Boolean(nextSeg && seg.endSec > nextSeg.startSec + 0.01);
  return len > 84 || cps > 22 || overlapsNext || seg.endSec - seg.startSec < 0.7;
}

export function SubtitlesView({
  project,
  glossary = [],
  onProjectUpdated,
  onNavigate,
}: SubtitlesViewProps) {
  const [segments, setSegments] = useState<DialogueSegment[]>(project?.segments ?? []);
  const [history, setHistory] = useState<DialogueSegment[][]>([]);
  const [redoStack, setRedoStack] = useState<DialogueSegment[][]>([]);
  const [dirty, setDirty] = useState(false);

  const [style, setStyle] = useState<SubtitleStyle>(
    project?.subtitleStyle ?? {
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
    }
  );
  const [dialect, setDialect] = useState<SomaliDialect>(project?.dialect ?? 'standard');

  const [searchQuery, setSearchQuery] = useState('');
  const [speakerFilter, setSpeakerFilter] = useState<string>('all');
  const [qualityFilter, setQualityFilter] = useState<'all' | 'attention'>('all');
  const [autoScroll, setAutoScroll] = useState(true);
  const [page, setPage] = useState(0);

  const [showFindReplace, setShowFindReplace] = useState(false);
  const [findTerm, setFindTerm] = useState('');
  const [replaceTerm, setReplaceTerm] = useState('');
  const [showSyncBar, setShowSyncBar] = useState(false);
  const [customShiftSec, setCustomShiftSec] = useState('0.25');
  const [shiftFromPlayhead, setShiftFromPlayhead] = useState(false);

  const [seekToSec, setSeekToSec] = useState<number | null>(null);
  const [currentSec, setCurrentSec] = useState(0);
  const [saving, setSaving] = useState(false);
  const [retranslating, setRetranslating] = useState(false);
  const [polishingMode, setPolishingMode] = useState<SubtitlePolishMode | null>(null);
  const [syncingTiming, setSyncingTiming] = useState(false);
  const [applyingGlossary, setApplyingGlossary] = useState(false);
  const [refiningSegId, setRefiningSegId] = useState<string | null>(null);
  const [repairing, setRepairing] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const listRef = useRef<HTMLDivElement | null>(null);
  const lastProjectIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (!project) return;
    setSegments(project.segments);
    setStyle({
      ...project.subtitleStyle,
      showOriginalText: project.subtitleStyle.showOriginalText !== false,
      wordHighlight: project.subtitleStyle.wordHighlight !== false,
    });
    setDialect(project.dialect);
    setDirty(false);
    if (lastProjectIdRef.current !== project.id) {
      lastProjectIdRef.current = project.id;
      setHistory([]);
      setRedoStack([]);
      setPage(0);
    }
  }, [project]);

  const commitSegments = (updater: (prev: DialogueSegment[]) => DialogueSegment[]) => {
    setSegments((prev) => {
      const next = updater(prev);
      setHistory((h) => [...h.slice(-24), prev]);
      setRedoStack([]);
      setDirty(true);
      return next;
    });
  };

  const handleUndo = () => {
    if (history.length === 0) return;
    const previous = history[history.length - 1];
    setHistory((h) => h.slice(0, -1));
    setRedoStack((r) => [segments, ...r.slice(0, 24)]);
    setSegments(previous);
    setDirty(true);
  };

  const handleRedo = () => {
    if (redoStack.length === 0) return;
    const next = redoStack[0];
    setRedoStack((r) => r.slice(1));
    setHistory((h) => [...h.slice(-24), segments]);
    setSegments(next);
    setDirty(true);
  };

  const attentionIds = useMemo(() => {
    const ids = new Set<string>();
    for (let i = 0; i < segments.length; i++) {
      if (needsAttention(segments[i], segments[i + 1])) {
        ids.add(segments[i].id);
      }
    }
    return ids;
  }, [segments]);

  const filteredSegments = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return segments.filter((seg) => {
      if (speakerFilter !== 'all' && seg.speakerId !== speakerFilter) return false;
      if (qualityFilter === 'attention' && !attentionIds.has(seg.id)) return false;
      if (!q) return true;
      return (
        seg.somaliText.toLowerCase().includes(q) ||
        seg.originalText.toLowerCase().includes(q)
      );
    });
  }, [segments, searchQuery, speakerFilter, qualityFilter, attentionIds]);

  const totalPages = Math.max(1, Math.ceil(filteredSegments.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages - 1);
  const pagedSegments = useMemo(() => {
    const start = safePage * PAGE_SIZE;
    return filteredSegments.slice(start, start + PAGE_SIZE);
  }, [filteredSegments, safePage]);

  // Auto-follow active video cue across pages and scroll smoothly inside the editor container
  useEffect(() => {
    if (!autoScroll || filteredSegments.length === 0) return;
    const activeIdx = filteredSegments.findIndex(
      (s) => currentSec >= s.startSec && currentSec <= s.endSec
    );
    if (activeIdx < 0) return;
    const targetPage = Math.floor(activeIdx / PAGE_SIZE);
    if (targetPage !== safePage) {
      setPage(targetPage);
    }
    const activeId = filteredSegments[activeIdx].id;
    const rowEl = listRef.current?.querySelector(
      `[data-seg-id="${activeId}"]`
    ) as HTMLElement | null;
    if (rowEl && listRef.current) {
      const cTop = listRef.current.scrollTop;
      const cHeight = listRef.current.clientHeight;
      const rTop = rowEl.offsetTop - listRef.current.offsetTop;
      if (rTop < cTop || rTop > cTop + cHeight - 120) {
        listRef.current.scrollTo({ top: Math.max(0, rTop - 72), behavior: 'smooth' });
      }
    }
  }, [currentSec, autoScroll, filteredSegments, safePage]);

  // Keyboard shortcuts: Ctrl/Cmd+S Save, Ctrl/Cmd+Z Undo
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        if (project && !saving) void handleSaveChanges();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  if (!project) {
    return (
      <div className="rounded-xl border border-white/10 bg-[#11131D] p-10 text-center space-y-3">
        <Captions className="w-8 h-8 text-[#7C5CFF] mx-auto" />
        <h2 className="text-base font-semibold text-white">No active video project</h2>
        <p className="text-xs text-[#8D95B0] max-w-md mx-auto">
          Upload a video or select an existing project from My Projects to edit Somali subtitles
          and customize subtitle appearance.
        </p>
        <button
          type="button"
          onClick={() => onNavigate('upload')}
          className="px-4 py-2 rounded-lg bg-[#7C5CFF] hover:bg-[#6A48F5] text-xs font-semibold text-white"
        >
          Upload Video
        </button>
      </div>
    );
  }

  const updateSegmentField = (id: string, patch: Partial<DialogueSegment>) => {
    setSegments((prev) =>
      prev.map((seg) => (seg.id === id ? { ...seg, ...patch } : seg))
    );
    setDirty(true);
  };

  const updateStyle = (patch: Partial<SubtitleStyle>) => {
    setStyle((s) => ({ ...s, ...patch }));
    setDirty(true);
  };

  const handleSaveChanges = async () => {
    setSaving(true);
    setNotice(null);
    try {
      const reindexed = [...segments]
        .sort((a, b) => a.startSec - b.startSec)
        .map((s, idx) => ({ ...s, index: idx + 1 }));
      const updated = await patchProject(project.id, {
        segments: reindexed,
        subtitleStyle: style,
        dialect,
      });
      onProjectUpdated(updated);
      setDirty(false);
      setNotice('Subtitles and styling saved.');
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Save failed.');
    } finally {
      setSaving(false);
    }
  };

  const handleRetranslate = async () => {
    setRetranslating(true);
    setNotice(null);
    try {
      const updated = await retranslateProject(project.id, dialect);
      onProjectUpdated(updated);
      setNotice(`Translated into ${DIALECT_OPTIONS.find((d) => d.id === dialect)?.label}.`);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Retranslation failed.');
    } finally {
      setRetranslating(false);
    }
  };

  const handleAutoSync = async () => {
    setSyncingTiming(true);
    setNotice(null);
    try {
      if (dirty) {
        await patchProject(project.id, { segments, subtitleStyle: style, dialect });
      }
      const res = await autoSyncSubtitles(project.id, true);
      onProjectUpdated(res.project);
      setDirty(false);
      setNotice(
        `Timing optimized: ${res.fixedCount} timing adjustment${res.fixedCount === 1 ? '' : 's'} and ${res.splitCount} long-line split${res.splitCount === 1 ? '' : 's'}.`
      );
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Timing optimization failed.');
    } finally {
      setSyncingTiming(false);
    }
  };

  const handleAiPolish = async (mode: SubtitlePolishMode) => {
    setPolishingMode(mode);
    setNotice(null);
    try {
      if (dirty) {
        await patchProject(project.id, { segments, subtitleStyle: style, dialect });
      }
      const res = await aiPolishSubtitles(project.id, mode);
      onProjectUpdated(res.project);
      setDirty(false);
      const label =
        mode === 'concise'
          ? 'fast reading speed'
          : mode === 'grammar'
          ? 'Somali spelling & grammar'
          : 'natural Somali';
      setNotice(
        `AI polished ${res.updatedCount} subtitle line${res.updatedCount === 1 ? '' : 's'} for ${label}.`
      );
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'AI polish failed.');
    } finally {
      setPolishingMode(null);
    }
  };

  const handleRefineLine = async (seg: DialogueSegment) => {
    setRefiningSegId(seg.id);
    setNotice(null);
    try {
      if (dirty) {
        await patchProject(project.id, { segments, subtitleStyle: style, dialect });
        setDirty(false);
      }
      const res = await refineSubtitleSegment(project.id, seg.id, { dialect });
      onProjectUpdated(res.project);
      setNotice(`Refined cue #${seg.index} with surrounding context.`);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Could not refine line.');
    } finally {
      setRefiningSegId(null);
    }
  };

  const handleApplyGlossary = async () => {
    if (glossary.length === 0) {
      onNavigate('glossary');
      return;
    }
    setApplyingGlossary(true);
    setNotice(null);
    try {
      if (dirty) {
        await patchProject(project.id, { segments, subtitleStyle: style, dialect });
        setDirty(false);
      }
      const res = await applyGlossaryToProject(project.id, 'ai');
      onProjectUpdated(res.project);
      setNotice(
        res.updatedCount > 0
          ? `Applied custom glossary to ${res.updatedCount} subtitle line${res.updatedCount === 1 ? '' : 's'}.`
          : 'No lines needed updates for your current glossary.'
      );
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Failed to apply glossary.');
    } finally {
      setApplyingGlossary(false);
    }
  };

  const handleAutoRepair = async () => {
    setRepairing(true);
    setNotice(null);
    try {
      const res = await repairProject(project.id);
      onProjectUpdated(res.project);
      setNotice(
        res.action === 'reprocessed'
          ? 'Mashruuca waa la hagaajiyay — AI-ga ayaa dib u baaraya hadallada.'
          : 'Qoraalka iyo waqtiga subtitle-ka waa la hagaajiyay.'
      );
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Auto-repair failed.');
    } finally {
      setRepairing(false);
    }
  };

  const handleShiftTiming = (deltaSec: number) => {
    if (!Number.isFinite(deltaSec) || deltaSec === 0) return;
    commitSegments((prev) =>
      prev.map((seg) => {
        if (shiftFromPlayhead && seg.endSec < currentSec) return seg;
        const nextStart = Math.max(0, Math.round((seg.startSec + deltaSec) * 100) / 100);
        const dur = Math.max(0.4, seg.endSec - seg.startSec);
        return {
          ...seg,
          startSec: nextStart,
          endSec: Math.round((nextStart + dur) * 100) / 100,
        };
      })
    );
    setNotice(
      `Shifted ${shiftFromPlayhead ? 'upcoming' : 'all'} cues by ${deltaSec > 0 ? '+' : ''}${deltaSec.toFixed(2)}s. Save to persist.`
    );
  };

  const handleFindReplaceAll = () => {
    const q = findTerm.trim();
    if (!q) return;
    let count = 0;
    const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(escaped, 'gi');
    commitSegments((prev) =>
      prev.map((seg) => {
        if (!regex.test(seg.somaliText)) return seg;
        regex.lastIndex = 0;
        count += 1;
        return {
          ...seg,
          somaliText: seg.somaliText.replace(regex, replaceTerm),
        };
      })
    );
    setNotice(
      count > 0
        ? `Replaced "${q}" in ${count} Somali subtitle line${count === 1 ? '' : 's'}.`
        : `No occurrences of "${q}" found in Somali subtitles.`
    );
  };

  const handleSplitSegment = (seg: DialogueSegment) => {
    const clean = seg.somaliText.trim();
    const words = clean.split(/\s+/);
    const dur = Math.max(0.8, seg.endSec - seg.startSec);
    const midWord = Math.max(1, Math.floor(words.length / 2));
    const partA = words.length > 1 ? words.slice(0, midWord).join(' ') : clean;
    const partB = words.length > 1 ? words.slice(midWord).join(' ') : clean;
    const midSec = Math.round((seg.startSec + dur / 2) * 100) / 100;

    commitSegments((prev) => {
      const idx = prev.findIndex((s) => s.id === seg.id);
      if (idx < 0) return prev;
      const first: DialogueSegment = { ...seg, endSec: midSec, somaliText: partA };
      const second: DialogueSegment = {
        ...seg,
        id: `${seg.id}_s_${Date.now().toString(36)}`,
        startSec: Math.round((midSec + 0.04) * 100) / 100,
        somaliText: partB,
        originalText: '',
      };
      const next = [...prev.slice(0, idx), first, second, ...prev.slice(idx + 1)];
      return next.map((item, i) => ({ ...item, index: i + 1 }));
    });
  };

  const handleMergeWithNext = (segId: string) => {
    commitSegments((prev) => {
      const idx = prev.findIndex((s) => s.id === segId);
      if (idx < 0 || idx >= prev.length - 1) return prev;
      const cur = prev[idx];
      const next = prev[idx + 1];
      const merged: DialogueSegment = {
        ...cur,
        endSec: Math.max(cur.endSec, next.endSec),
        somaliText: `${cur.somaliText.trim()} ${next.somaliText.trim()}`.trim(),
        originalText: [cur.originalText.trim(), next.originalText.trim()]
          .filter(Boolean)
          .join(' '),
      };
      const out = [...prev.slice(0, idx), merged, ...prev.slice(idx + 2)];
      return out.map((item, i) => ({ ...item, index: i + 1 }));
    });
  };

  const handleInsertCueAtPlayhead = () => {
    const startSec = Math.round(Math.max(0, currentSec) * 100) / 100;
    const endSec = Math.round((startSec + 2.5) * 100) / 100;
    const newSeg: DialogueSegment = {
      id: `seg_new_${Date.now().toString(36)}`,
      index: segments.length + 1,
      startSec,
      endSec,
      speakerId: project.speakers[0]?.id ?? 'spk_1',
      speakerLabel: project.speakers[0]?.label ?? 'Speaker 1',
      originalText: '',
      somaliText: 'Qoraalka cusub...',
      emotion: 'neutral',
      dubStatus: 'pending',
    };

    commitSegments((prev) => {
      const next = [...prev, newSeg].sort((a, b) => a.startSec - b.startSec);
      return next.map((item, i) => ({ ...item, index: i + 1 }));
    });
    setNotice(`Inserted new subtitle cue at ${formatTimecode(startSec)}.`);
  };

  const handleDeleteSegment = (segId: string) => {
    commitSegments((prev) =>
      prev
        .filter((s) => s.id !== segId)
        .map((item, i) => ({ ...item, index: i + 1 }))
    );
  };

  return (
    <div className="space-y-5">
      {/* Studio Action Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/10 bg-[#11131D] px-4 py-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2.5">
            <span className="text-sm font-semibold text-white truncate">
              {project.title}
            </span>
            {dirty && (
              <span className="text-[11px] font-medium text-amber-300 whitespace-nowrap">
                · Unsaved edits
              </span>
            )}
          </div>
          <div className="text-xs text-[#8D95B0] font-mono tabular-nums">
            {project.detectedLanguage} → Somali · {segments.length} lines
            {attentionIds.size > 0 && ` · ${attentionIds.size} pacing alerts`}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleUndo}
            disabled={history.length === 0}
            title="Undo"
            aria-label="Undo edit"
            className="inline-flex items-center justify-center w-9 h-9 rounded-lg border border-white/12 bg-[#171A27] hover:bg-white/10 text-white disabled:opacity-40"
          >
            <Undo2 className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={handleRedo}
            disabled={redoStack.length === 0}
            title="Redo"
            aria-label="Redo edit"
            className="inline-flex items-center justify-center w-9 h-9 rounded-lg border border-white/12 bg-[#171A27] hover:bg-white/10 text-white disabled:opacity-40"
          >
            <Redo2 className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={handleSaveChanges}
            disabled={saving}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-white/12 bg-[#171A27] hover:bg-white/10 text-xs font-medium text-white whitespace-nowrap shrink-0"
          >
            {saving ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : dirty ? (
              <Save className="w-3.5 h-3.5 text-[#8B7BFF]" />
            ) : (
              <Check className="w-3.5 h-3.5 text-emerald-400" />
            )}
            {dirty ? 'Save Changes' : 'Saved'}
          </button>
          <button
            type="button"
            onClick={async () => {
              const url = getPublicShareUrl(project.id);
              try {
                await navigator.clipboard.writeText(url);
                setCopiedLink(true);
                setNotice(`Public link copied: ${url}`);
                window.setTimeout(() => setCopiedLink(false), 2500);
              } catch {
                setNotice(`Public link: ${url}`);
              }
            }}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-white/12 bg-[#171A27] hover:bg-white/10 text-xs font-medium text-white whitespace-nowrap shrink-0"
          >
            {copiedLink ? (
              <Check className="w-3.5 h-3.5 text-emerald-400" />
            ) : (
              <Share2 className="w-3.5 h-3.5 text-[#8B7BFF]" />
            )}
            {copiedLink ? 'Link Copied' : 'Public Link'}
          </button>
          <button
            type="button"
            onClick={() => setExportOpen(true)}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#7C5CFF] hover:bg-[#6A48F5] text-xs font-semibold text-white whitespace-nowrap shrink-0"
          >
            <Download className="w-3.5 h-3.5" />
            Export SRT / VTT / ASS / MP4
          </button>
        </div>
      </div>

      {/* Pro Subtitle Power Toolbar */}
      <div className="rounded-xl border border-white/10 bg-[#11131D] px-4 py-3 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={syncingTiming || segments.length === 0}
              onClick={handleAutoSync}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#3B82F6] hover:bg-[#2563EB] text-xs font-semibold text-white whitespace-nowrap shrink-0 disabled:opacity-50"
            >
              {syncingTiming ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Clock className="w-3.5 h-3.5" />
              )}
              Auto-Fix Timing &amp; Split Long
            </button>

            <button
              type="button"
              disabled={polishingMode !== null || segments.length === 0}
              onClick={() => handleAiPolish('concise')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-white/12 bg-[#171A27] hover:bg-white/10 text-xs font-medium text-white whitespace-nowrap shrink-0 disabled:opacity-50"
            >
              {polishingMode === 'concise' ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Sparkles className="w-3.5 h-3.5 text-[#8B7BFF]" />
              )}
              AI Tighten (Fast Reading)
            </button>

            <button
              type="button"
              disabled={polishingMode !== null || segments.length === 0}
              onClick={() => handleAiPolish('grammar')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-white/12 bg-[#171A27] hover:bg-white/10 text-xs font-medium text-white whitespace-nowrap shrink-0 disabled:opacity-50"
            >
              {polishingMode === 'grammar' ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Wand2 className="w-3.5 h-3.5 text-emerald-400" />
              )}
              AI Fix Somali Spelling
            </button>

            <button
              type="button"
              onClick={handleApplyGlossary}
              disabled={applyingGlossary || (glossary.length > 0 && segments.length === 0)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-white/12 bg-[#171A27] hover:bg-white/10 text-xs font-medium text-white whitespace-nowrap shrink-0 disabled:opacity-50"
            >
              {applyingGlossary ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <BookOpen className="w-3.5 h-3.5 text-[#8B7BFF]" />
              )}
              {glossary.length > 0 ? `Apply Glossary (${glossary.length})` : 'Glossary'}
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setShowSyncBar((v) => !v)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-medium whitespace-nowrap shrink-0 ${
                showSyncBar
                  ? 'border-[#7C5CFF] bg-[#7C5CFF]/15 text-white'
                  : 'border-white/12 bg-[#171A27] hover:bg-white/10 text-[#D7DCF0]'
              }`}
            >
              <Clock className="w-3.5 h-3.5" />
              Global Timing Shift
            </button>
            <button
              type="button"
              onClick={() => setShowFindReplace((v) => !v)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-medium whitespace-nowrap shrink-0 ${
                showFindReplace
                  ? 'border-[#7C5CFF] bg-[#7C5CFF]/15 text-white'
                  : 'border-white/12 bg-[#171A27] hover:bg-white/10 text-[#D7DCF0]'
              }`}
            >
              <Replace className="w-3.5 h-3.5" />
              Find &amp; Replace
            </button>
            <button
              type="button"
              onClick={handleInsertCueAtPlayhead}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-white/12 bg-[#171A27] hover:bg-white/10 text-xs font-medium text-white whitespace-nowrap shrink-0"
            >
              <Plus className="w-3.5 h-3.5" />
              Add Cue at {formatTimecode(currentSec)}
            </button>
          </div>
        </div>

        {showSyncBar && (
          <div className="pt-2 border-t border-white/10 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs text-[#9BA3BE]">Shift Cues:</span>
              {[-0.5, -0.1, 0.1, 0.5].map((delta) => (
                <button
                  key={delta}
                  type="button"
                  onClick={() => handleShiftTiming(delta)}
                  className="px-2.5 py-1 rounded-md border border-white/12 bg-[#090A0F] hover:bg-white/10 text-xs font-mono text-white tabular-nums"
                >
                  {delta > 0 ? `+${delta}s` : `${delta}s`}
                </button>
              ))}
              <div className="flex items-center gap-1">
                <input
                  type="number"
                  step="0.05"
                  value={customShiftSec}
                  onChange={(e) => setCustomShiftSec(e.target.value)}
                  className="w-20 px-2 py-1 rounded-md border border-white/12 bg-[#090A0F] text-xs font-mono text-white tabular-nums"
                />
                <button
                  type="button"
                  onClick={() => handleShiftTiming(Number(customShiftSec))}
                  className="px-2.5 py-1 rounded-md bg-[#7C5CFF] hover:bg-[#6A48F5] text-xs font-semibold text-white"
                >
                  Apply Shift
                </button>
              </div>
            </div>

            <label className="inline-flex items-center gap-2 text-xs text-[#D7DCF0] cursor-pointer">
              <input
                type="checkbox"
                checked={shiftFromPlayhead}
                onChange={(e) => setShiftFromPlayhead(e.target.checked)}
                className="accent-[#7C5CFF] rounded"
              />
              Shift only cues from playhead ({formatTimecode(currentSec)}) onward
            </label>
          </div>
        )}

        {showFindReplace && (
          <div className="pt-2 border-t border-white/10 flex flex-wrap items-center gap-2">
            <input
              type="text"
              value={findTerm}
              onChange={(e) => setFindTerm(e.target.value)}
              placeholder="Find text in Somali subtitles..."
              className="flex-1 min-w-[160px] px-3 py-1.5 rounded-lg border border-white/12 bg-[#090A0F] text-xs text-white placeholder-[#5F6680]"
            />
            <input
              type="text"
              value={replaceTerm}
              onChange={(e) => setReplaceTerm(e.target.value)}
              placeholder="Replace with..."
              className="flex-1 min-w-[160px] px-3 py-1.5 rounded-lg border border-white/12 bg-[#090A0F] text-xs text-white placeholder-[#5F6680]"
            />
            <button
              type="button"
              disabled={!findTerm.trim()}
              onClick={handleFindReplaceAll}
              className="px-3.5 py-1.5 rounded-lg bg-[#3B82F6] hover:bg-[#2563EB] text-xs font-semibold text-white disabled:opacity-50 whitespace-nowrap"
            >
              Replace All
            </button>
          </div>
        )}
      </div>

      {(project.status === 'failed' || (project.status === 'completed' && segments.length === 0)) && (
        <div className="px-4 py-3 rounded-lg border border-amber-500/40 bg-amber-500/10 text-xs text-amber-200 flex flex-wrap items-center justify-between gap-2">
          <span>
            {project.errorMessage ||
              'Qoraal lagama helin muuqaalkan ama cilad ayaa dhacday. Taabo batoonka si AI-gu u hagaajiyo.'}
          </span>
          <button
            type="button"
            disabled={repairing}
            onClick={handleAutoRepair}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#7C5CFF] hover:bg-[#6A48F5] text-xs font-semibold text-white whitespace-nowrap shrink-0 disabled:opacity-60"
          >
            {repairing ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Wrench className="w-3.5 h-3.5" />
            )}
            {repairing ? 'Hagaajinaya...' : 'Hagaaji Ciladda (Auto-Repair)'}
          </button>
        </div>
      )}

      {notice && (
        <div className="px-4 py-2.5 rounded-lg border border-[#3B82F6]/40 bg-[#3B82F6]/10 text-xs text-[#DBEAFE]">
          {notice}
        </div>
      )}

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* Left: Video Preview + Subtitle Appearance Controls */}
        <div className="xl:col-span-6 space-y-4">
          <VideoStudioPlayer
            videoUrl={project.videoUrl}
            youtubeId={project.youtubeId}
            detectedLanguage={project.detectedLanguage}
            segments={segments}
            subtitleStyle={style}
            showSubtitles
            seekToSec={seekToSec}
            onTimeUpdate={setCurrentSec}
          />

          {/* Subtitle Styling Panel */}
          <div className="rounded-xl border border-white/10 bg-[#11131D] p-5 space-y-4">
            <div className="space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-white">
                  Real-Time Subtitle Customization
                </h3>
                <span className="text-[11px] text-[#8D95B0]">
                  Quick Theme Presets
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {STYLE_PRESETS.map((preset) => {
                  const active = isPresetActive(style, preset.patch);
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => {
                        updateStyle(preset.patch);
                        setNotice(`Applied "${preset.label}" subtitle preset.`);
                      }}
                      className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-[11px] font-medium whitespace-nowrap transition-colors ${
                        active
                          ? 'border-[#7C5CFF] bg-[#7C5CFF]/20 text-white'
                          : 'border-white/10 bg-[#171A27] hover:bg-white/10 text-[#D7DCF0]'
                      }`}
                    >
                      <span
                        className="w-2 h-2 rounded-full shrink-0 ring-1 ring-white/25"
                        style={{ backgroundColor: preset.swatch }}
                        aria-hidden="true"
                      />
                      {preset.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <label className="block text-xs text-[#9BA3BE]">Font Family</label>
                <select
                  value={style.fontFamily}
                  onChange={(e) => updateStyle({ fontFamily: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-white/12 bg-[#090A0F] text-xs text-white focus:outline-none focus:border-[#7C5CFF]"
                >
                  {FONT_CHOICES.map((font) => (
                    <option key={font} value={font}>
                      {font}
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-1.5 sm:col-span-2">
                <label className="block text-xs text-[#9BA3BE]">Subtitle Placement</label>
                <div className="grid grid-cols-2 gap-1 p-1 rounded-lg bg-[#090A0F] border border-white/12">
                  {(
                    [
                      { id: 'below-video', label: 'Below Video (Outside Frame)' },
                      { id: 'overlay', label: 'Overlay Inside Video' },
                    ] as Array<{ id: SubtitlePlacement; label: string }>
                  ).map((opt) => {
                    const current = style.subtitlePlacement ?? 'below-video';
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => updateStyle({ subtitlePlacement: opt.id })}
                        className={`py-1.5 px-2 text-xs font-medium rounded-md transition-colors ${
                          current === opt.id
                            ? 'bg-[#7C5CFF] text-white'
                            : 'text-[#8D95B0] hover:text-white'
                        }`}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {(style.subtitlePlacement ?? 'below-video') === 'overlay' && (
                <div className="space-y-1.5 sm:col-span-2">
                  <label className="block text-xs text-[#9BA3BE]">Overlay Position</label>
                  <div className="grid grid-cols-3 gap-1 p-1 rounded-lg bg-[#090A0F] border border-white/12">
                    {(['bottom', 'middle', 'top'] as SubtitlePosition[]).map((pos) => (
                      <button
                        key={pos}
                        type="button"
                        onClick={() => updateStyle({ position: pos })}
                        className={`py-1.5 text-xs font-medium rounded-md capitalize transition-colors ${
                          style.position === pos
                            ? 'bg-[#7C5CFF] text-white'
                            : 'text-[#8D95B0] hover:text-white'
                        }`}
                      >
                        {pos}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div className="space-y-1.5">
                <div className="flex justify-between text-xs">
                  <span className="text-[#9BA3BE]">Font Size</span>
                  <span className="font-mono text-white tabular-nums">
                    {style.fontSize}px
                  </span>
                </div>
                <input
                  type="range"
                  min={18}
                  max={48}
                  step={1}
                  value={style.fontSize}
                  onChange={(e) => updateStyle({ fontSize: Number(e.target.value) })}
                  className="w-full accent-[#7C5CFF]"
                />
              </div>

              <div className="space-y-1.5">
                <div className="flex justify-between text-xs">
                  <span className="text-[#9BA3BE]">Background Opacity</span>
                  <span className="font-mono text-white tabular-nums">
                    {Math.round(style.backgroundOpacity * 100)}%
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.05}
                  value={style.backgroundOpacity}
                  onChange={(e) =>
                    updateStyle({ backgroundOpacity: Number(e.target.value) })
                  }
                  className="w-full accent-[#3B82F6]"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-4 pt-1">
              <div className="flex items-center gap-2">
                <span className="text-xs text-[#9BA3BE]">Text Color</span>
                <div className="flex items-center gap-1.5">
                  {COLOR_SWATCHES.map((hex) => (
                    <button
                      key={hex}
                      type="button"
                      onClick={() => updateStyle({ textColor: hex })}
                      aria-label={`Color ${hex}`}
                      className={`w-6 h-6 rounded-md border ${
                        style.textColor.toUpperCase() === hex
                          ? 'border-white ring-2 ring-[#7C5CFF]'
                          : 'border-white/20'
                      }`}
                      style={{ backgroundColor: hex }}
                    />
                  ))}
                  <input
                    type="color"
                    value={style.textColor}
                    onChange={(e) => updateStyle({ textColor: e.target.value })}
                    aria-label="Custom subtitle color"
                    className="w-6 h-6 rounded bg-transparent cursor-pointer"
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-3">
                <label className="inline-flex items-center gap-2 text-xs text-[#D7DCF0] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={style.bold}
                    onChange={(e) => updateStyle({ bold: e.target.checked })}
                    className="accent-[#7C5CFF] rounded"
                  />
                  Bold
                </label>
                <label className="inline-flex items-center gap-2 text-xs text-[#D7DCF0] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={style.outline}
                    onChange={(e) => updateStyle({ outline: e.target.checked })}
                    className="accent-[#7C5CFF] rounded"
                  />
                  Outline Shadow
                </label>
                <label className="inline-flex items-center gap-2 text-xs text-[#D7DCF0] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={style.showOriginalText !== false}
                    onChange={(e) => updateStyle({ showOriginalText: e.target.checked })}
                    className="accent-[#7C5CFF] rounded"
                  />
                  Show Video Language + Translation
                </label>
                <label className="inline-flex items-center gap-2 text-xs text-[#D7DCF0] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={style.wordHighlight !== false}
                    onChange={(e) => updateStyle({ wordHighlight: e.target.checked })}
                    className="accent-[#7C5CFF] rounded"
                  />
                  Word-by-Word Marker
                </label>
              </div>
            </div>
          </div>
        </div>

        {/* Right: High-Performance Somali Subtitle Editor */}
        <div className="xl:col-span-6 rounded-xl border border-white/10 bg-[#11131D] overflow-hidden flex flex-col max-h-[820px]">
          <div className="p-4 border-b border-white/10 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-white">
                Somali Subtitle &amp; Translation Editor
              </h3>

              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={dialect}
                  onChange={(e) => {
                    setDialect(e.target.value as SomaliDialect);
                    setDirty(true);
                  }}
                  className="px-2.5 py-1.5 rounded-lg border border-white/12 bg-[#090A0F] text-xs text-white focus:outline-none focus:border-[#7C5CFF]"
                >
                  {DIALECT_OPTIONS.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.somaliName}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={handleRetranslate}
                  disabled={retranslating || segments.length === 0}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-white/12 bg-[#171A27] hover:bg-white/10 text-xs font-medium text-white whitespace-nowrap disabled:opacity-50"
                >
                  {retranslating ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <RefreshCw className="w-3.5 h-3.5" />
                  )}
                  Retranslate Dialect
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="relative flex-1 min-w-[160px]">
                <Search className="w-3.5 h-3.5 text-[#6D7590] absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => {
                    setSearchQuery(e.target.value);
                    setPage(0);
                  }}
                  placeholder="Search Somali or original dialogue..."
                  className="w-full pl-8 pr-3 py-1.5 rounded-lg border border-white/12 bg-[#090A0F] text-xs text-white placeholder-[#5F6680] focus:outline-none focus:border-[#7C5CFF]"
                />
              </div>

              <div className="flex items-center gap-1 p-0.5 rounded-lg bg-[#090A0F] border border-white/12">
                <button
                  type="button"
                  onClick={() => {
                    setQualityFilter('all');
                    setPage(0);
                  }}
                  className={`px-2.5 py-1 text-xs font-medium rounded-md whitespace-nowrap ${
                    qualityFilter === 'all'
                      ? 'bg-[#7C5CFF] text-white'
                      : 'text-[#8D95B0] hover:text-white'
                  }`}
                >
                  All ({segments.length})
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setQualityFilter('attention');
                    setPage(0);
                  }}
                  className={`px-2.5 py-1 text-xs font-medium rounded-md whitespace-nowrap ${
                    qualityFilter === 'attention'
                      ? 'bg-amber-600 text-white'
                      : 'text-[#8D95B0] hover:text-white'
                  }`}
                >
                  Pacing Alerts ({attentionIds.size})
                </button>
              </div>

              {project.speakers.length > 1 && (
                <select
                  value={speakerFilter}
                  onChange={(e) => {
                    setSpeakerFilter(e.target.value);
                    setPage(0);
                  }}
                  className="px-2.5 py-1.5 rounded-lg border border-white/12 bg-[#090A0F] text-xs text-white"
                >
                  <option value="all">All Speakers</option>
                  {project.speakers.map((spk) => (
                    <option key={spk.id} value={spk.id}>
                      {spk.label}
                    </option>
                  ))}
                </select>
              )}

              <label className="inline-flex items-center gap-1.5 text-xs text-[#9BA3BE] cursor-pointer whitespace-nowrap ml-auto">
                <input
                  type="checkbox"
                  checked={autoScroll}
                  onChange={(e) => setAutoScroll(e.target.checked)}
                  className="accent-[#7C5CFF] rounded"
                />
                Auto-scroll
              </label>
            </div>
          </div>

          <div ref={listRef} className="divide-y divide-white/10 overflow-y-auto flex-1">
            {pagedSegments.length === 0 ? (
              <div className="p-8 text-center text-xs text-[#8D95B0]">
                {segments.length === 0
                  ? 'No subtitle lines yet. Run the AI pipeline from Upload Video to transcribe and translate.'
                  : 'No matching subtitle lines for your current filter.'}
              </div>
            ) : (
              pagedSegments.map((seg, localIdx) => {
                const isActive =
                  currentSec >= seg.startSec && currentSec <= seg.endSec;
                const cps = getSegmentCps(seg);
                const charLen = seg.somaliText.trim().length;
                const fastCps = cps > 22 || charLen > 84;
                const hasNextInList =
                  segments.findIndex((s) => s.id === seg.id) < segments.length - 1;

                return (
                  <div
                    key={seg.id}
                    data-seg-id={seg.id}
                    className={`p-4 space-y-2 transition-colors ${
                      isActive ? 'bg-[#7C5CFF]/12' : 'hover:bg-white/[0.02]'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <button
                        type="button"
                        onClick={() => setSeekToSec(seg.startSec + 0.01)}
                        className="font-mono tabular-nums text-[#8B7BFF] hover:text-white transition-colors"
                      >
                        #{seg.index} · {formatTimecode(seg.startSec)} →{' '}
                        {formatTimecode(seg.endSec)}
                      </button>

                      <div className="flex items-center gap-2 font-mono tabular-nums text-[11px] text-[#8D95B0]">
                        <span className="font-sans">{seg.speakerLabel}</span>
                        <span aria-hidden="true">·</span>
                        <span>{charLen}c</span>
                        <span aria-hidden="true">·</span>
                        <span className={fastCps ? 'text-amber-300' : undefined}>
                          {cps} cps
                        </span>
                      </div>
                    </div>

                    {seg.originalText && (
                      <div className="text-xs text-[#8D95B0] italic">
                        {seg.originalText}
                      </div>
                    )}

                    <textarea
                      rows={2}
                      value={seg.somaliText}
                      onChange={(e) =>
                        updateSegmentField(seg.id, { somaliText: e.target.value })
                      }
                      className="w-full px-3 py-2 rounded-lg border border-white/12 bg-[#090A0F] text-sm text-white focus:outline-none focus:border-[#7C5CFF] resize-none"
                    />

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                      <div className="flex items-center gap-2">
                        <label className="flex items-center gap-1.5 text-[11px] text-[#8D95B0]">
                          <span>Start</span>
                          <input
                            type="number"
                            step="0.1"
                            min={0}
                            value={seg.startSec}
                            onChange={(e) =>
                              updateSegmentField(seg.id, {
                                startSec: Math.max(0, Number(e.target.value)),
                              })
                            }
                            className="w-16 px-1.5 py-1 rounded border border-white/12 bg-[#090A0F] text-xs font-mono text-white tabular-nums"
                          />
                        </label>
                        <button
                          type="button"
                          onClick={() =>
                            updateSegmentField(seg.id, {
                              startSec: Math.round(currentSec * 100) / 100,
                            })
                          }
                          title="Set start time to current video playhead"
                          className="px-2 py-1 rounded border border-white/10 bg-[#171A27] hover:bg-white/10 text-[11px] text-[#C6CBE0] whitespace-nowrap"
                        >
                          Snap Start
                        </button>

                        <label className="flex items-center gap-1.5 text-[11px] text-[#8D95B0]">
                          <span>End</span>
                          <input
                            type="number"
                            step="0.1"
                            min={0.2}
                            value={seg.endSec}
                            onChange={(e) =>
                              updateSegmentField(seg.id, {
                                endSec: Math.max(
                                  seg.startSec + 0.2,
                                  Number(e.target.value)
                                ),
                              })
                            }
                            className="w-16 px-1.5 py-1 rounded border border-white/12 bg-[#090A0F] text-xs font-mono text-white tabular-nums"
                          />
                        </label>
                        <button
                          type="button"
                          onClick={() =>
                            updateSegmentField(seg.id, {
                              endSec: Math.max(
                                seg.startSec + 0.4,
                                Math.round(currentSec * 100) / 100
                              ),
                            })
                          }
                          title="Set end time to current video playhead"
                          className="px-2 py-1 rounded border border-white/10 bg-[#171A27] hover:bg-white/10 text-[11px] text-[#C6CBE0] whitespace-nowrap"
                        >
                          Snap End
                        </button>
                      </div>

                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          disabled={refiningSegId === seg.id}
                          onClick={() => handleRefineLine(seg)}
                          title="AI Refine this subtitle line"
                          className="inline-flex items-center gap-1 px-2 py-1 rounded border border-white/10 bg-[#171A27] hover:bg-white/10 text-[11px] text-[#C6CBE0] whitespace-nowrap disabled:opacity-50"
                        >
                          {refiningSegId === seg.id ? (
                            <Loader2 className="w-3 h-3 animate-spin" />
                          ) : (
                            <Sparkles className="w-3 h-3 text-[#8B7BFF]" />
                          )}
                          Refine
                        </button>
                        <button
                          type="button"
                          onClick={() => handleSplitSegment(seg)}
                          title="Split line into two cues"
                          className="inline-flex items-center gap-1 px-2 py-1 rounded border border-white/10 bg-[#171A27] hover:bg-white/10 text-[11px] text-[#C6CBE0] whitespace-nowrap"
                        >
                          <Scissors className="w-3 h-3" />
                          Split
                        </button>
                        {hasNextInList && localIdx < pagedSegments.length && (
                          <button
                            type="button"
                            onClick={() => handleMergeWithNext(seg.id)}
                            title="Merge with next subtitle cue"
                            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-white/10 bg-[#171A27] hover:bg-white/10 text-[11px] text-[#C6CBE0] whitespace-nowrap"
                          >
                            <Merge className="w-3 h-3" />
                            Merge
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => handleDeleteSegment(seg.id)}
                          aria-label={`Delete subtitle line ${seg.index}`}
                          className="inline-flex items-center justify-center w-7 h-7 rounded border border-white/10 bg-[#171A27] hover:border-red-500/40 hover:text-red-300 text-[#8D95B0]"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>

          {totalPages > 1 && (
            <div className="px-4 py-2.5 border-t border-white/10 bg-[#0D0F17] flex items-center justify-between text-xs text-[#9BA3BE] font-mono tabular-nums">
              <span>
                Page {safePage + 1} / {totalPages} · Showing {pagedSegments.length} of{' '}
                {filteredSegments.length}
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={safePage === 0}
                  onClick={() => setPage((p) => Math.max(0, p - 1))}
                  className="px-2.5 py-1 rounded border border-white/10 bg-[#171A27] text-white disabled:opacity-40 font-sans"
                >
                  Previous
                </button>
                <button
                  type="button"
                  disabled={safePage >= totalPages - 1}
                  onClick={() => setPage((p) => Math.min(totalPages - 1, p + 1))}
                  className="px-2.5 py-1 rounded border border-white/10 bg-[#171A27] text-white disabled:opacity-40 font-sans"
                >
                  Next
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      {exportOpen && (
        <ExportModal
          project={project}
          onClose={() => setExportOpen(false)}
          onProjectUpdated={onProjectUpdated}
        />
      )}
    </div>
  );
}
