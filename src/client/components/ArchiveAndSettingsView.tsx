import React, { useEffect, useState } from "react";
import {
  Cloud,
  Copy,
  Cpu,
  Download,
  ExternalLink,
  Film,
  Image as ImageIcon,
  Play,
  RotateCcw,
  Save,
  Send,
  Settings,
  Trash2,
} from "lucide-react";
import type {
  HalalAmbienceMode,
  HalalAudioLevel,
  RenderedVideoJob,
  StudioSettings,
  TtsEngineType,
} from "../../shared/types";
import { probeCloudRenderServerHealth } from "../cloud-clip-render-client";
import {
  DEFAULT_GITHUB_CLOUD_REPO,
  verifyGitHubCloudRenderAccess,
} from "../github-cloud-render-client";
import { getPersistedRenderedVideoById } from "../rendered-videos-store";
import { downloadMediaSafely } from "../video-download";

const COLAB_GPU_NOTEBOOK_URL =
  "https://colab.research.google.com/github/orhanislam/Video-generator-for-IS-AUTO/blob/main/colab/IS_AUTO_Colab_GPU_60FPS_Worker.ipynb";
const GITHUB_NEW_TOKEN_URL =
  "https://github.com/settings/tokens/new?scopes=repo,workflow&description=IS+AUTO+24-7+Cloud+60FPS+Render";

interface ArchiveAndSettingsViewProps {
  jobs: RenderedVideoJob[];
  settings: StudioSettings;
  onSaveSettings: (patch: Partial<StudioSettings>) => Promise<void>;
  onPublishJob: (jobId: string) => Promise<void>;
  onDeleteJob?: (jobId: string) => Promise<void>;
  onClearAllJobs?: () => Promise<void>;
  onResetVideoStudio?: () => Promise<void>;
}

export const ArchiveAndSettingsView: React.FC<ArchiveAndSettingsViewProps> = ({
  jobs,
  settings,
  onSaveSettings,
  onPublishJob,
  onDeleteJob,
  onClearAllJobs,
  onResetVideoStudio,
}) => {
  const [form, setFormState] = useState<StudioSettings>(settings);
  const dirtyRef = React.useRef(false);
  const setForm: React.Dispatch<React.SetStateAction<StudioSettings>> = (val) => {
    dirtyRef.current = true;
    setFormState(val);
  };
  useEffect(() => {
    if (!dirtyRef.current) {
      setFormState(settings);
    }
  }, [settings]);
  const [saving, setSaving] = useState(false);
  const [testingCloud, setTestingCloud] = useState(false);
  const [cloudTestStatus, setCloudTestStatus] = useState<{ ok: boolean; text: string } | null>(
    null,
  );
  const [publishingId, setPublishingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [hydratingId, setHydratingId] = useState<string | null>(null);
  const [hydratedVideoUrls, setHydratedVideoUrls] = useState<Record<string, string>>({});
  const [clearingAll, setClearingAll] = useState(false);
  const [resettingStudio, setResettingStudio] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const copyTimerRef = React.useRef<number | null>(null);
  const [msg, setMsg] = useState<{ type: "success" | "error"; text: string } | null>(null);

  useEffect(() => {
    const validIds = new Set(jobs.map((j) => j.id));
    setHydratedVideoUrls((prev) => {
      const keys = Object.keys(prev);
      if (keys.every((k) => validIds.has(k))) return prev;
      const next: Record<string, string> = {};
      for (const k of keys) {
        if (validIds.has(k)) next[k] = prev[k];
      }
      return next;
    });
  }, [jobs]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const handleHydrateArchivedVideo = async (jobId: string) => {
    setHydratingId(jobId);
    try {
      const hydrated = await getPersistedRenderedVideoById(jobId);
      if (hydrated?.videoUrl) {
        setHydratedVideoUrls((prev) => ({ ...prev, [jobId]: hydrated.videoUrl }));
      } else {
        setMsg({
          type: "error",
          text: "Видеото не беше намерено в локалната памет на браузъра.",
        });
      }
    } catch (err: any) {
      setMsg({
        type: "error",
        text: err?.message || "Грешка при зареждане на архивираното видео от браузъра.",
      });
    } finally {
      setHydratingId(null);
    }
  };

  const handleTestCloudConnection = async () => {
    setTestingCloud(true);
    setCloudTestStatus(null);
    try {
      const messages: string[] = [];
      let allChecksOk = true;
      if (form.cloudRenderServerUrl?.trim()) {
        const gpuInfo = await probeCloudRenderServerHealth(form.cloudRenderServerUrl, 3500);
        if (gpuInfo) {
          messages.push(
            gpuInfo.gpuAccelerated
              ? `⚡ GPU Сървър активен: ${gpuInfo.gpuName || "NVIDIA GPU"} (${gpuInfo.videoEncoder} • ${gpuInfo.defaultFps} FPS)`
              : `☁️ Външен сървър активен (${gpuInfo.videoEncoder} • ${gpuInfo.defaultFps} FPS)`,
          );
        } else {
          allChecksOk = false;
          messages.push("⚠️ Външният GPU/Colab URL в момента не отговаря.");
        }
      }
      if (form.githubCloudRenderToken && !form.githubCloudRenderToken.includes("••••")) {
        const ghCheck = await verifyGitHubCloudRenderAccess(
          form.githubCloudRenderToken,
          form.githubCloudRenderRepo || DEFAULT_GITHUB_CLOUD_REPO,
        );
        if (!ghCheck.ok) allChecksOk = false;
        messages.push(ghCheck.messageBg);
      } else if (messages.length === 0) {
        const repoSlug = form.githubCloudRenderRepo || DEFAULT_GITHUB_CLOUD_REPO;
        const vaultProbe = await fetch(
          `https://raw.githubusercontent.com/${repoSlug}/cloud-renders-vault/index.json?t=${Date.now()}`,
          { cache: "no-store" },
        );
        if (vaultProbe.ok) {
          messages.push(
            `✅ Автоматичният 24/7 E2EE Облачен 60 FPS Сървър (${repoSlug}) е АКТИВЕН и готов за работа без нужда от токен!`,
          );
        } else {
          throw new Error(
            `Облачният трезор ${repoSlug}/cloud-renders-vault все още се синхронизира (HTTP ${vaultProbe.status}).`,
          );
        }
      }
      setCloudTestStatus({ ok: allChecksOk, text: messages.join(" • ") });
    } catch (err: any) {
      setCloudTestStatus({
        ok: false,
        text: err?.message || "Неуспешна проверка на облачния сървър.",
      });
    } finally {
      setTestingCloud(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setMsg(null);
    try {
      await onSaveSettings(form);
      dirtyRef.current = false;
      setMsg({ type: "success", text: "Настройките на студиото и брандинга са запазени!" });
    } catch (err: any) {
      setMsg({ type: "error", text: err?.message || "Грешка при запазване на настройките." });
    } finally {
      setSaving(false);
    }
  };

  const handlePublish = async (jobId: string) => {
    setPublishingId(jobId);
    setMsg(null);
    try {
      await onPublishJob(jobId);
      setMsg({ type: "success", text: "Видеото е качено успешно чрез Upload-Post API!" });
    } catch (err: any) {
      setMsg({ type: "error", text: err?.message || "Грешка при публикуване." });
    } finally {
      setPublishingId(null);
    }
  };

  const handleDelete = async (jobId: string) => {
    if (!onDeleteJob) return;
    setDeletingId(jobId);
    setMsg(null);
    try {
      await onDeleteJob(jobId);
      setHydratedVideoUrls((prev) => {
        if (!(jobId in prev)) return prev;
        const next = { ...prev };
        delete next[jobId];
        return next;
      });
      setMsg({ type: "success", text: "Видеото беше изтрито от архива на устройството." });
    } catch (err: any) {
      setMsg({ type: "error", text: err?.message || "Грешка при изтриване." });
    } finally {
      setDeletingId(null);
    }
  };

  const handleClearAll = async () => {
    if (!onClearAllJobs) return;
    setClearingAll(true);
    setMsg(null);
    try {
      await onClearAllJobs();
      setHydratedVideoUrls({});
      setMsg({
        type: "success",
        text: "Всички изтегляния и запазени готови видеа бяха анулирани и изтрити от устройството.",
      });
    } catch (err: any) {
      setMsg({ type: "error", text: err?.message || "Грешка при изчистване на изтеглянията." });
    } finally {
      setClearingAll(false);
    }
  };

  const handleResetStudio = async () => {
    if (!onResetVideoStudio) return;
    setResettingStudio(true);
    setMsg(null);
    try {
      await onResetVideoStudio();
      setMsg({
        type: "success",
        text: "Видео Студиото (качени клипове, звук, активен рендер и кеш) беше анулирано и нулирано напълно.",
      });
    } catch (err: any) {
      setMsg({ type: "error", text: err?.message || "Грешка при нулиране на Видео Студиото." });
    } finally {
      setResettingStudio(false);
    }
  };

  const copyCaption = (job: RenderedVideoJob) => {
    navigator.clipboard?.writeText(job.caption || job.carTitle);
    setCopiedId(job.id);
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    copyTimerRef.current = window.setTimeout(() => {
      setCopiedId(null);
      copyTimerRef.current = null;
    }, 1800);
  };

  return (
    <section aria-label="Готови видеа и настройки" style={{ display: "flex", flexDirection: "column", gap: 22 }}>
      {msg && <div className={`alert-banner ${msg.type}`}>{msg.text}</div>}

      {/* Rendered Videos Archive */}
      <div className="panel">
        <div
          className="panel-header"
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            flexWrap: "wrap",
            gap: 12,
          }}
        >
          <div>
            <h2>
              <Film size={17} style={{ verticalAlign: "text-bottom", marginRight: 7 }} />
              Архив готови видео реклами ({jobs.length})
            </h2>
            <p>
              Всички рендирани 1080p MP4 реклами (от Клип Рендер, Фото Студио и Автопилот) — запазват се автоматично на устройството дори след затваряне на браузъра
            </p>
          </div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            {onResetVideoStudio && (
              <button
                id="btn-archive-reset-studio"
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={resettingStudio}
                onClick={() => void handleResetStudio()}
              >
                <RotateCcw size={14} />{" "}
                {resettingStudio ? "Нулиране..." : "Анулирай Видео Студиото"}
              </button>
            )}
            {onClearAllJobs && (
              <button
                id="btn-archive-clear-all-downloads"
                type="button"
                className="btn btn-ghost btn-sm"
                style={{
                  borderColor: "rgba(239, 68, 68, 0.45)",
                  color: jobs.length > 0 ? "#fca5a5" : undefined,
                }}
                disabled={clearingAll || jobs.length === 0}
                onClick={() => void handleClearAll()}
              >
                <Trash2 size={14} />{" "}
                {clearingAll
                  ? "Изчистване..."
                  : `Анулирай всички изтегляния (${jobs.length})`}
              </button>
            )}
          </div>
        </div>
        <div className="panel-body">
          {jobs.length === 0 ? (
            <div style={{ padding: "24px 0", textAlign: "center", color: "var(--text-muted)" }}>
              Все още няма рендирани видеа. Генерирайте първото видео от „Автопарк & Рендер“ или „Видео Студио“.
            </div>
          ) : (
            <div className="car-grid">
              {jobs.map((job) => {
                const cleanFileBase = `IS_AUTO_${(job.carTitle || job.id)
                  .replace(/[^a-zA-Z0-9а-яА-Я]+/g, "_")
                  .slice(0, 34)}`;
                const ext = job.videoMimeType?.includes("webm") ? "webm" : "mp4";
                const effectiveVideoUrl = job.videoUrl || hydratedVideoUrls[job.id];
                return (
                  <article key={job.id} className="car-card">
                    <div
                      style={{
                        background: "#050609",
                        aspectRatio: job.aspectRatio === "9:16" ? "9 / 13" : "16 / 9",
                        maxHeight: 380,
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                        padding: effectiveVideoUrl ? 0 : 16,
                        textAlign: "center",
                        position: "relative",
                        overflow: "hidden",
                      }}
                    >
                      {effectiveVideoUrl ? (
                        <video
                          src={effectiveVideoUrl}
                          poster={job.coverUrl}
                          controls
                          playsInline
                          preload="metadata"
                          onLoadedMetadata={(e) => {
                            e.currentTarget.muted = false;
                            if (e.currentTarget.volume === 0) e.currentTarget.volume = 1;
                          }}
                          style={{ width: "100%", height: "100%", objectFit: "contain" }}
                        />
                      ) : job.status === "completed" ? (
                        <div
                          style={{
                            width: "100%",
                            height: "100%",
                            display: "flex",
                            flexDirection: "column",
                            alignItems: "center",
                            justifyContent: "center",
                            gap: 10,
                            position: "relative",
                          }}
                        >
                          {job.coverUrl && (
                            <img
                              src={job.coverUrl}
                              alt={job.carTitle}
                              style={{
                                position: "absolute",
                                inset: 0,
                                width: "100%",
                                height: "100%",
                                objectFit: "cover",
                                opacity: 0.35,
                                pointerEvents: "none",
                              }}
                            />
                          )}
                          <button
                            type="button"
                            className="btn btn-primary btn-sm"
                            style={{ position: "relative", zIndex: 2 }}
                            disabled={hydratingId === job.id}
                            onClick={() => void handleHydrateArchivedVideo(job.id)}
                          >
                            <Play size={14} />{" "}
                            {hydratingId === job.id ? "Зареждане..." : "Зареди видеото"}
                          </button>
                          <div
                            style={{
                              position: "relative",
                              zIndex: 2,
                              color: "var(--text-secondary)",
                              fontSize: 11.5,
                            }}
                          >
                            Запазено локално (икономичен RAM режим за телефон)
                          </div>
                        </div>
                      ) : (
                        <div style={{ width: "100%" }}>
                          <div style={{ color: "var(--text-secondary)", fontSize: 13, marginBottom: 8 }}>
                            {job.stageMessage || "Видеото се обработва..."}
                          </div>
                          {(job.status === "synthesizing_tts" ||
                            job.status === "rendering_video" ||
                            job.status === "queued") && (
                            <div className="progress-bar-track">
                              <div
                                className="progress-bar-fill"
                                style={{ width: `${Math.max(5, job.progress || 10)}%` }}
                              />
                            </div>
                          )}
                        </div>
                      )}
                    </div>

                    <div className="car-card-body">
                      <h3 className="car-card-title">{job.carTitle}</h3>
                      <div className="specs-row">
                        <span className="spec-chip">
                          {job.aspectRatio} • {job.fps ? `${job.fps} FPS` : "HD"}
                        </span>
                        <span className="spec-chip">{job.durationSec.toFixed(1)} сек.</span>
                        <span className="spec-chip">
                          {job.isAutopilot
                            ? "Автопилот"
                            : job.id.startsWith("clip_job_")
                              ? "Клип Рендер"
                              : "Студио"}
                        </span>
                        {job.cloudProvider === "colab_gpu" && (
                          <span className="spec-chip" style={{ color: "#34d399" }}>
                            ⚡ Colab GPU
                          </span>
                        )}
                        {job.cloudProvider === "github_actions" && (
                          <span className="spec-chip" style={{ color: "#60a5fa" }}>
                            ☁️ 24/7 Облак
                          </span>
                        )}
                        {job.carPriceText && <span className="spec-chip">{job.carPriceText}</span>}
                      </div>

                      <div style={{ fontSize: 11.5, color: "var(--text-muted)" }}>
                        Озвучаване: {job.ttsEngineUsed}
                      </div>

                      <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                        {(effectiveVideoUrl || job.status === "completed") && (
                          <button
                            type="button"
                            onClick={(e) =>
                              void downloadMediaSafely(
                                {
                                  kind: "video",
                                  jobId: job.id,
                                  url: effectiveVideoUrl,
                                  ext: ext === "webm" ? "webm" : "mp4",
                                  mimeType: job.videoMimeType,
                                  fileName: cleanFileBase,
                                },
                                e,
                              )
                            }
                            className="btn btn-primary btn-sm"
                          >
                            <Download size={13} /> Изтегли {ext.toUpperCase()}
                          </button>
                        )}
                        {job.coverUrl && (
                          <button
                            type="button"
                            onClick={(e) =>
                              void downloadMediaSafely(
                                {
                                  kind: "cover",
                                  jobId: job.id,
                                  url: job.coverUrl,
                                  ext: "jpg",
                                  mimeType: "image/jpeg",
                                  fileName: `${cleanFileBase}_cover`,
                                },
                                e,
                              )
                            }
                            className="btn btn-secondary btn-sm"
                          >
                            <ImageIcon size={13} /> Корица
                          </button>
                        )}
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          onClick={() => copyCaption(job)}
                        >
                          <Copy size={13} /> {copiedId === job.id ? "Копирано!" : "Описание"}
                        </button>
                        {onDeleteJob && (
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            disabled={deletingId === job.id}
                            onClick={() => void handleDelete(job.id)}
                            title="Изтрий това видео от архива"
                          >
                            <Trash2 size={13} />
                          </button>
                        )}
                      </div>

                      {job.status === "completed" && (
                        <button
                          type="button"
                          className={`btn ${job.uploadPostPublished ? "btn-ghost" : "btn-emerald"} btn-sm`}
                          disabled={publishingId === job.id || Boolean(job.uploadPostPublished)}
                          onClick={() => handlePublish(job.id)}
                        >
                          <Send size={13} />
                          {job.uploadPostPublished
                            ? `Публикувано (${job.uploadPostRequestId})`
                            : publishingId === job.id
                              ? "Качване..."
                              : "Качи чрез Upload-Post"}
                        </button>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Studio Global Branding, TTS Keys & Scanner Settings */}
      <form className="panel" onSubmit={handleSave}>
        <div className="panel-header">
          <div>
            <h2>
              <Settings size={17} style={{ verticalAlign: "text-bottom", marginRight: 7 }} />
              Настройки на брандинг (IS AUTO Варна), Google TTS API и Прокси
            </h2>
            <p>Глобални параметри за видео рендера и скенера на isautovarna.mobile.bg</p>
          </div>
        </div>
        <div className="panel-body" style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 18 }}>
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <div className="form-group">
              <label className="form-label">URL на автокъщата в mobile.bg</label>
              <input
                className="form-input"
                value={form.dealerUrl}
                onChange={(e) => setForm({ ...form, dealerUrl: e.target.value })}
              />
            </div>

            <div className="form-group">
              <label className="form-label">
                Българско HTTP/HTTPS прокси за mobile.bg (по избор при чуждестранен хостинг)
              </label>
              <input
                className="form-input"
                placeholder="http://user:pass@bg-proxy-host:port (оставете празно на БГ сървър)"
                value={form.mobileBgProxyUrl}
                onChange={(e) => setForm({ ...form, mobileBgProxyUrl: e.target.value })}
              />
            </div>

            <div
              style={{
                padding: "14px",
                borderRadius: 12,
                border: "1px solid rgba(56, 189, 248, 0.35)",
                background:
                  "linear-gradient(145deg, rgba(15, 23, 42, 0.92), rgba(8, 47, 73, 0.32))",
                display: "flex",
                flexDirection: "column",
                gap: 11,
              }}
            >
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  flexWrap: "wrap",
                  gap: 8,
                }}
              >
                <div style={{ fontWeight: 700, fontSize: 13.5, color: "#e0f2fe" }}>
                  <Cloud size={15} style={{ verticalAlign: "text-bottom", marginRight: 6 }} />
                  24/7 Облачен Рендер (при затворен iPhone) & ⚡ Colab T4 GPU (60 FPS)
                </div>
                <a
                  href={COLAB_GPU_NOTEBOOK_URL}
                  target="_blank"
                  rel="noreferrer"
                  className="btn btn-secondary btn-sm"
                  style={{
                    fontSize: 11.5,
                    borderColor: "rgba(52, 211, 153, 0.45)",
                    color: "#6ee7b7",
                  }}
                >
                  <Cpu size={13} /> 1-Click Google Colab T4 GPU <ExternalLink size={11} />
                </a>
              </div>

              <div className="form-group" style={{ marginBottom: 0 }}>
                <label className="form-label">
                  Кадрова честота по подразбиране (Видео & Фото Студио)
                </label>
                <select
                  className="form-select"
                  value={form.defaultRenderFps === 30 ? 30 : 60}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      defaultRenderFps: Number(e.target.value) === 30 ? 30 : 60,
                    })
                  }
                >
                  <option value={60}>
                    ⚡ 60 FPS Ultra Smooth Cinema (Кристално гладко движение — Препоръчано)
                  </option>
                  <option value={30}>🎬 30 FPS Standard HD (По-малък размер на MP4 файла)</option>
                </select>
              </div>

              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={form.preferCloudRender24x7 !== false}
                  onChange={(e) =>
                    setForm({ ...form, preferCloudRender24x7: e.target.checked })
                  }
                />
                <span>
                  24/7 Фоново Облачно Рендиране — продължава в облака дори при затворен Safari и
                  изключен iPhone
                </span>
              </label>

              <div className="form-group" style={{ marginBottom: 0 }}>
                <label
                  className="form-label"
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    gap: 8,
                    flexWrap: "wrap",
                  }}
                >
                  <span>
                    GitHub Токен (по избор — 24/7 Облакът до 500 MB работи БЕЗ токен!){" "}
                    {settings.hasGithubCloudRenderToken ? "✓ Активен" : ""}
                  </span>
                  <a
                    href={GITHUB_NEW_TOKEN_URL}
                    target="_blank"
                    rel="noreferrer"
                    style={{ fontSize: 11.5, color: "#38bdf8", textDecoration: "underline" }}
                  >
                    По избор (само за &lt;1 сек. старт) ↗
                  </a>
                </label>
                <input
                  type="password"
                  className="form-input"
                  placeholder="НЕ е задължителен — 24/7 Облакът до 500 MB вече работи напълно автоматично"
                  value={form.githubCloudRenderToken || ""}
                  onChange={(e) =>
                    setForm({ ...form, githubCloudRenderToken: e.target.value })
                  }
                />
              </div>

              <div className="form-group" style={{ marginBottom: 0 }}>
                <label className="form-label">
                  Google Colab NVIDIA T4 GPU Tunnel URL / Външен Сървър (по избор за турбо NVENC)
                </label>
                <input
                  className="form-input"
                  placeholder="https://xxxx.trycloudflare.com (празно = автоматично открива Colab или 24/7 GitHub Облак)"
                  value={form.cloudRenderServerUrl || ""}
                  onChange={(e) => setForm({ ...form, cloudRenderServerUrl: e.target.value })}
                />
              </div>

              <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  disabled={testingCloud}
                  onClick={() => void handleTestCloudConnection()}
                >
                  {testingCloud ? "Проверявам..." : "Провери 24/7 Облака / Colab GPU"}
                </button>
                <span style={{ fontSize: 11, color: "var(--text-muted)" }}>
                  Хранилище: {form.githubCloudRenderRepo || DEFAULT_GITHUB_CLOUD_REPO}
                </span>
              </div>

              {cloudTestStatus && (
                <div
                  style={{
                    fontSize: 12,
                    padding: "8px 10px",
                    borderRadius: 8,
                    background: cloudTestStatus.ok
                      ? "rgba(16, 185, 129, 0.14)"
                      : "rgba(239, 68, 68, 0.15)",
                    color: cloudTestStatus.ok ? "#6ee7b7" : "#fca5a5",
                  }}
                >
                  {cloudTestStatus.text}
                </div>
              )}
            </div>

            <div className="form-group">
              <label className="form-label">Адрес за брандинг лентата във видеото</label>
              <input
                className="form-input"
                value={form.branding.cityAndAddress}
                onChange={(e) =>
                  setForm({
                    ...form,
                    branding: { ...form.branding, cityAndAddress: e.target.value },
                  })
                }
              />
            </div>

            <div className="form-group">
              <label className="form-label">Телефон за контакт във видеото</label>
              <input
                className="form-input"
                value={form.branding.phone}
                onChange={(e) =>
                  setForm({
                    ...form,
                    branding: { ...form.branding, phone: e.target.value },
                  })
                }
              />
            </div>

            <div className="form-group">
              <label className="form-label">
                Халал Натурално Аудио — Природен фонов шум (0% музика)
              </label>
              <select
                className="form-select"
                value={form.branding.halalAmbienceMode || "outdoor_breeze"}
                onChange={(e) =>
                  setForm({
                    ...form,
                    branding: {
                      ...form.branding,
                      halalAmbienceMode: e.target.value as HalalAmbienceMode,
                    },
                  })
                }
              >
                <option value="auto">🤖 Автоматично според кадрите и атмосферата (Екстериор ↔ Интериор)</option>
                <option value="outdoor_breeze">Лек външен вятър / открит въздух</option>
                <option value="gentle_rain">Тих природен дъжд</option>
                <option value="cabin_air">Естествен тих въздух (Салон / Шоурум)</option>
                <option value="none">Без фонов шум</option>
              </select>
            </div>

            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={form.branding.halalSfxEnabled !== false}
                onChange={(e) =>
                  setForm({
                    ...form,
                    branding: { ...form.branding, halalSfxEnabled: e.target.checked },
                  })
                }
              />
              <span>Натурални Халал SFX ефекти (затвор на камера, затваряне на врата, въздух)</span>
            </label>

            <div className="form-group">
              <label className="form-label">Интензивност на натуралните SFX и фон</label>
              <select
                className="form-select"
                value={form.branding.halalAmbienceLevel || "subtle"}
                onChange={(e) => {
                  const lvl = e.target.value as HalalAudioLevel;
                  setForm({
                    ...form,
                    branding: {
                      ...form.branding,
                      halalAmbienceLevel: lvl,
                      halalSfxLevel: lvl,
                    },
                  });
                }}
              >
                <option value="subtle">Деликатно (препоръчано)</option>
                <option value="medium">Умерено</option>
              </select>
            </div>
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <div className="form-group">
              <label className="form-label" htmlFor="settings-tts-engine">
                Премиум БГ TTS глас по подразбиране (Видео & Фото Студио)
              </label>
              <select
                id="settings-tts-engine"
                className="form-select"
                value={form.ttsEngine}
                onChange={(e) =>
                  setForm({ ...form, ttsEngine: e.target.value as TtsEngineType })
                }
              >
                <option value="gemini_studio">
                  Google AI Studio / Gemini TTS — Charon + Shure SM7B (Глас №1 от IslamicReels)
                </option>
                <option value="elevenlabs">
                  ElevenLabs Multilingual v2 — Adam + Shure SM7B (Глас №2 от IslamicReels)
                </option>
                <option value="google_free">
                  Борислав Neural — Вграден БГ студиен глас (SM7B Master — без ключ)
                </option>
                <option value="google_cloud">
                  Google Cloud Text-to-Speech API (bg-BG — с ключ)
                </option>
              </select>
            </div>

            <div className="form-group">
              <label className="form-label">
                Google Gemini Studio API ключ — Глас №1 от IslamicReels (Charon + Shure SM7B){" "}
                {settings.hasGeminiApiKey ? "✓ Запазен" : ""}
              </label>
              <input
                type="password"
                className="form-input"
                placeholder="AIzaSy... (GEMINI_API_KEY от Вашия IslamicReels сървър)"
                value={form.geminiApiKey}
                onChange={(e) => setForm({ ...form, geminiApiKey: e.target.value })}
              />
            </div>

            <div className="form-group">
              <label className="form-label">Глас за Gemini Studio TTS</label>
              <select
                className="form-select"
                value={form.geminiVoiceName}
                onChange={(e) => setForm({ ...form, geminiVoiceName: e.target.value })}
              >
                <option value="Charon">Charon (Дълбок мъжки студиен глас от IslamicReels)</option>
                <option value="Orus">Orus (Плътен рекламен мъжки глас)</option>
                <option value="Fenrir">Fenrir (Енергичен мъжки рекламен глас)</option>
                <option value="Puck">Puck (Динамичен младежки глас)</option>
                <option value="Kore">Kore (Ясен женски студиен глас)</option>
              </select>
            </div>

            <div className="form-group">
              <label className="form-label">
                AI Модел за рекламните текстове & сценарии (Точен цвят + Обяснение на екстрите)
              </label>
              <select
                className="form-select"
                value={form.geminiTextModel || "auto_pro"}
                onChange={(e) =>
                  setForm({
                    ...form,
                    geminiTextModel: e.target.value as StudioSettings["geminiTextModel"],
                  })
                }
              >
                <option value="auto_pro">
                  ⭐ Автоматичен Най-Добър Pro (Gemini 2.5 Pro → Flash резерва)
                </option>
                <option value="gemini-2.5-pro">
                  🧠 Gemini 2.5 Pro (Най-естествен БГ дикторски текст и точен цвят)
                </option>
                <option value="gemini-2.5-flash">
                  ⚡ Gemini 2.5 Flash (Бърз интелигентен БГ рекламен текст)
                </option>
                <option value="template_bg">
                  📋 Вграден БГ Шаблон (Без AI ключ — изчистен от „металическа боя“)
                </option>
              </select>
            </div>

            <div className="form-group">
              <label className="form-label">
                ElevenLabs API ключ — Глас №2 от IslamicReels (eleven_multilingual_v2 • Adam){" "}
                {settings.hasElevenLabsApiKey ? "✓ Запазен" : ""}
              </label>
              <input
                type="password"
                className="form-input"
                placeholder="sk_... (ELEVENLABS_API_KEY от Вашия IslamicReels сървър)"
                value={form.elevenLabsApiKey || ""}
                onChange={(e) => setForm({ ...form, elevenLabsApiKey: e.target.value })}
              />
            </div>

            <div className="form-group">
              <label className="form-label">Глас за ElevenLabs Multilingual v2</label>
              <select
                className="form-select"
                value={form.elevenLabsVoiceId || "pNInz6obpgDQGcFmaJgB"}
                onChange={(e) => setForm({ ...form, elevenLabsVoiceId: e.target.value })}
              >
                <option value="pNInz6obpgDQGcFmaJgB">
                  Adam (pNInz6obpgDQGcFmaJgB — Основен мъжки глас от IslamicReels)
                </option>
                <option value="nPczCjzI2devNBz1zQrb">Brian (Дълбок кинематографичен глас)</option>
                <option value="onwK4e9ZLuTAKqWW03F9">Daniel (Авторитетен дикторски глас)</option>
                <option value="N2lVS1w4EtoT3dr4eOWO">Callum (Плътен мъжки глас)</option>
                <option value="ErXwobaYiN019PkySvjV">Antoni (Топъл рекламен глас)</option>
              </select>
            </div>

            <div className="form-group">
              <label className="form-label">
                Google Cloud Text-to-Speech API ключ (по избор){" "}
                {settings.hasGoogleCloudTtsApiKey ? "✓ Запазен" : ""}
              </label>
              <input
                type="password"
                className="form-input"
                placeholder="AIzaSy..."
                value={form.googleCloudTtsApiKey}
                onChange={(e) => setForm({ ...form, googleCloudTtsApiKey: e.target.value })}
              />
            </div>

            <div style={{ marginTop: "auto", paddingTop: 10 }}>
              <button type="submit" className="btn btn-primary" disabled={saving}>
                <Save size={16} />
                {saving ? "Запазване..." : "Запази глобалните настройки"}
              </button>
            </div>
          </div>
        </div>
      </form>
    </section>
  );
};
