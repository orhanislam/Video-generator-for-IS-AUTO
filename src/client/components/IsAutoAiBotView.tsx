import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  BarChart3,
  Bot,
  Car,
  Check,
  Copy,
  Eye,
  ExternalLink,
  FileSpreadsheet,
  KeyRound,
  Paperclip,
  Radio,
  RefreshCw,
  Send,
  ShieldCheck,
  Sparkles,
  Square,
  Trash2,
  User,
  Users,
  Video,
  X,
} from "lucide-react";
import type { StudioSettings } from "../../shared/types";
import type { ClientCarListing } from "../api";
import {
  buildIsAutoBotSystemPrompt,
  computeTikTokAnalyticsSummary,
  extractTikTokVideoUrl,
  parseTikTokStudioCsv,
  sendIsAutoBotChat,
  type BotCastMode,
  type BotChatMessage,
  type BotVisualAttachment,
  type TikTokAnalyticsSnapshot,
  type TikTokVideoMetric,
  type WatchedVideoMemory,
} from "../../shared/isauto-bot-engine";

interface IsAutoAiBotViewProps {
  inventory: ClientCarListing[];
  selectedCar: ClientCarListing | null;
  settings: StudioSettings;
  runtimeMode: "node_server" | "static_cloud";
  onSelectCar: (car: ClientCarListing | null) => void;
  onSaveSettings: (patch: Partial<StudioSettings>) => Promise<void>;
  onNotify?: (text: string) => void;
}

interface StudioConnectionStatus {
  connected: boolean;
  loggedInUsername: string | null;
  hasCookies: boolean;
}

const LS_BOT_CHAT_HISTORY = "isauto_ai_bot_history_v1";
const LS_BOT_TIKTOK_SNAPSHOT = "isauto_ai_bot_tiktok_snapshot_v1";
const LS_BOT_WATCHED_VIDEOS = "isauto_ai_bot_watched_v1";
const LS_BOT_LIVE_SERVER_URL = "isauto_ai_bot_live_server_url_v1";

function loadSavedHistory(): BotChatMessage[] {
  try {
    const raw = localStorage.getItem(LS_BOT_CHAT_HISTORY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.slice(-40) : [];
  } catch {
    return [];
  }
}

function loadSavedTikTokSnapshot(): TikTokAnalyticsSnapshot | null {
  try {
    const raw = localStorage.getItem(LS_BOT_TIKTOK_SNAPSHOT);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as TikTokAnalyticsSnapshot;
    if (parsed?.overview && Array.isArray(parsed.videos) && parsed.videos.length > 0) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

function loadSavedWatchedVideos(): WatchedVideoMemory[] {
  try {
    const raw = localStorage.getItem(LS_BOT_WATCHED_VIDEOS);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.slice(0, 12) : [];
  } catch {
    return [];
  }
}

function normalizeServerBase(url?: string | null): string {
  const s = String(url || "").trim().replace(/\/+$/, "");
  return /^https?:\/\//i.test(s) ? s : "";
}

function extractCleanSpokenBlock(text: string): string {
  const m = text.match(
    /(?:ЧИСТ ТЕКСТ ЗА ЧЕТЕНЕ[^\n]*\n+)([\s\S]+?)(?:\n+(?:✅|---|#|$)|$)/i,
  );
  if (m && m[1]?.trim()) return m[1].trim();
  return text.trim();
}

async function extractFramesFromFile(file: File): Promise<BotVisualAttachment> {
  if (file.type.startsWith("image/")) {
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ""));
      reader.onerror = () => reject(new Error("Грешка при четене на снимката."));
      reader.readAsDataURL(file);
    });
    const b64 = dataUrl.includes(",") ? dataUrl.split(",")[1] : dataUrl;
    return {
      id: `att_${Date.now()}`,
      kind: "image",
      fileName: file.name,
      mimeType: file.type || "image/jpeg",
      framesBase64: [b64],
    };
  }

  // Video file: sample up to 6 chronological keyframes on an offscreen canvas
  const objUrl = URL.createObjectURL(file);
  try {
    const video = document.createElement("video");
    video.src = objUrl;
    video.muted = true;
    video.playsInline = true;
    video.preload = "auto";

    await new Promise<void>((resolve, reject) => {
      const t = window.setTimeout(
        () => reject(new Error("Времето за зареждане на видеото изтече.")),
        15000,
      );
      video.onloadedmetadata = () => {
        window.clearTimeout(t);
        resolve();
      };
      video.onerror = () => {
        window.clearTimeout(t);
        reject(new Error("Неподдържан видео формат в браузъра."));
      };
    });

    const dur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 10;
    const frameCount = Math.min(6, Math.max(3, Math.round(dur / 8)));
    const ratios = Array.from({ length: frameCount }, (_, i) =>
      frameCount === 1 ? 0.1 : 0.04 + (i / (frameCount - 1)) * 0.9,
    );

    const maxW = 540;
    const vw = video.videoWidth || 540;
    const vh = video.videoHeight || 960;
    const scale = Math.min(1, maxW / Math.max(vw, vh));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(160, Math.round(vw * scale));
    canvas.height = Math.max(160, Math.round(vh * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas не е наличен.");

    const framesBase64: string[] = [];
    for (const r of ratios) {
      const targetTime = Math.min(Math.max(0.1, dur * r), Math.max(0.1, dur - 0.15));
      await new Promise<void>((resolve) => {
        const done = () => {
          video.onseeked = null;
          resolve();
        };
        video.onseeked = done;
        try {
          video.currentTime = targetTime;
        } catch {
          resolve();
        }
        window.setTimeout(done, 1200);
      });
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      const jpegUrl = canvas.toDataURL("image/jpeg", 0.72);
      const b64 = jpegUrl.split(",")[1];
      if (b64) framesBase64.push(b64);
    }

    return {
      id: `att_${Date.now()}`,
      kind: "video_frames",
      fileName: file.name,
      durationSec: dur,
      mimeType: "image/jpeg",
      framesBase64,
    };
  } finally {
    URL.revokeObjectURL(objUrl);
  }
}

export const IsAutoAiBotView: React.FC<IsAutoAiBotViewProps> = ({
  inventory,
  selectedCar,
  settings,
  runtimeMode,
  onSelectCar,
  onSaveSettings,
  onNotify,
}) => {
  const [castMode, setCastMode] = useState<BotCastMode>("auto");
  const [salafiStrict, setSalafiStrict] = useState(true);
  const [messages, setMessages] = useState<BotChatMessage[]>(() => loadSavedHistory());
  const [inputText, setInputText] = useState("");
  const [sending, setSending] = useState(false);
  const [watchingVideoId, setWatchingVideoId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState("");
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const [attachment, setAttachment] = useState<BotVisualAttachment | null>(null);
  const [extractingAtt, setExtractingAtt] = useState(false);

  const [tiktokSnapshot, setTiktokSnapshot] = useState<TikTokAnalyticsSnapshot | null>(() =>
    loadSavedTikTokSnapshot(),
  );
  const [watchedVideos, setWatchedVideos] = useState<WatchedVideoMemory[]>(() =>
    loadSavedWatchedVideos(),
  );
  const [studioStatus, setStudioStatus] = useState<StudioConnectionStatus | null>(null);

  const [tiktokHandle, setTiktokHandle] = useState("isauto.varna");
  const [syncingTikTok, setSyncingTikTok] = useState(false);
  const [showStudioImport, setShowStudioImport] = useState(false);
  const [studioCsvText, setStudioCsvText] = useState("");
  const [studioCookiesInput, setStudioCookiesInput] = useState("");
  const [savingCookies, setSavingCookies] = useState(false);

  const [showInlineKeyBox, setShowInlineKeyBox] = useState(false);
  const [inlineGeminiKey, setInlineGeminiKey] = useState("");

  const [customLiveServerUrl, setCustomLiveServerUrl] = useState<string>(() => {
    try {
      return localStorage.getItem(LS_BOT_LIVE_SERVER_URL) || "";
    } catch {
      return "";
    }
  });
  const [liveServerOnline, setLiveServerOnline] = useState(runtimeMode === "node_server");

  const abortRef = useRef<AbortController | null>(null);
  const chatEndRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const csvFileInputRef = useRef<HTMLInputElement | null>(null);

  // Resolve real-time backend URL (same-origin on Node/Cloud Run, or custom live server URL on GitHub Pages)
  const liveApiBase = useMemo(() => {
    if (runtimeMode === "node_server") return "";
    return (
      normalizeServerBase(customLiveServerUrl) ||
      normalizeServerBase(settings?.cloudRenderServerUrl)
    );
  }, [runtimeMode, customLiveServerUrl, settings?.cloudRenderServerUrl]);

  const hasLiveBackend = runtimeMode === "node_server" || Boolean(liveApiBase);

  const apiUrl = (pathSuffix: string) => `${liveApiBase}${pathSuffix}`;

  const effectiveApiKey = useMemo(() => {
    const k = String(settings?.geminiApiKey || "").trim();
    if (!k || k.includes("••••")) return "";
    return k;
  }, [settings?.geminiApiKey]);

  const hasUsableGeminiKey = Boolean(effectiveApiKey || settings?.hasGeminiApiKey);

  // Persist chat history & watched videos memory
  useEffect(() => {
    try {
      localStorage.setItem(LS_BOT_CHAT_HISTORY, JSON.stringify(messages.slice(-40)));
    } catch {
      // ignore quota errors
    }
  }, [messages]);

  useEffect(() => {
    try {
      localStorage.setItem(LS_BOT_WATCHED_VIDEOS, JSON.stringify(watchedVideos.slice(0, 12)));
    } catch {
      // ignore
    }
  }, [watchedVideos]);

  // Auto-load live TikTok analytics, Studio status, and watched videos memory
  useEffect(() => {
    let cancelled = false;
    const loadInitial = async () => {
      if (hasLiveBackend) {
        try {
          const r = await fetch(apiUrl("/api/tiktok/analytics"), { cache: "no-store" });
          if (r.ok) {
            const j = await r.json();
            if (!cancelled) {
              setLiveServerOnline(true);
              if (j?.studioStatus) setStudioStatus(j.studioStatus);
              if (Array.isArray(j?.watchedVideos) && j.watchedVideos.length > 0) {
                setWatchedVideos(j.watchedVideos);
              }
              if (j?.snapshot?.videos?.length) {
                setTiktokSnapshot((prev) => {
                  if (
                    prev?.overview?.studioWatchTimeAvailable &&
                    !j.snapshot.overview?.studioWatchTimeAvailable
                  ) {
                    return prev;
                  }
                  return j.snapshot;
                });
                return;
              }
            }
          }
        } catch {
          if (!cancelled) setLiveServerOnline(false);
        }
      }

      // Fallback to static-data seed for GitHub Pages
      try {
        const res = await fetch(`./static-data/tiktok-analytics.json?t=${Date.now()}`, {
          cache: "no-store",
        });
        if (res.ok) {
          const data = (await res.json()) as TikTokAnalyticsSnapshot;
          if (!cancelled && data?.videos?.length) {
            setTiktokSnapshot((prev) => {
              if (
                prev?.overview?.studioWatchTimeAvailable &&
                !data.overview?.studioWatchTimeAvailable
              ) {
                return prev;
              }
              return data;
            });
          }
        }
      } catch {
        // optional
      }
    };
    void loadInitial();
    return () => {
      cancelled = true;
    };
  }, [hasLiveBackend, liveApiBase]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, sending, watchingVideoId]);

  const summary = useMemo(() => computeTikTokAnalyticsSummary(tiktokSnapshot), [tiktokSnapshot]);

  const handleSaveInlineKey = async () => {
    const trimmed = inlineGeminiKey.trim();
    if (!trimmed) return;
    try {
      await onSaveSettings({ geminiApiKey: trimmed });
      setInlineGeminiKey("");
      setShowInlineKeyBox(false);
      onNotify?.("✅ Gemini API ключът е запазен! Ботът е готов.");
    } catch (err: any) {
      setErrorMsg(err?.message || "Грешка при запазване на Gemini ключа.");
    }
  };

  const handleSaveLiveServerUrl = (val: string) => {
    setCustomLiveServerUrl(val);
    try {
      localStorage.setItem(LS_BOT_LIVE_SERVER_URL, val.trim());
    } catch {
      // ignore
    }
  };

  const handleSaveStudioCookies = async () => {
    if (!hasLiveBackend) {
      setErrorMsg(
        "За директна връзка в реално време с TikTok Studio е нужен активен IS AUTO сървър (Cloud Run / локален Node). На статичен GitHub Pages използвай CSV импорта по-горе.",
      );
      return;
    }
    setSavingCookies(true);
    setErrorMsg("");
    try {
      const res = await fetch(apiUrl("/api/tiktok/studio-cookies"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cookiesTxt: studioCookiesInput.trim() }),
      });
      const j = await res.json();
      if (!res.ok || !j.ok) throw new Error(j.error || "Грешка при запазване на cookies.");
      setStudioStatus(j.studioStatus);
      setStudioCookiesInput("");
      if (j.studioStatus?.connected) {
        onNotify?.(
          `🟢 Свързан в реално време с TikTok Studio за @${j.studioStatus.loggedInUsername}! Натисни „Обнови“ за Watch Time.`,
        );
      } else {
        setErrorMsg("Cookies бяха записани, но TikTok не върна активна сесия (може да са изтекли).");
      }
    } catch (err: any) {
      setErrorMsg(err?.message || "Грешка при връзка с TikTok Studio.");
    } finally {
      setSavingCookies(false);
    }
  };

  const handleCopyText = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      window.setTimeout(() => setCopiedId((cur) => (cur === id ? null : cur)), 1800);
    } catch {
      onNotify?.("Не успях да копирам автоматично — маркирай текста ръчно.");
    }
  };

  const handlePickAttachment = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setErrorMsg("");
    setExtractingAtt(true);
    try {
      const att = await extractFramesFromFile(file);
      setAttachment(att);
      onNotify?.(
        att.kind === "video_frames"
          ? `🎬 Извлечени са ${att.framesBase64.length} кадъра от „${att.fileName}“ — пиши на бота да го анализира!`
          : `🖼️ Прикачена снимка „${att.fileName}“.`,
      );
    } catch (err: any) {
      setErrorMsg(err?.message || "Грешка при обработка на прикачения файл.");
    } finally {
      setExtractingAtt(false);
    }
  };

  const handleSyncTikTok = async () => {
    setSyncingTikTok(true);
    setErrorMsg("");
    try {
      if (hasLiveBackend) {
        const res = await fetch(apiUrl("/api/tiktok/sync"), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            handle: tiktokHandle.trim() || "isauto.varna",
            maxVideos: 60,
            cookiesTxt: studioCookiesInput.trim() || undefined,
          }),
        });
        const j = await res.json();
        if (!res.ok || !j.ok) throw new Error(j.error || "Неуспешна синхронизация от TikTok.");
        setLiveServerOnline(true);
        setTiktokSnapshot(j.snapshot);
        if (j.studioStatus) setStudioStatus(j.studioStatus);
        localStorage.setItem(LS_BOT_TIKTOK_SNAPSHOT, JSON.stringify(j.snapshot));
        setStudioCookiesInput("");
        onNotify?.(
          `🟢 На живо: заредени ${j.snapshot.videos.length} видеа от @${j.snapshot.overview.handle}${
            j.snapshot.overview.studioWatchTimeAvailable ? " + LIVE TikTok Studio Watch Time!" : ""
          }`,
        );
      } else {
        const res = await fetch(`./static-data/tiktok-analytics.json?t=${Date.now()}`, {
          cache: "no-store",
        });
        if (!res.ok) {
          throw new Error(
            "Няма качен static-data/tiktok-analytics.json. Използвай „Studio Watch Time“ за CSV импорт или свържи жив сървър.",
          );
        }
        const snap = (await res.json()) as TikTokAnalyticsSnapshot;
        setTiktokSnapshot(snap);
        localStorage.setItem(LS_BOT_TIKTOK_SNAPSHOT, JSON.stringify(snap));
        onNotify?.(`✅ Обновени ${snap.videos.length} видеа за @${snap.overview.handle}.`);
      }
    } catch (err: any) {
      setErrorMsg(err?.message || "Грешка при синхронизация на TikTok.");
    } finally {
      setSyncingTikTok(false);
    }
  };

  const handleImportStudioCsv = async (rawCsv: string) => {
    setErrorMsg("");
    try {
      const parsed = parseTikTokStudioCsv(
        rawCsv,
        tiktokSnapshot,
        tiktokHandle.trim() || "isauto.varna",
      );
      setTiktokSnapshot(parsed.snapshot);
      localStorage.setItem(LS_BOT_TIKTOK_SNAPSHOT, JSON.stringify(parsed.snapshot));

      if (hasLiveBackend) {
        await fetch(apiUrl("/api/tiktok/import-csv"), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            csvText: rawCsv,
            handle: tiktokHandle.trim() || "isauto.varna",
          }),
        }).catch(() => {});
      }

      setStudioCsvText("");
      setShowStudioImport(false);
      onNotify?.(
        `✅ Импортирани ${parsed.importedCount} реда от TikTok Studio (${parsed.matchedCount} обединени с @${parsed.snapshot.overview.handle})!`,
      );
    } catch (err: any) {
      setErrorMsg(err?.message || "Грешка при четене на TikTok Studio CSV.");
    }
  };

  const handlePickCsvFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = "";
    if (!f) return;
    const text = await f.text();
    await handleImportStudioCsv(text);
  };

  /**
   * Real-time video watcher: downloads the actual TikTok MP4 on the live backend,
   * pulls live TikTok Studio Watch Time, sends FULL VIDEO + AUDIO to Gemini,
   * and posts the second-by-second director critique straight into the chat!
   */
  const handleWatchVideoLive = async (v: TikTokVideoMetric) => {
    if (sending || watchingVideoId) return;
    if (!hasLiveBackend || !liveServerOnline) {
      // Fallback to stats-only chat analysis with a clear note
      const wtPart =
        typeof v.avgWatchTimeSec === "number"
          ? `, ср. Watch Time ${v.avgWatchTimeSec}s (${v.avgWatchPct ?? "?"}%)`
          : "";
      const prompt = `Анализирай това видео от @${tiktokSnapshot?.overview.handle || "isauto.varna"}: „${v.title}“ (${v.date}, ${v.views.toLocaleString("bg-BG")} гледания, ${v.likes} харесвания, ${v.durationSec}s${wtPart}). Кажи ми как да го подобрим за по-висок Watch Time и дай 1 сценарий САМ и 1 диалог С БОЖИЛ (100% селефи халал).`;
      void handleSend(prompt, "analytics");
      return;
    }

    setErrorMsg("");
    setWatchingVideoId(v.id);
    setSending(true);
    setCastMode("analytics");

    const userMsg: BotChatMessage = {
      id: `u_${Date.now()}`,
      role: "user",
      text: `👁️ Изгледай на живо (картина + звук + Watch Time): „${v.title}“ (${v.views.toLocaleString("bg-BG")} гл.) и ми кажи точно какво да подобрим!`,
      createdAt: Date.now(),
      castMode: "analytics",
      watchedVideoId: v.id,
    };
    setMessages((prev) => [...prev, userMsg]);

    try {
      const res = await fetch(apiUrl("/api/tiktok/watch-video"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          videoUrlOrId: v.url || v.id,
          handle: tiktokSnapshot?.overview.handle || tiktokHandle,
          apiKey: effectiveApiKey || undefined,
          modelChoice: settings.geminiTextModel || "auto_pro",
          salafiStrict,
        }),
      });
      const j = await res.json();
      if (!res.ok || !j.ok) {
        throw new Error(j.error || "Неуспешно гледане на видеото на живо.");
      }
      if (Array.isArray(j.watchedVideos)) {
        setWatchedVideos(j.watchedVideos);
      } else if (j.watched) {
        setWatchedVideos((prev) => [j.watched, ...prev.filter((x) => x.videoId !== j.watched.videoId)].slice(0, 12));
      }

      const botMsg: BotChatMessage = {
        id: `a_${Date.now()}`,
        role: "assistant",
        text: j.replyText,
        createdAt: Date.now(),
        castMode: "analytics",
        watchedVideoId: v.id,
        modelUsed: `${j.modelUsed || "gemini"} • 🎬 Видео+Звук`,
      };
      setMessages((prev) => [...prev, botMsg]);
      onNotify?.(`🎬 Ботът изгледа „${v.title.slice(0, 36)}“ (видео + звук) и го запамети за чата!`);
    } catch (err: any) {
      setErrorMsg(err?.message || "Грешка при гледане на видеото на живо.");
    } finally {
      setWatchingVideoId(null);
      setSending(false);
    }
  };

  const handleSend = async (overrideText?: string, overrideMode?: BotCastMode) => {
    const prompt = (overrideText ?? inputText).trim();
    if (!prompt || sending) return;
    const activeMode = overrideMode || castMode;
    if (overrideMode) setCastMode(overrideMode);

    setErrorMsg("");
    const currentAttachment = attachment;
    const pastedTikTokUrl = extractTikTokVideoUrl(prompt);

    const userMsg: BotChatMessage = {
      id: `u_${Date.now()}`,
      role: "user",
      text: prompt,
      createdAt: Date.now(),
      castMode: activeMode,
      carId: selectedCar?.id,
      carTitle: selectedCar?.title,
      attachmentSummary: currentAttachment
        ? currentAttachment.kind === "video_frames"
          ? `🎬 Видео: ${currentAttachment.fileName} (${currentAttachment.framesBase64.length} кадъра)`
          : `🖼️ Снимка: ${currentAttachment.fileName}`
        : pastedTikTokUrl && liveServerOnline
          ? `👁️ Автоматично гледане на TikTok линка (видео + звук)`
          : undefined,
    };

    setMessages((prev) => [...prev, userMsg]);
    if (!overrideText) setInputText("");
    setAttachment(null);
    setSending(true);

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      let replyText = "";
      let modelUsed = "";

      if (hasLiveBackend && liveServerOnline && (!effectiveApiKey || Boolean(pastedTikTokUrl))) {
        // Route through real-time server (supports auto-watching pasted TikTok links + server API key + live Studio data!)
        const res = await fetch(apiUrl("/api/bot/chat"), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: controller.signal,
          body: JSON.stringify({
            userText: prompt,
            castMode: activeMode,
            salafiStrict,
            carId: selectedCar?.id || "",
            history: messages.slice(-12),
            tiktokSnapshot,
            watchedVideos,
            attachment: currentAttachment,
            apiKey: effectiveApiKey || undefined,
            modelChoice: settings.geminiTextModel || "auto_pro",
          }),
        });
        const j = await res.json();
        if (!res.ok || !j.ok) {
          throw new Error(j.error || "Грешка при връзка с живия AI бот сървър.");
        }
        replyText = j.text;
        modelUsed = j.watched ? `${j.modelUsed || "gemini"} • 🎬 Видео+Звук` : j.modelUsed || "gemini";
        if (Array.isArray(j.watchedVideos)) {
          setWatchedVideos(j.watchedVideos);
        }
      } else {
        const systemPrompt = buildIsAutoBotSystemPrompt({
          castMode: activeMode,
          selectedCar,
          inventory,
          tiktokSnapshot,
          watchedVideos,
          salafiStrict,
        });
        const res = await sendIsAutoBotChat({
          apiKey: effectiveApiKey,
          modelChoice: settings.geminiTextModel || "auto_pro",
          systemPrompt,
          history: messages.slice(-12),
          userText: prompt,
          attachment: currentAttachment,
          signal: controller.signal,
        });
        replyText = res.text;
        modelUsed = res.modelUsed;
      }

      const botMsg: BotChatMessage = {
        id: `a_${Date.now()}`,
        role: "assistant",
        text: replyText,
        createdAt: Date.now(),
        castMode: activeMode,
        carId: selectedCar?.id,
        carTitle: selectedCar?.title,
        modelUsed,
      };
      setMessages((prev) => [...prev, botMsg]);
    } catch (err: any) {
      if (err?.name === "AbortError") {
        setErrorMsg("Генерирането беше спряно.");
      } else {
        setErrorMsg(err?.message || "Грешка при отговор от AI бота.");
      }
    } finally {
      setSending(false);
      abortRef.current = null;
    }
  };

  const quickPrompts: Array<{ label: string; mode: BotCastMode; text: string }> = [
    {
      label: selectedCar
        ? `🎙️ Соло сценарий за ${selectedCar.title.slice(0, 22)}`
        : "🎙️ Соло сценарий за кола (45s)",
      mode: "solo",
      text: selectedCar
        ? `Напиши ми готов TikTok сценарий (45–55 сек.), който да снимам САМ пред камера за ${selectedCar.title}. Силна кука в първите 3 секунди за висок Watch Time, 100% селефи халал без музика.`
        : "Избери най-интересната кола от наличността в IS AUTO Варна и ми напиши готов TikTok сценарий (45–55 сек.), който да снимам САМ (силна кука, висок Watch Time, без музика).",
    },
    {
      label: selectedCar
        ? `👥 С Божил: диалог за ${selectedCar.title.slice(0, 18)}`
        : "👥 С Божил: диалог за 1 кола",
      mode: "duo_bojil",
      text: selectedCar
        ? `Напиши ми естествен диалог (50–60 сек.) за МЕН и БОЖИЛ пред ${selectedCar.title} — истински разговор и реални въпроси/факти без измислени скечове и без музика.`
        : "Избери 1 топ кола от наличността ни и напиши естествен диалог (50–60 сек.) за МЕН (Орхан) и БОЖИЛ — истински разговор, честни факти, без лъжливи скечове и без музика.",
    },
    {
      label: "⚔️ Аз + Божил: Сравнение на 2 коли",
      mode: "duo_bojil",
      text: "Избери 2 налични коли от каталога на IS AUTO Варна за сравнение и напиши силен реален разговор между МЕН и БОЖИЛ (55 сек.) за висок Watch Time, 100% по селефи принцип без музика.",
    },
    {
      label: "📊 Анализирай @isauto.varna + 6 идеи",
      mode: "analytics",
      text: "Анализирай реалните ни видеа в @isauto.varna (гледания, формати, дължина и Watch Time) и ми дай конкретен план: 3 идеи какви видеа да снимам САМ и 3 идеи какви видеа да снимам С БОЖИЛ тази седмица, всички 100% по селефи принцип.",
    },
    {
      label: "🏢 Ново видео „Ела в IS AUTO“ (125K формат)",
      mode: "duo_bojil",
      text: "Най-гледаното ни видео е обиколката на IS AUTO Варна (125 000 гледания). Напиши ми нов, още по-силен сценарий — 1 вариант САМ и 1 вариант С БОЖИЛ (40–45 сек., без музика, 100% честен и халал).",
    },
  ];

  return (
    <div className="bot-workspace">
      {/* Top Bar */}
      <div className="panel bot-header-panel">
        <div className="bot-header-left">
          <div className="bot-avatar-badge">
            <Sparkles size={20} />
          </div>
          <div>
            <h2 style={{ margin: 0, fontSize: 18, fontWeight: 800 }}>
              IS AUTO AI Бот — Реално време TikTok Studio & Видео Режисьор
            </h2>
            <p style={{ margin: "2px 0 0", fontSize: 12.5, color: "var(--text-secondary)" }}>
              Гледа реалните клипове на <strong>@{tiktokSnapshot?.overview.handle || "isauto.varna"}</strong> (картина + звук + Watch Time) и пише сценарии <strong>САМ</strong> и с <strong>БОЖИЛ</strong>.
            </p>
          </div>
        </div>

        <div className="bot-header-actions">
          <span
            className={`autopilot-pill ${liveServerOnline ? "on" : "off"}`}
            title={
              liveServerOnline
                ? "Свързан с живия IS AUTO сървър: ботът може да тегли и гледа TikTok клипове + чете TikTok Studio на живо!"
                : "Отворено като статична страница. Свържи жив IS AUTO сървър (Cloud Run / локален Node) в „Studio Watch Time“ за гледане на TikTok линкове в реално време."
            }
          >
            <Radio size={13} />
            {liveServerOnline ? "Реално време ON" : "Статичен режим"}
          </span>

          <button
            type="button"
            className={`btn btn-sm ${salafiStrict ? "btn-primary" : "btn-ghost"}`}
            onClick={() => setSalafiStrict((v) => !v)}
            title="Строг 100% Селефи Халал режим: 0% музика, без лъжливи скечове, честна търговия"
            style={
              salafiStrict
                ? {
                    background: "linear-gradient(135deg, #059669, #10b981)",
                    borderColor: "rgba(52, 211, 153, 0.5)",
                  }
                : undefined
            }
          >
            <ShieldCheck size={14} />
            {salafiStrict ? "100% Селефи Халал ON" : "Селефи филтър OFF"}
          </button>

          <button
            type="button"
            className={`btn btn-sm ${hasUsableGeminiKey ? "btn-secondary" : "btn-primary"}`}
            onClick={() => setShowInlineKeyBox((v) => !v)}
            title="Настройка на Gemini API ключ за чата и гледането на видеа"
          >
            <KeyRound size={14} />
            {hasUsableGeminiKey ? "Gemini AI Готов" : "Въведи Gemini ключ"}
          </button>

          {messages.length > 0 && (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => {
                setMessages([]);
                localStorage.removeItem(LS_BOT_CHAT_HISTORY);
              }}
              title="Изчисти историята на разговора"
            >
              <Trash2 size={14} /> Нов чат
            </button>
          )}
        </div>
      </div>

      {/* Inline Gemini key setup */}
      {showInlineKeyBox && (
        <div
          className="panel"
          style={{ padding: "12px 16px", display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center" }}
        >
          <span style={{ fontSize: 13, fontWeight: 600 }}>Gemini API ключ (AIza...):</span>
          <input
            type="password"
            className="input"
            placeholder="Постави твоя Gemini API ключ..."
            value={inlineGeminiKey}
            onChange={(e) => setInlineGeminiKey(e.target.value)}
            style={{ flex: "1 1 260px", maxWidth: 420 }}
          />
          <button type="button" className="btn btn-primary btn-sm" onClick={() => void handleSaveInlineKey()}>
            Запази ключа
          </button>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setShowInlineKeyBox(false)}>
            Затвори
          </button>
        </div>
      )}

      {errorMsg && (
        <div
          className="alert-banner error"
          style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}
        >
          <span>{errorMsg}</span>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setErrorMsg("")}>
            <X size={14} />
          </button>
        </div>
      )}

      <div className="bot-grid">
        {/* LEFT COLUMN: INTERACTIVE CHAT */}
        <section className="panel bot-chat-panel">
          <div className="bot-controls-bar">
            <div className="bot-mode-pills" role="group" aria-label="Режим на бота">
              {(
                [
                  { id: "auto", label: "Авто", icon: Bot },
                  { id: "solo", label: "Само Аз", icon: User },
                  { id: "duo_bojil", label: "Аз + Божил", icon: Users },
                  { id: "analytics", label: "Анализ & Идеи", icon: BarChart3 },
                ] as const
              ).map((m) => {
                const Icon = m.icon;
                return (
                  <button
                    key={m.id}
                    type="button"
                    className={`bot-mode-pill ${castMode === m.id ? "active" : ""}`}
                    onClick={() => setCastMode(m.id)}
                  >
                    <Icon size={14} />
                    {m.label}
                  </button>
                );
              })}
            </div>

            <div className="bot-car-picker">
              <Car size={14} style={{ color: "var(--accent-red)", flexShrink: 0 }} />
              <select
                className="input"
                value={selectedCar?.id || ""}
                onChange={(e) => {
                  const found = inventory.find((c) => c.id === e.target.value) || null;
                  onSelectCar(found);
                }}
                style={{ fontSize: 12.5, padding: "6px 10px", minWidth: 200, maxWidth: 320 }}
              >
                <option value="">Без конкретна кола (цял автопарк: {inventory.length})</option>
                {inventory.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.title} — {c.priceText || `${c.priceEur} €`}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Quick Prompt Chips */}
          <div className="bot-quick-chips">
            {quickPrompts.map((qp, idx) => (
              <button
                key={idx}
                type="button"
                className="bot-quick-chip"
                disabled={sending}
                onClick={() => void handleSend(qp.text, qp.mode)}
              >
                {qp.label}
              </button>
            ))}
          </div>

          {/* Watched Videos Active Memory Strip */}
          {watchedVideos.length > 0 && (
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 6,
                flexWrap: "wrap",
                padding: "6px 10px",
                borderRadius: 9,
                background: "rgba(16, 185, 129, 0.1)",
                border: "1px solid rgba(16, 185, 129, 0.28)",
                fontSize: 11.5,
              }}
            >
              <Eye size={13} style={{ color: "#34d399", flexShrink: 0 }} />
              <span style={{ color: "#a7f3d0", fontWeight: 700 }}>Изгледани клипове в паметта:</span>
              {watchedVideos.slice(0, 3).map((w) => (
                <span key={w.videoId} className="bot-msg-tag">
                  🎬 {w.title.slice(0, 26)}
                </span>
              ))}
            </div>
          )}

          {/* Messages Stream */}
          <div className="bot-messages-list">
            {messages.length === 0 ? (
              <div className="bot-empty-state">
                <Sparkles size={34} style={{ color: "var(--accent-red)", marginBottom: 8 }} />
                <h3 style={{ margin: "0 0 6px", fontSize: 16 }}>
                  Готов съм, Орхан! Кликни „👁️ Изгледай“ на някой клип или ми пиши!
                </h3>
                <p
                  style={{
                    margin: "0 auto 14px",
                    maxWidth: 540,
                    fontSize: 13,
                    color: "var(--text-secondary)",
                    lineHeight: 1.55,
                  }}
                >
                  Можеш да натиснеш <strong>„👁️ Изгледай на живо“</strong> на всяко видео вдясно (или да поставиш
                  директно TikTok линк тук), за да изгледам реалната картина + звук + Watch Time и да обсъдим как да
                  подобрим видеата <strong>САМ</strong> и <strong>с БОЖИЛ</strong> (100% селефи халал, 0% музика).
                </p>
                <div
                  style={{
                    display: "flex",
                    gap: 8,
                    justifyContent: "center",
                    flexWrap: "wrap",
                    fontSize: 12,
                    color: "var(--text-muted)",
                  }}
                >
                  <span>🚗 Налични коли: <strong>{inventory.length}</strong></span>
                  <span>•</span>
                  <span>📊 TikTok видеа: <strong>{tiktokSnapshot?.videos.length || 0}</strong></span>
                  <span>•</span>
                  <span>
                    ⏱️ Watch Time:{" "}
                    <strong>
                      {summary?.videosWithWatchTime
                        ? `${summary.videosWithWatchTime} видеа`
                        : studioStatus?.connected
                          ? `Studio @${studioStatus.loggedInUsername}`
                          : "свържи Studio"}
                    </strong>
                  </span>
                </div>
              </div>
            ) : (
              messages.map((m) => (
                <div key={m.id} className={`bot-msg ${m.role === "user" ? "bot-msg-user" : "bot-msg-assistant"}`}>
                  <div className="bot-msg-meta">
                    <span className="bot-msg-author">{m.role === "user" ? "Орхан" : "IS AUTO AI Бот"}</span>
                    {m.castMode && m.castMode !== "auto" && (
                      <span className="bot-msg-tag">
                        {m.castMode === "solo"
                          ? "🎙️ Соло"
                          : m.castMode === "duo_bojil"
                            ? "👥 С Божил"
                            : "📊 Анализ"}
                      </span>
                    )}
                    {m.carTitle && <span className="bot-msg-tag">🚗 {m.carTitle.slice(0, 34)}</span>}
                    {m.modelUsed && <span className="bot-msg-model">{m.modelUsed}</span>}
                  </div>
                  {m.attachmentSummary && (
                    <div className="bot-msg-attachment-pill">{m.attachmentSummary}</div>
                  )}
                  <div className="bot-msg-body">{m.text}</div>
                  {m.role === "assistant" && (
                    <div className="bot-msg-actions">
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={() => void handleCopyText(`${m.id}_full`, m.text)}
                      >
                        {copiedId === `${m.id}_full` ? <Check size={13} /> : <Copy size={13} />}
                        {copiedId === `${m.id}_full` ? "Копирано!" : "Копирай целия отговор"}
                      </button>
                      {/ЧИСТ ТЕКСТ ЗА ЧЕТЕНЕ/i.test(m.text) && (
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={() =>
                            void handleCopyText(`${m.id}_clean`, extractCleanSpokenBlock(m.text))
                          }
                        >
                          {copiedId === `${m.id}_clean` ? <Check size={13} /> : <Copy size={13} />}
                          {copiedId === `${m.id}_clean` ? "Копирано!" : "Копирай чистия текст"}
                        </button>
                      )}
                    </div>
                  )}
                </div>
              ))
            )}

            {sending && (
              <div className="bot-msg bot-msg-assistant bot-msg-thinking">
                <div className="bot-msg-meta">
                  <span className="bot-msg-author">IS AUTO AI Бот</span>
                </div>
                <div className="bot-msg-body">
                  {watchingVideoId
                    ? "👁️ Тегля видеото от TikTok, проверявам Watch Time и гледам реалната картина + звук..."
                    : "Мисля и пиша сценария / разбора по селефи принцип..."}
                </div>
              </div>
            )}
            <div ref={chatEndRef} />
          </div>

          {/* Pending Attachment Preview */}
          {attachment && (
            <div className="bot-attachment-preview">
              <Video size={15} style={{ color: "var(--status-sky)" }} />
              <span>
                {attachment.kind === "video_frames"
                  ? `Видео „${attachment.fileName}“ (${attachment.durationSec?.toFixed(1) || "?"}s • ${attachment.framesBase64.length} кадъра)`
                  : `Снимка „${attachment.fileName}“`}
              </span>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => setAttachment(null)}
                style={{ marginLeft: "auto" }}
              >
                <X size={13} /> Махни
              </button>
            </div>
          )}

          {/* Composer */}
          <div className="bot-composer">
            <input
              ref={fileInputRef}
              type="file"
              accept="video/*,image/*"
              style={{ display: "none" }}
              onChange={(e) => void handlePickAttachment(e)}
            />
            <button
              type="button"
              className="btn btn-secondary btn-sm bot-attach-btn"
              disabled={sending || extractingAtt}
              onClick={() => fileInputRef.current?.click()}
              title="Качи видео (.mp4/.mov) от устройството, за да го огледа ботът"
            >
              <Paperclip size={15} />
              {extractingAtt ? "Четене..." : "Видео"}
            </button>

            <textarea
              className="input bot-textarea"
              rows={2}
              placeholder={
                liveServerOnline
                  ? "Пиши ми или постави TikTok линк (https://www.tiktok.com/...) — ще изгледам клипа на живо и ще обсъдим как да го подобрим..."
                  : castMode === "duo_bojil"
                    ? "Пиши ми какво видео искаш да снимаш с Божил..."
                    : "Пиши ми за сценарий САМ, диалог с БОЖИЛ или разбор на видеата..."
              }
              value={inputText}
              onChange={(e) => setInputText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  void handleSend();
                }
              }}
            />

            {sending ? (
              <button
                type="button"
                className="btn btn-secondary bot-send-btn"
                onClick={() => abortRef.current?.abort()}
                title="Спри генерирането"
              >
                <Square size={15} /> Спри
              </button>
            ) : (
              <button
                type="button"
                className="btn btn-primary bot-send-btn"
                disabled={!inputText.trim()}
                onClick={() => void handleSend()}
              >
                <Send size={15} /> Прати
              </button>
            )}
          </div>
        </section>

        {/* RIGHT COLUMN: REAL-TIME TIKTOK & TIKTOK STUDIO PANEL */}
        <aside className="panel bot-analytics-panel">
          <div className="bot-analytics-header">
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <BarChart3 size={17} style={{ color: "var(--accent-red)" }} />
              <strong>TikTok Studio • @{tiktokSnapshot?.overview.handle || tiktokHandle}</strong>
            </div>
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={syncingTikTok}
                onClick={() => void handleSyncTikTok()}
                title="Обнови списъка с видеа и Watch Time на живо"
              >
                <RefreshCw size={13} className={syncingTikTok ? "spin" : ""} />
                {syncingTikTok ? "Чете..." : "Обнови на живо"}
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => setShowStudioImport((v) => !v)}
                title="Свържи TikTok Studio (cookies за реално време или CSV импорт)"
              >
                <FileSpreadsheet size={13} /> Studio Връзка
              </button>
            </div>
          </div>

          {/* Studio Connection Status Banner */}
          {studioStatus && (
            <div
              style={{
                padding: "6px 10px",
                borderRadius: 8,
                fontSize: 11.5,
                background: studioStatus.connected
                  ? "rgba(16, 185, 129, 0.12)"
                  : "rgba(245, 158, 11, 0.1)",
                border: studioStatus.connected
                  ? "1px solid rgba(16, 185, 129, 0.35)"
                  : "1px solid rgba(245, 158, 11, 0.3)",
                color: studioStatus.connected ? "#a7f3d0" : "#fde68a",
              }}
            >
              {studioStatus.connected
                ? `🟢 TikTok Studio LIVE сесия: @${studioStatus.loggedInUsername}`
                : "🟡 TikTok Studio сесията не е свързана — добави cookies за @isauto.varna в „Studio Връзка“ за LIVE Watch Time."}
            </div>
          )}

          {/* TikTok Studio Connection / Live Server / CSV Import Drawer */}
          {showStudioImport && (
            <div className="bot-studio-import-box">
              <div style={{ fontSize: 12.5, fontWeight: 700, marginBottom: 6 }}>
                🔴 Връзка в реално време с TikTok Studio
              </div>

              {runtimeMode === "static_cloud" && (
                <div style={{ marginBottom: 10 }}>
                  <label style={{ display: "block", fontSize: 11.5, color: "var(--text-secondary)", marginBottom: 4 }}>
                    URL на живия IS AUTO сървър (Cloud Run / VPS / Render) за гледане на клипове на живо:
                  </label>
                  <input
                    type="url"
                    className="input"
                    placeholder="https://is-auto-bot-xxxx.run.app"
                    value={customLiveServerUrl}
                    onChange={(e) => handleSaveLiveServerUrl(e.target.value)}
                    style={{ fontSize: 12, padding: "5px 8px", width: "100%" }}
                  />
                </div>
              )}

              {hasLiveBackend && (
                <div style={{ marginBottom: 10, paddingBottom: 10, borderBottom: "1px solid rgba(255,255,255,0.08)" }}>
                  <label style={{ display: "block", fontSize: 11.5, color: "var(--text-secondary)", marginBottom: 4 }}>
                    TikTok Studio Cookies за <strong>@{tiktokHandle}</strong> (cookies.txt или JSON от Cookie-Editor — пазят се само на сървъра):
                  </label>
                  <textarea
                    className="input"
                    rows={2}
                    placeholder="Постави cookies за @isauto.varna за LIVE Watch Time..."
                    value={studioCookiesInput}
                    onChange={(e) => setStudioCookiesInput(e.target.value)}
                    style={{ fontSize: 11, width: "100%", marginBottom: 6 }}
                  />
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    disabled={savingCookies || !studioCookiesInput.trim()}
                    onClick={() => void handleSaveStudioCookies()}
                  >
                    {savingCookies ? "Проверявам..." : "Свържи TikTok Studio на живо"}
                  </button>
                </div>
              )}

              <div style={{ fontSize: 12, fontWeight: 700, marginBottom: 4 }}>
                Или импортирай CSV от TikTok Studio:
              </div>
              <div style={{ display: "flex", gap: 6, marginBottom: 8, flexWrap: "wrap" }}>
                <input
                  type="text"
                  className="input"
                  value={tiktokHandle}
                  onChange={(e) => setTiktokHandle(e.target.value)}
                  placeholder="TikTok профил (isauto.varna)"
                  style={{ fontSize: 12, padding: "5px 8px", flex: "1 1 120px" }}
                />
                <input
                  ref={csvFileInputRef}
                  type="file"
                  accept=".csv,.tsv,.txt"
                  style={{ display: "none" }}
                  onChange={(e) => void handlePickCsvFile(e)}
                />
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => csvFileInputRef.current?.click()}
                >
                  <FileSpreadsheet size={13} /> Качи Studio CSV
                </button>
              </div>

              <textarea
                className="input"
                rows={2}
                placeholder="Или постави CSV / TSV редове от TikTok Studio..."
                value={studioCsvText}
                onChange={(e) => setStudioCsvText(e.target.value)}
                style={{ fontSize: 11.5, width: "100%", marginBottom: 6 }}
              />
              {studioCsvText.trim() && (
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => void handleImportStudioCsv(studioCsvText)}
                >
                  Импортирай поставения текст
                </button>
              )}
            </div>
          )}

          {/* KPI Summary Grid */}
          {summary ? (
            <>
              <div className="bot-kpi-grid">
                <div className="bot-kpi-card">
                  <span>Видеа</span>
                  <strong>{summary.totalVideos}</strong>
                </div>
                <div className="bot-kpi-card">
                  <span>Ср. гледания</span>
                  <strong>{summary.avgViews.toLocaleString("bg-BG")}</strong>
                </div>
                <div className="bot-kpi-card">
                  <span>Топ видео</span>
                  <strong>{(summary.topByViews[0]?.views || 0).toLocaleString("bg-BG")}</strong>
                </div>
                <div className="bot-kpi-card">
                  <span>{summary.avgWatchTimeSec !== null ? "Ср. Watch Time" : "Ср. дължина"}</span>
                  <strong>
                    {summary.avgWatchTimeSec !== null
                      ? `${summary.avgWatchTimeSec}s (${summary.avgWatchPct ?? "?"}%)`
                      : `${summary.avgDurationSec}s`}
                  </strong>
                </div>
              </div>

              {/* Format Performance */}
              <div className="bot-analytics-section">
                <div className="bot-section-title">Кой формат носи най-много гледания</div>
                <div className="bot-format-list">
                  {summary.byFormat.slice(0, 5).map((f) => (
                    <div key={f.format} className="bot-format-row">
                      <div style={{ minWidth: 0 }}>
                        <div className="bot-format-name">{f.labelBg}</div>
                        <div className="bot-format-sub">
                          {f.count} видеа • макс {f.maxViews.toLocaleString("bg-BG")} • лайк {f.avgLikeRatePct}%
                        </div>
                      </div>
                      <strong className="bot-format-avg">{f.avgViews.toLocaleString("bg-BG")}</strong>
                    </div>
                  ))}
                </div>
              </div>

              {/* Top Videos List (Clickable -> Watch Real MP4 Live!) */}
              <div
                className="bot-analytics-section"
                style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column" }}
              >
                <div className="bot-section-title">
                  Видеа на @{tiktokSnapshot?.overview.handle} (кликни за реално гледане)
                </div>
                <div className="bot-video-list">
                  {summary.topByViews.slice(0, 12).map((v) => {
                    const isAlreadyWatched = watchedVideos.some((w) => w.videoId === v.id);
                    const isWatchingNow = watchingVideoId === v.id;
                    return (
                      <div key={v.id} className="bot-video-card">
                        <div className="bot-video-title" title={v.title}>
                          {v.title || "Без заглавие"}
                        </div>
                        <div className="bot-video-stats">
                          <span>👁️ {v.views.toLocaleString("bg-BG")}</span>
                          <span>❤️ {v.likes}</span>
                          <span>⏱️ {v.durationSec}s</span>
                          {typeof v.avgWatchTimeSec === "number" && (
                            <span className="bot-wt-badge">
                              WT {v.avgWatchTimeSec}s ({v.avgWatchPct ?? "?"}%)
                            </span>
                          )}
                          {isAlreadyWatched && (
                            <span className="bot-wt-badge">🎬 Изгледано</span>
                          )}
                        </div>
                        <div className="bot-video-actions">
                          <button
                            type="button"
                            className={`btn btn-sm ${liveServerOnline ? "btn-primary" : "btn-secondary"}`}
                            disabled={sending}
                            onClick={() => void handleWatchVideoLive(v)}
                            style={{ fontSize: 11.5, padding: "4px 9px" }}
                            title={
                              liveServerOnline
                                ? "Изтегли клипа на живо и го изгледай (картина + звук + Watch Time)"
                                : "Анализирай метриките и дай подобрен сценарий"
                            }
                          >
                            <Eye size={12} />
                            {isWatchingNow
                              ? "Гледам клипа..."
                              : liveServerOnline
                                ? "Изгледай на живо"
                                : "Анализирай & сценарий"}
                          </button>
                          <a
                            href={v.url}
                            target="_blank"
                            rel="noreferrer"
                            className="btn btn-ghost btn-sm"
                            style={{ fontSize: 11.5, padding: "4px 8px" }}
                            title="Отвори видеото в TikTok"
                          >
                            <ExternalLink size={12} />
                          </a>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </>
          ) : (
            <div style={{ padding: 20, textAlign: "center", color: "var(--text-secondary)", fontSize: 13 }}>
              Няма заредени TikTok статистики. Натисни <strong>„Обнови на живо“</strong> или{" "}
              <strong>„Studio Връзка“</strong>.
            </div>
          )}
        </aside>
      </div>
    </div>
  );
};
