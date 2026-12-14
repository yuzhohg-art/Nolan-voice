import {
  ExternalLink,
  Loader2,
  MessageCircle,
  Save,
  Trash2,
  Wrench,
} from 'lucide-react';
import { useState } from 'react';
import {
  clearAllProjects,
  DIALECT_OPTIONS,
  repairStudioSystem,
  updateSettings,
} from '../lib/api';
import type {
  AppSettings,
  ExportQuality,
  SomaliDialect,
  SubtitlePlacement,
  VideoProject,
} from '../types';

interface SettingsViewProps {
  settings: AppSettings;
  onSettingsSaved: (settings: AppSettings) => void;
  onAllCleared: () => void;
  onProjectsRefreshed?: (projects: VideoProject[]) => void;
}

export function SettingsView({
  settings,
  onSettingsSaved,
  onAllCleared,
  onProjectsRefreshed,
}: SettingsViewProps) {
  const [form, setForm] = useState<AppSettings>(settings);
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [repairingStudio, setRepairingStudio] = useState(false);
  const [repairNotice, setRepairNotice] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [clearedNotice, setClearedNotice] = useState(false);

  const handleSave = async () => {
    setSaving(true);
    setSavedNotice(false);
    try {
      const updated = await updateSettings(form);
      onSettingsSaved(updated);
      setSavedNotice(true);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="max-w-4xl space-y-6">
      <section className="rounded-xl border border-white/10 bg-[#11131D] p-6 space-y-5">
        <div>
          <h2 className="text-base font-semibold text-white">
            Subtitle &amp; Export Studio Defaults
          </h2>
          <p className="text-xs text-[#8D95B0] mt-0.5">
            Default Somali dialect, subtitle placement, font size, and export resolution applied to new videos.
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-[#B5BDD6]">
              Default Somali Dialect
            </label>
            <select
              value={form.defaultDialect}
              onChange={(e) =>
                setForm((f) => ({
                  ...f,
                  defaultDialect: e.target.value as SomaliDialect,
                }))
              }
              className="w-full px-3 py-2 rounded-lg border border-white/12 bg-[#090A0F] text-sm text-white"
            >
              {DIALECT_OPTIONS.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.label}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-[#B5BDD6]">
              Default Video Export Quality
            </label>
            <select
              value={form.defaultQuality}
              onChange={(e) =>
                setForm((f) => ({
                  ...f,
                  defaultQuality: e.target.value as ExportQuality,
                }))
              }
              className="w-full px-3 py-2 rounded-lg border border-white/12 bg-[#090A0F] text-sm text-white"
            >
              <option value="480p">480p SD</option>
              <option value="720p">720p HD</option>
              <option value="1080p">1080p Full HD</option>
              <option value="4k">4K Ultra HD</option>
            </select>
          </div>

          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-[#B5BDD6]">
              Default Subtitle Placement
            </label>
            <select
              value={form.defaultSubtitleStyle.subtitlePlacement ?? 'below-video'}
              onChange={(e) =>
                setForm((f) => ({
                  ...f,
                  defaultSubtitleStyle: {
                    ...f.defaultSubtitleStyle,
                    subtitlePlacement: e.target.value as SubtitlePlacement,
                  },
                }))
              }
              className="w-full px-3 py-2 rounded-lg border border-white/12 bg-[#090A0F] text-sm text-white"
            >
              <option value="below-video">Below Video (Outside Frame)</option>
              <option value="overlay">Overlay Inside Video</option>
            </select>
          </div>

          <div className="space-y-1.5">
            <div className="flex justify-between text-xs">
              <span className="font-medium text-[#B5BDD6]">Default Font Size</span>
              <span className="font-mono text-white tabular-nums">
                {form.defaultSubtitleStyle.fontSize}px
              </span>
            </div>
            <input
              type="range"
              min={18}
              max={48}
              step={1}
              value={form.defaultSubtitleStyle.fontSize}
              onChange={(e) =>
                setForm((f) => ({
                  ...f,
                  defaultSubtitleStyle: {
                    ...f.defaultSubtitleStyle,
                    fontSize: Number(e.target.value),
                  },
                }))
              }
              className="w-full accent-[#7C5CFF] mt-2"
            />
          </div>
        </div>

        <label className="inline-flex items-center gap-2 text-xs text-[#D7DCF0] cursor-pointer">
          <input
            type="checkbox"
            checked={form.defaultSubtitleStyle.showOriginalText !== false}
            onChange={(e) =>
              setForm((f) => ({
                ...f,
                defaultSubtitleStyle: {
                  ...f.defaultSubtitleStyle,
                  showOriginalText: e.target.checked,
                },
              }))
            }
            className="accent-[#7C5CFF] rounded"
          />
          Show both video language and Somali translation underneath video by default
        </label>

        <div className="flex items-center justify-between pt-2">
          {savedNotice ? (
            <span className="text-xs text-emerald-400">Settings saved.</span>
          ) : (
            <span />
          )}

          <button
            type="button"
            onClick={handleSave}
            disabled={saving}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#7C5CFF] hover:bg-[#6A48F5] text-xs font-semibold text-white disabled:opacity-60"
          >
            {saving ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Save className="w-3.5 h-3.5" />
            )}
            Save Defaults
          </button>
        </div>
      </section>

      <section className="rounded-xl border border-[#7C5CFF]/30 bg-[#11131D] p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold text-white">
              One-Tap Studio Auto-Repair (Hagaaji Ciladaha App-ka)
            </h2>
            <p className="text-xs text-[#8D95B0] mt-0.5">
              Haddii cilad dhacdo, mashruuc istaago, ama faylal ku meel-gaar ah xayirmaan, hal mar taabo si app-ku iskiis u nadiifiyo uguna soo celiyo shaqada.
            </p>
          </div>

          <button
            type="button"
            disabled={repairingStudio}
            onClick={async () => {
              setRepairingStudio(true);
              setRepairNotice(null);
              try {
                const res = await repairStudioSystem();
                onProjectsRefreshed?.(res.projects);
                setRepairNotice(
                  `Waa la hagaajiyay: ${res.repairedCount} mashruuc iyo ${res.cleanedArtifacts} faylal xayiran.`
                );
              } catch (err) {
                setRepairNotice(
                  err instanceof Error ? err.message : 'Auto-repair failed.'
                );
              } finally {
                setRepairingStudio(false);
              }
            }}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#7C5CFF] hover:bg-[#6A48F5] text-xs font-semibold text-white whitespace-nowrap shrink-0 disabled:opacity-60"
          >
            {repairingStudio ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Wrench className="w-3.5 h-3.5" />
            )}
            {repairingStudio ? 'Hagaajinaya...' : 'Hagaaji Ciladda (Auto-Repair)'}
          </button>
        </div>

        {repairNotice && (
          <div className="text-xs text-emerald-400">{repairNotice}</div>
        )}
      </section>

      <section className="rounded-xl border border-white/10 bg-[#11131D] p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold text-white">
              Clear Studio Data &amp; Media Cache
            </h2>
            <p className="text-xs text-[#8D95B0] mt-0.5">
              Deletes all saved projects, uploaded videos, temporary files, and exported subtitles so you can start completely fresh.
            </p>
          </div>

          <div className="shrink-0 flex items-center gap-2">
            {!confirmClear ? (
              <button
                type="button"
                onClick={() => {
                  setConfirmClear(true);
                  setClearedNotice(false);
                }}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-lg border border-red-500/35 bg-red-500/10 hover:bg-red-500/20 text-xs font-semibold text-red-200 whitespace-nowrap"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Clear All Studio Data
              </button>
            ) : (
              <>
                <button
                  type="button"
                  disabled={clearing}
                  onClick={async () => {
                    setClearing(true);
                    try {
                      await clearAllProjects();
                      onAllCleared();
                      setConfirmClear(false);
                      setClearedNotice(true);
                    } finally {
                      setClearing(false);
                    }
                  }}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-red-600 hover:bg-red-500 text-xs font-semibold text-white whitespace-nowrap disabled:opacity-60"
                >
                  {clearing && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  Confirm Delete All
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmClear(false)}
                  className="px-3 py-2 rounded-lg border border-white/12 text-xs text-[#C6CBE0] hover:bg-white/5"
                >
                  Cancel
                </button>
              </>
            )}
          </div>
        </div>

        {clearedNotice && (
          <div className="text-xs text-emerald-400">
            All projects, videos, and cached media files have been cleared.
          </div>
        )}
      </section>

      <section className="rounded-xl border border-white/10 bg-[#11131D] p-6 space-y-4">
        <div>
          <h2 className="text-base font-semibold text-white">
            La Xiriir &amp; Taageero (Contact &amp; Community)
          </h2>
          <p className="text-xs text-[#8D95B0] mt-0.5">
            Haddii aad u baahan tahay caawimaad toos ah ama aad rabto inaad nagala socoto baraha bulshada.
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <a
            href="https://wa.me/252905149657?s=t"
            target="_blank"
            rel="noopener noreferrer"
            className="flex items-center justify-between gap-3 px-4 py-3 rounded-lg border border-emerald-500/30 bg-emerald-500/10 hover:bg-emerald-500/15 transition-colors"
          >
            <div className="flex items-center gap-3 min-w-0">
              <MessageCircle className="w-4 h-4 text-emerald-400 shrink-0" />
              <div className="min-w-0">
                <div className="text-xs font-semibold text-white">WhatsApp Support</div>
                <div className="text-[11px] text-[#9BA3BE] font-mono">+252 90 514 9657</div>
              </div>
            </div>
            <ExternalLink className="w-3.5 h-3.5 text-emerald-300 shrink-0" />
          </a>

          <a
            href="https://www.tiktok.com/@87.824"
            target="_blank"
            rel="noopener noreferrer"
            className="flex items-center justify-between gap-3 px-4 py-3 rounded-lg border border-cyan-500/30 bg-cyan-500/10 hover:bg-cyan-500/15 transition-colors"
          >
            <div className="flex items-center gap-3 min-w-0">
              <ExternalLink className="w-4 h-4 text-[#22D3EE] shrink-0" />
              <div className="min-w-0">
                <div className="text-xs font-semibold text-white">TikTok (Z U K O)</div>
                <div className="text-[11px] text-[#9BA3BE] font-mono">@87.824</div>
              </div>
            </div>
            <ExternalLink className="w-3.5 h-3.5 text-[#22D3EE] shrink-0" />
          </a>
        </div>
      </section>
    </div>
  );
}
