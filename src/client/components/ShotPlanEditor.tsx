import {
  ArrowDown,
  ArrowUp,
  CircleCheck,
  Clapperboard,
  Copy,
  CopyPlus,
  Flame,
  Gauge,
  Lock,
  Play,
  RotateCcw,
  Scissors,
  Sparkles,
  Trash2,
  TriangleAlert,
  Tv,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { DirectorCutSegment } from "../../shared/clip-director-engine";
import { PHOTO_SHOT_LABELS_BG } from "../../shared/photo-shot-tags";
import {
  computeSpeechMatchedTrimWindow,
  estimateRowSpeechDurationSec,
  evaluateShotRowMatch,
  findDuplicateShotPlanRowIndices,
  findLiveSegmentForShotRow,
  formatShotPlanAsText,
  formatSpeedLabelBg,
  isEngineIntroRow,
  type ShotPlanRow,
} from "../../shared/shot-plan";
import type { LoadedDirectorClip } from "../clip-analyzer";

interface ShotPlanEditorProps {
  rows: ShotPlanRow[];
  clips: LoadedDirectorClip[];
  /** Live timeline segments so unlocked shots show the exact seconds Full Player & Renderer use. */
  timelineSegments?: ReadonlyArray<DirectorCutSegment>;
  /** True while the plan still describes exactly the current voiceover. */
  active: boolean;
  disabled?: boolean;
  /** Clips that are included in the video but not mentioned in any plan row. */
  missingClipCount: number;
  onTextChange: (rowIndex: number, text: string) => void;
  onMove: (rowIndex: number, dir: -1 | 1) => void;
  onClipChange: (rowIndex: number, clipId: string) => void;
  onOpenTrimPlayer?: (rowIndex: number) => void;
  onClearRowTrim?: (rowIndex: number) => void;
  onSpeedChange?: (rowIndex: number, speed: number | undefined) => void;
  onOpenFullPlayer?: () => void;
  onDuplicateRow?: (rowIndex: number) => void;
  onRemoveRow?: (rowIndex: number) => void;
  onResetRowText: (rowIndex: number) => void;
  onRebuild: () => void;
  /** Rewrites the narration so it only talks about what the clips show. */
  onAlignText: () => void;
  /** Whether a Car Engine Sound track is already loaded (even if not currently set to intro_hook). */
  hasCarSoundLoaded?: boolean;
  /** Enables or jumps to Car Engine Sound so the user can add "🔥 Кадър #1 — Звук на двигателя". */
  onEnableEngineIntro?: () => void;
}

function clipLabel(c: LoadedDirectorClip): string {
  const tag = c.shotTag ? PHOTO_SHOT_LABELS_BG[c.shotTag] : null;
  return `Клип ${c.clipIndex + 1}${tag ? ` • ${tag}` : ""}`;
}

/** Estimated spoken seconds for a text block (matches the player's default red-window length). */
function estSeconds(text: string): number {
  return estimateRowSpeechDurationSec(text);
}

/**
 * "Сценарий по кадри" — shows, BEFORE rendering, which narration text is spoken over each uploaded
 * clip. The user can edit the text, swap or duplicate clips across multiple detail rows, watch any
 * shot in the video player to pick exact start/end seconds and slow/fast motion speed, and reorder
 * shots; the render then follows this plan exactly (picture is locked to the spoken words).
 */
export function ShotPlanEditor(props: ShotPlanEditorProps) {
  const { rows, clips, active, disabled, missingClipCount } = props;
  const clipById = new Map(clips.map((c) => [c.clipId, c] as const));
  const selectable = clips.filter((c) => c.included);
  const clipUseCounts = new Map<string, number>();
  for (const r of rows) {
    const mainId = r.clipIds[0];
    if (mainId) clipUseCounts.set(mainId, (clipUseCounts.get(mainId) || 0) + 1);
  }
  const duplicateRowIndices = new Set(findDuplicateShotPlanRowIndices(rows));
  const spokenCount = rows.filter((r) => !isEngineIntroRow(r)).length;
  const firstRowIsEngineIntro = rows.length > 0 && isEngineIntroRow(rows[0]);
  let cumulative = 0;
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<number | null>(null);
  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
    };
  }, []);
  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(formatShotPlanAsText(rows, clips));
      setCopied(true);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => {
        setCopied(false);
        copyTimerRef.current = null;
      }, 2000);
    } catch {
      /* clipboard unavailable — text stays editable below */
    }
  };

  return (
    <div
      id="shot-plan-editor"
      style={{
        display: "flex",
        flexDirection: "column",
        gap: 8,
        padding: 11,
        borderRadius: 10,
        background: "var(--bg-input)",
        border: `1px solid ${active ? "hsla(150, 70%, 45%, 0.45)" : "hsla(35, 95%, 55%, 0.5)"}`,
      }}
    >
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 6,
        }}
      >
        <strong style={{ fontSize: 12.5, display: "inline-flex", alignItems: "center", gap: 6 }}>
          <Clapperboard size={14} style={{ color: "var(--status-sky)" }} /> Сценарий по кадри
          <span style={{ fontWeight: 500, fontSize: 11, color: "var(--text-secondary)" }}>
            ({rows.length} кадъра)
          </span>
        </strong>
        {props.onOpenFullPlayer && (
          <button
            type="button"
            id="btn-shot-plan-full-player"
            className="btn btn-primary btn-sm"
            style={{ padding: "4px 10px", fontSize: 11.5 }}
            disabled={disabled || clips.length === 0}
            onClick={props.onOpenFullPlayer}
            title="Пусни целия плеър с всички кадри, Slow/Fast-Mo, субтитри и диктор"
          >
            <Tv size={12} /> Цял плеър (Преглед)
          </button>
        )}
        <button
          type="button"
          id="btn-shot-plan-align-text"
          className="btn btn-secondary btn-sm"
          style={{ padding: "3px 8px", fontSize: 11.5 }}
          disabled={disabled}
          onClick={props.onAlignText}
          title="Махни изреченията за неща, които не се виждат в клиповете, и добави текст за клипове без такъв"
        >
          <Sparkles size={12} /> Подравни текста към клиповете
        </button>
        <button
          type="button"
          id="btn-shot-plan-copy"
          className="btn btn-ghost btn-sm"
          style={{ padding: "3px 8px", fontSize: 11.5 }}
          onClick={() => void handleCopy()}
          title="Копира целия текст, подреден по кадри"
        >
          <Copy size={12} /> {copied ? "Копирано ✓" : "Копирай текста"}
        </button>
        <button
          type="button"
          id="btn-shot-plan-rebuild"
          className="btn btn-ghost btn-sm"
          style={{ padding: "3px 8px", fontSize: 11.5 }}
          disabled={disabled}
          onClick={props.onRebuild}
          title="Генерира наново текста по кадри от текущия сценарий и клипове"
        >
          <Sparkles size={12} /> Обнови автоматично
        </button>
      </div>

      <div style={{ fontSize: 11.5, lineHeight: 1.4, color: "var(--text-secondary)" }}>
        Кликни върху видеото или бутона <strong>„Гледай / Избери сек“</strong> на всеки кадър, за да
        отвориш плеъра с <strong>Slow-Mo / Fast-Mo</strong>, глас на диктора и преминаване към
        следващия кадър — или натисни <strong>„Цял плеър“</strong> за преглед на цялото видео.
      </div>

      {!active && (
        <div
          style={{
            display: "flex",
            gap: 6,
            alignItems: "flex-start",
            fontSize: 11.5,
            color: "hsl(35, 95%, 62%)",
          }}
        >
          <TriangleAlert size={13} style={{ flexShrink: 0, marginTop: 1 }} />
          <span>
            Основният текст е променен след този план — планът е неактивен. Натисни „Обнови
            автоматично“, за да го изградиш наново.
          </span>
        </div>
      )}
      {active && missingClipCount > 0 && (
        <div
          style={{
            display: "flex",
            gap: 6,
            alignItems: "flex-start",
            fontSize: 11.5,
            color: "hsl(35, 95%, 62%)",
          }}
        >
          <TriangleAlert size={13} style={{ flexShrink: 0, marginTop: 1 }} />
          <span>
            {missingClipCount} клип(а) не са в плана и ще бъдат вмъкнати автоматично. „Обнови
            автоматично“ ги добавя в списъка.
          </span>
        </div>
      )}
      {duplicateRowIndices.size > 0 && (
        <div
          style={{
            display: "flex",
            gap: 6,
            alignItems: "flex-start",
            fontSize: 11.5,
            color: "hsl(35, 95%, 62%)",
          }}
        >
          <TriangleAlert size={13} style={{ flexShrink: 0, marginTop: 1 }} />
          <span>
            Открити са {duplicateRowIndices.size} дублирани текста — натисни „Подравни текста към
            клиповете“, за да ги изчистиш и подредиш автоматично.
          </span>
        </div>
      )}

      {!firstRowIsEngineIntro && props.onEnableEngineIntro && (
        <div
          id="shot-plan-engine-intro-prompt"
          style={{
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
            padding: "8px 10px",
            borderRadius: 8,
            background: "hsla(35, 95%, 52%, 0.1)",
            border: "1px dashed hsla(35, 95%, 55%, 0.45)",
            fontSize: 12,
          }}
        >
          <span style={{ display: "inline-flex", alignItems: "center", gap: 6, color: "var(--text-primary)" }}>
            <Flame size={14} style={{ color: "hsl(35, 95%, 58%)", flexShrink: 0 }} />
            {props.hasCarSoundLoaded
              ? "Звукът на двигателя не е зададен като Кадър #1 преди представянето."
              : "Искаш ли отделен Кадър #1 за звука на двигателя преди представянето?"}
          </span>
          <button
            type="button"
            id="btn-shot-plan-enable-engine-intro"
            className="btn btn-secondary btn-sm"
            style={{
              padding: "4px 10px",
              fontSize: 11.5,
              borderColor: "hsla(35, 95%, 55%, 0.55)",
              color: "hsl(35, 95%, 68%)",
              whiteSpace: "nowrap",
            }}
            disabled={disabled}
            onClick={props.onEnableEngineIntro}
          >
            <Flame size={12} />{" "}
            {props.hasCarSoundLoaded
              ? "Включи „Кадър #1 — Двигател“"
              : "Добави звук на двигателя"}
          </button>
        </div>
      )}

      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        {rows.map((row, i) => {
          const isEngineIntro = isEngineIntroRow(row);
          const rowClips = row.clipIds
            .map((id) => clipById.get(id))
            .filter((c): c is LoadedDirectorClip => Boolean(c));
          const main = rowClips[0];
          const mainUseCount = main ? clipUseCounts.get(main.clipId) || 1 : 0;
          const edited = !isEngineIntro && row.text.trim() !== row.autoText.trim();
          const match = evaluateShotRowMatch(row, clips);
          const hasRowCustomTrim =
            typeof row.trimStartSec === "number" &&
            typeof row.trimEndSec === "number" &&
            row.trimEndSec > row.trimStartSec + 0.25;
          const rowSpeedForPreview =
            typeof row.speed === "number" && Number.isFinite(row.speed)
              ? row.speed
              : !isEngineIntro && typeof main?.customSpeed === "number" && Number.isFinite(main.customSpeed)
                ? main.customSpeed
                : 1.0;
          const liveSeg = findLiveSegmentForShotRow(props.timelineSegments, rows, i);
          const start = cumulative;
          const dur = isEngineIntro
            ? hasRowCustomTrim
              ? Math.max(0.4, (row.trimEndSec! - row.trimStartSec!) / Math.max(0.25, rowSpeedForPreview))
              : liveSeg
                ? Math.max(0.4, liveSeg.outEnd - liveSeg.outStart)
                : (row.engineSoundDurationSec ?? 4.5)
            : estSeconds(row.text);
          cumulative += dur;
          const speechDefaultWin =
            !hasRowCustomTrim && !liveSeg && main && dur > 0
              ? computeSpeechMatchedTrimWindow({
                  clipDurationSec: main.duration,
                  speechDurationSec: dur,
                  speed: rowSpeedForPreview,
                  anchorCenterSec:
                    row.autoTrimStartSec != null && row.autoTrimEndSec != null
                      ? (row.autoTrimStartSec + row.autoTrimEndSec) / 2
                      : main.optimalStartSec != null && main.optimalEndSec != null
                        ? (main.optimalStartSec + main.optimalEndSec) / 2
                        : undefined,
                })
              : null;
          const displaySrcStart = hasRowCustomTrim
            ? row.trimStartSec!
            : !isEngineIntro && main?.manualTrimLocked
              ? main.trimStartSec
              : (liveSeg?.startSec ?? speechDefaultWin?.startSec ?? row.autoTrimStartSec ?? main?.trimStartSec ?? 0);
          const displaySrcEnd = hasRowCustomTrim
            ? row.trimEndSec!
            : !isEngineIntro && main?.manualTrimLocked
              ? main.trimEndSec
              : (liveSeg?.endSec ?? speechDefaultWin?.endSec ?? row.autoTrimEndSec ?? main?.trimEndSec ?? main?.duration ?? 0);
          return (
            <div
              key={row.id}
              id={`shot-plan-row-${i}`}
              style={{
                display: "grid",
                gridTemplateColumns: "86px 1fr auto",
                gap: 8,
                alignItems: "start",
                padding: 8,
                borderRadius: 8,
                background: isEngineIntro
                  ? "linear-gradient(135deg, hsla(32, 95%, 52%, 0.12), var(--bg-surface))"
                  : "var(--bg-surface)",
                border: isEngineIntro
                  ? "1px solid hsla(35, 95%, 55%, 0.45)"
                  : "1px solid var(--border-subtle, rgba(255,255,255,0.08))",
              }}
            >
              <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                <button
                  type="button"
                  className="shot-plan-thumb-btn"
                  disabled={disabled || !main || !props.onOpenTrimPlayer}
                  onClick={() => props.onOpenTrimPlayer?.(i)}
                  title={
                    main
                      ? isEngineIntro
                        ? `Гледай ${clipLabel(main)} със звука на двигателя и избери секунди`
                        : `Гледай ${clipLabel(main)} в плеъра и избери от коя до коя секунда`
                      : "Избери клип"
                  }
                  aria-label={
                    isEngineIntro
                      ? `Отвори плеър за кадър ${i + 1} (Звук на двигателя)`
                      : `Отвори плеър за кадър ${i + 1}`
                  }
                >
                  {main?.thumbDataUrl ? (
                    <img
                      src={main.thumbDataUrl}
                      alt={clipLabel(main)}
                      style={{ width: "100%", height: "100%", objectFit: "cover" }}
                    />
                  ) : null}
                  {main && props.onOpenTrimPlayer && (
                    <span className="shot-plan-thumb-play" aria-hidden="true">
                      <span>
                        <Play size={13} fill="currentColor" />
                      </span>
                    </span>
                  )}
                  <span
                    style={{
                      position: "absolute",
                      top: 3,
                      left: 3,
                      fontSize: 10.5,
                      fontWeight: 800,
                      padding: "1px 5px",
                      borderRadius: 5,
                      background: isEngineIntro ? "rgba(245, 158, 11, 0.92)" : "rgba(0,0,0,0.72)",
                      color: isEngineIntro ? "#111" : "#fff",
                    }}
                  >
                    {isEngineIntro ? `🔥 ${i + 1}` : i + 1}
                  </span>
                  {mainUseCount > 1 && (
                    <span
                      title={`Този клип се използва в ${mainUseCount} кадъра (дублиран за детайлите)`}
                      style={{
                        position: "absolute",
                        top: 3,
                        right: 3,
                        fontSize: 9.5,
                        fontWeight: 700,
                        padding: "1px 4px",
                        borderRadius: 5,
                        background: "rgba(14, 165, 233, 0.88)",
                        color: "#fff",
                      }}
                    >
                      ×{mainUseCount}
                    </span>
                  )}
                  {rowClips.length > 1 && (
                    <span
                      style={{
                        position: "absolute",
                        bottom: 3,
                        right: 3,
                        fontSize: 10,
                        padding: "1px 5px",
                        borderRadius: 5,
                        background: "rgba(0,0,0,0.72)",
                        color: "#fff",
                      }}
                    >
                      +{rowClips.length - 1}
                    </span>
                  )}
                </button>
                <span style={{ fontSize: 10.5, color: "var(--text-secondary)" }}>
                  ~{start.toFixed(1)}–{(start + dur).toFixed(1)}с
                </span>
              </div>

              <div style={{ display: "flex", flexDirection: "column", gap: 5, minWidth: 0 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                  <select
                    className="form-select"
                    aria-label={
                      isEngineIntro
                        ? `Клип за кадър ${i + 1} (Звук на двигателя)`
                        : `Клип за кадър ${i + 1}`
                    }
                    disabled={disabled}
                    value={main?.clipId || ""}
                    onChange={(e) => props.onClipChange(i, e.target.value)}
                    style={{ fontSize: 11.5, padding: "3px 6px", flex: "1 1 165px", minWidth: 0 }}
                  >
                    {!main && <option value="">— избери клип —</option>}
                    {main && !main.included && (
                      <option value={main.clipId}>{clipLabel(main)} (изключен)</option>
                    )}
                    {selectable.map((c) => (
                      <option key={c.clipId} value={c.clipId}>
                        {clipLabel(c)}
                      </option>
                    ))}
                  </select>

                  {main && props.onOpenTrimPlayer && (
                    <button
                      type="button"
                      id={`btn-shot-row-trim-${i}`}
                      className={`btn btn-sm ${hasRowCustomTrim ? "btn-primary" : "btn-secondary"}`}
                      style={{ padding: "3px 8px", fontSize: 11.5, whiteSpace: "nowrap" }}
                      disabled={disabled}
                      onClick={() => props.onOpenTrimPlayer?.(i)}
                      title={
                        isEngineIntro
                          ? "Отвори видео плеъра за звука на двигателя, чуй рева, избери Slow/Fast-Mo и секунди"
                          : "Отвори видео плеъра за този кадър, чуй диктора, избери Slow/Fast-Mo и секунди"
                      }
                    >
                      {hasRowCustomTrim ? <Lock size={11} /> : <Scissors size={11} />}
                      {hasRowCustomTrim
                        ? `${displaySrcStart.toFixed(1)}–${displaySrcEnd.toFixed(1)}s`
                        : `Гледай / Избери сек (${displaySrcStart.toFixed(1)}–${displaySrcEnd.toFixed(1)}s)`}
                    </button>
                  )}

                  {main &&
                    props.onSpeedChange &&
                    (isEngineIntro || (main.audioRole !== "car_sound" && !main.hasHumanSpeech)) && (
                      <label
                        style={{
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 4,
                          fontSize: 11,
                          padding: "2px 6px",
                          borderRadius: 6,
                          background:
                            typeof row.speed === "number"
                              ? row.speed < 0.95
                                ? "rgba(56, 189, 248, 0.16)"
                                : row.speed > 1.15
                                  ? "rgba(245, 158, 11, 0.16)"
                                  : "rgba(255,255,255,0.08)"
                              : "rgba(255,255,255,0.04)",
                          border: `1px solid ${
                            typeof row.speed === "number"
                              ? row.speed < 0.95
                                ? "rgba(56, 189, 248, 0.45)"
                                : row.speed > 1.15
                                  ? "rgba(245, 158, 11, 0.45)"
                                  : "rgba(255,255,255,0.16)"
                              : "rgba(255,255,255,0.1)"
                          }`,
                        }}
                        title="Butter-Smooth скорост на този кадър (Slow-Mo или Fast-Mo)"
                      >
                        <Gauge
                          size={11}
                          style={{
                            color:
                              typeof row.speed === "number" && row.speed < 0.95
                                ? "#38bdf8"
                                : typeof row.speed === "number" && row.speed > 1.15
                                  ? "#f59e0b"
                                  : "var(--text-secondary)",
                          }}
                        />
                        <select
                          aria-label={`Скорост за кадър ${i + 1}`}
                          disabled={disabled}
                          value={typeof row.speed === "number" ? String(row.speed) : "auto"}
                          onChange={(e) => {
                            const v = e.target.value;
                            props.onSpeedChange?.(i, v === "auto" ? undefined : Number(v));
                          }}
                          style={{
                            background: "transparent",
                            border: "none",
                            color: "inherit",
                            fontSize: 11,
                            fontWeight: typeof row.speed === "number" ? 700 : 500,
                            outline: "none",
                            cursor: "pointer",
                          }}
                        >
                          <option value="auto" style={{ color: "#111" }}>
                            Авто
                            {typeof row.autoSpeed === "number" && Math.abs(row.autoSpeed - 1) >= 0.08
                              ? ` (${row.autoSpeed.toFixed(2).replace(/0$/, "")}×)`
                              : ""}
                          </option>
                          <option value="0.35" style={{ color: "#111" }}>
                            0.35× Slow-Mo
                          </option>
                          <option value="0.5" style={{ color: "#111" }}>
                            0.5× Slow-Mo
                          </option>
                          <option value="0.75" style={{ color: "#111" }}>
                            0.75× Slow-Mo
                          </option>
                          <option value="1" style={{ color: "#111" }}>
                            1.0× Нормална
                          </option>
                          <option value="1.5" style={{ color: "#111" }}>
                            1.5× Fast-Mo
                          </option>
                          <option value="2" style={{ color: "#111" }}>
                            2.0× Fast-Mo
                          </option>
                          <option value="2.5" style={{ color: "#111" }}>
                            2.5× Fast-Mo
                          </option>
                          {typeof row.speed === "number" &&
                            ![0.35, 0.5, 0.75, 1, 1.5, 2, 2.5].includes(row.speed) && (
                              <option value={String(row.speed)} style={{ color: "#111" }}>
                                {formatSpeedLabelBg(row.speed)}
                              </option>
                            )}
                        </select>
                      </label>
                    )}

                  {hasRowCustomTrim && props.onClearRowTrim && (
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      style={{ padding: "2px 6px", fontSize: 11 }}
                      disabled={disabled}
                      onClick={() => props.onClearRowTrim?.(i)}
                      title="Махни ръчните секунди за този кадър"
                    >
                      <RotateCcw size={11} />
                    </button>
                  )}
                </div>

                {isEngineIntro ? (
                  <div
                    style={{
                      display: "flex",
                      alignItems: "flex-start",
                      gap: 7,
                      padding: "7px 9px",
                      borderRadius: 7,
                      background: "hsla(35, 95%, 52%, 0.1)",
                      border: "1px solid hsla(35, 95%, 55%, 0.3)",
                      fontSize: 12,
                      lineHeight: 1.4,
                      color: "var(--text-primary)",
                    }}
                  >
                    <Flame
                      size={15}
                      style={{ color: "hsl(35, 95%, 58%)", flexShrink: 0, marginTop: 1 }}
                    />
                    <div>
                      <strong style={{ color: "hsl(35, 95%, 64%)" }}>
                        Звук на двигателя (~{dur.toFixed(1)}s)
                      </strong>{" "}
                      <span style={{ color: "var(--text-secondary)" }}>
                        — избери клипа, секундите и Slow-Mo скоростта за рева на мотора.
                        Представянето и субтитрите започват веднага след това от Кадър #2.
                      </span>
                    </div>
                  </div>
                ) : (
                  <>
                    {match.status !== "generic" && (
                      <span
                        style={{
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 4,
                          fontSize: 11,
                          color:
                            match.status === "match" ? "hsl(150, 65%, 55%)" : "hsl(35, 95%, 62%)",
                        }}
                      >
                        {match.status === "match" ? (
                          <CircleCheck size={12} />
                        ) : (
                          <TriangleAlert size={12} />
                        )}
                        {match.status === "match"
                          ? `Съвпада: ${match.spokenBg}${mainUseCount > 1 ? " (дублиран клип)" : ""}`
                          : `Текстът е за „${match.spokenBg}“, а клипът е ${match.clipBg ?? "неразпознат"} — смени клипа`}
                      </span>
                    )}
                    {duplicateRowIndices.has(i) && (
                      <span
                        style={{
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 4,
                          fontSize: 11,
                          color: "hsl(35, 95%, 62%)",
                        }}
                      >
                        <TriangleAlert size={12} /> Дублиран текст — редактирай, изтрий или натисни
                        „Подравни текста към клиповете“
                      </span>
                    )}
                    <textarea
                      className="form-textarea"
                      rows={2}
                      disabled={disabled}
                      value={row.text}
                      onChange={(e) => props.onTextChange(i, e.target.value)}
                      placeholder="Какво казва дикторът върху този кадър..."
                      style={{ fontSize: 12.5, lineHeight: 1.4 }}
                    />
                    {edited && (
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        style={{ alignSelf: "flex-start", padding: "1px 6px", fontSize: 11 }}
                        disabled={disabled}
                        onClick={() => props.onResetRowText(i)}
                      >
                        <RotateCcw size={11} /> Върни авто текста
                      </button>
                    )}
                  </>
                )}
              </div>

              <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                {isEngineIntro ? (
                  <span
                    title="Звукът на двигателя винаги е Кадър #1 (преди представянето). Може да се изключи от секция „Звук на двигателя“."
                    style={{
                      display: "inline-flex",
                      flexDirection: "column",
                      alignItems: "center",
                      gap: 2,
                      padding: "6px 5px",
                      borderRadius: 6,
                      background: "hsla(35, 95%, 52%, 0.14)",
                      border: "1px solid hsla(35, 95%, 55%, 0.35)",
                      color: "hsl(35, 95%, 64%)",
                      fontSize: 9.5,
                      fontWeight: 700,
                      lineHeight: 1.15,
                      textAlign: "center",
                    }}
                  >
                    <Flame size={13} />
                    Интро
                  </span>
                ) : (
                  <>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      aria-label={`Премести кадър ${i + 1} нагоре`}
                      style={{ padding: "4px 6px" }}
                      disabled={disabled || i === 0 || (firstRowIsEngineIntro && i === 1)}
                      onClick={() => props.onMove(i, -1)}
                    >
                      <ArrowUp size={13} />
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      aria-label={`Премести кадър ${i + 1} надолу`}
                      style={{ padding: "4px 6px" }}
                      disabled={disabled || i === rows.length - 1}
                      onClick={() => props.onMove(i, 1)}
                    >
                      <ArrowDown size={13} />
                    </button>
                    {props.onDuplicateRow && (
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        aria-label={`Дублирай кадър ${i + 1}`}
                        title="Дублирай този кадър, за да разделиш детайлите или да покажеш същия клип пак"
                        style={{ padding: "4px 6px" }}
                        disabled={disabled}
                        onClick={() => props.onDuplicateRow?.(i)}
                      >
                        <CopyPlus size={13} />
                      </button>
                    )}
                    {props.onRemoveRow && spokenCount > 1 && (
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        aria-label={`Премахни кадър ${i + 1}`}
                        title="Премахни този кадър от плана"
                        style={{ padding: "4px 6px", color: "var(--text-secondary)" }}
                        disabled={disabled}
                        onClick={() => props.onRemoveRow?.(i)}
                      >
                        <Trash2 size={13} />
                      </button>
                    )}
                  </>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
