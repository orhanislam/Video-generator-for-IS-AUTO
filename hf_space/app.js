import {
  DEALER,
  analyzeVideoFileInBrowser,
  calculateIsAutoLeasing,
  createEditPlanInBrowser,
  refinePlanWithChatInBrowser,
  synthesizeVoiceInBrowser,
} from "./engine.js";
import { renderBeforeAfterDataUrl, renderPlanInBrowser } from "./renderer.js";

const KEY_STORAGE = "is_auto_video_gemini_key_v1";

const state = {
  selectedFiles: [],
  plan: null,
  lastOutputUrl: null,
  logs: [],
  geminiKey: localStorage.getItem(KEY_STORAGE) || "",
};

const $ = (id) => document.getElementById(id);

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function formatMB(bytes) {
  return (bytes / (1024 * 1024)).toFixed(1) + " MB";
}

function updateKeyBadge() {
  const btn = $("apiKeyToggleBtn");
  if (state.geminiKey && state.geminiKey.length > 12) {
    btn.textContent = "Gemini AI Vision АКТИВЕН • БГ Глас ГОТОВ";
    btn.classList.add("ok");
  } else {
    btn.textContent = "Оптичен режим + БГ Глас • + Gemini ключ";
    btn.classList.add("ok");
  }
}
updateKeyBadge();

$("apiKeyToggleBtn").addEventListener("click", () => {
  $("geminiKeyInput").value = state.geminiKey;
  $("apiKeyBar").classList.toggle("hidden");
});
$("closeKeyBtn").addEventListener("click", () => $("apiKeyBar").classList.add("hidden"));
$("saveKeyBtn").addEventListener("click", () => {
  state.geminiKey = $("geminiKeyInput").value.trim();
  if (state.geminiKey) localStorage.setItem(KEY_STORAGE, state.geminiKey);
  else localStorage.removeItem(KEY_STORAGE);
  updateKeyBadge();
  $("apiKeyBar").classList.add("hidden");
});

// Live IS AUTO leasing hint
function updateLeasingHint() {
  const val = parseFloat($("priceInput").value);
  const info = calculateIsAutoLeasing(val, $("vatModeSelect").value);
  const hint = $("leasingHint");
  if (info.has_price) {
    hint.textContent = `Лизинг IS AUTO (60 мес.): 20% = ${info.down_payment_text} • ~${info.monthly_text}`;
    hint.classList.remove("hidden");
  } else {
    hint.classList.add("hidden");
  }
}
$("priceInput").addEventListener("input", updateLeasingHint);
$("vatModeSelect").addEventListener("change", updateLeasingHint);

// File upload & dropzone
function renderFileList() {
  const list = $("fileList");
  list.innerHTML = "";
  const has = state.selectedFiles.length > 0;
  list.classList.toggle("hidden", !has);
  $("btnAutoProcess").disabled = !has;
  $("btnAnalyzeOnly").disabled = !has;

  state.selectedFiles.forEach((f, idx) => {
    const row = document.createElement("div");
    row.className = "file-item";
    row.innerHTML = `
      <div class="file-item-meta">
        <span class="file-item-name">${idx + 1}. ${escapeHtml(f.name)}</span>
        <span class="file-item-size">${formatMB(f.size)}</span>
      </div>
      <button class="file-remove" type="button">Премахни</button>
    `;
    row.querySelector(".file-remove").addEventListener("click", () => {
      state.selectedFiles.splice(idx, 1);
      renderFileList();
    });
    list.appendChild(row);
  });
}

function addFiles(files) {
  $("uploadError").classList.add("hidden");
  for (const f of files) {
    if (f.size) state.selectedFiles.push(f);
  }
  renderFileList();
}

$("videoInput").addEventListener("change", (e) => {
  if (e.target.files?.length) addFiles(e.target.files);
  $("videoInput").value = "";
});

const dropzone = $("dropzone");
["dragenter", "dragover"].forEach((ev) =>
  dropzone.addEventListener(ev, (e) => {
    e.preventDefault();
    dropzone.classList.add("dragover");
  })
);
["dragleave", "drop"].forEach((ev) =>
  dropzone.addEventListener(ev, (e) => {
    e.preventDefault();
    dropzone.classList.remove("dragover");
  })
);
dropzone.addEventListener("drop", (e) => {
  if (e.dataTransfer?.files?.length) addFiles(e.dataTransfer.files);
});

$("btnLoadDemo").addEventListener("click", async () => {
  const btn = $("btnLoadDemo");
  btn.disabled = true;
  btn.textContent = "Зареждам примерния клип...";
  try {
    const res = await fetch("./demo_sample.mp4");
    if (!res.ok) throw new Error("Не успях да заредя примерния клип.");
    const blob = await res.blob();
    const demoFile = new File([blob], "IS_AUTO_Demo_Audi_S8_Dark.mp4", { type: "video/mp4" });
    addFiles([demoFile]);
    if (!$("carTitleInput").value.trim()) $("carTitleInput").value = "Audi S8 Quattro";
    if (!$("priceInput").value.trim()) {
      $("priceInput").value = "42900";
      updateLeasingHint();
    }
  } catch (err) {
    $("uploadError").textContent = err.message;
    $("uploadError").classList.remove("hidden");
  } finally {
    btn.disabled = false;
    btn.textContent = "Зареди примерен клип за тест (Audi S8 • тъмен кадър)";
  }
});

function showStage(which) {
  $("uploadSection").classList.toggle("hidden", which !== "upload");
  $("progressSection").classList.toggle("hidden", which !== "progress");
  $("workspaceSection").classList.toggle("hidden", which !== "workspace");
  $("newProjectBtn").classList.toggle("hidden", which === "upload");
}

const stageOrder = ["analyzing_telemetry", "analyzing_ai", "generating_voice", "rendering_clips", "compositing", "done"];

function updateProgress(stage, pct, message, logLine) {
  $("progressTitle").textContent = message;
  $("progressPercent").textContent = `${pct}%`;
  $("progressBarFill").style.width = `${Math.max(4, pct)}%`;
  if (logLine) {
    const ts = new Date().toLocaleTimeString("bg-BG", { hour12: false });
    state.logs.push(`[${ts}] ${logLine}`);
    $("progressLogs").textContent = state.logs.join("\n");
    $("progressLogs").scrollTop = $("progressLogs").scrollHeight;
  }
  const curIdx = stageOrder.indexOf(stage);
  document.querySelectorAll("#milestones span").forEach((el) => {
    const idx = stageOrder.indexOf(el.dataset.stage);
    el.classList.remove("active", "done");
    if (stage === "done" || (curIdx > idx && idx >= 0)) el.classList.add("done");
    else if (idx === curIdx) el.classList.add("active");
  });
}

async function runAnalyzeAndOptionallyRender(autoRender) {
  if (!state.selectedFiles.length) return;
  $("uploadError").classList.add("hidden");
  state.logs = [];
  showStage("progress");

  try {
    const clips = [];
    for (let i = 0; i < state.selectedFiles.length; i++) {
      const f = state.selectedFiles[i];
      const pct = 8 + Math.round((i / state.selectedFiles.length) * 20);
      updateProgress(
        "analyzing_telemetry",
        pct,
        `Анализирам яркост, контраст, цветове и фокус на клип ${i + 1}/${state.selectedFiles.length}...`,
        `Зареждам ${f.name} (${formatMB(f.size)})...`
      );
      const metrics = await analyzeVideoFileInBrowser(f, i, (line) => updateProgress("analyzing_telemetry", pct + 5, "Изчислявам оптична телеметрия...", line));
      clips.push(metrics);
    }

    const parsedPrice = parseFloat($("priceInput").value);
    const settings = {
      mode: $("modeSelect").value,
      voice: $("voiceSelect").value,
      subtitles_enabled: $("chkSubtitles").checked,
      branding_enabled: $("chkBranding").checked,
      outro_enabled: $("chkOutro").checked,
      car_title: $("carTitleInput").value.trim() || null,
      price_eur: parsedPrice > 0 ? parsedPrice : null,
      vat_mode: $("vatModeSelect").value,
      user_prompt: $("userPromptInput").value.trim() || null,
      dealer_phone: DEALER.phone,
      dealer_address: DEALER.address,
    };

    updateProgress("analyzing_ai", 34, "Оценявам нуждата от филтри, изрязване и пиша български текст...", "Изготвям монтажен план...");
    const plan = await createEditPlanInBrowser(clips, settings, state.geminiKey, (line) =>
      updateProgress("analyzing_ai", 38, "AI анализира кадрите...", line)
    );
    state.plan = plan;

    const verdictTxt = plan.global_filter.needs_filter ? "Нужен е филтър" : "Без нужда от филтър (Натурално)";
    updateProgress("analyzing_ai", 44, "Анализът е завършен!", `План готов (${plan.model_used}): ${verdictTxt} • ${plan.cuts.length} сцени.`);

    if (autoRender) {
      await executeRender(false);
    } else {
      updateProgress("done", 100, "Анализът е готов!", "Отварям студиото за преглед.");
      populateWorkspace(null);
      showStage("workspace");
    }
  } catch (err) {
    showStage("upload");
    $("uploadError").textContent = err?.message || String(err);
    $("uploadError").classList.remove("hidden");
  }
}

async function executeRender(resetStage = true) {
  if (!state.plan) return;
  if (resetStage) {
    state.logs = [];
    showStage("progress");
  }
  try {
    syncFilterFromInputsIfMounted();
    state.plan.leasing_info = calculateIsAutoLeasing(state.plan.settings.price_eur, state.plan.settings.vat_mode);

    let voiceResult = { audioBuffer: null, durationSec: 0, timings: [], label: "Без диктор" };
    if (state.plan.settings.voice !== "none" && state.plan.script.voiceover_text.trim()) {
      updateProgress("generating_voice", 46, "Генерирам български Neural дикторски глас...", "Синтезирам българско озвучаване...");
      try {
        voiceResult = await synthesizeVoiceInBrowser(
          state.plan.script.voiceover_text,
          state.plan.settings.voice,
          state.geminiKey
        );
        updateProgress("generating_voice", 50, "Гласът е готов!", `Диктор: ${voiceResult.label} (${voiceResult.durationSec.toFixed(1)}s).`);
      } catch (voiceErr) {
        updateProgress("generating_voice", 50, "Продължавам без диктор (мрежова грешка при TTS)...", `Предупреждение TTS: ${voiceErr.message}`);
      }
    }

    const out = await renderPlanInBrowser(state.plan, voiceResult, (st, pct, msg) =>
      updateProgress(st, pct, msg, pct === 100 ? msg : null)
    );
    state.lastOutputUrl = out.url;
    populateWorkspace({ ...out, ttsLabel: voiceResult.label });
    showStage("workspace");
  } catch (err) {
    alert(`Грешка при рендер: ${err?.message || err}`);
    showStage("workspace");
  }
}

$("btnAutoProcess").addEventListener("click", () => runAnalyzeAndOptionallyRender(true));
$("btnAnalyzeOnly").addEventListener("click", () => runAnalyzeAndOptionallyRender(false));
$("btnRenderEdited").addEventListener("click", () => executeRender(true));
$("btnRenderFromPlaceholder").addEventListener("click", () => executeRender(true));
$("btnReRenderQuick").addEventListener("click", () => executeRender(true));

$("newProjectBtn").addEventListener("click", () => {
  state.selectedFiles = [];
  state.plan = null;
  state.lastOutputUrl = null;
  $("chatHistory").innerHTML = "";
  renderFileList();
  showStage("upload");
});

function populateWorkspace(renderInfo) {
  const plan = state.plan;
  if (!plan) return;

  $("detectedSubjectTitle").textContent = `AI разпозна: ${plan.script.detected_subject_bg}`;
  $("modelUsedBadge").textContent = plan.model_used || "AI";
  $("aiSummaryText").textContent = plan.ai_summary_bg || "";

  if (renderInfo && renderInfo.url) {
    $("videoPlaceholder").classList.add("hidden");
    $("videoPlayerWrap").classList.remove("hidden");
    $("outputVideo").src = renderInfo.url;
    $("outputVideo").load();
    $("downloadVideoLink").href = renderInfo.url;
    $("downloadVideoLink").download = `IS_AUTO_Video_${Date.now()}.${renderInfo.ext || "mp4"}`;
    $("downloadVideoLink").textContent = `Изтегли ${(renderInfo.ext || "mp4").toUpperCase()} (1080×1920)`;
    $("renderStatsBadge").textContent = `${renderInfo.durationSec}s • ${renderInfo.sizeMb} MB • ${renderInfo.ttsLabel}`;
  } else if (!state.lastOutputUrl) {
    $("videoPlaceholder").classList.remove("hidden");
    $("videoPlayerWrap").classList.add("hidden");
    $("renderStatsBadge").textContent = "Анализ готов — избери Рендирай";
  }

  renderFilterTab();
  renderScriptTab();
  renderCutsTab();
  renderSocialCaption();
}

function updateBeforeAfterPreview() {
  if (!state.plan?.clips?.[0]?.heroCanvas) return;
  const dataUrl = renderBeforeAfterDataUrl(state.plan.clips[0].heroCanvas, state.plan.global_filter);
  $("beforeAfterImg").src = dataUrl;
  $("beforeAfterWrap").classList.remove("hidden");
}

function renderFilterTab() {
  const flt = state.plan.global_filter;
  const clip0 = state.plan.clips[0];

  const pill = $("filterVerdictBadge");
  if (flt.needs_filter) {
    pill.textContent = `AI Препоръка: Приложен филтър (${flt.severity})`;
    pill.className = "verdict-pill filtered";
  } else {
    pill.textContent = "AI Препоръка: НЕ е нужен филтър (Натурално)";
    pill.className = "verdict-pill natural";
  }

  $("chkFilterEnabled").checked = Boolean(flt.needs_filter);
  $("filterReasonText").textContent = flt.reason_bg || "";

  const tagsRow = $("filterTagsRow");
  tagsRow.innerHTML = "";
  (flt.applied_tags || []).forEach((t) => {
    const s = document.createElement("span");
    s.className = "tag-chip";
    s.textContent = t;
    tagsRow.appendChild(s);
  });

  const tele = $("telemetryGrid");
  tele.innerHTML = "";
  if (clip0) {
    const items = [
      { name: "Яркост", val: `${Math.round(clip0.mean_luma)}/255`, status: clip0.mean_luma < 102 ? "Тъмно" : clip0.mean_luma > 165 ? "Твърде светло" : "Оптимално" },
      { name: "Контраст", val: `${Math.round(clip0.std_luma)}`, status: clip0.std_luma < 40 ? "Плосък" : clip0.std_luma > 82 ? "Рязък" : "Балансиран" },
      { name: "Наситеност", val: `${Math.round(clip0.mean_saturation)}`, status: clip0.mean_saturation < 50 ? "Бледо" : clip0.mean_saturation > 158 ? "Пренаситено" : "Чисто" },
      { name: "Острота", val: `${Math.round(clip0.sharpness_score)}`, status: clip0.sharpness_score < 48 ? "Меко" : "Ясно" },
      { name: "Трептене", val: `${Math.round(clip0.shake_score)}`, status: clip0.shake_score > 26 ? "Нестабилно" : "Стабилно" },
    ];
    items.forEach((it) => {
      const div = document.createElement("div");
      div.className = "tele-card";
      div.innerHTML = `<div class="tele-name">${it.name}</div><div class="tele-val">${it.val}</div><div class="tele-status">${it.status}</div>`;
      tele.appendChild(div);
    });
  }

  $("rngBrightness").value = flt.brightness;
  $("valBrightness").textContent = Number(flt.brightness).toFixed(2);
  $("rngGamma").value = flt.gamma;
  $("valGamma").textContent = Number(flt.gamma).toFixed(2);
  $("rngContrast").value = flt.contrast;
  $("valContrast").textContent = Number(flt.contrast).toFixed(2);
  $("rngSaturation").value = flt.saturation;
  $("valSaturation").textContent = Number(flt.saturation).toFixed(2);
  $("rngColorTemp").value = flt.color_temp_k;
  $("valColorTemp").textContent = `${flt.color_temp_k}K`;

  updateBeforeAfterPreview();
}

function syncFilterFromInputsIfMounted() {
  if (!state.plan || $("workspaceSection").classList.contains("hidden")) return;
  const f = state.plan.global_filter;
  f.needs_filter = $("chkFilterEnabled").checked;
  f.brightness = parseFloat($("rngBrightness").value);
  f.gamma = parseFloat($("rngGamma").value);
  f.contrast = parseFloat($("rngContrast").value);
  f.saturation = parseFloat($("rngSaturation").value);
  f.color_temp_k = parseInt($("rngColorTemp").value, 10);

  $("valBrightness").textContent = f.brightness.toFixed(2);
  $("valGamma").textContent = f.gamma.toFixed(2);
  $("valContrast").textContent = f.contrast.toFixed(2);
  $("valSaturation").textContent = f.saturation.toFixed(2);
  $("valColorTemp").textContent = `${f.color_temp_k}K`;

  state.plan.cuts.forEach((c) => (c.filter_override = { ...f }));
  updateBeforeAfterPreview();
}

["rngBrightness", "rngGamma", "rngContrast", "rngSaturation", "rngColorTemp"].forEach((id) => {
  $(id).addEventListener("input", () => {
    $("chkFilterEnabled").checked = true;
    syncFilterFromInputsIfMounted();
  });
});
$("chkFilterEnabled").addEventListener("change", syncFilterFromInputsIfMounted);

// Script tab
function updateWordCount() {
  const txt = $("edVoiceover").value.trim();
  const words = txt ? txt.split(/\s+/).length : 0;
  $("wordCountBadge").textContent = `${words} думи (~${Math.max(1, Math.round(words / 2.65))} сек.)`;
}

function renderScriptTab() {
  const sc = state.plan.script;
  const st = state.plan.settings;
  $("edTitle").value = sc.on_screen_title || "";
  $("edSubtitle").value = sc.on_screen_subtitle || "";
  $("edVoiceover").value = sc.voiceover_text || "";
  $("edVoice").value = st.voice || "borislav";
  $("edSubtitles").checked = Boolean(st.subtitles_enabled);
  $("edBranding").checked = Boolean(st.branding_enabled);
  $("edOutro").checked = Boolean(st.outro_enabled);
  updateWordCount();
}

$("edVoiceover").addEventListener("input", () => {
  if (state.plan) state.plan.script.voiceover_text = $("edVoiceover").value;
  updateWordCount();
});
$("edTitle").addEventListener("input", () => {
  if (state.plan) state.plan.script.on_screen_title = $("edTitle").value;
});
$("edSubtitle").addEventListener("input", () => {
  if (state.plan) state.plan.script.on_screen_subtitle = $("edSubtitle").value;
});
$("edVoice").addEventListener("change", () => {
  if (state.plan) state.plan.settings.voice = $("edVoice").value;
});
$("edSubtitles").addEventListener("change", () => {
  if (state.plan) state.plan.settings.subtitles_enabled = $("edSubtitles").checked;
});
$("edBranding").addEventListener("change", () => {
  if (state.plan) state.plan.settings.branding_enabled = $("edBranding").checked;
});
$("edOutro").addEventListener("change", () => {
  if (state.plan) state.plan.settings.outro_enabled = $("edOutro").checked;
});

// Cuts tab
function renderCutsTab() {
  const list = $("cutsList");
  list.innerHTML = "";
  const cuts = state.plan.cuts || [];
  const totalSec = cuts.reduce((a, c) => a + Math.max(0.5, (c.end_sec - c.start_sec) / (c.speed || 1)), 0);
  $("cutsTotalSummary").textContent = `${cuts.length} сцени • Общо ~${totalSec.toFixed(1)} сек.`;

  cuts.forEach((cut, idx) => {
    const clip = state.plan.clips[cut.clip_index] || state.plan.clips[0];
    const maxDur = clip ? clip.duration : 60;
    const card = document.createElement("div");
    card.className = "cut-card";
    card.innerHTML = `
      <div class="cut-card-head">
        <span class="cut-card-title">Сцена ${idx + 1}: ${escapeHtml(cut.shot_label_bg || "Кадър")}</span>
        <button class="file-remove" type="button">Изтрий</button>
      </div>
      <p class="cut-reason">${escapeHtml(cut.reason_bg || "")}</p>
      <div class="cut-fields">
        <div class="cut-field">
          <label>Клип</label>
          <select class="in-clip">
            ${state.plan.clips.map((cl) => `<option value="${cl.clip_index}" ${cl.clip_index === cut.clip_index ? "selected" : ""}>К${cl.clip_index + 1} (${cl.duration.toFixed(1)}s)</option>`).join("")}
          </select>
        </div>
        <div class="cut-field"><label>От (сек.)</label><input class="in-start" type="number" step="0.1" min="0" max="${maxDur.toFixed(1)}" value="${cut.start_sec}" /></div>
        <div class="cut-field"><label>До (сек.)</label><input class="in-end" type="number" step="0.1" min="0.5" max="${maxDur.toFixed(1)}" value="${cut.end_sec}" /></div>
        <div class="cut-field"><label>Скорост</label><input class="in-speed" type="number" step="0.05" min="0.75" max="1.4" value="${cut.speed || 1}" /></div>
      </div>
      <div class="cut-fields-row2">
        <div class="cut-field">
          <label>9:16 Кадриране</label>
          <select class="in-framing">
            <option value="smart_crop" ${cut.framing === "smart_crop" ? "selected" : ""}>Smart Fill (9:16)</option>
            <option value="blur_bg" ${cut.framing === "blur_bg" ? "selected" : ""}>Цял кадър + Блур фон</option>
          </select>
        </div>
        <div class="cut-field">
          <label>Текст акцент</label>
          <input class="in-caption" type="text" maxlength="36" value="${escapeHtml(cut.overlay_caption || "")}" placeholder="напр. КОЖЕН САЛОН" />
        </div>
      </div>
    `;
    card.querySelector(".file-remove").addEventListener("click", () => {
      if (state.plan.cuts.length <= 1) return;
      state.plan.cuts.splice(idx, 1);
      renderCutsTab();
    });
    card.querySelector(".in-clip").addEventListener("change", (e) => {
      cut.clip_index = parseInt(e.target.value, 10);
      renderCutsTab();
    });
    card.querySelector(".in-start").addEventListener("change", (e) => (cut.start_sec = Math.max(0, parseFloat(e.target.value) || 0)));
    card.querySelector(".in-end").addEventListener("change", (e) => (cut.end_sec = Math.max(cut.start_sec + 0.6, parseFloat(e.target.value) || cut.start_sec + 2)));
    card.querySelector(".in-speed").addEventListener("change", (e) => (cut.speed = Math.min(1.4, Math.max(0.75, parseFloat(e.target.value) || 1))));
    card.querySelector(".in-framing").addEventListener("change", (e) => (cut.framing = e.target.value));
    card.querySelector(".in-caption").addEventListener("input", (e) => (cut.overlay_caption = e.target.value.trim() || null));
    list.appendChild(card);
  });
}

$("btnAddCut").addEventListener("click", () => {
  if (!state.plan?.clips?.length) return;
  const cl = state.plan.clips[0];
  state.plan.cuts.push({
    clip_index: cl.clip_index,
    clip_id: cl.clip_id,
    start_sec: 0,
    end_sec: Math.min(3.5, cl.duration),
    speed: 1,
    framing: cl.recommended_framing || "smart_crop",
    crop_x_ratio: cl.subject_center_x || 0.5,
    shot_label_bg: `Нова сцена ${state.plan.cuts.length + 1}`,
    reason_bg: "Добавена ръчно.",
    overlay_caption: null,
    transition_out: "fade",
    filter_override: { ...state.plan.global_filter },
  });
  renderCutsTab();
});

function renderSocialCaption() {
  const sc = state.plan.script;
  $("socialCaptionBox").textContent = `${sc.social_caption_bg || ""}\n\n${(sc.hashtags || []).join(" ")}`.trim();
}

$("copyCaptionBtn").addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText($("socialCaptionBox").textContent);
    $("copyCaptionBtn").textContent = "Копирано!";
    setTimeout(() => ($("copyCaptionBtn").textContent = "Копирай"), 1600);
  } catch {}
});

document.querySelectorAll(".tab-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".tab-btn").forEach((b) => b.classList.remove("active"));
    document.querySelectorAll(".tab-pane").forEach((p) => p.classList.remove("active"));
    btn.classList.add("active");
    $(btn.dataset.tab).classList.add("active");
  });
});

// AI Chat editor
function appendChat(role, text) {
  const div = document.createElement("div");
  div.className = `chat-msg ${role}`;
  div.textContent = text;
  const box = $("chatHistory");
  box.appendChild(div);
  box.scrollTop = box.scrollHeight;
}

async function handleChat(instruction) {
  if (!state.plan || !instruction.trim()) return;
  appendChat("user", instruction);
  const btn = $("chatSendBtn");
  btn.disabled = true;
  btn.textContent = "Мисля...";
  try {
    const { plan, reply } = await refinePlanWithChatInBrowser(state.plan, instruction.trim(), state.geminiKey);
    state.plan = plan;
    appendChat("ai", reply + " (Натисни 'Рендирай видеото' за новия MP4)");
    populateWorkspace(null);
  } catch (err) {
    appendChat("ai", err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = "Приложи";
  }
}

$("chatForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const v = $("chatInput").value;
  $("chatInput").value = "";
  handleChat(v);
});
$("quickChips").querySelectorAll("button").forEach((b) => b.addEventListener("click", () => handleChat(b.dataset.prompt)));
