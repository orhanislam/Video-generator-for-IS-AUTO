(() => {
  const state = {
    selectedFiles: [],
    currentJobId: null,
    pollTimer: null,
    plan: null,
    lastOutputUrl: null,
  };

  const $ = (id) => document.getElementById(id);

  // Elements
  const healthBadge = $("healthBadge");
  const newProjectBtn = $("newProjectBtn");
  const uploadSection = $("uploadSection");
  const progressSection = $("progressSection");
  const workspaceSection = $("workspaceSection");

  const dropzone = $("dropzone");
  const videoInput = $("videoInput");
  const fileList = $("fileList");
  const btnAutoProcess = $("btnAutoProcess");
  const btnAnalyzeOnly = $("btnAnalyzeOnly");
  const uploadError = $("uploadError");

  const priceInput = $("priceInput");
  const vatModeSelect = $("vatModeSelect");
  const leasingHint = $("leasingHint");

  // Progress elements
  const progressTitle = $("progressTitle");
  const progressPercent = $("progressPercent");
  const progressBarFill = $("progressBarFill");
  const progressLogs = $("progressLogs");

  // Workspace elements
  const videoPlaceholder = $("videoPlaceholder");
  const videoPlayerWrap = $("videoPlayerWrap");
  const outputVideo = $("outputVideo");
  const downloadVideoLink = $("downloadVideoLink");
  const renderStatsBadge = $("renderStatsBadge");

  // Health check on load
  async function checkHealth() {
    try {
      const res = await fetch("/api/health");
      const data = await res.json();
      if (data.ok) {
        healthBadge.textContent = data.gemini_configured
          ? "FFmpeg + Gemini AI + БГ Глас ГОТОВИ"
          : "FFmpeg + Локален Анализ ГОТОВИ";
        healthBadge.classList.add("ok");
      }
    } catch {
      healthBadge.textContent = "Сървърът се стартира...";
    }
  }
  checkHealth();

  // Official IS AUTO leasing live preview
  async function updateLeasingHint() {
    const val = parseFloat(priceInput.value);
    if (!val || val <= 0) {
      leasingHint.classList.add("hidden");
      return;
    }
    try {
      const res = await fetch(`/api/leasing?price_eur=${encodeURIComponent(val)}&vat_mode=${encodeURIComponent(vatModeSelect.value)}`);
      const info = await res.json();
      if (info.has_price) {
        leasingHint.textContent = `Лизинг IS AUTO (60 мес.): 20% = ${info.down_payment_text} • ~${info.monthly_text}`;
        leasingHint.classList.remove("hidden");
      }
    } catch {
      leasingHint.classList.add("hidden");
    }
  }
  priceInput.addEventListener("input", updateLeasingHint);
  vatModeSelect.addEventListener("change", updateLeasingHint);

  // File selection & Drag/Drop
  function formatMB(bytes) {
    return (bytes / (1024 * 1024)).toFixed(1) + " MB";
  }

  function addFiles(files) {
    uploadError.classList.add("hidden");
    for (const f of files) {
      if (!f.size) continue;
      state.selectedFiles.push(f);
    }
    renderFileList();
  }

  function renderFileList() {
    fileList.innerHTML = "";
    const hasFiles = state.selectedFiles.length > 0;
    fileList.classList.toggle("hidden", !hasFiles);
    btnAutoProcess.disabled = !hasFiles;
    btnAnalyzeOnly.disabled = !hasFiles;

    state.selectedFiles.forEach((f, idx) => {
      const row = document.createElement("div");
      row.className = "file-item";
      row.innerHTML = `
        <div class="file-item-meta">
          <span class="file-item-name">${idx + 1}. ${escapeHtml(f.name)}</span>
          <span class="file-item-size">${formatMB(f.size)}</span>
        </div>
        <button class="file-remove" type="button" data-idx="${idx}">Премахни</button>
      `;
      row.querySelector(".file-remove").addEventListener("click", () => {
        state.selectedFiles.splice(idx, 1);
        renderFileList();
      });
      fileList.appendChild(row);
    });
  }

  videoInput.addEventListener("change", (e) => {
    if (e.target.files?.length) addFiles(e.target.files);
    videoInput.value = "";
  });

  ["dragenter", "dragover"].forEach((ev) => {
    dropzone.addEventListener(ev, (e) => {
      e.preventDefault();
      dropzone.classList.add("dragover");
    });
  });

  ["dragleave", "drop"].forEach((ev) => {
    dropzone.addEventListener(ev, (e) => {
      e.preventDefault();
      dropzone.classList.remove("dragover");
    });
  });

  dropzone.addEventListener("drop", (e) => {
    if (e.dataTransfer?.files?.length) addFiles(e.dataTransfer.files);
  });

  // Upload & start pipeline
  async function startUpload(autoRender) {
    if (!state.selectedFiles.length) return;
    uploadError.classList.add("hidden");

    const fd = new FormData();
    state.selectedFiles.forEach((f) => fd.append("files", f));
    fd.append("mode", $("modeSelect").value);
    fd.append("voice", $("voiceSelect").value);
    fd.append("auto_render", autoRender ? "true" : "false");
    fd.append("subtitles_enabled", $("chkSubtitles").checked ? "true" : "false");
    fd.append("branding_enabled", $("chkBranding").checked ? "true" : "false");
    fd.append("outro_enabled", $("chkOutro").checked ? "true" : "false");
    fd.append("keep_original_audio", $("chkKeepAudio").checked ? "true" : "false");
    fd.append("car_title", $("carTitleInput").value.trim());
    fd.append("price_eur", priceInput.value.trim());
    fd.append("vat_mode", vatModeSelect.value);
    fd.append("user_prompt", $("userPromptInput").value.trim());

    showStage("progress");
    updateProgressUI({
      stage: "queued",
      progress: 5,
      message_bg: `Качвам ${state.selectedFiles.length} видео файл(а) към сървъра...`,
      logs: ["Изпращане на видео данните..."],
    });

    try {
      const res = await fetch("/api/upload-and-process", { method: "POST", body: fd });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || "Грешка при качване на видеото.");
      startPolling(data.job_id);
    } catch (err) {
      showStage("upload");
      uploadError.textContent = err.message || String(err);
      uploadError.classList.remove("hidden");
    }
  }

  btnAutoProcess.addEventListener("click", () => startUpload(true));
  btnAnalyzeOnly.addEventListener("click", () => startUpload(false));

  newProjectBtn.addEventListener("click", () => {
    if (state.pollTimer) clearInterval(state.pollTimer);
    state.selectedFiles = [];
    state.plan = null;
    state.lastOutputUrl = null;
    $("chatHistory").innerHTML = "";
    renderFileList();
    showStage("upload");
  });

  function showStage(which) {
    uploadSection.classList.toggle("hidden", which !== "upload");
    progressSection.classList.toggle("hidden", which !== "progress");
    workspaceSection.classList.toggle("hidden", which !== "workspace");
    newProjectBtn.classList.toggle("hidden", which === "upload");
  }

  const stageOrder = [
    "analyzing_telemetry",
    "analyzing_ai",
    "generating_voice",
    "rendering_clips",
    "compositing",
    "done",
  ];

  function updateProgressUI(job) {
    progressTitle.textContent = job.message_bg || "Обработка...";
    progressPercent.textContent = `${job.progress || 0}%`;
    progressBarFill.style.width = `${Math.max(4, job.progress || 0)}%`;
    if (job.logs && job.logs.length) {
      progressLogs.textContent = job.logs.join("\n");
      progressLogs.scrollTop = progressLogs.scrollHeight;
    }

    const curIdx = stageOrder.indexOf(job.stage);
    document.querySelectorAll("#milestones span").forEach((el) => {
      const idx = stageOrder.indexOf(el.dataset.stage);
      el.classList.remove("active", "done");
      if (job.stage === "done" || (curIdx > idx && idx >= 0)) {
        el.classList.add("done");
      } else if (idx === curIdx) {
        el.classList.add("active");
      }
    });
  }

  function startPolling(jobId) {
    state.currentJobId = jobId;
    if (state.pollTimer) clearInterval(state.pollTimer);

    const poll = async () => {
      try {
        const res = await fetch(`/api/jobs/${encodeURIComponent(jobId)}`);
        if (!res.ok) return;
        const job = await res.json();
        updateProgressUI(job);

        if (job.stage === "done") {
          clearInterval(state.pollTimer);
          state.pollTimer = null;
          if (job.plan) {
            state.plan = job.plan;
            populateWorkspace(job);
            showStage("workspace");
          }
        } else if (job.stage === "error") {
          clearInterval(state.pollTimer);
          state.pollTimer = null;
          alert(job.error || job.message_bg || "Възникна грешка при обработката.");
          if (state.plan) {
            showStage("workspace");
          } else {
            showStage("upload");
          }
        }
      } catch {
        // transient network hiccup; retry on next tick
      }
    };

    poll();
    state.pollTimer = setInterval(poll, 800);
  }

  // Populate Workspace from Job + EditPlan
  function populateWorkspace(job) {
    const plan = state.plan;
    if (!plan) return;

    $("detectedSubjectTitle").textContent = `AI разпозна: ${plan.script.detected_subject_bg}`;
    $("modelUsedBadge").textContent = plan.model_used || "AI";
    $("aiSummaryText").textContent = plan.ai_summary_bg || "";

    // Video output section
    if (job.output_video_url) {
      state.lastOutputUrl = job.output_video_url;
      videoPlaceholder.classList.add("hidden");
      videoPlayerWrap.classList.remove("hidden");
      outputVideo.src = job.output_video_url;
      outputVideo.load();
      downloadVideoLink.href = job.output_video_url;
      const parts = [];
      if (job.output_duration_sec) parts.push(`${job.output_duration_sec}s`);
      if (job.output_size_mb) parts.push(`${job.output_size_mb} MB`);
      if (job.tts_engine_used) parts.push(job.tts_engine_used);
      renderStatsBadge.textContent = parts.join(" • ") || "Готово MP4";
    } else if (!state.lastOutputUrl) {
      videoPlaceholder.classList.remove("hidden");
      videoPlayerWrap.classList.add("hidden");
      renderStatsBadge.textContent = "Анализ готов — избери Рендирай";
    }

    // Before/After preview
    if (job.before_after_url) {
      $("beforeAfterImg").src = job.before_after_url;
      $("beforeAfterWrap").classList.remove("hidden");
    }

    renderFilterTab();
    renderScriptTab();
    renderCutsTab();
    renderSocialCaption();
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

    // Optical telemetry cards for primary clip
    const tele = $("telemetryGrid");
    tele.innerHTML = "";
    if (clip0) {
      const items = [
        {
          name: "Яркост",
          val: `${Math.round(clip0.mean_luma)}/255`,
          status: clip0.mean_luma < 102 ? "Тъмно" : clip0.mean_luma > 165 ? "Твърде светло" : "Оптимално",
        },
        {
          name: "Контраст",
          val: `${Math.round(clip0.std_luma)}`,
          status: clip0.std_luma < 40 ? "Плосък" : clip0.std_luma > 82 ? "Рязък" : "Балансиран",
        },
        {
          name: "Цвят / Сатурация",
          val: `${Math.round(clip0.mean_saturation)}`,
          status: clip0.mean_saturation < 50 ? "Бледо" : clip0.mean_saturation > 158 ? "Пренаситено" : "Чисто",
        },
        {
          name: "Острота",
          val: `${Math.round(clip0.sharpness_score)}`,
          status: clip0.sharpness_score < 52 ? "Меко" : "Ясно",
        },
        {
          name: "Трептене",
          val: `${Math.round(clip0.shake_score)}`,
          status: clip0.shake_score > 25 ? "Нестабилно" : "Стабилно",
        },
      ];
      items.forEach((it) => {
        const div = document.createElement("div");
        div.className = "tele-card";
        div.innerHTML = `<div class="tele-name">${it.name}</div><div class="tele-val">${it.val}</div><div class="tele-status">${it.status}</div>`;
        tele.appendChild(div);
      });
    }

    // Bind slider values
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
    $("rngSharpen").value = flt.sharpen;
    $("valSharpen").textContent = Number(flt.sharpen).toFixed(2);
    $("chkDenoise").checked = Boolean(flt.denoise);
    $("chkStabilize").checked = Boolean(flt.stabilize);
  }

  function syncFilterFromInputs() {
    if (!state.plan) return;
    const f = state.plan.global_filter;
    f.needs_filter = $("chkFilterEnabled").checked;
    f.brightness = parseFloat($("rngBrightness").value);
    f.gamma = parseFloat($("rngGamma").value);
    f.contrast = parseFloat($("rngContrast").value);
    f.saturation = parseFloat($("rngSaturation").value);
    f.color_temp_k = parseInt($("rngColorTemp").value, 10);
    f.sharpen = parseFloat($("rngSharpen").value);
    f.denoise = $("chkDenoise").checked;
    f.stabilize = $("chkStabilize").checked;

    $("valBrightness").textContent = f.brightness.toFixed(2);
    $("valGamma").textContent = f.gamma.toFixed(2);
    $("valContrast").textContent = f.contrast.toFixed(2);
    $("valSaturation").textContent = f.saturation.toFixed(2);
    $("valColorTemp").textContent = `${f.color_temp_k}K`;
    $("valSharpen").textContent = f.sharpen.toFixed(2);

    // Apply updated filter across cuts when user tweaks sliders manually
    state.plan.cuts.forEach((c) => {
      c.filter_override = { ...f };
    });
  }

  ["rngBrightness", "rngGamma", "rngContrast", "rngSaturation", "rngColorTemp", "rngSharpen"].forEach((id) => {
    $(id).addEventListener("input", () => {
      $("chkFilterEnabled").checked = true;
      syncFilterFromInputs();
    });
  });

  ["chkFilterEnabled", "chkDenoise", "chkStabilize"].forEach((id) => {
    $(id).addEventListener("change", syncFilterFromInputs);
  });

  $("btnRefreshPreview").addEventListener("click", async () => {
    if (!state.plan) return;
    syncFilterFromInputs();
    const btn = $("btnRefreshPreview");
    btn.disabled = true;
    btn.textContent = "Обновявам...";
    try {
      const res = await fetch("/api/preview-filter", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          project_id: state.plan.project_id,
          filter_plan: state.plan.global_filter,
        }),
      });
      const data = await res.json();
      if (data.before_after_url) {
        $("beforeAfterImg").src = data.before_after_url;
      }
    } finally {
      btn.disabled = false;
      btn.textContent = "Обнови Преди / След";
    }
  });

  // Script tab
  function updateWordCount() {
    const txt = $("edVoiceover").value.trim();
    const words = txt ? txt.split(/\s+/).length : 0;
    const estSec = Math.max(1, Math.round(words / 2.65));
    $("wordCountBadge").textContent = `${words} думи (~${estSec} сек.)`;
  }

  function renderScriptTab() {
    const sc = state.plan.script;
    const st = state.plan.settings;
    $("edTitle").value = sc.on_screen_title || "";
    $("edSubtitle").value = sc.on_screen_subtitle || "";
    $("edVoiceover").value = sc.voiceover_text || "";
    $("edVoice").value = st.voice || "borislav";
    $("edOrigVolume").value = st.original_audio_volume ?? 0.22;
    $("valOrigVol").textContent = `${Math.round((st.original_audio_volume ?? 0.22) * 100)}%`;
    $("edSubtitles").checked = Boolean(st.subtitles_enabled);
    $("edBranding").checked = Boolean(st.branding_enabled);
    $("edOutro").checked = Boolean(st.outro_enabled);
    $("edKeepAudio").checked = Boolean(st.keep_original_audio);
    updateWordCount();
  }

  $("edVoiceover").addEventListener("input", () => {
    if (!state.plan) return;
    state.plan.script.voiceover_text = $("edVoiceover").value;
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

  $("edOrigVolume").addEventListener("input", () => {
    const v = parseFloat($("edOrigVolume").value);
    $("valOrigVol").textContent = `${Math.round(v * 100)}%`;
    if (state.plan) state.plan.settings.original_audio_volume = v;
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
  $("edKeepAudio").addEventListener("change", () => {
    if (state.plan) state.plan.settings.keep_original_audio = $("edKeepAudio").checked;
  });

  // Cuts tab
  function renderCutsTab() {
    const list = $("cutsList");
    list.innerHTML = "";
    const cuts = state.plan.cuts || [];
    const totalSec = cuts.reduce((acc, c) => acc + Math.max(0.5, (c.end_sec - c.start_sec) / (c.speed || 1)), 0);
    $("cutsTotalSummary").textContent = `${cuts.length} сцени • Общо ~${totalSec.toFixed(1)} сек.`;

    cuts.forEach((cut, idx) => {
      const clip = state.plan.clips.find((cl) => cl.clip_index === cut.clip_index) || state.plan.clips[0];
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
              ${state.plan.clips
                .map(
                  (cl) =>
                    `<option value="${cl.clip_index}" ${cl.clip_index === cut.clip_index ? "selected" : ""}>К${cl.clip_index + 1} (${cl.duration.toFixed(1)}s)</option>`
                )
                .join("")}
            </select>
          </div>
          <div class="cut-field">
            <label>От (сек.)</label>
            <input class="in-start" type="number" step="0.1" min="0" max="${maxDur.toFixed(1)}" value="${cut.start_sec}" />
          </div>
          <div class="cut-field">
            <label>До (сек.)</label>
            <input class="in-end" type="number" step="0.1" min="0.5" max="${maxDur.toFixed(1)}" value="${cut.end_sec}" />
          </div>
          <div class="cut-field">
            <label>Скорост</label>
            <input class="in-speed" type="number" step="0.05" min="0.75" max="1.4" value="${cut.speed || 1}" />
          </div>
        </div>
        <div class="cut-fields-row2">
          <div class="cut-field">
            <label>9:16 Кадриране</label>
            <select class="in-framing">
              <option value="smart_crop" ${cut.framing === "smart_crop" ? "selected" : ""}>Smart Fill (Запълва 9:16)</option>
              <option value="blur_bg" ${cut.framing === "blur_bg" ? "selected" : ""}>Цял кадър + Блур фон</option>
            </select>
          </div>
          <div class="cut-field">
            <label>Преход</label>
            <select class="in-trans">
              <option value="fade" ${cut.transition_out === "fade" ? "selected" : ""}>Плавен Fade</option>
              <option value="cut" ${cut.transition_out === "cut" ? "selected" : ""}>Директен Cut</option>
              <option value="smoothleft" ${cut.transition_out === "smoothleft" ? "selected" : ""}>Плъзгане</option>
              <option value="wipeleft" ${cut.transition_out === "wipeleft" ? "selected" : ""}>Wipe</option>
            </select>
          </div>
          <div class="cut-field">
            <label>Текст акцент (по избор)</label>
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
        const targetClip = state.plan.clips.find((c) => c.clip_index === cut.clip_index);
        if (targetClip) {
          cut.clip_id = targetClip.clip_id;
          cut.end_sec = Math.min(cut.end_sec, targetClip.duration);
        }
        renderCutsTab();
      });
      card.querySelector(".in-start").addEventListener("change", (e) => {
        cut.start_sec = Math.max(0, parseFloat(e.target.value) || 0);
      });
      card.querySelector(".in-end").addEventListener("change", (e) => {
        cut.end_sec = Math.max(cut.start_sec + 0.6, parseFloat(e.target.value) || cut.start_sec + 2);
      });
      card.querySelector(".in-speed").addEventListener("change", (e) => {
        cut.speed = Math.min(1.4, Math.max(0.75, parseFloat(e.target.value) || 1));
      });
      card.querySelector(".in-framing").addEventListener("change", (e) => {
        cut.framing = e.target.value;
      });
      card.querySelector(".in-trans").addEventListener("change", (e) => {
        cut.transition_out = e.target.value;
      });
      card.querySelector(".in-caption").addEventListener("input", (e) => {
        cut.overlay_caption = e.target.value.trim() || null;
      });

      list.appendChild(card);
    });
  }

  $("btnAddCut").addEventListener("click", () => {
    if (!state.plan || !state.plan.clips.length) return;
    const cl = state.plan.clips[0];
    state.plan.cuts.push({
      clip_index: cl.clip_index,
      clip_id: cl.clip_id,
      start_sec: 0,
      end_sec: Math.min(3.5, cl.duration),
      speed: 1.0,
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

  // Social caption
  function renderSocialCaption() {
    const sc = state.plan.script;
    const hashStr = (sc.hashtags || []).join(" ");
    $("socialCaptionBox").textContent = `${sc.social_caption_bg || ""}\n\n${hashStr}`.trim();
  }

  $("copyCaptionBtn").addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText($("socialCaptionBox").textContent);
      $("copyCaptionBtn").textContent = "Копирано!";
      setTimeout(() => ($("copyCaptionBtn").textContent = "Копирай"), 1600);
    } catch {
      // ignore
    }
  });

  // Tabs switching
  document.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".tab-btn").forEach((b) => b.classList.remove("active"));
      document.querySelectorAll(".tab-pane").forEach((p) => p.classList.remove("active"));
      btn.classList.add("active");
      $(btn.dataset.tab).classList.add("active");
    });
  });

  // Render Edited Plan
  async function triggerRender() {
    if (!state.plan) return;
    syncFilterFromInputs();
    showStage("progress");
    updateProgressUI({
      stage: "generating_voice",
      progress: 15,
      message_bg: "Стартирам рендер с твоите настройки...",
      logs: ["Изпращане на финалния план към FFmpeg студиото..."],
    });

    try {
      const res = await fetch("/api/render", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          project_id: state.plan.project_id,
          plan: state.plan,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || "Грешка при стартиране на рендера.");
      startPolling(data.job_id);
    } catch (err) {
      alert(err.message || String(err));
      showStage("workspace");
    }
  }

  $("btnRenderEdited").addEventListener("click", triggerRender);
  $("btnRenderFromPlaceholder").addEventListener("click", triggerRender);
  $("btnReRenderQuick").addEventListener("click", triggerRender);

  // AI Chat Editor
  function appendChat(role, text) {
    const div = document.createElement("div");
    div.className = `chat-msg ${role}`;
    div.textContent = text;
    const box = $("chatHistory");
    box.appendChild(div);
    box.scrollTop = box.scrollHeight;
  }

  async function submitChatInstruction(instruction) {
    if (!state.plan || !instruction.trim()) return;
    appendChat("user", instruction);
    const sendBtn = $("chatSendBtn");
    sendBtn.disabled = true;
    sendBtn.textContent = "Мисля...";

    try {
      const res = await fetch("/api/chat-edit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          project_id: state.plan.project_id,
          instruction: instruction.trim(),
          current_plan: state.plan,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || "AI не успя да приложи редакцията.");
      state.plan = data.plan;
      appendChat("ai", data.assistant_reply_bg + " (Натисни 'Рендирай видеото' за новия MP4)");
      populateWorkspace({
        plan: state.plan,
        output_video_url: state.lastOutputUrl,
        before_after_url: data.before_after_url,
      });
    } catch (err) {
      appendChat("ai", `Грешка: ${err.message}`);
    } finally {
      sendBtn.disabled = false;
      sendBtn.textContent = "Приложи";
    }
  }

  $("chatForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const val = $("chatInput").value;
    $("chatInput").value = "";
    submitChatInstruction(val);
  });

  $("quickChips").querySelectorAll("button").forEach((b) => {
    b.addEventListener("click", () => submitChatInstruction(b.dataset.prompt));
  });

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }
})();
