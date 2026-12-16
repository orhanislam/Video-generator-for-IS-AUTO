# 🏆 IS AUTO Varna — Пълен Мастър Наръчник за Тестване на Рендера и Кадрите за Максимално Качество

> [!IMPORTANT]
> Този документ е пълният QA стандарт за проверка на **всеки кадър**, **живия преглед** (`FullTimelinePreviewPlayer` & `ClipTrimPlayer`), **Super Pro 4-DOF стабилизатора**, **60 FPS Slow-Mo / Fast-Mo**, **3D LUT цветовете**, **аудио микса** и **финалния MP4 рендер** (Облачен FFmpeg / GPU NVENC + RIFE, Локален WebCodecs 60 FPS и Safari Tier-2).

---

## 1. Архитектура на Видео Пайплайна и Критични Точки за QA

```mermaid
flowchart TD
    A["1. Входящи клипове (4K / 1080p, 24-60fps, HEVC / H.264, 9:16 или 16:9)"] --> B["2. Клип Анализатор & AI Vision (зони, фокус X/Y, реч, звук двигател)"]
    B --> C["3. Shot Plan & Timeline Engine (1:1 текст <-> кадър, [От-До] трим, скорости)"]
    C --> D["4. Жив Преглед (ClipTrimPlayer + FullTimelinePreviewPlayer)"]
    C --> E["5A. Облачен / Сървърен FFmpeg + GPU NVENC + RIFE"]
    C --> F["5B. Локален Браузър 60 FPS WebCodecs (Tier-1)"]
    C --> G["5C. Safari / iPhone Fallback (Tier-2 Sequential Reader)"]
    E --> H["6. 2-Pass Super Pro Стабилизатор + Optical-Flow Slow-Mo + 3D LUT + Zero-Drift Xfade"]
    F --> H
    G --> H
    H --> I["7. Финален 1080x1920 @ 60 FPS MP4 + 256kbps AAC + Safe-Zone HUD & Субтитри"]
    I --> J["8. Автоматичен FFprobe / FFmpeg Одит & Визуален Go/No-Go Чеклист"]
```

---

## 2. Златен Еталон за Максимално Качество (Target Spec)

Всички финални експорти трябва да покриват следните измерими прагове:

| Параметър | Еталон (Макс качество) | Допустим минимум | Къде се контролира в кода |
| :--- | :--- | :--- | :--- |
| **Резолюция** | `1080 × 1920` (9:16 портрет, 1:1 native optical crop) | `1080 × 1920` | `src/server/clip-director-server-renderer.ts`, `src/client/clip-director-renderer.ts` |
| **Кадрова честота (FPS)** | `60.000` CFR (постоянна, без VFR спадове) | `30.000` CFR (само при изричен 30 FPS режим) | `targetFps` (`60` default) |
| **Видео кодек & профил** | `H.264 High / Constrained Baseline`, Level `5.0 / 5.1`, **`0 B-frames`** (`-bf 0`) | `H.264` Level `4.2+`, `yuv420p` | `selectOptimalVideoEncoderConfig` |
| **Видео битрейт / CRF** | Сървър CPU: `CRF 16` (`veryfast`) · GPU NVENC: `18–24 Mbps` VBR (`CQ 17`) · WebCodecs: `20 Mbps` (≤40s) / `15.5 Mbps` (40–60s) | ≥ `10 Mbps` за 60 FPS (≥ `8 Mbps` за 30 FPS) | `src/server/clip-director-server-renderer.ts` |
| **Междинен клип (Pass-1/2)** | `CRF 13`, `-bf 0`, `yuv420p` (практически lossless) | `CRF ≤ 15` | `src/server/clip-director-server-renderer.ts` |
| **Пикселен формат** | `yuv420p` (100% съвместим с iOS, TikTok, Instagram, WhatsApp) | `yuv420p` | FFmpeg `-pix_fmt yuv420p` |
| **GOP / Keyframe интервал** | `2.0 s` (`-g 120` при 60 FPS / `-g 60` при 30 FPS) | `1–2 s` | `String(targetFps * 2)` |
| **Аудио стрийм** | `AAC-LC`, `48 000 Hz`, Stereo (`2ch`), **`256 kbps`** | ≥ `192 kbps`, `48 kHz` | `selectOptimalAacEncoderConfig` |
| **Аудио-видео синхрон (Drift)** | `≤ 0.03 s` (30 ms) общо разминаване на края | `≤ 0.05 s` | Zero-Drift Xfade + `tpad` |
| **Аудио сила (Loudness)** | `-14.0 LUFS` (±1.0 LU), True Peak `≤ -1.0 dBTP` | `-16 .. -12 LUFS`, Peak `< -0.3 dBTP` | Shure SM7B EQ + Compressor |
| **Стабилизация (треперене)** | `≥ 75%` спад на RMS треперене, **`0%` черни ъгли**, фалшив roll `< 0.2°` | `≥ 65%` спад на RMS | `src/shared/pro-stabilizer.ts` |
| **Slow-Mo плавност (`0.5×`)** | `≥ 95%` уникални междинни кадри @ 60 FPS (0% 15 FPS насичане) | `≥ 92%` уникални кадри | `minterpolate` (`scd=none`) / WebCodecs warp |
| **TikTok / Reels Safe-Zone** | Top clear `< 240 px`, Bottom clear `< 1290 px`, Right clear `< 830 px` (при `Y ≥ 640 px`) | 0 припокрити букви/баджове | `src/client/clip-director-renderer.ts` |

---

## 3. Фаза 1 — QA на Входящите Клипове и Подбора на Кадри (Pre-Render)

Преди да обвиниш рендера или стабилизатора, провери входящия материал и настройките по кадри:

### 3.1. Проверка на типовете входящи файлове (Test Matrix)

- [ ] **iPhone 4K 60 FPS HEVC (H.265 / `hvc1`)** — вертикален с `rotation=90°/270°` метаданни (не трябва да излиза завъртян или сплескан).
- [ ] **iPhone HDR / Dolby Vision (`dvh1` / `dvhe`)** — проверка че RPU се обработва чисто, без „изгорели“ бели фарове или зелено/лилаво изкривяване.
- [ ] **Стандартен 1080p 30 FPS / 25 FPS H.264** — задължителен тест за **Slow-Mo интерполация** (от 30 FPS → 0.5× @ 60 FPS се синтезират 3 междинни кадъра между всеки 2 оригинални).
- [ ] **Хоризонтален 16:9 клип (`1920×1080` или `3840×2160`)** — проверка на 1:1 native optical crop към `9:16` (трябва да е кристално остър, без размазване и без zoom pumping в плеъра).
- [ ] **Клип с Open-GOP / B-pyramid (`ctts` negative offset & `elst` edit list)** — проверка че Кадър #1 и срезовете в средата на клипа не замръзват и не ресетват към `0.00 s`.
- [ ] **Кратък клип (`1.0–1.5 s`) и близък до края трим (напр. `4.6–5.0 s` от `5.0 s` клип)** — проверка че рендерът не скача обратно на `0.0 s` и не замръзва на последния кадър.

### 3.2. Проверка на автомобилните кадри (Shot Plan & Framing)

| № | Тип кадър | Какво да провериш визуално | Препоръчителни настройки за макс качество |
| :-: | :--- | :--- | :--- |
| **1** | **Кадър #1 — Интро / Двигател (`🔥 Звук на двигателя`)** | Ревът на двигателя да е 100% синхронизиран с кадъра; дикторът да започва чак от Кадър #2; **никакво клатене или скок в `t = 0.0 s`** | Стабилизатор: `cinema_pro` (или `tripod_lock` за статичен мотор) · Скорост: `1.0×` (или `0.5×` ръчно заключен) |
| **2** | **Екстериор — 360° обиколка около колата** | Плавна дъга без „удряне“ в кроп лимита; **асфалтът и небето да не въртят хоризонта** (паралакс защита); колата центрирана в кадъра (`cropXRatio / cropYRatio`) | Стабилизатор: `cinema_pro` или `gimbal` (`strength: 0.85–0.90`, `maxCropPct: 10–12%`, `Horizon Lock: ON`) |
| **3** | **Детайли (джанти, керамични спирачки, фарове, емблеми)** | Острота на метала/карбона без double-image ghosting при Slow-Mo; ясни отблясъци без загуба на контраст | Скорост: **`0.5×` или `0.75×` Slow-Mo** · Стабилизатор: `tripod_lock` или `cinema_pro` |
| **4** | **Интериор (табло, HUD, волан, амбиентно осветление)** | Без „плуващо“ табло от тъмни участъци; автоматично разпознаване на зона `🛋️ Интериор` и по-мека експозиция; четим екран/HUD | Цвят: `luxury_auto_cinema` или `clean_showroom_daylight` · Стабилизатор: `gimbal` или `smooth` (`maxCropPct: 8–10%`) |
| **5** | **Говор пред камера (`hasHumanSpeech`)** | Лицето да НЕ е изрязано горе/долу; скоростта да остане строго `1.0×`; дикторът да мълчи по време на живия говор | `maxCropPct` автоматично ограничен (`≤ 12%`), Roll `≤ 2.5°`, `voiceConfig: smart_human_first` |
| **6** | **Финална визитка IS AUTO (Outro)** | Точно заглавие, цена в `€`, телефон, адрес; чисто преливане от последния кадър без рязко прекъсване на звука | `outroEnabled: true`, проверка за липса на черен гап преди Outro |

### 3.3. Проверка на Shot Plan & Тримиране

- [ ] Всеки ред в **Сценария по кадри (`Shot Plan`)** отговаря 1:1 на правилния клип (напр. изречение за джанти/спирачки → клипът с джантите, а не салонът).
- [ ] Ръчно заключените `[От–До]` граници (`🔒`) и скорости (`0.35×`, `0.5×`, `0.75×`, `1.5×`, `2.0×`) **не се променят** след регенериране на TTS гласа или пренареждане на редовете.
- [ ] Скритите/изключени клипове **не се появяват** нито в Целия Плеър, нито във финалния MP4.
- [ ] Дублираният клип (използван в 2 различни реда) има 2 отделни `[От–До]` прозореца и се рендерира без артефакти при обратен преход.

---

## 4. Фаза 2 — Стрес-Тест на Живия Плеър (`FullTimelinePreviewPlayer` & `ClipTrimPlayer`)

> [!TIP]
> Тествай **първо на компютър (Chrome/Edge)** и **после на iPhone (Safari)**. Всички долни проверки трябва да минават без Hard Reload грешки.

### 4.1. Тест за нулево замръзване, черен екран и zoom lag

| Тест ID | Действие в UI | Очакван резултат (PASS) | Недопустим дефект (FAIL) |
| :--- | :--- | :--- | :--- |
| **PL-01** | Отвори **Цял видео плеър** и натисни `Play` веднага на Кадър #1 | Кадър #1 тръгва за `0 ms` без пауза, без черен екран и без скок в `t = 0` | Замръзване на 1-вия кадър или 500ms черен екран |
| **PL-02** | Остави видеото да мине през **всички срезове (Кадър 1 → 2 → 3 → … → Outro)** | Мигновен чист срез (`opacity: 1`), никакъв черен екран между клиповете, звукът и картината вървят в синхрон | Черен флаш (`opacity 0.25`), безкраен seek или замръзване на 4K клип |
| **PL-03** | Кликни **„🏆 Тест Стабилизатор“** докато видеото върви | Плеърът автоматично паузира, анализира всички кадри (`1/N .. N/N`) и активира стабилизатора без срив на Safari | Срив на таба, грешен клип стабилизиран за Кадър #1 |
| **PL-04** | Включи **Стабилизатор ВКЛ** и превключвай **Преди / След** по време на Кадър #1 (особено с 16:9 клип!) | Ясно видимо успокояване на кадъра; **0% zoom lag**; **0% zoom pumping (дишане навътре-навън)**; **0% черни ъгли** | Клатене на замръзнал кадър, zoom дишане, трептене на ръбовете |
| **PL-05** | Избери **0.5× или 0.35× Slow-Mo** и пусни преглед в **Тримера** и в **Целия плеър** | Плавно 60 FPS движение (без 10–15 FPS насечено слайдшоу); при пауза/seek/край overlay canvas-ът се скрива мигновено | Насичане на 10 FPS, остатъчен стар кадър при смяна на шот |
| **PL-06** | Пусни обикновен `1.0×` клип с включени **Speed Ramps** | Плавна промяна на скоростта без „хълцане“ по средата на клипа и без резки zoom скокове | Микро-лаг на ~30% и ~70% от клипа, „zoom lag“ |
| **PL-07** | Влачи бързо таймлайн скролера (`Scrub`) напред-назад през 4–6 клипа | При всяко влачене се вижда thumbnail или декодиран кадър — **никога празен черен правоъгълник** | Черен екран или блокирал декодер след пускане на скролера |
| **PL-08** | Превключвай **Диктор / Двигател / Звук клип** по време на пуснато видео | Моментална реакция на звука без дублиране на 2 гласа едновременно | Ехо / два наслагани гласа на диктора |

---

## 5. Фаза 3 — QA на Super Pro 4-DOF Стабилизатора

### 5.1. Матрица на 5-те режима (`VIDEO_STABILIZATION_SPECS`)

| Режим | ID | Препоръчителна сила | Max Crop | Кога да го тестваш и ползваш | Очаквано поведение |
| :--- | :--- | :-: | :-: | :--- | :--- |
| **Изкл.** | `off` | `0%` | `0%` | Кадри, вече заснети на DJI Osmo / статив | 100% оригинален кадър, `0%` зуум, най-бърз рендер |
| **🎥 Плавен** | `smooth` | `65%` | `6%` | Леко треперене, тесен интериор, където не искаш кроп | Обира дребния тремор, запазва естествената ръчна динамика |
| **🦾 DJI Gimbal** | `gimbal` | `82%` | `10%` | Плавно ходене и обикаляне около автомобила | Карданно плъзгане, обира крачките (2 Hz), изправя хоризонта |
| **🏆 Super Pro Lock** | `cinema_pro` | `88–90%` | `10–12%` | **Стандарт за макс качество** — всички ръчни екстериорни и интериорни кадри | 4-DOF Minimum-Jerk, Anti-Jello, адаптивен зуум, CAS острота |
| **📐 Статив** | `tripod_lock` | `100%` | `14%` | Статични кадри на двигател, табло, емблема, джанта | Заключва кадъра неподвижно като на карбонов статив |

### 5.2. Задължителни стрес-тестове на стабилизатора

- [ ] **Тест „Обиколка с паралакс“:** Обиколка около предната броня с близък асфалт и далечни сгради/небе → хоризонтът НЕ трябва да се накланя фалшиво (очаквано `< 0.2°` roll).
- [ ] **Тест „Ходене (Walking Bounce)“:** Клип при вървене към колата → вертикалното люлеене (~2 Hz) трябва да спадне с `≥ 75%` (`walkingBounceSuppressed: true`).
- [ ] **Тест „Преминаваща кола / отражение“:** В кадъра минава друга кола или има силен слънчев отблясък по лака → `.trf` outlier sanitizer-ът (сървър) и 24-patch IRLS Tukey теглата (клиент) НЕ трябва да дръпнат камерата след преминаващия обект.
- [ ] **Тест „0% черни ъгли“:** Постави `stabilizationStrength = 100%` и `Horizon Lock = ON` на силно разклатен клип → провери **четирите ъгъла** на всеки кадър във финалния MP4: не трябва да има нито 1 черен триъгълник.
- [ ] **Тест „Плъзгачи в реално време“:** В `SuperProStabilizerPanel` след 1-вия анализ плъзгането на `Сила`, `Max Кроп` и смяната на режима трябва да преизчислява графиката мигновено (`< 1 ms`) без повторно декодиране.
- [ ] **Тест „Острота след зуум“:** При 10–14% кроп провери емблемата/решетката на колата — CAS възстановяването (`cas=strength=0.18` на сървър / unsharp mask в браузър) трябва да запази детайла остър, без „изкуствен“ ореол (ringing).

---

## 6. Фаза 4 — QA на 60 FPS Slow-Mo, Fast-Mo и Speed Ramps

### 6.1. Проверка на 4-те Slow-Mo двигателя

| Двигател | Къде работи | Какво се тества | Критерий за PASS |
| :--- | :--- | :--- | :--- |
| **FFmpeg Optical-Flow `minterpolate`** | Облачен / Сървърен рендер (CPU) | `0.35×`, `0.5×`, `0.75×` (вкл. ръчен Slow-Mo на `car_sound` и клипове до `15 s`) | Използва `me=ds:mb_size=16:search_param=48:vsbmc=1:scd=none`; **≥ 95% уникални 60 FPS кадри**; без фалшиво спиране при отблясъци |
| **Colab T4 GPU RIFE 2× AI** | Облачен рендер при активен GPU worker | Slow-Mo на сложни джанти/спици и бързи панорами | 0 морфинг артефакти около спиците, точна дължина |
| **WebCodecs Optical-Flow Warp** | Локален браузър 60 FPS експорт (Chrome / Edge / Safari 17+) | `ensureSlowMoLookaheadFrame()` + `tryBlendSlowMoSubframe()` | Няма „задържани“ 30 FPS кадри за по 4 тика; плавна стъпка `0.00 → 0.25 → 0.50 → 0.75 → 1.00` |
| **Safari Tier-2 + Жив Плеър** | `SequentialHtmlVideoSegmentReader` & `LiveSlowMoCanvasSmoother` | Преглед и Safari fallback експорт на `0.5×` | Без ghosting, без GPU stall лаг, чисти ръбове (`padScale`) |

### 6.2. Fast-Mo & Speed Ramp QA

- [ ] **Fast-Mo (`1.5×`, `2.0×`, `2.5×`):** На сървъра `tmix` (`3` или `5` кадъра) се прилага **ПРЕДИ** `fps=60` децимацията, давайки естествен 180° кино motion blur вместо „роботизирано“ прескачане.
- [ ] **Speed Ramps (`whip_smooth` / `hero_reveal` / `gentle_settle`):**
  - Входът (`1.94×`) и изходът са динамични, а средата (`0.70×`) е кристално остра (motion blur-ът действа **само** в първите и последните `0.22–0.26 s`).
  - Във финалния MP4 **няма 1px `zoompan` стъпване** нито при Slow-Mo, нито при стабилизирани клипове.

---

## 7. Фаза 5 — QA на Цветове (3D LUT), Преходи, Субтитри и TikTok Safe-Zone

### 7.1. Цветови профили (3D `.cube` 17×17×17 LUT)

Тествай визуално съответствието между **Жив преглед**, **Локален WebGL рендер** и **Облачен FFmpeg `lut3d` рендер** за основните профили:

- [ ] `luxury_auto_cinema` (**IS AUTO Cinema**) — дълбоки черни сенки, наситено червено на стопове/спирачни апарати, чисто бяло на перлена/бяла боя (без жълт или синкав оттенък!).
- [ ] `dark_matte_stealth` (**Dark Stealth / AMG**) — висок контраст без „смачкване“ на детайла в черни джанти и карбон.
- [ ] `clean_showroom_daylight` (**Чист Шоурум**) — неутрални светли тонове, естествен цвят на кожа в интериора.
- [ ] `teal_orange_commercial` / `golden_sunset_warm` — топъл залез без „оранжеви“ бели регистрационни табели.
- [ ] `none` (**Оригинал**) — 1:1 идентичност с входния клип (без никаква промяна в гама/насищане).

### 7.2. Преходи (Zero-Drift Xfade)

Тествай и 5-те пакета (`pro_auto`, `whip_pan`, `zoom_punch`, `luxury_blur`, `hard_cut`):
- [ ] Общата дължина на видеото с `pro_auto` и с `hard_cut` трябва да е **идентична** (отклонение `≤ 0.03 s`), за да остане гласът на диктора 100% заключен към срезовете.
- [ ] При преход **Екстериор ↔ Интериор** в `pro_auto` се прилага плавен `Optical Blur` / `dissolve`, без черен кадър помежду им.
- [ ] При `hard_cut` няма никакво визуално застъпване или fade.

### 7.3. Субтитри и TikTok / Instagram Reels / YouTube Shorts Safe-Zone

Провери на 1080×1920 скрийншот (от финалния MP4), че **НИТО ЕДИН пиксел** от HUD, лого, баджове или субтитри не попада в забранените зони:

```
┌─────────────────────────────────────────┐ Y = 0
│  ❌ ЗАБРАНЕНА ГОРНА ЗОНА (0..240 px)    │  TikTok Search Bar / Status Bar
├─────────────────────────────────────────┤ Y = 240
│  ✅ ГОРЕН HUD (IS AUTO + Зона бадж)     │
│                                         │
│            ГЛАВЕН АВТОМОБИЛ             │
│                                  ┌──────┤ Y = 640
│                                  │ ❌   │
│                                  │ ДЯСНА│  Like / Comment /
│                                  │ ЗОНА │  Bookmark / Share
│  ✅ СУБТИТРИ (X: 132..830 px,    │ 830..│  (830..1080 px)
│               Y: 1080..1272 px)  │ 1080 │
├──────────────────────────────────┴──────┤ Y = 1290
│  ❌ ЗАБРАНЕНА ДОЛНА ЗОНА (1290..1920px) │  @creator, описание, хаштагове, звук
└─────────────────────────────────────────┘ Y = 1920
```

- [ ] Тествай и 3-те стила субтитри: `capcut_pro` (Glow & Pop), `luxury_glass` (стъклена карта), `minimal_editorial` (тънка линия).
- [ ] Проверка на **българска фонетика и пренос на думи**: думи с тирета (напр. `4-Matic`, `S-Line`, `360°`, `29 900 €`) се осветяват 1:1 с гласа и не се пресичат грозно на края на реда.
- [ ] На Кадър #1 `🔥 Интро двигател` субтитрите са скрити, а първата дума се появява точно при влизането на Кадър #2.

---

## 8. Фаза 6 — QA на Аудио Мастеринга и Синхронизацията

- [ ] **Глас на диктора (Shure SM7B верига):** Чист, плътен български глас без свистене (`s/ш`), без ехо, без орязване на първата сричка (`0.05 s` атака) или последната буква на изречението.
- [ ] **Синхронизация на субтитри (Acoustic Viterbi):** Осветяването на активната дума изостава/избързва с `< 30 ms` спрямо говора; в паузите между кадри старият субтитър изчезва навреме и не „кърви“ в следващия кадър.
- [ ] **Звук на двигателя (`car_sound`):** В Кадър #1 (или избран рев) звукът е плътен (`100%` сила), без приглушаване от диктора; при режим `splice` (запалване + форсиране) преходът между двете части е плавен без „щракване“ (pop/click).
- [ ] **Умно приглушаване (Ducking):** Когато дикторът говори върху B-roll клип, околният шум се сваля чисто (без „помпане“); когато има **човешки говор в клипа** (`smart_human_first`), дикторът изчаква или спира.
- [ ] **Нулев клипинг:** Няма изкривяване при най-силните пикове (форсиране на AMG/RS + диктор).

---

## 9. Фаза 7 — Автоматичен Тестов Пакет (CLI Команди)

Всички автоматични тестове се намират в `src/server/__tests__/`.

### 9.1. „Full Max-Quality Gate“ (Една команда за пълна проверка преди релийз)

```bash
npm run typecheck \
  && npm run test:stabilizer \
  && npm run test:pro-fx \
  && npx tsx src/server/__tests__/shot-plan.test.ts \
  && npx tsx src/server/__tests__/cinema-reel-quality.test.ts \
  && npx tsx src/server/__tests__/full-video-vision-audio-grade-and-hud.test.ts \
  && npx tsx src/server/__tests__/subtitle-sync.test.ts \
  && npm run build
```

### 9.2. Каталог на тестовите файлове по модул

| Категория | Команда | Какво валидира |
| :--- | :--- | :--- |
| **Стабилизатор & 60 FPS Slow-Mo** | `npm run test:stabilizer` | 5 режима, 24-patch IRLS, паралакс имунитет (`0.04°`), closed-loop warp (`-92.4%`), `.trf` outlier sanitizer, реален FFmpeg MP4 тест (`-96.4%`), Кадър #1 16:9 без zoom pumping, реален 30→60 FPS `0.5×` Slow-Mo (`100%` уникални кадри), без `zoompan` при стабилизатор |
| **3D LUT, Xfade & Пълен 60 FPS Рендер** | `npm run test:pro-fx` | 17×17×17 `.cube` LUT математика, Zero-Drift transition planner, реален 3-клипов 1080×1920 @ 60 FPS сървърен рендер (`drift ≤ 0.02 s`) |
| **Сценарий, Тримове & Скорости** | `npx tsx src/server/__tests__/shot-plan.test.ts` | Всички 24 сценария: 1:1 текст↔клип, ръчно заключване `[От–До]`, Slow-Mo/Fast-Mo, Engine Intro #1, near-end тримове, `minterpolate` / `tmix` филтри |
| **TikTok Safe-Zone & 4K Оптичен Кроп** | `npx tsx src/server/__tests__/cinema-reel-quality.test.ts` | 1080×1920 RGBA пикселен Safe-Zone одит, 4K→9:16 1:1 кроп, 16–20 Mbps `0-B-frame` H.264, speed ramps, Viterbi субтитри |
| **Vision, Цветове, Аудио & HUD** | `npx tsx src/server/__tests__/full-video-vision-audio-grade-and-hud.test.ts` | Цялостен интеграционен тест на AI Vision, цветови профили, аудио микс и HUD |
| **Акустичен Субтитър Синхрон** | `npx tsx src/server/__tests__/subtitle-sync.test.ts` | Word-level тайминги, Whisper/Viterbi подравняване, без изтичане между срезове |
| **Анти-Замръзване & 2 FPS Stutter** | `npx tsx src/server/__tests__/eliminate-2fps-stutter.test.ts && npx tsx src/server/__tests__/clip-director-render-freeze.test.ts` | Защита от 2 FPS насичане, B-frame `ctts` замръзване и зацикляне на рендера |
| **iOS Safari & 60 FPS HDR Demux** | `npx tsx src/server/__tests__/fps60-hdr-demux-and-24x7-cloud-render.test.ts && npx tsx src/server/__tests__/ios-bframe-ctts-nofreeze-and-studio-cancel.test.ts` | iPhone HEVC/Dolby Vision demux, Open-GOP CRA cascade, iOS MediaRecorder & background safety |
| **Глас & Български Акцент** | `npx tsx src/server/__tests__/pure-bulgarian-accent-tts.test.ts && npx tsx src/server/__tests__/natural-voice-engine-slicer-and-smart-trim.test.ts` | Българска фонетика (марки/модели/цени), чисто рязане на паузи и двигател |
| **Фото Студио (Снимки → Видео)** | `npx tsx src/server/__tests__/photo-studio-voice-sfx-frame0-and-ultra-quality.test.ts` | 1080×1920 ултра качество от снимки, frame 0 без черен кадър, SFX & глас |
| **Типове & Продукционен Билд** | `npm run typecheck && npm run build` | 0 TypeScript грешки + чист Vite production bundle |

---

## 10. Фаза 8 — Инструментален Одит на Готов MP4 с `ffprobe` и `ffmpeg`

След като изтеглиш готов рендер (напр. `final_reel.mp4`), пусни този готов скрипт — за ~10 секунди той дава **обективна инженерна оценка** за битрейт, 60 FPS CFR, черни кадри, замръзвания, остатъчно треперене, сила на звука и визуален Contact Sheet!

```bash
#!/usr/bin/env bash
set -euo pipefail
FILE="${1:?Използване: bash audit-mp4.sh path/to/final_reel.mp4}"
OUT_DIR="./qa_audit_$(date +%Y%m%d_%H%M%S)"
mkdir -p "$OUT_DIR"

echo "═══════════════════════════════════════════════════════════════"
echo " 🏆 IS AUTO MAX-QUALITY MP4 AUDIT: $FILE"
echo "═══════════════════════════════════════════════════════════════"

echo "1) Видео & Аудио спецификации (Таргет: 1080x1920, 60/1, yuv420p, bf=0, AAC 48kHz 256k):"
ffprobe -v error -show_entries \
  format=duration,size,bit_rate:stream=codec_type,codec_name,profile,level,width,height,pix_fmt,avg_frame_rate,r_frame_rate,has_b_frames,sample_rate,channels,bit_rate \
  -of json "$FILE" | jq '{
    duration_sec: (.format.duration | tonumber | . * 1000 | round / 1000),
    size_mb: ((.format.size | tonumber) / 1048576 * 100 | round / 100),
    total_mbps: ((.format.bit_rate | tonumber) / 1000000 * 100 | round / 100),
    video: (.streams[] | select(.codec_type=="video") | {codec_name, profile, level, width, height, pix_fmt, avg_frame_rate, r_frame_rate, has_b_frames, video_mbps: ((.bit_rate // "0" | tonumber) / 1000000 * 100 | round / 100)}),
    audio: (.streams[] | select(.codec_type=="audio") | {codec_name, sample_rate, channels, audio_kbps: ((.bit_rate // "0" | tonumber) / 1000 | round)})
  }'

echo ""
echo "2) Проверка за ЧЕРНИ КАДРИ (blackdetect, > 0.05s) — Таргет: 0 попадения:"
ffmpeg -v info -i "$FILE" -vf "blackdetect=d=0.05:pix_th=0.08" -an -f null - 2>&1 \
  | grep "blackdetect" || echo "   ✔ 0 черни кадъра!"

echo ""
echo "3) Проверка за ЗАМРЪЗНАЛИ КАДРИ (freezedetect, > 0.12s) — Таргет: 0 (освен Outro):"
ffmpeg -v info -i "$FILE" -vf "freezedetect=n=-50dB:d=0.12" -an -f null - 2>&1 \
  | grep "freezedetect" || echo "   ✔ 0 замръзнали сегмента!"

echo ""
echo "4) Проверка за АУДИО СИЛА & КЛИПИНГ (ebur128 — Таргет: -14 LUFS, True Peak <= -1.0 dBTP):"
ffmpeg -v info -i "$FILE" -vn -af "ebur128=peak=true" -f null - 2>&1 \
  | grep -E "I:|LRA:|Peak:" | tail -n 6

echo ""
echo "5) Измерване на остатъчно треперене (vidstabdetect -> $OUT_DIR/stab.trf):"
ffmpeg -v error -i "$FILE" -an \
  -vf "vidstabdetect=shakiness=10:accuracy=15:stepsize=4:result='$OUT_DIR/stab.trf'" \
  -f null -
echo "   ✔ .trf записан в $OUT_DIR/stab.trf (анализирай със sanitizeAndAnalyzeVidstabTrf за RMS px)"

echo ""
echo "6) Генериране на визуален Contact Sheet (1 кадър на секунда) + Safe-Zone мрежа:"
ffmpeg -v error -i "$FILE" \
  -vf "fps=1,drawbox=x=0:y=0:w=1080:h=240:color=red@0.25:t=fill,drawbox=x=0:y=1290:w=1080:h=630:color=red@0.25:t=fill,drawbox=x=830:y=640:w=250:h=650:color=red@0.25:t=fill,scale=270:480,tile=6x4" \
  -frames:v 1 "$OUT_DIR/contact_sheet_safezone.png"
echo "   ✔ Записано в $OUT_DIR/contact_sheet_safezone.png (червените зони = TikTok UI)"
```

> [!TIP]
> Отвори генерирания `$OUT_DIR/contact_sheet_safezone.png` — за 5 секунди виждаш **целия клип наведнъж**: цветови баланс на всеки шот, композиция, липса на черни ъгли и дали някой субтитър или бадж навлиза в червените TikTok UI зони!

---

## 11. Фаза 9 — Матрица за Бърза Диагностика (Симптом → Причина → Проверка)

| Симптом | Най-вероятна причина | Как да потвърдиш | Къде се оправя |
| :--- | :--- | :--- | :--- |
| **Кадър #1 се клати** | Неправилен клип по индекс, загубен `rVFC` след `video.load()`, или 16:9 CSS zoom pumping | Включи „Оригинал (Преди)“ vs „Стабилизатор ВКЛ“ и провери `availXFactor: 1.0` | `src/client/components/FullTimelinePreviewPlayer.tsx`, `src/shared/pro-stabilizer.ts` |
| **Slow-Mo изглежда като 10–15 FPS** | `scd=fdiff` прекъсва `minterpolate` на сървъра; липса на lookahead кадър `B` в WebCodecs; суров `<video playbackRate=0.5>` в плеъра | Провери дали `minterpolate` има `scd=none`, или пусни Test 9 (`test:stabilizer`) | `src/server/clip-director-server-renderer.ts`, `src/shared/mp4-video-demuxer.ts`, `src/client/live-slowmo-smoother.ts` |
| **Zoom lag в живия плеър** | CSS `filter` директно върху трансформиращия се `<video>` или синтетичен `whip_zoom` / `kbScale` | Провери дали `filter` е върху `.full-player-grade-layer`, а `<video>` без стабилизатор е `transform: none` | `src/client/components/FullTimelinePreviewPlayer.tsx`, `src/client/index.css` |
| **Черен екран в плеъра** | `opacity < 1` преход или `<video>` с `readyState < 2` без thumbnail фон | Провери дали `<img src={activeClip.thumbDataUrl}>` стои на `zIndex: 0` и `video.style.visibility` се включва при `readyState >= 2` | `src/client/components/FullTimelinePreviewPlayer.tsx` |
| **Замръзване на 4K клип в плеъра** | Местещ се `pendingSeekSec` по време на бавен seek или едновременно декодиране на 2× 4K клипа при срез | Провери `safeToPreloadStandby` (`localT >= 0.28`) и че `onSeeked` приема кадъра без безкраен retry | `src/client/components/FullTimelinePreviewPlayer.tsx` |
| **Леко 1px „стъпване“ в готов MP4** | FFmpeg `zoompan` закръгля `x/y` до цели пиксели | Провери в логовете/филтъра, че `zoompan` е изключен при `stabilizationActive` и при `effSpeed < 0.9` | `src/server/clip-director-server-renderer.ts` |
| **Черни ъгли по ръбовете** | Недостатъчен зуум при ротация + транслация | Провери `computeBorderSafeInscribedZoom` и `optzoom=2` в `vidstabtransform` | `src/shared/pro-stabilizer.ts` |
| **Размазана картина на 16:9 клип** | Междинно downscale преди 9:16 кроп или нисък битрейт `< 8 Mbps` | Провери `ffprobe` битрейт и че `smart_crop` кропва директно в native 4K/1080p пространство | `src/client/clip-director-renderer.ts` |
| **Субтитри излизат под TikTok менюто** | `Y > 1272 px` или `X > 830 px` | Провери `contact_sheet_safezone.png` от Фаза 8 | `src/client/clip-director-renderer.ts` |

---

## 12. Финален „Go / No-Go“ Scorecard (100 точки)

Публикувай видеото в TikTok / Instagram Reels / YouTube Shorts само при резултат **≥ 92 / 100** и **0 критични (🔴) дефекта**:

| Критерий | Макс точки | Проверка |
| :--- | :-: | :--- |
| 🔴 **Без черни кадри, без замръзване, 60.000 FPS CFR** | `20 т.` | `blackdetect = 0`, `freezedetect = 0`, `avg_frame_rate = 60/1` |
| 🔴 **Стабилност (вкл. Кадър #1) & 0% черни ъгли** | `15 т.` | Плавно карданно движение, без клатене и без zoom pumping |
| 🔴 **Slow-Mo / Fast-Mo плавност** | `15 т.` | Истински 60 FPS междинни кадри (без 15 FPS насичане), чисти спици/детайли |
| 🟠 **Острота и 3D LUT цветове** | `15 т.` | Нативен 1080×1920 детайл, чисто бяло, богати цветове, `CRF 16` / `≥ 14 Mbps` |
| 🟠 **Синхрон на Диктор, Двигател и Субтитри** | `15 т.` | `< 30 ms` word sync, ясен SM7B глас, силен рев без клипинг (`≤ -1 dBTP`) |
| 🟡 **TikTok / Reels / Shorts Safe-Zone & Композиция** | `10 т.` | 0 припокрити елементи в `contact_sheet_safezone.png`, колата в центъра |
| 🟡 **Сценарий 1:1 и Финална Визитка IS AUTO** | `10 т.` | Точна цена/заглавие/телефон, всяко изречение показва правилния детайл |
| **ОБЩО** | **`100 т.`** | **Праг за публикация: `≥ 92 т.` (и 0 🔴 грешки)** |

---

### 📋 Шаблон за Протокол на Тестова Сесия (Test Run Log)

Копирай тази таблица за всяко тествано видео/автомобил:

| Дата | Автомобил | Режим рендер | Устройство / Браузър | Стабилизатор | Slow-Mo | Цвят / Острота | Аудио / Субтитри | Плеър (Lag/Black) | Точки (/100) | Бележки |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :-: | :--- |
| `2026-__-__` | `напр. Audi RS6` | `Облак 60 FPS / Локален WebCodecs` | `iPhone Safari / Desktop Chrome` | `cinema_pro (PASS/FAIL)` | `0.5× (PASS/FAIL)` | `IS AUTO Cinema` | `PASS/FAIL` | `0 lag / 0 black` | `__/100` | `...` |
