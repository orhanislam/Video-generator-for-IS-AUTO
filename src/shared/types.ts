export type PhotoZone = "exterior" | "interior";

export type PhotoShotTag =
  | "ext_front_hero"
  | "ext_front_34"
  | "ext_side_profile"
  | "ext_rear"
  | "ext_rear_34"
  | "ext_wheel"
  | "ext_brakes"
  | "ext_headlight"
  | "ext_taillight"
  | "ext_grille"
  | "ext_mirror"
  | "ext_roof"
  | "ext_engine"
  | "ext_exhaust"
  | "ext_detail"
  | "int_cockpit"
  | "int_gauges"
  | "int_hud"
  | "int_screen_console"
  | "int_camera_screen"
  | "int_gear_climate"
  | "int_climate"
  | "int_front_seats"
  | "int_rear_seats"
  | "int_door_panel"
  | "int_audio"
  | "int_sunroof"
  | "int_trunk"
  | "int_key_fob"
  | "int_ambient"
  | "int_detail";

export type OutdoorEnvironment = "outdoor_daylight" | "indoor_showroom" | "unknown";

export interface ClassifiedPhoto {
  id: string;
  url: string;
  localCachePath?: string;
  index: number;
  zone: PhotoZone;
  zoneConfidence: number; // 0..1
  zoneReason: string;
  shotTag?: PhotoShotTag;
  shotLabelBg?: string;
  exactBadgeBg?: string; // High-precision top HUD label describing exactly what is shown
  visualDescriptionBg?: string; // Literal Bulgarian visual description of what is visible in the frame
  secondaryShotTags?: PhotoShotTag[]; // Additional clearly visible detail shot tags in this photo
  visibleFeaturesBg?: string[]; // Additional clearly visible automotive details/features in Bulgarian
  visionVerified?: boolean; // True when verified by Gemini Vision or explicit manual edit
  featureScores?: Partial<Record<PhotoShotTag, number>>;
  environment: OutdoorEnvironment;
  outdoorScore: number; // 0..1 (higher = outdoor daylight)
  environmentReason: string;
  width?: number;
  height?: number;
  excluded?: boolean;
  manualOverride?: boolean;
}

export interface CarTechnicalSpecs {
  make: string;
  model: string;
  year: number;
  fuel: string;
  powerHp: number;
  displacementCc: number;
  transmission: string;
  bodyType: string;
  mileageKm: number;
  color: string;
  euroStandard: string;
  city: string;
}

export interface PriceChangeEntry {
  priceEur: number;
  previousPriceEur?: number;
  deltaEur?: number;
  detectedAt: number;
  detectedAtSofia: string;
  source: "mobile_bg_live" | "bazar_bg_mirror" | "cross_site_diff" | "initial_snapshot";
  note?: string;
}

export interface CarListing {
  id: string; // deterministic canonical ID (e.g. mobilebg_11793115798774775 or isauto_1006)
  externalId: string; // raw ad number
  source: "mobile_bg" | "bazar_bg_mirror" | "isauto_official_sync" | "manual_import";
  sourceUrl: string;
  mobileBgUrl?: string;
  title: string;
  priceText: string;
  priceEur: number;
  priceBgn?: number;
  vatNote?: string;
  // Price-change & mobile.bg listing freshness tracking (for showroom price-sheet printing)
  linkedBazarId?: string; // canonical `bazar_<id>` mirror ID for legacy `isauto_*` cars (strict 1:1 ID matching)
  priceBaselineSource?: "mobile_bg_live" | "bazar_bg_mirror" | "isauto_net";
  previousPriceEur?: number;
  priceDeltaEur?: number;
  priceChangedAt?: number;
  priceChangedAtSofia?: string;
  priceChangeSource?: "detected_live_diff" | "mobile_vs_isauto_diff";
  listingUpdatedAt?: number;
  listingUpdatedLabel?: string;
  listingUpdateKind?: "dealer_edit" | "auto_renew";
  priceLastCheckedAt?: number;
  priceHistory?: PriceChangeEntry[];
  specs: CarTechnicalSpecs;
  extras: string[];
  exteriorExtras: string[];
  interiorExtras: string[];
  description: string;
  dealerName: string;
  dealerCity: string;
  dealerAddress: string;
  dealerPhone: string;
  photos: ClassifiedPhoto[];
  isOutdoorDaylight: boolean;
  outdoorConfidence: number; // 0..1
  outdoorSummary: string;
  carSignature: string; // strict anti-duplicate physical car fingerprint
  scannedAt: number;
  publishedInfo?: PublishedCarRecord | null;
}

export interface ScriptSegment {
  id: string;
  order: number;
  label: string;
  zone: PhotoZone; // "exterior" -> ONLY exterior photos; "interior" -> ONLY interior photos
  zoneAutoDetected?: boolean;
  text: string;
  assignedPhotoIds: string[];
  /** Optional user-pinned photo IDs keyed by normalized spoken clause text (honored 1:1 in preview & render). */
  clausePhotoOverrides?: Record<string, string>;
  /** Optional user cut-boundary shift in seconds after a clause inside this segment (honored in preview & render). */
  clauseEndShiftSec?: Record<string, number>;
  /** Optional user-forced word split index inside a clause so one phrase becomes two independently editable shots. */
  clauseForcedSplits?: Record<string, number>;
  /** Optional normalized clause keys merged with the following clause in this segment so one photo spans both. */
  clauseMergedWithNext?: string[];
  /** Optional per-slot custom top-right HUD badge text keyed by normalized spoken clause text. */
  clauseBadgeOverrides?: Record<string, string>;
  durationSec?: number;
  startSec?: number;
  endSec?: number;
}

export interface WordTiming {
  word: string;
  start: number;
  end: number;
  zone: PhotoZone;
  segmentId: string;
}

export type TtsEngineType = "google_free" | "google_cloud" | "gemini_studio" | "elevenlabs";

export type VideoAspectRatio = "9:16" | "16:9";

export type VideoFramingMode = "cinema_stage" | "full_bleed_pan";

export type HalalAmbienceMode = "auto" | "outdoor_breeze" | "gentle_rain" | "cabin_air" | "none";

export type HalalAudioLevel = "subtle" | "medium";

import type { VideoOverlayLayoutConfig } from "./video-overlay-layout.js";

export interface BrandingConfig {
  dealerTitle: string;
  dealerSubtitle: string;
  cityAndAddress: string;
  phone: string;
  showPriceBadge: boolean;
  showSpecsBar: boolean;
  showLeasingBar?: boolean;
  showZoneIndicator: boolean;
  showSubtitles: boolean;
  accentColor: string;
  halalSfxEnabled?: boolean;
  halalSfxLevel?: HalalAudioLevel;
  halalAmbienceMode?: HalalAmbienceMode;
  halalAmbienceLevel?: HalalAudioLevel;
  /** User-controlled positioning of car stage, writings, prices/leasing, and subtitles (above/below car + fine Y/X). */
  overlayLayout?: Partial<VideoOverlayLayoutConfig>;
}

export interface RenderRequest {
  carId: string;
  segments: ScriptSegment[];
  aspectRatio: VideoAspectRatio;
  framingMode: VideoFramingMode;
  ttsEngine: TtsEngineType;
  voiceName?: string;
  targetFps?: 30 | 60;
  /** Choose 24/7 detached cloud server (survives closing Safari/phone lock) vs fast on-device browser render. */
  renderLocation?: "cloud_24_7" | "local_device";
  branding: BrandingConfig;
  isAutopilot?: boolean;
  scheduleSlotKey?: string;
}

export interface RenderedVideoJob {
  id: string;
  carId: string;
  carTitle: string;
  carPriceText: string;
  carSignature: string;
  sourceUrl: string;
  aspectRatio: VideoAspectRatio;
  framingMode: VideoFramingMode;
  fps?: number;
  ttsEngineUsed: string;
  status: "queued" | "synthesizing_tts" | "rendering_video" | "completed" | "failed";
  progress: number; // 0..100
  stageMessage: string;
  segments: ScriptSegment[];
  wordTimings: WordTiming[];
  durationSec: number;
  videoUrl?: string;
  videoParts?: string[];
  videoMimeType?: string;
  coverUrl?: string;
  audioUrl?: string;
  videoFilePath?: string;
  coverFilePath?: string;
  videoSha256?: string;
  caption: string;
  createdAt: number;
  completedAt?: number;
  isAutopilot: boolean;
  scheduleSlotKey?: string;
  cloudProvider?: "node_server" | "colab_gpu" | "github_actions";
  error?: string;
  uploadPostPublished?: boolean;
  uploadPostRequestId?: string;
  uploadPostPlatforms?: UploadPlatform[];
  uploadPostPublishedAt?: number;
  uploadPostError?: string;
}

export type UploadPlatform = "tiktok" | "instagram" | "youtube";
export type UploadPostMode = "DIRECT_POST" | "SELF_ONLY" | "MEDIA_UPLOAD";

export interface PublishedCarRecord {
  carId: string;
  externalId: string;
  carSignature: string;
  carTitle: string;
  sourceUrl: string;
  jobId: string;
  videoSha256: string;
  platforms: UploadPlatform[];
  postMode: UploadPostMode;
  requestId: string;
  publishedAt: number;
  publishedAtSofia: string;
  scheduleSlotKey?: string;
}

export interface AutopilotHistoryEntry {
  id: string;
  timestamp: number;
  sofiaTime: string;
  slotKey?: string;
  carId?: string;
  carTitle?: string;
  jobId?: string;
  action: "scan" | "render" | "publish" | "skip_duplicate" | "error";
  status: "success" | "warning" | "error";
  message: string;
  requestId?: string;
}

export type GeminiTextModelChoice =
  | "auto_pro"
  | "gemini-2.5-pro"
  | "gemini-2.5-flash"
  | "template_bg"
  | (string & {});

export interface StudioSettings {
  dealerUrl: string;
  mobileBgProxyUrl: string;
  maxScanCars: number;
  strictOutdoorOnly: boolean;
  ttsEngine: TtsEngineType;
  googleCloudTtsApiKey: string;
  hasGoogleCloudTtsApiKey?: boolean;
  googleCloudVoiceName: string;
  geminiApiKey: string;
  hasGeminiApiKey?: boolean;
  geminiVoiceName: string;
  geminiTextModel?: GeminiTextModelChoice;
  elevenLabsApiKey: string;
  hasElevenLabsApiKey?: boolean;
  elevenLabsVoiceId: string;
  cloudRenderServerUrl?: string;
  githubCloudRenderToken?: string;
  hasGithubCloudRenderToken?: boolean;
  githubCloudRenderRepo?: string;
  preferCloudRender24x7?: boolean;
  defaultRenderFps?: 30 | 60;
  defaultAspectRatio: VideoAspectRatio;
  defaultFramingMode: VideoFramingMode;
  branding: BrandingConfig;
}

export interface AutopilotConfig {
  enabled: boolean;
  timezone: "Europe/Sofia";
  scheduleTimes: string[]; // e.g. ["11:30", "16:30", "19:30"]
  videosPerSlot: number;
  autoScanBeforeRun: boolean;
  aspectRatio: VideoAspectRatio;
  framingMode: VideoFramingMode;
  ttsEngine: TtsEngineType;
  uploadPostEnabled: boolean;
  uploadPostApiKey: string;
  hasUploadPostApiKey?: boolean;
  uploadPostUser: string;
  uploadPostPlatforms: UploadPlatform[];
  postMode: UploadPostMode;
  antiSpamCooldownMinutes: number;
  completedScheduleSlots: string[];
  lastRunAt?: number;
  lastPublishAt?: number;
  lastRunStatus: "idle" | "running" | "completed" | "failed";
  lastRunMessage: string;
  totalAutopilotVideos: number;
  historyLog: AutopilotHistoryEntry[];
  serverSofiaTime?: string;
  serverSofiaDate?: string;
  nextScheduledSlotText?: string;
}

export interface ScanDiagnostics {
  startedAt: number;
  finishedAt: number;
  primaryTarget: string;
  mobileBgDirectStatus: "ok" | "geo_blocked_403" | "network_error" | "not_tried";
  mobileBgStatusDetail: string;
  activeSourceUsed: "mobile_bg" | "bazar_bg_mirror" | "isauto_official_sync" | "manual_import";
  totalCandidatesFound: number;
  totalAnalyzed: number;
  outdoorSelectedCount: number;
  indoorRejectedCount: number;
  pagesCrawled?: number;
  totalPages?: number;
  newlyImportedCount?: number;
  alreadyKnownCount?: number;
  skippedUnderTentCount?: number;
  priceChangesCount?: number;
  mode?: "watch_new" | "full_all_pages";
}

export interface ScreenedListingRecord {
  externalId: string;
  sourceUrl: string;
  title: string;
  heroImgUrl?: string;
  heroPhotoKey?: string;
  galleryFingerprint?: string;
  listingDateText?: string;
  listingUpdatedAt?: number;
  detailCheckedAt?: number;
  isNoTent: boolean;
  category: string;
  margin: number;
  confidence: number;
  reasonBg: string;
  imported: boolean;
  pageNumber?: number;
  screenedAt: number;
}

export interface CatalogWatcherEvent {
  id: string;
  timestamp: number;
  sofiaTime: string;
  type: "cycle_start" | "imported" | "price_changed" | "skipped_tent" | "cycle_done" | "error";
  message: string;
  carId?: string;
  carTitle?: string;
  pageNumber?: number;
}

export interface CatalogWatcherConfig {
  enabled: boolean;
  intervalMinutes: number;
  strictNoTentOnly: boolean;
  scanAllPages: boolean;
  useGeminiTieBreaker: boolean;
}

export interface CatalogWatcherState extends CatalogWatcherConfig {
  running: boolean;
  currentPage: number;
  totalPages: number;
  progress: number;
  message: string;
  lastCheckedAt?: number;
  lastCheckedSofia?: string;
  nextCheckAt?: number;
  nextCheckSofia?: string;
  totalScreenedCached: number;
  totalNoTentKnown: number;
  totalUnderTentSkipped: number;
  lastRunNewImported: number;
  lastRunSkippedTent: number;
  lastRunPagesCrawled: number;
  recentEvents: CatalogWatcherEvent[];
}

