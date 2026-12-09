import {
  ArrowRight,
  BookOpen,
  Download,
  Edit3,
  Loader2,
  Plus,
  Search,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import {
  applyGlossaryToProject,
  deleteGlossaryEntry,
  GLOSSARY_CATEGORIES,
  replaceGlossaryEntries,
  saveGlossaryEntry,
} from '../lib/api';
import type { GlossaryCategory, GlossaryEntry, VideoProject } from '../types';
import type { NavTab } from './HomeView';

interface GlossaryViewProps {
  glossary: GlossaryEntry[];
  activeProject: VideoProject | null;
  onGlossaryUpdated: (glossary: GlossaryEntry[]) => void;
  onProjectUpdated: (project: VideoProject) => void;
  onNavigate: (tab: NavTab) => void;
}

export function GlossaryView({
  glossary,
  activeProject,
  onGlossaryUpdated,
  onProjectUpdated,
  onNavigate,
}: GlossaryViewProps) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [sourceTerm, setSourceTerm] = useState('');
  const [somaliTerm, setSomaliTerm] = useState('');
  const [category, setCategory] = useState<GlossaryCategory>('technical');
  const [notes, setNotes] = useState('');
  const [caseSensitive, setCaseSensitive] = useState(false);

  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<'all' | GlossaryCategory>('all');
  const [saving, setSaving] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [applyingMode, setApplyingMode] = useState<'ai' | 'instant' | null>(null);

  const [bulkOpen, setBulkOpen] = useState(false);
  const [bulkText, setBulkText] = useState('');
  const [bulkImporting, setBulkImporting] = useState(false);

  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const filteredEntries = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return glossary.filter((entry) => {
      if (categoryFilter !== 'all' && entry.category !== categoryFilter) return false;
      if (!q) return true;
      return (
        entry.sourceTerm.toLowerCase().includes(q) ||
        entry.somaliTerm.toLowerCase().includes(q) ||
        (entry.notes ?? '').toLowerCase().includes(q)
      );
    });
  }, [glossary, searchQuery, categoryFilter]);

  const resetForm = () => {
    setEditingId(null);
    setSourceTerm('');
    setSomaliTerm('');
    setCategory('technical');
    setNotes('');
    setCaseSensitive(false);
  };

  const handleSaveEntry = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!sourceTerm.trim() || !somaliTerm.trim()) {
      setError('Fadlan geli ereyga asalka ah iyo turjumaadda Soomaaliga ah.');
      return;
    }

    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const res = await saveGlossaryEntry({
        id: editingId ?? undefined,
        sourceTerm: sourceTerm.trim(),
        somaliTerm: somaliTerm.trim(),
        category,
        notes: notes.trim() || undefined,
        caseSensitive,
      });
      onGlossaryUpdated(res.glossary);
      setNotice(
        editingId
          ? `Updated "${res.entry.sourceTerm}" → "${res.entry.somaliTerm}".`
          : `Added "${res.entry.sourceTerm}" → "${res.entry.somaliTerm}" to your Somali dictionary.`
      );
      resetForm();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save term.');
    } finally {
      setSaving(false);
    }
  };

  const handleEditClick = (entry: GlossaryEntry) => {
    setEditingId(entry.id);
    setSourceTerm(entry.sourceTerm);
    setSomaliTerm(entry.somaliTerm);
    setCategory(entry.category);
    setNotes(entry.notes ?? '');
    setCaseSensitive(Boolean(entry.caseSensitive));
    setError(null);
    setNotice(null);
  };

  const handleDeleteClick = async (entry: GlossaryEntry) => {
    setDeletingId(entry.id);
    setError(null);
    setNotice(null);
    try {
      const next = await deleteGlossaryEntry(entry.id);
      onGlossaryUpdated(next);
      if (editingId === entry.id) resetForm();
      setNotice(`Removed "${entry.sourceTerm}" from glossary.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete term.');
    } finally {
      setDeletingId(null);
    }
  };

  const handleBulkImport = async () => {
    const raw = bulkText.trim();
    if (!raw) return;
    setBulkImporting(true);
    setError(null);
    setNotice(null);
    try {
      let parsedEntries: Array<Partial<GlossaryEntry>> = [];
      if (raw.startsWith('[')) {
        const arr = JSON.parse(raw) as Array<Partial<GlossaryEntry>>;
        if (Array.isArray(arr)) parsedEntries = arr;
      } else {
        const lines = raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
        for (const line of lines) {
          const sepMatch = line.match(/^(.+?)(?:\s*=>\s*|\s*->\s*|\s*=\s*|\t)(.+)$/);
          if (sepMatch) {
            parsedEntries.push({
              sourceTerm: sepMatch[1].trim(),
              somaliTerm: sepMatch[2].trim(),
              category: 'general',
            });
          }
        }
      }

      if (parsedEntries.length === 0) {
        setError('No valid entries found. Use "Source => Somali" one per line, or JSON array.');
        setBulkImporting(false);
        return;
      }

      const merged = [...parsedEntries, ...glossary];
      const next = await replaceGlossaryEntries(merged);
      onGlossaryUpdated(next);
      setBulkText('');
      setBulkOpen(false);
      setNotice(`Imported ${parsedEntries.length} dictionary rule${parsedEntries.length === 1 ? '' : 's'}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Bulk import failed.');
    } finally {
      setBulkImporting(false);
    }
  };

  const handleExportJson = () => {
    const blob = new Blob([JSON.stringify(glossary, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'nolan_voice_somali_glossary.json';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const handleApplyToProject = async (mode: 'ai' | 'instant') => {
    if (!activeProject || glossary.length === 0) return;
    setApplyingMode(mode);
    setError(null);
    setNotice(null);
    try {
      const res = await applyGlossaryToProject(activeProject.id, mode);
      onProjectUpdated(res.project);
      setNotice(
        res.updatedCount > 0
          ? `Updated ${res.updatedCount} Somali subtitle line${res.updatedCount === 1 ? '' : 's'} in "${res.project.title}".`
          : `No subtitle lines in "${res.project.title}" matched your current glossary terms.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to apply glossary.');
    } finally {
      setApplyingMode(null);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header Banner */}
      <div className="rounded-xl border border-white/10 bg-[#11131D] px-5 py-4 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-base font-semibold text-white">
            Somali Custom Glossary &amp; Brand Dictionary
          </h1>
          <p className="text-xs text-[#8D95B0] mt-0.5">
            Define preferred Somali translations or preserved spellings for technical terms, brand names, and characters. Applied automatically to every new video and retranslation.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setBulkOpen((v) => !v)}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-white/12 bg-[#171A27] hover:bg-white/10 text-xs font-medium text-white whitespace-nowrap"
          >
            <Upload className="w-3.5 h-3.5" />
            Bulk Import
          </button>
          <button
            type="button"
            disabled={glossary.length === 0}
            onClick={handleExportJson}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-white/12 bg-[#171A27] hover:bg-white/10 text-xs font-medium text-white whitespace-nowrap disabled:opacity-40"
          >
            <Download className="w-3.5 h-3.5" />
            Export JSON
          </button>
        </div>
      </div>

      {notice && (
        <div className="px-4 py-2.5 rounded-lg border border-emerald-500/40 bg-emerald-500/10 text-xs text-emerald-200">
          {notice}
        </div>
      )}
      {error && (
        <div className="px-4 py-2.5 rounded-lg border border-red-500/40 bg-red-500/10 text-xs text-red-200">
          {error}
        </div>
      )}

      {bulkOpen && (
        <div className="rounded-xl border border-[#3B82F6]/35 bg-[#11131D] p-5 space-y-3">
          <div className="text-sm font-semibold text-white">
            Bulk Import Glossary Terms
          </div>
          <p className="text-xs text-[#8D95B0]">
            Paste one rule per line using <span className="font-mono text-white">Source =&gt; Somali</span> (for example: <span className="font-mono text-[#8B7BFF]">Cloud Computing =&gt; Xisaabinta Daruuraha</span>), or paste a JSON array.
          </p>
          <textarea
            rows={4}
            value={bulkText}
            onChange={(e) => setBulkText(e.target.value)}
            placeholder={'API => API\nMachine Learning => Barashada Mashiinka\nSung Jin-woo => Sung Jin-woo'}
            className="w-full px-3 py-2 rounded-lg border border-white/12 bg-[#090A0F] text-xs font-mono text-white placeholder-[#5F6680] focus:outline-none focus:border-[#3B82F6]"
          />
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setBulkOpen(false)}
              className="px-3 py-1.5 rounded-lg border border-white/12 text-xs text-[#C6CBE0] hover:bg-white/5"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={bulkImporting || !bulkText.trim()}
              onClick={handleBulkImport}
              className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-[#3B82F6] hover:bg-[#2563EB] text-xs font-semibold text-white disabled:opacity-60"
            >
              {bulkImporting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              Import Rules
            </button>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* Left: Add / Edit Term Form + Apply to Active Project */}
        <div className="xl:col-span-5 space-y-4">
          <form
            onSubmit={handleSaveEntry}
            className="rounded-xl border border-white/10 bg-[#11131D] p-5 space-y-4"
          >
            <h2 className="text-sm font-semibold text-white">
              {editingId ? 'Edit Glossary Term' : 'Add Custom Dictionary Term'}
            </h2>

            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-[#B5BDD6]">
                Original / Foreign Term (Ereyga Asalka ah)
              </label>
              <input
                type="text"
                value={sourceTerm}
                onChange={(e) => setSourceTerm(e.target.value)}
                placeholder="e.g., Dungeon, API, NOLAN VOICE, Tafsir"
                className="w-full px-3 py-2 rounded-lg border border-white/12 bg-[#090A0F] text-sm text-white placeholder-[#5F6680] focus:outline-none focus:border-[#7C5CFF]"
              />
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-[#B5BDD6]">
                Preferred Somali Translation / Spelling
              </label>
              <input
                type="text"
                value={somaliTerm}
                onChange={(e) => setSomaliTerm(e.target.value)}
                placeholder="e.g., Godka Dagaalka, API, NOLAN VOICE, Tafsiir"
                className="w-full px-3 py-2 rounded-lg border border-white/12 bg-[#090A0F] text-sm text-white placeholder-[#5F6680] focus:outline-none focus:border-[#7C5CFF]"
              />
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-[#B5BDD6]">
                Category
              </label>
              <select
                value={category}
                onChange={(e) => setCategory(e.target.value as GlossaryCategory)}
                className="w-full px-3 py-2 rounded-lg border border-white/12 bg-[#090A0F] text-sm text-white focus:outline-none focus:border-[#7C5CFF]"
              >
                {GLOSSARY_CATEGORIES.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-[#B5BDD6]">
                Context or Pronunciation Note (Optional)
              </label>
              <input
                type="text"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="e.g., Keep English acronym unchanged in Somali sentences"
                className="w-full px-3 py-2 rounded-lg border border-white/12 bg-[#090A0F] text-xs text-white placeholder-[#5F6680] focus:outline-none focus:border-[#7C5CFF]"
              />
            </div>

            <label className="inline-flex items-center gap-2 text-xs text-[#D7DCF0] cursor-pointer">
              <input
                type="checkbox"
                checked={caseSensitive}
                onChange={(e) => setCaseSensitive(e.target.checked)}
                className="accent-[#7C5CFF] rounded"
              />
              Exact uppercase/lowercase match (Case-sensitive)
            </label>

            <div className="flex items-center gap-2 pt-1">
              <button
                type="submit"
                disabled={saving}
                className="flex-1 inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-[#7C5CFF] hover:bg-[#6A48F5] text-xs font-semibold text-white transition-colors disabled:opacity-60"
              >
                {saving ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Plus className="w-3.5 h-3.5" />
                )}
                {editingId ? 'Save Changes' : 'Add to Somali Glossary'}
              </button>
              {editingId && (
                <button
                  type="button"
                  onClick={resetForm}
                  className="px-3.5 py-2.5 rounded-lg border border-white/12 text-xs text-[#C6CBE0] hover:bg-white/5"
                >
                  Cancel
                </button>
              )}
            </div>
          </form>

          {/* Apply Glossary to Active Project */}
          {activeProject && activeProject.segments.length > 0 && (
            <div className="rounded-xl border border-white/10 bg-[#11131D] p-5 space-y-3">
              <div>
                <div className="text-sm font-semibold text-white">
                  Apply Dictionary to Active Project
                </div>
                <div className="text-xs text-[#8D95B0] mt-0.5 truncate">
                  {activeProject.title} · {activeProject.segments.length} lines
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <button
                  type="button"
                  disabled={applyingMode !== null || glossary.length === 0}
                  onClick={() => handleApplyToProject('ai')}
                  className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-[#3B82F6] hover:bg-[#2563EB] text-xs font-semibold text-white disabled:opacity-50"
                >
                  {applyingMode === 'ai' ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="w-3.5 h-3.5" />
                  )}
                  Apply with AI Grammar
                </button>
                <button
                  type="button"
                  disabled={applyingMode !== null || glossary.length === 0}
                  onClick={() => handleApplyToProject('instant')}
                  className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg border border-white/12 bg-[#171A27] hover:bg-white/10 text-xs font-medium text-white disabled:opacity-50"
                >
                  {applyingMode === 'instant' && (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  )}
                  Instant Term Replace
                </button>
              </div>

              <button
                type="button"
                onClick={() => onNavigate('subtitles')}
                className="text-xs font-medium text-[#8B7BFF] hover:text-white inline-flex items-center gap-1"
              >
                Review updated lines in Subtitles Studio
                <ArrowRight className="w-3 h-3" />
              </button>
            </div>
          )}
        </div>

        {/* Right: Glossary Entries List */}
        <div className="xl:col-span-7 rounded-xl border border-white/10 bg-[#11131D] overflow-hidden flex flex-col max-h-[760px]">
          <div className="p-4 border-b border-white/10 flex flex-wrap items-center justify-between gap-3">
            <div className="text-sm font-semibold text-white font-mono tabular-nums">
              {glossary.length} Dictionary Rule{glossary.length === 1 ? '' : 's'}
            </div>

            <div className="flex flex-wrap items-center gap-2 flex-1 sm:flex-initial justify-end">
              <div className="relative min-w-[170px] flex-1 sm:flex-initial">
                <Search className="w-3.5 h-3.5 text-[#6D7590] absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search terms..."
                  className="w-full pl-8 pr-3 py-1.5 rounded-lg border border-white/12 bg-[#090A0F] text-xs text-white placeholder-[#5F6680] focus:outline-none focus:border-[#7C5CFF]"
                />
              </div>

              <select
                value={categoryFilter}
                onChange={(e) =>
                  setCategoryFilter(e.target.value as 'all' | GlossaryCategory)
                }
                className="px-2.5 py-1.5 rounded-lg border border-white/12 bg-[#090A0F] text-xs text-white"
              >
                <option value="all">All Categories</option>
                {GLOSSARY_CATEGORIES.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="divide-y divide-white/10 overflow-y-auto flex-1">
            {filteredEntries.length === 0 ? (
              <div className="p-10 text-center space-y-2">
                <BookOpen className="w-8 h-8 text-[#7C5CFF] mx-auto" />
                <div className="text-sm font-medium text-white">
                  {glossary.length === 0
                    ? 'Your Somali glossary is empty'
                    : 'No dictionary entries match your filter'}
                </div>
                <p className="text-xs text-[#8D95B0] max-w-md mx-auto">
                  Add technical terms, brand names, or preferred Somali words on the left so NOLAN VOICE always translates them your way.
                </p>
              </div>
            ) : (
              filteredEntries.map((entry) => {
                const catLabel =
                  GLOSSARY_CATEGORIES.find((c) => c.id === entry.category)?.label ??
                  entry.category;
                return (
                  <div
                    key={entry.id}
                    className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-white/[0.02] transition-colors"
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2 text-sm">
                        <span className="font-semibold text-white">
                          {entry.sourceTerm}
                        </span>
                        <ArrowRight className="w-3.5 h-3.5 text-[#7C5CFF] shrink-0" />
                        <span className="font-semibold text-[#93C5FD]">
                          {entry.somaliTerm}
                        </span>
                      </div>
                      <div className="text-[11px] text-[#8D95B0] font-mono tabular-nums flex flex-wrap items-center gap-2">
                        <span>{catLabel}</span>
                        {entry.caseSensitive && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>Exact Case</span>
                          </>
                        )}
                        {entry.notes && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="font-sans text-[#9BA3BE]">
                              {entry.notes}
                            </span>
                          </>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => handleEditClick(entry)}
                        aria-label={`Edit ${entry.sourceTerm}`}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-white/12 bg-[#171A27] hover:bg-white/10 text-xs text-white"
                      >
                        <Edit3 className="w-3 h-3" />
                        Edit
                      </button>
                      <button
                        type="button"
                        disabled={deletingId === entry.id}
                        onClick={() => handleDeleteClick(entry)}
                        aria-label={`Delete ${entry.sourceTerm}`}
                        className="inline-flex items-center justify-center w-8 h-8 rounded-lg border border-red-500/30 bg-red-500/10 hover:bg-red-500/20 text-red-200 disabled:opacity-50"
                      >
                        {deletingId === entry.id ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Trash2 className="w-3.5 h-3.5" />
                        )}
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
