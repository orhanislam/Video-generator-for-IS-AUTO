import React, { useEffect, useState } from "react";
import {
  CalendarClock,
  CheckCircle2,
  Clock,
  Play,
  Plus,
  Save,
  ShieldAlert,
  ShieldCheck,
  Unlock,
} from "lucide-react";
import type {
  AutopilotConfig,
  PublishedCarRecord,
  TtsEngineType,
  UploadPlatform,
  UploadPostMode,
  VideoAspectRatio,
} from "../../shared/types";

interface AutopilotViewProps {
  autopilot: AutopilotConfig;
  sofiaTimeText: string;
  autopilotBusy: boolean;
  ledger: PublishedCarRecord[];
  outdoorReadyCount: number;
  onSaveAutopilot: (patch: Partial<AutopilotConfig>) => Promise<void>;
  onRunAutopilotNow: () => Promise<void>;
  onUnlockCar: (carId: string) => Promise<void>;
}

export const AutopilotView: React.FC<AutopilotViewProps> = ({
  autopilot,
  sofiaTimeText,
  autopilotBusy,
  ledger,
  outdoorReadyCount,
  onSaveAutopilot,
  onRunAutopilotNow,
  onUnlockCar,
}) => {
  const [form, setFormState] = useState<AutopilotConfig>(autopilot);
  const dirtyRef = React.useRef(false);
  const setForm: React.Dispatch<React.SetStateAction<AutopilotConfig>> = (val) => {
    dirtyRef.current = true;
    setFormState(val);
  };
  const [newSlot, setNewSlot] = useState("14:00");
  const [saving, setSaving] = useState(false);
  const [runningNow, setRunningNow] = useState(false);
  const [notice, setNotice] = useState<{ type: "info" | "success" | "error"; text: string } | null>(
    null,
  );

  useEffect(() => {
    if (!dirtyRef.current) {
      setFormState(autopilot);
    }
  }, [autopilot]);

  const togglePlatform = (p: UploadPlatform) => {
    const exists = form.uploadPostPlatforms.includes(p);
    const next = exists
      ? form.uploadPostPlatforms.filter((x) => x !== p)
      : [...form.uploadPostPlatforms, p];
    if (next.length > 0) {
      setForm({ ...form, uploadPostPlatforms: next });
    }
  };

  const handleAddSlot = () => {
    const m = newSlot.trim().match(/^([01]?\d|2[0-3]):([0-5]\d)$/);
    if (!m) return;
    const norm = `${m[1].padStart(2, "0")}:${m[2]}`;
    if (!form.scheduleTimes.includes(norm)) {
      setForm({ ...form, scheduleTimes: [...form.scheduleTimes, norm].sort() });
    }
  };

  const handleRemoveSlot = (slot: string) => {
    setForm({ ...form, scheduleTimes: form.scheduleTimes.filter((s) => s !== slot) });
  };

  const handleSave = async (e?: React.FormEvent) => {
    e?.preventDefault();
    setSaving(true);
    setNotice(null);
    try {
      await onSaveAutopilot(form);
      dirtyRef.current = false;
      setNotice({
        type: "success",
        text: "Настройките на Автопилота и Upload-Post API са запазени успешно!",
      });
    } catch (err: any) {
      setNotice({ type: "error", text: err?.message || "Грешка при запазване на Автопилота." });
    } finally {
      setSaving(false);
    }
  };

  const handleRunCycleNow = async () => {
    setRunningNow(true);
    setNotice(null);
    try {
      await onSaveAutopilot(form);
      dirtyRef.current = false;
      await onRunAutopilotNow();
      setNotice({
        type: "success",
        text: "Автопилот цикълът завърши успешно! Проверете генерираното видео и статуса на качване.",
      });
    } catch (err: any) {
      setNotice({ type: "error", text: err?.message || "Грешка при изпълнение на Автопилота." });
    } finally {
      setRunningNow(false);
    }
  };

  const handleToggleMaster = async () => {
    if (saving) return;
    const prevForm = form;
    const nextForm = { ...prevForm, enabled: !prevForm.enabled };
    setFormState(nextForm);
    setSaving(true);
    setNotice(null);
    try {
      await onSaveAutopilot(nextForm);
      dirtyRef.current = false;
    } catch (err: any) {
      setFormState(prevForm);
      setNotice({
        type: "error",
        text: err?.message || "Неуспешна промяна на статуса на Автопилота.",
      });
    } finally {
      setSaving(false);
    }
  };

  const handleUnlockCarSafe = async (carId: string) => {
    setNotice(null);
    try {
      await onUnlockCar(carId);
      setNotice({ type: "success", text: "Автомобилът е отключен за ново публикуване." });
    } catch (err: any) {
      setNotice({
        type: "error",
        text: err?.message || "Грешка при отключване на автомобила.",
      });
    }
  };

  return (
    <section aria-label="Автопилот и автоматично публикуване" style={{ display: "flex", flexDirection: "column", gap: 20 }}>
      {notice && <div className={`alert-banner ${notice.type}`}>{notice.text}</div>}

      {/* Master Status Banner */}
      <div className="panel">
        <div className="panel-body" style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 16 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 16 }}>
            <button
              id="btn-toggle-autopilot-master"
              type="button"
              disabled={saving}
              className={`btn ${form.enabled ? "btn-emerald" : "btn-secondary"}`}
              onClick={() => void handleToggleMaster()}
            >
              <CheckCircle2 size={16} />
              {form.enabled ? "АВТОПИЛОТ АКТИВЕН" : "АВТОПИЛОТ СПРЯН (Натисни за старт)"}
            </button>

            <div>
              <div style={{ fontWeight: 700, fontSize: 15 }}>
                Часова зона: <span style={{ fontFamily: "var(--font-mono)" }}>Europe/Sofia</span> ({sofiaTimeText})
              </div>
              <div style={{ fontSize: 12.5, color: "var(--text-secondary)" }}>
                Следващ автоматичен слот: <strong>{autopilot.nextScheduledSlotText}</strong> • Налични
                непубликувани коли БЕЗ шатра: <strong>{outdoorReadyCount}</strong>
              </div>
            </div>
          </div>

          <button
            id="btn-run-autopilot-now"
            type="button"
            className="btn btn-primary"
            disabled={runningNow || autopilotBusy}
            onClick={handleRunCycleNow}
          >
            <Play size={16} />
            {runningNow || autopilotBusy
              ? "Изпълнява се Автопилот цикъл..."
              : "Стартирай Автопилот Цикъл Сега (1 кола)"}
          </button>
        </div>
      </div>

      <form className="autopilot-grid" onSubmit={handleSave}>
        {/* Schedule & Video Generation Config */}
        <div className="panel">
          <div className="panel-header">
            <div>
              <h2>
                <CalendarClock size={17} style={{ verticalAlign: "text-bottom", marginRight: 7 }} />
                График по часови слотове (Europe/Sofia)
              </h2>
              <p>Автоматично избира следваща непубликувана кола снимана БЕЗ шатра, рендира и публикува</p>
            </div>
          </div>
          <div className="panel-body" style={{ display: "flex", flexDirection: "column", gap: 15 }}>
            <div className="form-group">
              <label className="form-label">Дневни часове за публикуване (Българско време)</label>
              <div className="slots-wrap">
                {form.scheduleTimes.map((slot) => (
                  <span key={slot} className="slot-chip">
                    <Clock size={13} />
                    {slot}
                    <button
                      type="button"
                      onClick={() => handleRemoveSlot(slot)}
                      title="Премахни час"
                    >
                      ×
                    </button>
                  </span>
                ))}
              </div>
              <div style={{ display: "flex", gap: 8, marginTop: 6, maxWidth: 260 }}>
                <input
                  id="input-new-schedule-slot"
                  type="time"
                  className="form-input"
                  value={newSlot}
                  onChange={(e) => setNewSlot(e.target.value)}
                />
                <button type="button" className="btn btn-secondary" onClick={handleAddSlot}>
                  <Plus size={15} /> Добави слот
                </button>
              </div>
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
              <div className="form-group">
                <label className="form-label" htmlFor="ap-videos-per-slot">
                  Брой видеа на слот
                </label>
                <select
                  id="ap-videos-per-slot"
                  className="form-select"
                  value={form.videosPerSlot}
                  onChange={(e) => setForm({ ...form, videosPerSlot: Number(e.target.value) })}
                >
                  <option value={1}>1 автомобил на слот (Препоръчително)</option>
                  <option value={2}>2 автомобила на слот</option>
                  <option value={3}>3 автомобила на слот</option>
                </select>
              </div>

              <div className="form-group">
                <label className="form-label" htmlFor="ap-cooldown">
                  Анти-спам пауза (минути)
                </label>
                <input
                  id="ap-cooldown"
                  type="number"
                  min={0}
                  max={720}
                  className="form-input"
                  value={form.antiSpamCooldownMinutes}
                  onChange={(e) =>
                    setForm({ ...form, antiSpamCooldownMinutes: Number(e.target.value) })
                  }
                />
              </div>
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
              <div className="form-group">
                <label className="form-label" htmlFor="ap-aspect">
                  Видео формат за Автопилот
                </label>
                <select
                  id="ap-aspect"
                  className="form-select"
                  value={form.aspectRatio}
                  onChange={(e) => setForm({ ...form, aspectRatio: e.target.value as VideoAspectRatio })}
                >
                  <option value="9:16">9:16 Вертикално (1080×1920)</option>
                  <option value="16:9">16:9 Хоризонтално (1920×1080)</option>
                </select>
              </div>

              <div className="form-group">
                <label className="form-label" htmlFor="ap-tts">
                  Български TTS двигател
                </label>
                <select
                  id="ap-tts"
                  className="form-select"
                  value={form.ttsEngine}
                  onChange={(e) => setForm({ ...form, ttsEngine: e.target.value as TtsEngineType })}
                >
                  <option value="gemini_studio">
                    Google AI Studio / Gemini TTS — Charon + SM7B (Глас №1 от IslamicReels)
                  </option>
                  <option value="elevenlabs">
                    ElevenLabs Multilingual v2 — Adam + SM7B (Глас №2 от IslamicReels)
                  </option>
                  <option value="google_free">
                    Борислав Neural — Вграден БГ Глас (Безплатен без ключ)
                  </option>
                  <option value="google_cloud">Google Cloud TTS (bg-BG)</option>
                </select>
              </div>
            </div>

            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={form.autoScanBeforeRun}
                onChange={(e) => setForm({ ...form, autoScanBeforeRun: e.target.checked })}
              />
              <span>
                Автоматично сканирай за нови обяви от IS AUTO Варна преди всеки часови слот
              </span>
            </label>
          </div>
        </div>

        {/* Upload-Post API Integration (exact islamicreels spec) */}
        <div className="panel">
          <div className="panel-header">
            <div>
              <h2>Upload-Post API Интеграция</h2>
              <p>POST https://api.upload-post.com/api/upload (Authorization: Apikey &lt;KEY&gt;)</p>
            </div>
          </div>
          <div className="panel-body" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={form.uploadPostEnabled}
                onChange={(e) => setForm({ ...form, uploadPostEnabled: e.target.checked })}
              />
              <strong>Активирай автоматично качване чрез Upload-Post API</strong>
            </label>

            <div style={{ display: "grid", gridTemplateColumns: "1.4fr 1fr", gap: 12 }}>
              <div className="form-group">
                <label className="form-label" htmlFor="up-api-key">
                  Upload-Post API Key {autopilot.hasUploadPostApiKey ? "(Запазен ✓)" : ""}
                </label>
                <input
                  id="up-api-key"
                  type="password"
                  className="form-input"
                  placeholder="Въведете Upload-Post Apikey..."
                  value={form.uploadPostApiKey}
                  onChange={(e) => setForm({ ...form, uploadPostApiKey: e.target.value })}
                />
              </div>

              <div className="form-group">
                <label className="form-label" htmlFor="up-user">
                  Upload-Post User (профил)
                </label>
                <input
                  id="up-user"
                  className="form-input"
                  placeholder="isautovarna"
                  value={form.uploadPostUser}
                  onChange={(e) => setForm({ ...form, uploadPostUser: e.target.value })}
                />
              </div>
            </div>

            <div className="form-group">
              <label className="form-label">Платформи (FormData полета platform[])</label>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 16, paddingTop: 4 }}>
                <label className="checkbox-row">
                  <input
                    type="checkbox"
                    checked={form.uploadPostPlatforms.includes("tiktok")}
                    onChange={() => togglePlatform("tiktok")}
                  />
                  <span>TikTok (tiktok)</span>
                </label>
                <label className="checkbox-row">
                  <input
                    type="checkbox"
                    checked={form.uploadPostPlatforms.includes("instagram")}
                    onChange={() => togglePlatform("instagram")}
                  />
                  <span>Instagram Reels (instagram)</span>
                </label>
                <label className="checkbox-row">
                  <input
                    type="checkbox"
                    checked={form.uploadPostPlatforms.includes("youtube")}
                    onChange={() => togglePlatform("youtube")}
                  />
                  <span>YouTube Shorts (youtube)</span>
                </label>
              </div>
            </div>

            <div className="form-group">
              <label className="form-label" htmlFor="up-post-mode">
                Режим на публикуване (post_mode & privacy_level)
              </label>
              <select
                id="up-post-mode"
                className="form-select"
                value={form.postMode}
                onChange={(e) => setForm({ ...form, postMode: e.target.value as UploadPostMode })}
              >
                <option value="DIRECT_POST">
                  DIRECT_POST — Публично директно качване (privacy_level = PUBLIC_TO_EVERYONE)
                </option>
                <option value="SELF_ONLY">
                  SELF_ONLY — Само за мен / Тестов режим (privacy_level = SELF_ONLY)
                </option>
                <option value="MEDIA_UPLOAD">
                  MEDIA_UPLOAD — Изпращане като чернова в TikTok Inbox (upload_to_draft = true)
                </option>
              </select>
            </div>

            <button
              id="btn-save-autopilot"
              type="submit"
              className="btn btn-primary"
              disabled={saving}
              style={{ marginTop: 4 }}
            >
              <Save size={16} />
              {saving ? "Запазване..." : "Запази настройките на Автопилота"}
            </button>
          </div>
        </div>
      </form>

      {/* Anti-Duplicate Ledger & History */}
      <div className="autopilot-grid">
        <div className="panel">
          <div className="panel-header">
            <div>
              <h2>
                <ShieldCheck size={17} style={{ verticalAlign: "text-bottom", marginRight: 6, color: "var(--status-emerald)" }} />
                Защита срещу повторно качване ({ledger.length})
              </h2>
              <p>
                Заключени автомобили по ID на обява, физически отпечатък на колата и SHA-256 на MP4 файла
              </p>
            </div>
          </div>
          <div className="panel-body" style={{ overflowX: "auto" }}>
            {ledger.length === 0 ? (
              <div style={{ color: "var(--text-muted)", fontSize: 13 }}>
                Все още няма качени автомобили в регистъра. При всяко успешно качване колата се
                записва тук и никога не се публикува повторно.
              </div>
            ) : (
              <table className="ledger-table">
                <thead>
                  <tr>
                    <th>Автомобил</th>
                    <th>Платформи / Режим</th>
                    <th>Дата (Europe/Sofia)</th>
                    <th>Действие</th>
                  </tr>
                </thead>
                <tbody>
                  {ledger.map((rec) => (
                    <tr key={`${rec.carId}_${rec.publishedAt}`}>
                      <td>
                        <strong>{rec.carTitle.slice(0, 44)}</strong>
                        <div style={{ fontSize: 11, color: "var(--text-muted)", fontFamily: "var(--font-mono)" }}>
                          {rec.carId} • {rec.requestId}
                        </div>
                      </td>
                      <td>
                        {rec.platforms.join(", ").toUpperCase()} ({rec.postMode})
                      </td>
                      <td style={{ fontFamily: "var(--font-mono)", fontSize: 12 }}>
                        {rec.publishedAtSofia}
                      </td>
                      <td>
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          onClick={() => void handleUnlockCarSafe(rec.carId)}
                          title="Отключи автомобила за ново качване"
                        >
                          <Unlock size={13} /> Отключи
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>

        <div className="panel">
          <div className="panel-header">
            <div>
              <h2>
                <ShieldAlert size={17} style={{ verticalAlign: "text-bottom", marginRight: 6 }} />
                Дневник на Автопилота
              </h2>
              <p>Последен статус: {autopilot.lastRunMessage}</p>
            </div>
          </div>
          <div className="panel-body" style={{ maxHeight: 330, overflowY: "auto", display: "flex", flexDirection: "column", gap: 9 }}>
            {autopilot.historyLog.length === 0 ? (
              <div style={{ color: "var(--text-muted)", fontSize: 13 }}>
                Няма записани събития в дневника.
              </div>
            ) : (
              autopilot.historyLog.map((h) => (
                <div
                  key={h.id}
                  style={{
                    padding: "9px 12px",
                    borderRadius: 8,
                    background: "var(--bg-input)",
                    borderLeft: `3px solid ${
                      h.status === "success"
                        ? "var(--status-emerald)"
                        : h.status === "error"
                          ? "var(--brand-crimson)"
                          : "var(--status-amber)"
                    }`,
                    fontSize: 12.5,
                  }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", color: "var(--text-muted)", fontSize: 11.5, marginBottom: 3 }}>
                    <span style={{ fontFamily: "var(--font-mono)" }}>{h.sofiaTime} (Sofia)</span>
                    <span>{h.action.toUpperCase()}</span>
                  </div>
                  <div>{h.message}</div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </section>
  );
};
