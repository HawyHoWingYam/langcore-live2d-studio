import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Eye,
  EyeOff,
  Lock,
  Maximize2,
  Music2,
  PictureInPicture2,
  Redo2,
  RotateCcw,
  Sparkles,
  SquareDashedMousePointer,
  Undo2,
  Unlock,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  createDefaultParams,
  createDefaultTrackingConfig,
  EXPRESSION_PRESETS,
  mergeTrackingConfig,
  resolveExpressionParams,
  type CharacterId,
  type FaceTrackingConfig,
  type HoloCardSettings,
  type IPhoneBridgeStatus,
  type ParamGroupId,
  type ParamId,
  type ParamValues,
  type PhysicsConfig,
  type PhysicsExternalForce,
  type RenderOptions,
  type RigCapabilities,
  type RigManifest,
  type SharedStudioControl,
  type TrackingMode,
  type TrackingSource,
  type TrackingTelemetry,
  type VowelPreset,
} from './types/live2d';
import {
  CHARACTER_PACKS,
  DEFAULT_CHARACTER_ID,
  findCharacterPack,
  getCharacterPack,
  getNextCharacterId,
  registerRemoteCharacterPacks,
  resolvePackCopy,
  resolvePropLabel,
  unregisterRemoteCharacterPacks,
} from './characters/registry';
import { parseRigManifest } from './characters/parseRig';
import { countWornOutfitAccessories, resolveOutfitAccessoryIds } from './characters/outfitAccessories';
import {
  closeMiniStageWindow,
  isDocumentPipSupported,
  openMiniStageWindow,
  shouldShowMiniStageButton,
  syncMiniStageTheme,
} from './bridge/miniStagePip';
import { Live2DPhysicsEngine } from './engine/physics';
import { Live2DWebGLRenderer } from './engine/webglRenderer';
import { AudioLipSyncAnalyzer } from './engine/faceTracker';
import { FullBodyMocapTracker } from './engine/fullBodyMocap';
import { resolvePartVisibilityWithRules } from './engine/gestureStateMachine';
import { DeviceGyroTracker } from './engine/gyroTracker';
import { IPhoneVtsTracker } from './engine/iphoneTracker';
import {
  evaluateIphoneStatusAutoMode,
  planTrackingSourceSwitch,
  readPrivacyWarnDismissed,
  resolveEffectiveTrackingSource,
  resolveInitialTrackingSource,
  resolveWebcamUiActive,
  restorePrivacyModeConfig,
  shouldPromptBeforeDisablingPrivacy,
  shouldResetTelemetryOnModeChange,
  shouldRestorePrivacyOnModeChange,
  writePrivacyWarnDismissed,
} from './engine/trackingSourceState';
import { getSpeechEngine, type MouthShape } from './engine/speech';
import { AgentDriverEngine } from './engine/agentDriver';
import { DesktopModeCapsule, TopToolbar } from './components/TopToolbar';
import type { HoloCardFrameInput } from './components/HoloCardStage';

// Loaded on demand so the WebGL2 Holo Card showcase, procedural textures, and offline exporter
// add zero bytes to the initial Studio bundle.
const LazyHoloCardStage = lazy(() =>
  import('./components/HoloCardStage').then((m) => ({ default: m.HoloCardStage }))
);
import type { MusicChoice } from './components/OptionMenu';
import { TrackingDock } from './components/TrackingDock';
import { InspectorPanel, type InspectorTab } from './components/InspectorPanel';
import { MiniStagePipView } from './components/MiniStagePipView';
import { MobileStudioChrome, type MobileSheetId } from './components/MobileStudioChrome';
import { WorkshopShelf } from './components/WorkshopShelf';
import { CommandPalette } from './components/CommandPalette';
import { CubismExportDialog, type CubismExportSummary } from './components/CubismExportDialog';
import { PrivacyConfirmDialog } from './components/PrivacyConfirmDialog';
import { CUBISM_EXPORT_COPY } from './export/cubismPrompt';
import { ShortcutHelpModal } from './components/ShortcutHelpModal';
import { REGION_FEEDBACK_COPY, RegionFeedback } from './components/RegionFeedback';
import { StudioTour, TOUR_DONE_KEY } from './components/StudioTour';
import { filterParamDefinitionsForCapabilities } from './components/studioPanelModel';
import { useStudioExtras } from './components/studioI18nExtras';
import { useI18n } from './i18n/translations';
import { QQLogoIcon, QQ_GROUP_URL, useOnlineCount } from './components/BrandLinkWithGuide';
import { useSafariBleed } from './hooks/useSafariBleed';
import {
  applyActorView,
  applyLookShift,
  createSoloCast,
  decodeCast,
  encodeCast,
  loadStoredCast,
  mirrorParams,
  storeCast,
  type StageCast,
} from './stage/cast';
import { GuestActorCanvas } from './stage/GuestActorCanvas';
import type { GuestRuntimeRegistry } from './stage/guestRuntime';
import { StageCastPanel } from './stage/StageCastPanel';
import { addGuest } from './stage/cast';
import { evaluateAgentKeyframes, getKeyframesDurationSec } from './engine/agentTimeline';
import type { AgentKeyframe } from './types/agentDriver';
import {
  ACCESSORY_REPO_STORAGE_KEY,
  filterLoadableAccessories,
  parseGitHubRepoSpec,
  probeImageDimensions,
  resolveRepoAccessoryName,
} from './accessories/githubAccessoryRepo';
import { ACCESSORY_COPY } from './accessories/accessoryI18n';
import {
  MAX_WORN_ACCESSORIES,
  WORN_STORAGE_KEY,
  accessoryPartGeometry,
  accessoryPartId,
  augmentRigManifest,
  parseWorn,
  serializeWorn,
  wearAccessory,
  type WornAccessory,
} from './accessories/userAccessories';
import { ExtensionHubPanel } from './packages/ExtensionHubPanel';
import {
  fetchGitHubPackage,
  fetchSandboxPluginSource,
  parsePackageSpecList,
} from './packages/githubPackageRepo';
import {
  PACKAGE_LIMITS,
  type DeclarativeExpressionPreset,
  type DeclarativeMotionPreset,
  type DeclarativeStageTheme,
  type LoadedGitHubPackage,
  type LoadedSandboxPlugin,
} from './packages/packageProtocol';
import { PluginConsentModal } from './plugins/PluginConsentModal';
import { PluginWidgetDock, type ActiveSandboxPluginInstance } from './plugins/PluginWidgetDock';
import { ACCESSORY_LIMITS } from './accessories/accessoryProtocol';
import { STAGE_COPY } from './stage/stageI18n';
import { PetBridgeSocket, fetchPetStatus, requestClosePet, requestOpenPet, requestPetCommand, UNAVAILABLE_PET_STATUS } from './bridge/petBridgeClient';
import type { PetBridgeMessage, PetCommandAction, PetRuntimeStatus, PetSyncState } from './types/petBridge';

const IDLE_TELEMETRY: TrackingTelemetry = {
  active: false,
  fps: 0,
  faceDetected: false,
  confidence: 0,
  headYaw: 0,
  headPitch: 0,
  headRoll: 0,
  jawOpen: 0,
  eyeBlinkL: 0,
  eyeBlinkR: 0,
};

const INITIAL_IPHONE_STATUS: IPhoneBridgeStatus = {
  connected: false,
  receiving: false,
  iphoneIp: '',
  iphonePort: 21412,
  listenPort: 11125,
  pps: 0,
  pcIps: [],
  lastError: null,
};

const EMPTY_CAPABILITIES: RigCapabilities = {
  ledGlow: false,
  whaleTail: false,
  headFins: false,
  catEars: false,
  starryEyes: false,
  bust: false,
  necklessMascot: false,
  altExpressions: false,
};

const DEFAULT_PHYSICS_CONFIG: PhysicsConfig = {
  enabled: true,
  hairStiffness: 1.0,
  hairDamping: 0.72,
  eyeJellyIntensity: 1.15,
  clothIntensity: 1.15,
  earBounce: 1.1,
  bustIntensity: 1.0,
  bustSoftness: 1.0,
  breathEnabled: true,
  breathSpeed: 1.0,
  breathAmp: 1.0,
  autoBlink: true,
  blinkInterval: 3.4,
  ledPulse: true,
};

const IPHONE_IP_STORAGE_KEY = 'live2d-studio-iphone-ip';
const TRACKING_SOURCE_STORAGE_KEY = 'live2d-studio-tracking-source';
const MAX_HISTORY = 30;

const speechEngine = getSpeechEngine();
const speechMouth: MouthShape = { open: 0, form: 0.25, funnel: 0, pucker: 0 };
const petSpeechMouth: MouthShape = { open: 0, form: 0.25, funnel: 0, pucker: 0 };

interface HistorySnapshot {
  label: string;
  params: ParamValues;
  activeExpressionId: string;
  activeVowelId: VowelPreset['id'] | null;
  partStates: Record<string, { visible: boolean; opacity: number }>;
  physicsConfig: PhysicsConfig;
}

interface ToastState {
  id: number;
  message: string;
  canUndo?: boolean;
}

const UNINIT = Symbol('uninitialized');
function useLazyRef<T>(factory: () => T): React.MutableRefObject<T> {
  const ref = useRef<T | typeof UNINIT>(UNINIT);
  if (ref.current === UNINIT) {
    ref.current = factory();
  }
  return ref as React.MutableRefObject<T>;
}

const MUSIC_CONSENT_KEY = 'live2d-studio-bgm-consent';

function readMusicConsent(): 'on' | 'off' | null {
  try {
    const value = window.localStorage.getItem(MUSIC_CONSENT_KEY);
    return value === 'on' || value === 'off' ? value : null;
  } catch {
    return null;
  }
}

function writeMusicConsent(value: 'on' | 'off'): void {
  try {
    window.localStorage.setItem(MUSIC_CONSENT_KEY, value);
  } catch {
    // ignore
  }
}

const QQ_SUPPORT_KEY = 'live2d-studio-qq-support-seen';

function readQqSupportSeen(): boolean {
  try {
    return window.localStorage.getItem(QQ_SUPPORT_KEY) === '1';
  } catch {
    return false;
  }
}

function writeQqSupportSeen(): void {
  try {
    window.localStorage.setItem(QQ_SUPPORT_KEY, '1');
  } catch {
    // ignore
  }
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function getIsMobileViewport(): boolean {
  if (typeof window === 'undefined') return false;
  return window.innerWidth < 1024;
}

const DESKTOP_STAGE = { zoom: 0.88, panY: -0.06 };
const MOBILE_STAGE = { zoom: 1.92, panY: 0.04 };
/** Stage zoom a phone falls back to when a second character joins the stage. */
const MOBILE_CAST_ZOOM = 1.05;

function isLocalBridgeHost(): boolean {
  if (typeof window === 'undefined') return false;
  const host = window.location.hostname;
  return (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '::1' ||
    host.startsWith('192.168.') ||
    host.startsWith('10.') ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host)
  );
}

function clonePartStates(
  src: Record<string, { visible: boolean; opacity: number }>
): Record<string, { visible: boolean; opacity: number }> {
  const out: Record<string, { visible: boolean; opacity: number }> = {};
  for (const [k, v] of Object.entries(src)) {
    out[k] = { visible: v.visible, opacity: v.opacity };
  }
  return out;
}

const MIN_ZOOM = 0.55;
// No practical ceiling: 50x is only a guard against runaway wheel input and float precision loss.
const MAX_ZOOM = 50;
const ZOOM_BUTTON_STEP = 1.15;

// Pan lives in clip space while the model spans roughly +-zoom there, so the
// reachable range has to grow with zoom or the edges (face, feet) can never be
// dragged to the middle of the stage once zoomed in.
function panLimitFor(zoom: number): number {
  return Math.max(0.85, zoom);
}

function clampPan(value: number, zoom: number): number {
  const limit = panLimitFor(zoom);
  return Math.max(-limit, Math.min(limit, value));
}

function clampZoom(zoom: number): number {
  return Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, zoom));
}

// Zoom around the stage center: whatever sits in the middle stays there.
function zoomView<T extends { zoom: number; panX: number; panY: number }>(prev: T, rawZoom: number): T {
  const zoom = clampZoom(rawZoom);
  const k = zoom / prev.zoom;
  return {
    ...prev,
    zoom,
    panX: clampPan(prev.panX * k, zoom),
    panY: clampPan(prev.panY * k, zoom),
  };
}

// Zoom around a point given in clip space (-1..1, y up): the model point under it stays under it.
function zoomViewAt<T extends { zoom: number; panX: number; panY: number }>(
  prev: T,
  rawZoom: number,
  focusX: number,
  focusY: number
): T {
  const zoom = clampZoom(rawZoom);
  const k = zoom / prev.zoom;
  return {
    ...prev,
    zoom,
    panX: clampPan(focusX - (focusX - prev.panX) * k, zoom),
    panY: clampPan(focusY - (focusY - prev.panY) * k, zoom),
  };
}

// Client pixels -> clip space of the stage canvas.
function clientToClip(el: Element | null, clientX: number, clientY: number): [number, number] {
  const r = el?.getBoundingClientRect();
  if (!r || r.width <= 0 || r.height <= 0) return [0, 0];
  return [((clientX - r.left) / r.width) * 2 - 1, -(((clientY - r.top) / r.height) * 2 - 1)];
}

function parseInitialQuery() {
  if (typeof window === 'undefined') {
    return {
      obsMode: false,
      charId: DEFAULT_CHARACTER_ID,
      mode: 'cursor' as TrackingMode,
      source: null as TrackingSource | null,
      zoom: null as number | null,
      panX: null as number | null,
      panY: null as number | null,
      backgroundStyle: null as RenderOptions['backgroundStyle'] | null,
      cast: null as StageCast | null,
      accessoriesRepo: null as string | null,
      packageRepos: [] as string[],
      rawCharParam: null as string | null,
      holoCard: false,
    };
  }
  const sp = new URLSearchParams(window.location.search);
  const obsMode = sp.get('obs') === '1' || sp.get('obs') === 'true';
  const holoCard =
    !obsMode && (sp.get('card') === '1' || sp.get('card') === 'true' || sp.get('holo') === '1');
  const rawCharParam = sp.get('char') ?? sp.get('character');
  const matchedPack = findCharacterPack(rawCharParam ?? undefined);
  const charId = matchedPack ? matchedPack.id : DEFAULT_CHARACTER_ID;
  const modeRaw = sp.get('mode');
  const mode: TrackingMode =
    modeRaw === 'demo' || modeRaw === 'webcam' || modeRaw === 'manual' || modeRaw === 'cursor'
      ? modeRaw
      : obsMode
        ? 'webcam'
        : 'cursor';
  const sourceRaw = sp.get('source');
  const source: TrackingSource | null =
    sourceRaw === 'webcam' ? 'webcam' : sourceRaw === 'iphone' ? 'iphone' : null;
  const z = parseFloat(sp.get('zoom') ?? '');
  const px = parseFloat(sp.get('panX') ?? '');
  const py = parseFloat(sp.get('panY') ?? '');
  const bg = sp.get('bg');
  const backgroundStyle: RenderOptions['backgroundStyle'] | null =
    bg === 'dark' || bg === 'transparent' || bg === 'chroma' || bg === 'studio' ? bg : null;
  return {
    obsMode,
    charId,
    mode,
    source,
    zoom: Number.isFinite(z) ? clampZoom(z) : null,
    panX: Number.isFinite(px) ? clampPan(px, Number.isFinite(z) ? clampZoom(z) : 1) : null,
    panY: Number.isFinite(py) ? clampPan(py, Number.isFinite(z) ? clampZoom(z) : 1) : null,
    backgroundStyle,
    cast: decodeCast(sp.get('cast')),
    accessoriesRepo: parseGitHubRepoSpec(sp.get('accessories'))?.spec ?? null,
    packageRepos: parsePackageSpecList(sp.get('pkg')).map((r) => r.spec),
    rawCharParam,
    holoCard,
  };
}

function loadStoredWornAccessories(): WornAccessory[] {
  try {
    return parseWorn(window.localStorage.getItem(WORN_STORAGE_KEY));
  } catch {
    return [];
  }
}

/** Pushes each worn accessory's current position / size to the renderer without reloading the rig. */
function applyAccessoryGeometry(
  renderer: Live2DWebGLRenderer,
  base: RigManifest,
  worn: readonly WornAccessory[]
): void {
  for (const item of worn) {
    const { bounds, pivot } = accessoryPartGeometry(base, item);
    renderer.updatePartGeometry(accessoryPartId(item.anchor, item.key), bounds, pivot);
  }
}

export function App() {
  const { locale, t } = useI18n();
  const onlineCount = useOnlineCount();
  const onlineLabel = onlineCount == null ? null : t.onlineCount.replace('{n}', String(onlineCount));
  const extras = useStudioExtras(locale);
  const initialQueryRef = useLazyRef(parseInitialQuery);
  const isObsMode = initialQueryRef.current.obsMode;
  const initialMusicConsent = useLazyRef(readMusicConsent);
  const [musicChoice, setMusicChoice] = useState<MusicChoice>(
    initialMusicConsent.current === 'on' ? 'default' : 'off',
  );
  const [musicPromptOpen, setMusicPromptOpen] = useState(
    !isObsMode && initialMusicConsent.current == null,
  );
  const [tourOpen, setTourOpen] = useState(false);
  const [qqSupportOpen, setQqSupportOpen] = useState(false);
  const [customMusicUrl, setCustomMusicUrl] = useState<string | null>(null);
  const musicChoiceRef = useRef<MusicChoice>(initialMusicConsent.current === 'on' ? 'default' : 'off');
  const musicFileRef = useRef<HTMLInputElement>(null);
  const musicObjectUrlRef = useRef<string | null>(null);
  const bgmRef = useRef<HTMLAudioElement | null>(null);
  musicChoiceRef.current = musicChoice;

  // Session state machine: targetCharacterId is the requested pack; shownCharacterId tracks loaded rig
  const [targetCharacterId, setTargetCharacterId] = useState<CharacterId>(
    initialQueryRef.current.charId
  );
  const [shownCharacterId, setShownCharacterId] = useState<CharacterId | null>(null);
  const [contextRestoreTick, setContextRestoreTick] = useState(0);

  const [isMobile, setIsMobile] = useState<boolean>(getIsMobileViewport);
  const safariBleed = useSafariBleed(isMobile && !isObsMode);
  const [mobileSheet, setMobileSheet] = useState<MobileSheetId>(null);
  const [inspectorOpen, setInspectorOpen] = useState<boolean>(true);
  const [chromeHidden, setChromeHidden] = useState(false);
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>('params');
  const [commandPaletteOpen, setCommandPaletteOpen] = useState<boolean>(false);
  const [shortcutsOpen, setShortcutsOpen] = useState<boolean>(false);
  const [privacyConfirmOpen, setPrivacyConfirmOpen] = useState<boolean>(false);
  const [theme, setTheme] = useState<'light' | 'dark'>('light');
  const [manifest, setManifest] = useState<RigManifest | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [trackingMode, setTrackingMode] = useState<TrackingMode>(initialQueryRef.current.mode);
  const [trackingSource, setTrackingSource] = useState<TrackingSource>(() => {
    let savedSource: string | null = null;
    try {
      savedSource = window.localStorage.getItem(TRACKING_SOURCE_STORAGE_KEY);
    } catch {
      // ignore storage errors
    }
    return resolveInitialTrackingSource({
      querySource: initialQueryRef.current.source,
      obsMode: initialQueryRef.current.obsMode,
      isMobile: getIsMobileViewport(),
      savedSource,
    });
  });
  const [webcamRunning, setWebcamRunning] = useState<boolean>(false);
  const [mockTrackingActive, setMockTrackingActive] = useState<boolean>(false);
  const [iphoneBridgeAvailable, setIphoneBridgeAvailable] = useState<boolean | null>(null);
  const [iphoneStatus, setIphoneStatus] = useState<IPhoneBridgeStatus>(INITIAL_IPHONE_STATUS);
  const [iphoneIpInput, setIphoneIpInput] = useState<string>(() => {
    try {
      return window.localStorage.getItem(IPHONE_IP_STORAGE_KEY) ?? '';
    } catch {
      return '';
    }
  });
  const [iphonePortInput, setIphonePortInput] = useState<string>('21412');
  const [iphoneConnecting, setIphoneConnecting] = useState<boolean>(false);
  const [activeExpressionId, setActiveExpressionId] = useState<string>('default');
  const [activeVowelId, setActiveVowelId] = useState<VowelPreset['id'] | null>('REST');
  const [renderOptions, setRenderOptions] = useState<RenderOptions>(() => ({
    showMeshWireframe: false,
    showPivots: false,
    showBounds: false,
    backgroundStyle: initialQueryRef.current.obsMode
      ? 'transparent'
      : initialQueryRef.current.backgroundStyle ?? 'studio',
    zoom: initialQueryRef.current.zoom ?? (getIsMobileViewport() ? MOBILE_STAGE.zoom : DESKTOP_STAGE.zoom),
    panX: initialQueryRef.current.panX ?? 0,
    panY: initialQueryRef.current.panY ?? (getIsMobileViewport() ? MOBILE_STAGE.panY : DESKTOP_STAGE.panY),
  }));

  const [physicsConfig, setPhysicsConfig] = useState<PhysicsConfig>(() => ({
    ...DEFAULT_PHYSICS_CONFIG,
  }));

  const [trackingConfig, setTrackingConfig] = useState<FaceTrackingConfig>(() =>
    createDefaultTrackingConfig()
  );

  const [partStates, setPartStates] = useState<Record<string, { visible: boolean; opacity: number }>>({});
  const [uiParams, setUiParams] = useState<ParamValues>(() => createDefaultParams());
  const [cameraStarting, setCameraStarting] = useState(false);
  const [gyroActive, setGyroActive] = useState(false);
  const [audioActive, setAudioActive] = useState(false);
  const [toast, setToast] = useState<ToastState | null>(null);
  const [historyMeta, setHistoryMeta] = useState({ canUndo: false, canRedo: false });
  const [telemetry, setTelemetry] = useState<TrackingTelemetry>(IDLE_TELEMETRY);
  const [petStatus, setPetStatus] = useState<PetRuntimeStatus>(UNAVAILABLE_PET_STATUS);
  const [petBridgeChecked, setPetBridgeChecked] = useState(false);
  const [petBusy, setPetBusy] = useState(false);
  const [pipSupported] = useState<boolean>(() => isDocumentPipSupported());
  const [pipWindow, setPipWindow] = useState<Window | null>(null);
  const [miniStageBusy, setMiniStageBusy] = useState(false);
  const [holoCardOpen, setHoloCardOpen] = useState<boolean>(() => initialQueryRef.current.holoCard);
  const [holoCardSettings, setHoloCardSettings] = useState<HoloCardSettings>(() => ({
    displayMode: 'flat',
    depth: 0,
    thickness: 28,
    contourGlow: 0.45,
    foilPower: 1.0,
    bgPreset: 'prism_cosmos',
    frameStyle: 'none',
    subjectMode: 'live2d',
    freezeSubject: true,
    immersive: false,
  }));

  const stageRef = useRef<HTMLElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const pipVideoRef = useRef<HTMLVideoElement | null>(null);
  const overlayCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const pipWindowRef = useRef<Window | null>(null);
  pipWindowRef.current = pipWindow;
  const miniStageOpen = pipWindow !== null;
  const miniStageOpenRef = useRef(miniStageOpen);
  miniStageOpenRef.current = miniStageOpen;
  const miniStageRenderRef = useRef<((params: ParamValues) => void) | null>(null);
  const miniStageCleanupRef = useRef<(() => void) | null>(null);
  const holoCardOpenRef = useRef(holoCardOpen);
  holoCardOpenRef.current = holoCardOpen;
  const holoCardRenderRef = useRef<((input: HoloCardFrameInput) => void) | null>(null);

  const rendererRef = useRef<Live2DWebGLRenderer | null>(null);

  // Stage cast: the main character plus guest characters sharing the stage (see src/stage/cast.ts).
  // A cast in the URL wins (share links, OBS browser sources); OBS never reads local storage.
  const [stageCast, setStageCast] = useState<StageCast>(
    () =>
      initialQueryRef.current.cast ??
      (initialQueryRef.current.obsMode ? null : loadStoredCast()) ??
      createSoloCast()
  );
  const stageCastRef = useRef(stageCast);
  stageCastRef.current = stageCast;
  const [castPanelOpen, setCastPanelOpen] = useState(false);
  const [accessoryPanelOpen, setAccessoryPanelOpen] = useState(false);
  const [activeAccessoryRepo, setActiveAccessoryRepo] = useState<string>(() => {
    if (initialQueryRef.current.accessoriesRepo) return initialQueryRef.current.accessoriesRepo;
    try {
      const saved = window.localStorage.getItem(ACCESSORY_REPO_STORAGE_KEY);
      return parseGitHubRepoSpec(saved)?.spec ?? '';
    } catch {
      return '';
    }
  });
  const [wornAccessories, setWornAccessories] = useState<WornAccessory[]>(loadStoredWornAccessories);
  const wornAccessoriesRef = useRef(wornAccessories);
  wornAccessoriesRef.current = wornAccessories;
  const [loadedPackages, setLoadedPackages] = useState<LoadedGitHubPackage[]>([]);
  const [loadingPackage, setLoadingPackage] = useState(false);
  const [packageError, setPackageError] = useState<string | null>(null);
  const [activeStageTheme, setActiveStageTheme] = useState<DeclarativeStageTheme | null>(null);
  const [activeMotionKey, setActiveMotionKey] = useState<string | null>(null);
  const activePluginMotionRef = useRef<{
    key: string;
    keyframes: AgentKeyframe[];
    durationSec: number;
    loop: boolean;
    elapsed: number;
  } | null>(null);
  const sandboxParamOverridesRef = useRef<Map<string, Partial<Record<ParamId, number>>>>(new Map());
  const [pendingConsentPlugin, setPendingConsentPlugin] = useState<LoadedSandboxPlugin | null>(null);
  const [activeSandboxPlugins, setActiveSandboxPlugins] = useState<ActiveSandboxPluginInstance[]>([]);
  /** The rig exactly as authored; `manifest` is this plus the user's worn accessories. */
  const baseManifestRef = useRef<RigManifest | null>(null);
  const manifestRef = useRef(manifest);
  manifestRef.current = manifest;
  const accessoryCopyRef = useRef(ACCESSORY_COPY[locale]);
  accessoryCopyRef.current = ACCESSORY_COPY[locale];
  const wornBlobUrlsRef = useRef<Set<string>>(new Set());
  const guestRuntimesRef = useLazyRef<GuestRuntimeRegistry>(() => new Map());
  const mainHeldParamsRef = useLazyRef(createDefaultParams);
  const mainScratchParamsRef = useLazyRef(createDefaultParams);
  const mainViewRef = useLazyRef<RenderOptions>(() => ({
    showMeshWireframe: false,
    showPivots: false,
    showBounds: false,
    backgroundStyle: 'studio',
    zoom: 1,
    panX: 0,
    panY: 0,
  }));
  const stageViewRef = useLazyRef<RenderOptions>(() => ({
    showMeshWireframe: false,
    showPivots: false,
    showBounds: false,
    backgroundStyle: 'studio',
    zoom: 1,
    panX: 0,
    panY: 0,
  }));
  useEffect(() => {
    if (!isObsMode) storeCast(stageCast);
  }, [isObsMode, stageCast]);
  // Phones open on a face close-up; pull back once so a newly formed cast fits the frame.
  const castGuestCount = stageCast.guests.length;
  // A share link that states its own zoom keeps it.
  const prevCastGuestCountRef = useRef(initialQueryRef.current.zoom !== null ? castGuestCount : 0);
  useEffect(() => {
    const prev = prevCastGuestCountRef.current;
    prevCastGuestCountRef.current = castGuestCount;
    if (prev !== 0 || castGuestCount === 0 || isObsMode || !getIsMobileViewport()) return;
    setRenderOptions((opts) =>
      opts.zoom > MOBILE_CAST_ZOOM ? { ...opts, zoom: MOBILE_CAST_ZOOM, panX: 0, panY: 0 } : opts
    );
  }, [castGuestCount, isObsMode]);
  const [regionFeedbackOpen, setRegionFeedbackOpen] = useState(false);
  const closeRegionFeedback = useCallback(() => setRegionFeedbackOpen(false), []);
  const regionFeedbackOpenRef = useRef(false);
  const [regionFeedbackCount, setRegionFeedbackCount] = useState(0);
  const physicsRef = useLazyRef(() => new Live2DPhysicsEngine());
  const trackerRef = useLazyRef(() => new FullBodyMocapTracker());
  const mocapStreamAccumRef = useRef<number>(0);
  const hatTipPulseRef = useRef<number>(0);
  const availablePartsSetRef = useRef<Set<string>>(new Set());
  const gyroTrackerRef = useLazyRef(() => new DeviceGyroTracker());
  const gyroStartSeqRef = useRef(0);
  const iphoneTrackerRef = useLazyRef(() => new IPhoneVtsTracker());
  const syncedControlRef = useRef<SharedStudioControl | null>(null);
  const lastAppliedCalibrateSeqRef = useRef<number>(0);
  const cameraStartRef = useRef<Promise<void> | null>(null);
  const audioRef = useLazyRef(() => new AudioLipSyncAnalyzer());
  const petSocketRef = useRef<PetBridgeSocket | null>(null);
  const agentDriverRef = useRef<AgentDriverEngine | null>(null);

  const manualParamsRef = useLazyRef(createDefaultParams);
  const workingParamsRef = useLazyRef(createDefaultParams);
  const targetExprRef = useRef<Partial<ParamValues> | null>(null);
  const liveParamsRef = useLazyRef(createDefaultParams);
  const cursorTargetRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  useEffect(() => {
    regionFeedbackOpenRef.current = regionFeedbackOpen;
    // Face front while annotating, so the box lines up with the parts' rest positions.
    if (regionFeedbackOpen) cursorTargetRef.current = { x: 0, y: 0 };
  }, [regionFeedbackOpen]);
  const cursorSmoothRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const isDraggingRef = useRef(false);
  const dragStartRef = useRef({ x: 0, y: 0, panX: 0, panY: 0 });
  const touchGestureRef = useRef<{
    mode: 'none' | 'single' | 'pinch';
    startX: number;
    startY: number;
    startPanX: number;
    startPanY: number;
    startDist: number;
    startZoom: number;
    lastTapTime: number;
  }>({
    mode: 'none',
    startX: 0,
    startY: 0,
    startPanX: 0,
    startPanY: 0,
    startDist: 1,
    startZoom: 1,
    lastTapTime: 0,
  });

  const sheetAutoOffsetRef = useRef({ panY: 0, zoomAdd: 0 });
  const mockTrackingRef = useRef<{
    enabled: boolean;
    params: Partial<ParamValues>;
    telemetry: TrackingTelemetry;
    landmarks: Array<{ x: number; y: number; z: number }>;
  } | null>(null);

  const undoStackRef = useRef<HistorySnapshot[]>([]);
  const redoStackRef = useRef<HistorySnapshot[]>([]);
  const toastTimerRef = useRef<number | undefined>(undefined);
  const toastIdRef = useRef(0);

  const isMobileRef = useRef(isMobile);
  isMobileRef.current = isMobile;
  const mobileSheetRef = useRef(mobileSheet);
  mobileSheetRef.current = mobileSheet;
  const trackingModeRef = useRef(trackingMode);
  trackingModeRef.current = trackingMode;
  const targetCharacterIdRef = useRef(targetCharacterId);
  targetCharacterIdRef.current = targetCharacterId;
  const trackingSourceRef = useRef(trackingSource);
  trackingSourceRef.current = trackingSource;
  const telemetryActiveRef = useRef(telemetry.active);
  telemetryActiveRef.current = telemetry.active;
  const iphoneStatusRef = useRef(iphoneStatus);
  iphoneStatusRef.current = iphoneStatus;
  const physicsConfigRef = useRef(physicsConfig);
  physicsConfigRef.current = physicsConfig;
  const trackingConfigRef = useRef(trackingConfig);
  trackingConfigRef.current = trackingConfig;
  const renderOptionsRef = useRef(renderOptions);
  renderOptionsRef.current = renderOptions;
  const audioActiveRef = useRef(audioActive);
  audioActiveRef.current = audioActive;
  const petStatusRef = useRef(petStatus);
  petStatusRef.current = petStatus;
  const petOpenRef = useRef(petStatus.open);
  petOpenRef.current = petStatus.open;
  const suppressNextCharSyncRef = useRef(false);
  const prevPetOpenForSyncRef = useRef(false);
  const partStatesRef = useRef(partStates);
  partStatesRef.current = partStates;
  const autoHiddenPartsRef = useRef<Set<string>>(new Set());
  const activeExpressionRef = useRef(activeExpressionId);
  activeExpressionRef.current = activeExpressionId;
  const activeVowelRef = useRef(activeVowelId);
  activeVowelRef.current = activeVowelId;

  const activePack = useMemo(() => getCharacterPack(targetCharacterId), [targetCharacterId]);
  const activeCopy = useMemo(() => resolvePackCopy(activePack, locale), [activePack, locale]);
  const capabilities = manifest?.capabilities ?? EMPTY_CAPABILITIES;
  const outfitAccessoryIds = useMemo(
    () => (manifest ? resolveOutfitAccessoryIds(manifest, activePack.props.map((p) => p.id)) : []),
    [activePack.props, manifest]
  );
  const isInitialLoading = shownCharacterId === null && loadError === null;
  const isSwitchingCharacter = shownCharacterId !== null && targetCharacterId !== shownCharacterId;
  const effectiveTrackingSource = resolveEffectiveTrackingSource({
    trackingSource,
    isMobile,
    isObsMode,
  });
  const webcamActive = resolveWebcamUiActive({
    petOpen: petStatus.open,
    petWebcamActive: petStatus.webcamActive,
    webcamRunning,
    mockTrackingActive,
  });

  const showToast = useCallback((message: string, opts?: { canUndo?: boolean }) => {
    window.clearTimeout(toastTimerRef.current);
    const id = ++toastIdRef.current;
    setToast({ id, message, canUndo: opts?.canUndo });
    toastTimerRef.current = window.setTimeout(() => {
      setToast((cur) => (cur?.id === id ? null : cur));
    }, opts?.canUndo ? 4200 : 2400);
  }, []);

  const pushSharedControl = useCallback(
    (patch: Partial<SharedStudioControl>) => {
      if (isObsMode) return;
      void iphoneTrackerRef.current.pushControl(patch);
    },
    [iphoneTrackerRef, isObsMode]
  );

  const applyTrackingConfigPatch = useCallback(
    (patch: Partial<FaceTrackingConfig>) => {
      const next = mergeTrackingConfig(trackingConfigRef.current, patch);
      trackingConfigRef.current = next;
      setTrackingConfig(next);
      pushSharedControl({ trackingConfig: next });
    },
    [pushSharedControl]
  );

  const restorePrivacyMode = useCallback(() => {
    setPrivacyConfirmOpen(false);
    const cur = trackingConfigRef.current;
    const next = restorePrivacyModeConfig(cur);
    if (next === cur) return;
    trackingConfigRef.current = next;
    setTrackingConfig(next);
    pushSharedControl({ trackingConfig: next });
  }, [pushSharedControl]);

  const syncHistoryMeta = useCallback(() => {
    setHistoryMeta({
      canUndo: undoStackRef.current.length > 0,
      canRedo: redoStackRef.current.length > 0,
    });
  }, []);

  const captureHistorySnapshot = useCallback((label: string): HistorySnapshot => {
    return {
      label,
      params: { ...manualParamsRef.current },
      activeExpressionId: activeExpressionRef.current,
      activeVowelId: activeVowelRef.current,
      partStates: clonePartStates(partStatesRef.current),
      physicsConfig: { ...physicsConfigRef.current },
    };
  }, [manualParamsRef]);

  const pushHistory = useCallback(
    (label: string) => {
      undoStackRef.current.push(captureHistorySnapshot(label));
      if (undoStackRef.current.length > MAX_HISTORY) {
        undoStackRef.current.shift();
      }
      redoStackRef.current = [];
      syncHistoryMeta();
    },
    [captureHistorySnapshot, syncHistoryMeta]
  );

  const applyHistorySnapshot = useCallback((snap: HistorySnapshot) => {
    targetExprRef.current = null;
    manualParamsRef.current = { ...snap.params };
    setUiParams({ ...snap.params });
    setActiveExpressionId(snap.activeExpressionId);
    setActiveVowelId(snap.activeVowelId);
    const restoredParts = clonePartStates(snap.partStates);
    partStatesRef.current = restoredParts;
    autoHiddenPartsRef.current.clear();
    setPartStates(restoredParts);
    setPhysicsConfig({ ...snap.physicsConfig });
  }, [manualParamsRef]);

  const handleUndo = useCallback(() => {
    const prev = undoStackRef.current.pop();
    if (!prev) {
      showToast(t.nothingToUndo);
      return;
    }
    redoStackRef.current.push(captureHistorySnapshot(prev.label));
    applyHistorySnapshot(prev);
    syncHistoryMeta();
    showToast(`${t.toastUndone}: ${prev.label}`);
  }, [applyHistorySnapshot, captureHistorySnapshot, showToast, syncHistoryMeta, t.nothingToUndo, t.toastUndone]);

  const handleRedo = useCallback(() => {
    const next = redoStackRef.current.pop();
    if (!next) {
      showToast(t.nothingToRedo);
      return;
    }
    undoStackRef.current.push(captureHistorySnapshot(next.label));
    applyHistorySnapshot(next);
    syncHistoryMeta();
    showToast(`${t.toastRedone}: ${next.label}`);
  }, [applyHistorySnapshot, captureHistorySnapshot, showToast, syncHistoryMeta, t.nothingToRedo, t.toastRedone]);

  const buildPetSyncState = useCallback(
    (overrides?: Partial<PetSyncState>): PetSyncState => ({
      characterId: targetCharacterId,
      characters: CHARACTER_PACKS.map((c) => ({
        id: c.id,
        name: resolvePackCopy(c, locale).name,
        rigUrl: c.rigUrl,
      })),
      trackingMode,
      activeExpressionId,
      trackingConfig,
      physicsConfig,
      partStates,
      manualParams: { ...manualParamsRef.current },
      ...overrides,
    }),
    [
      activeExpressionId,
      locale,
      manualParamsRef,
      partStates,
      physicsConfig,
      targetCharacterId,
      trackingConfig,
      trackingMode,
    ]
  );

  useEffect(() => {
    if (isObsMode) return;
    let cancelled = false;

    void fetchPetStatus().then((status) => {
      if (cancelled || !status.available) return;
      setPetStatus(status);
      if (status.open) {
        const matched = findCharacterPack(status.characterId);
        if (matched && matched.id !== targetCharacterIdRef.current) {
          suppressNextCharSyncRef.current = true;
          setTargetCharacterId(matched.id);
        }
        if (status.webcamActive) {
          setTrackingMode('webcam');
        }
      }

      const sock = new PetBridgeSocket('studio', (msg: PetBridgeMessage) => {
        if (msg.type === 'pet:status') {
          const prev = petStatusRef.current;
          setPetStatus(msg.status);
          if (prev.open && !msg.status.open) {
            setTelemetry(IDLE_TELEMETRY);
            restorePrivacyMode();
          } else if (msg.status.open && prev.webcamActive !== msg.status.webcamActive) {
            if (msg.status.webcamActive) {
              setTrackingMode('webcam');
            } else {
              setTelemetry(IDLE_TELEMETRY);
              restorePrivacyMode();
              if (trackingModeRef.current === 'webcam') {
                setTrackingMode('cursor');
              }
            }
          }
        } else if (msg.type === 'pet:character-changed') {
          const matched = findCharacterPack(msg.characterId);
          if (matched && matched.id !== targetCharacterIdRef.current) {
            suppressNextCharSyncRef.current = true;
            setTargetCharacterId(matched.id);
          }
        } else if (msg.type === 'pet:telemetry') {
          if (petOpenRef.current) {
            setTelemetry(msg.telemetry);
          }
        }
      });
      petSocketRef.current = sock;
    }).finally(() => {
      if (!cancelled) {
        setPetBridgeChecked(true);
      }
    });

    return () => {
      cancelled = true;
      petSocketRef.current?.dispose();
      petSocketRef.current = null;
    };
  }, [isObsMode, restorePrivacyMode]);

  useEffect(() => {
    const wasOpen = prevPetOpenForSyncRef.current;
    prevPetOpenForSyncRef.current = petStatus.open;
    if (!petStatus.open || !wasOpen || !petSocketRef.current) return;
    if (suppressNextCharSyncRef.current) {
      suppressNextCharSyncRef.current = false;
      return;
    }
    petSocketRef.current.send({
      type: 'state:sync',
      state: buildPetSyncState(),
    });
  }, [
    activeExpressionId,
    buildPetSyncState,
    partStates,
    petStatus.open,
    physicsConfig,
    targetCharacterId,
    trackingConfig,
    trackingMode,
  ]);

  useEffect(() => {
    if (!petStatus.open) return;
    let lastTs = performance.now();
    const timer = window.setInterval(() => {
      const now = performance.now();
      const dt = Math.min((now - lastTs) / 1000, 0.08);
      lastTs = now;
      if (speechEngine.sampleMouth(petSpeechMouth, dt)) {
        petSocketRef.current?.send({
          type: 'frame:params',
          frame: {
            source: 'speech',
            mouthOnly: true,
            params: {
              ParamMouthOpenY: petSpeechMouth.open,
              ParamMouthForm: petSpeechMouth.form,
              ParamMouthFunnel: petSpeechMouth.funnel,
              ParamMouthPucker: petSpeechMouth.pucker,
            },
            ts: Date.now(),
          },
        });
      }
    }, 33);
    return () => window.clearInterval(timer);
  }, [petStatus.open]);

  // Responsive breakpoint listener (switches cleanly between desktop >=1024px & mobile <1024px)
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 1023px)');
    const onChange = (e: MediaQueryListEvent) => {
      isMobileRef.current = e.matches;
      setIsMobile(e.matches);
      if (
        e.matches &&
        !isObsMode &&
        !petOpenRef.current &&
        !trackerRef.current.isRunning() &&
        !mockTrackingRef.current?.enabled
      ) {
        setTelemetry((prev) => (prev.error ? prev : IDLE_TELEMETRY));
        if (trackingModeRef.current === 'webcam') {
          trackingModeRef.current = 'cursor';
          setTrackingMode('cursor');
        }
      }
      setRenderOptions((p) => ({
        ...p,
        zoom: e.matches ? MOBILE_STAGE.zoom : DESKTOP_STAGE.zoom,
        panX: 0,
        panY: e.matches ? MOBILE_STAGE.panY : DESKTOP_STAGE.panY,
      }));
    };
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, [isObsMode, trackerRef]);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    document.documentElement.style.colorScheme = theme;
    const color = theme === 'dark' ? '#0e131f' : '#f4f6fb';
    document.querySelectorAll('meta[name="theme-color"]').forEach((meta) => {
      meta.setAttribute('content', color);
    });
    if (pipWindow && !pipWindow.closed) {
      syncMiniStageTheme(pipWindow, theme, document.documentElement.lang);
    }
  }, [theme, pipWindow]);

  // Keep browser document.title (and open Mini Stage title/lang) synced with active character pack & locale
  useEffect(() => {
    document.title = activeCopy.studioTitle;
    if (pipWindow && !pipWindow.closed) {
      pipWindow.document.title = `${activeCopy.studioTitle} · ${t.miniStageMode}`;
      syncMiniStageTheme(pipWindow, theme, document.documentElement.lang);
    }
  }, [activeCopy.studioTitle, pipWindow, t.miniStageMode, theme]);

  // Ensure open Mini Stage is cleanly closed if main tab reloads or unmounts
  useEffect(() => {
    const onBeforeUnload = () => {
      closeMiniStageWindow(pipWindowRef.current);
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload);
      closeMiniStageWindow(pipWindowRef.current);
    };
  }, []);

  // Pure native Alpha transparent background when opened inside OBS Browser Source (?obs=1)
  useEffect(() => {
    if (!isObsMode) return;
    document.documentElement.style.background = 'transparent';
    document.body.style.background = 'transparent';
    const root = document.getElementById('root');
    if (root) root.style.background = 'transparent';
  }, [isObsMode]);

  // Initialize persistent WebGL2 renderer once (with context-loss recovery)
  useEffect(() => {
    if (canvasRef.current && !rendererRef.current) {
      try {
        rendererRef.current = new Live2DWebGLRenderer(canvasRef.current, {
          onContextRestored: () => {
            setContextRestoreTick((n) => n + 1);
          },
        });
      } catch (err) {
        setLoadError(err instanceof Error ? err.message : String(err));
      }
    }
    return () => {
      window.clearTimeout(toastTimerRef.current);
      rendererRef.current?.dispose();
      rendererRef.current = null;
      cameraStartRef.current = null;
      trackerRef.current.dispose();
      gyroTrackerRef.current.stop();
      audioRef.current.stop();
      speechEngine.stop();
    };
  }, [audioRef, gyroTrackerRef, trackerRef]);

  // Load or hot-swap active Live2D character rig
  useEffect(() => {
    let cancelled = false;
    const pack = getCharacterPack(targetCharacterId);

    async function loadCharacter() {
      setLoadError(null);
      try {
        const res = await fetch(pack.rigUrl);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const rawJson: unknown = await res.json();
        const remoteOpts = pack.remoteSource
          ? {
              assetBaseUrl: pack.remoteSource.assetBaseUrl,
              maxParts: PACKAGE_LIMITS.maxRemoteRigParts,
              maxCanvasDim: PACKAGE_LIMITS.maxRemoteCanvasDim,
            }
          : undefined;
        let baseData = parseRigManifest(rawJson, pack.id, remoteOpts);
        // A deleted / hidden community accessory must never take the whole character down with it.
        const wantedAccessories = wornAccessoriesRef.current;
        const wearable = await filterLoadableAccessories(wantedAccessories);
        if (cancelled) return;
        if (wearable.length !== wantedAccessories.length) {
          const kept = new Set(wearable.map((w) => w.key));
          const dropped = new Set(wantedAccessories.filter((w) => !kept.has(w.key)).map((w) => w.key));
          setWornAccessories((prev) => prev.filter((w) => !dropped.has(w.key)));
          showToast(accessoryCopyRef.current.expired);
        }
        let data = augmentRigManifest(baseData, wearable);

        const initialParts: Record<string, { visible: boolean; opacity: number }> = {};
        for (const p of data.parts) {
          initialParts[p.id] = { visible: p.visible, opacity: p.opacity };
        }
        if (isObsMode && syncedControlRef.current?.partVisibility) {
          for (const [partId, visible] of Object.entries(syncedControlRef.current.partVisibility)) {
            if (initialParts[partId]) {
              initialParts[partId] = { ...initialParts[partId], visible };
            }
          }
        }

        if (rendererRef.current) {
          try {
            await rendererRef.current.loadRig(data, pack.render);
          } catch (loadErr) {
            // Fallback from jsDelivr to raw.githubusercontent.com for newly pushed remote commits
            if (pack.remoteSource?.fallbackAssetBaseUrl) {
              baseData = parseRigManifest(rawJson, pack.id, {
                assetBaseUrl: pack.remoteSource.fallbackAssetBaseUrl,
                maxParts: PACKAGE_LIMITS.maxRemoteRigParts,
                maxCanvasDim: PACKAGE_LIMITS.maxRemoteCanvasDim,
              });
              data = augmentRigManifest(baseData, wearable);
              await rendererRef.current.loadRig(data, pack.render);
            } else {
              throw loadErr;
            }
          }
          if (cancelled) return;
          rendererRef.current.updatePartState(initialParts);
          applyAccessoryGeometry(rendererRef.current, baseData, wearable);
        }

        if (!cancelled) {
          baseManifestRef.current = baseData;
          availablePartsSetRef.current = new Set(baseData.parts.map((pt) => pt.id));
          autoHiddenPartsRef.current.clear();
          partStatesRef.current = initialParts;
          setManifest(data);
          setPartStates(initialParts);
          physicsRef.current.reset();
          undoStackRef.current = [];
          redoStackRef.current = [];
          syncHistoryMeta();
          setShownCharacterId(pack.id);
        }
      } catch (err) {
        if (!cancelled) {
          setLoadError(err instanceof Error ? err.message : String(err));
        }
      }
    }
    void loadCharacter();
    return () => {
      cancelled = true;
    };
  }, [contextRestoreTick, isObsMode, physicsRef, showToast, syncHistoryMeta, targetCharacterId]);

  // Wear / take off user accessories on the loaded rig. Only a change of pictures rebuilds parts;
  // moving or resizing is applied in place by the effect below.
  const wornStructureKey = wornAccessories.map((w) => `${accessoryPartId(w.anchor, w.key)}@${w.src}`).join(',');
  useEffect(() => {
    const base = baseManifestRef.current;
    const renderer = rendererRef.current;
    if (!base || !renderer || shownCharacterId !== base.packId || targetCharacterId !== base.packId) return;
    let cancelled = false;
    const wanted = wornAccessoriesRef.current;
    void (async () => {
      const wearable = await filterLoadableAccessories(wanted);
      if (cancelled) return;
      if (wearable.length !== wanted.length) {
        const kept = new Set(wearable.map((w) => w.key));
        const dropped = new Set(wanted.filter((w) => !kept.has(w.key)).map((w) => w.key));
        setWornAccessories((prev) => prev.filter((w) => !dropped.has(w.key)));
        showToast(accessoryCopyRef.current.expired);
        return;
      }
      const next = augmentRigManifest(base, wearable);
      if (manifestRef.current?.contentHash === next.contentHash) return;
      try {
        await renderer.loadRig(next, getCharacterPack(base.packId).render);
      } catch {
        return;
      }
      if (
        cancelled ||
        rendererRef.current !== renderer ||
        baseManifestRef.current !== base ||
        targetCharacterIdRef.current !== base.packId
      ) {
        return;
      }
      const states: Record<string, { visible: boolean; opacity: number }> = {};
      for (const p of next.parts) {
        states[p.id] = partStatesRef.current[p.id] ?? { visible: p.visible, opacity: p.opacity };
      }
      renderer.updatePartState(states);
      applyAccessoryGeometry(renderer, base, wornAccessoriesRef.current);
      setManifest(next);
      setPartStates(states);
    })();
    return () => {
      cancelled = true;
    };
  }, [rendererRef, shownCharacterId, showToast, targetCharacterId, wornStructureKey]);

  useEffect(() => {
    const base = baseManifestRef.current;
    if (base && rendererRef.current) applyAccessoryGeometry(rendererRef.current, base, wornAccessories);

    // Local try-on drafts are blob URLs: free each one as soon as nothing wears it any more.
    const live = new Set(wornAccessories.map((w) => w.src).filter((src) => src.startsWith('blob:')));
    for (const url of wornBlobUrlsRef.current) {
      if (!live.has(url)) URL.revokeObjectURL(url);
    }
    wornBlobUrlsRef.current = live;

    if (!isObsMode) {
      try {
        window.localStorage.setItem(WORN_STORAGE_KEY, serializeWorn(wornAccessories));
      } catch {
        /* storage blocked: accessories last for this visit only */
      }
    }
  }, [isObsMode, rendererRef, wornAccessories]);

  const loadGitHubPackageRepo = useCallback(
    async (rawSpec: string, opts?: { autoWear?: boolean; autoSelectCharacter?: boolean }) => {
      setLoadingPackage(true);
      setPackageError(null);
      try {
        const pkg = await fetchGitHubPackage(rawSpec);
        if (pkg.characters.length > 0) {
          registerRemoteCharacterPacks(pkg.characters);
          if (opts?.autoSelectCharacter) {
            const rawChar = initialQueryRef.current.rawCharParam;
            const matched =
              (rawChar && pkg.characters.find((c) => c.id === rawChar || c.id.endsWith(`:${rawChar}`))) ||
              (!rawChar ? pkg.characters[0] : null);
            if (matched) {
              setTargetCharacterId(matched.id);
            }
          }
        }
        setLoadedPackages((prev) => {
          const filtered = prev.filter((p) => p.repo.spec !== pkg.repo.spec);
          return [...filtered, pkg].slice(-PACKAGE_LIMITS.maxRepos);
        });
        setActiveAccessoryRepo(pkg.repo.spec);

        if (opts?.autoWear && pkg.accessories.length > 0) {
          const resolved: WornAccessory[] = [];
          for (const item of pkg.accessories.slice(0, MAX_WORN_ACCESSORIES)) {
            try {
              const { width, height } = await probeImageDimensions(item.src);
              resolved.push({
                key: item.key,
                libraryId: null,
                name: resolveRepoAccessoryName(item, locale),
                anchor: item.anchor,
                placement: item.placement,
                src: item.src,
                width: Math.min(width, ACCESSORY_LIMITS.maxDimension),
                height: Math.min(height, ACCESSORY_LIMITS.maxDimension),
              });
            } catch {
              // Skip unreachable individual PNG
            }
          }
          if (resolved.length > 0) {
            setWornAccessories((prev) => {
              let next = prev;
              for (const acc of resolved) {
                next = wearAccessory(next, acc) ?? next;
              }
              return next;
            });
          }
        }
        showToast(`${pkg.name} (${pkg.repo.spec})`);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setPackageError(msg);
        showToast(msg);
      } finally {
        setLoadingPackage(false);
      }
    },
    [initialQueryRef, locale, showToast]
  );

  const handleUnloadPackageRepo = useCallback(
    (repoSpec: string) => {
      unregisterRemoteCharacterPacks(repoSpec);
      setLoadedPackages((prev) => prev.filter((p) => p.repo.spec !== repoSpec));
      setActiveSandboxPlugins((prev) => {
        const kept: ActiveSandboxPluginInstance[] = [];
        for (const inst of prev) {
          if (inst.plugin.repoSpec === repoSpec) {
            sandboxParamOverridesRef.current.delete(inst.plugin.key);
          } else {
            kept.push(inst);
          }
        }
        return kept;
      });
      setActiveStageTheme((prev) => (prev?.repoSpec === repoSpec ? null : prev));
      if (activePluginMotionRef.current?.key.startsWith(`${repoSpec}:`)) {
        activePluginMotionRef.current = null;
        setActiveMotionKey(null);
      }
      if (targetCharacterId.startsWith(`gh:${repoSpec}:`)) {
        setTargetCharacterId(DEFAULT_CHARACTER_ID);
      }
    },
    [targetCharacterId]
  );

  // Auto-load GitHub packages from `?pkg=owner/repo` and legacy `?accessories=owner/repo`
  useEffect(() => {
    const specs: string[] = [];
    for (const s of initialQueryRef.current.packageRepos) {
      if (!specs.includes(s)) specs.push(s);
    }
    const legacyAcc = initialQueryRef.current.accessoriesRepo;
    if (legacyAcc && !specs.includes(legacyAcc)) specs.push(legacyAcc);
    if (specs.length === 0) return;

    let cancelled = false;
    (async () => {
      for (let i = 0; i < specs.length; i++) {
        if (cancelled) return;
        await loadGitHubPackageRepo(specs[i], {
          autoWear: true,
          autoSelectCharacter: i === 0,
        });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [initialQueryRef, loadGitHubPackageRepo]);

  // The OBS / stream window mirrors what the studio tab is wearing.
  useEffect(() => {
    if (!isObsMode) return;
    const onStorage = (e: StorageEvent) => {
      if (e.key === WORN_STORAGE_KEY) setWornAccessories(parseWorn(e.newValue));
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [isObsMode]);

  useEffect(() => {
    rendererRef.current?.updatePartState(partStates);
  }, [partStates]);

  // Mouse pointer look-at on desktop (touch devices drive cursorTarget directly from canvas touch handlers)
  useEffect(() => {
    const onPointerMove = (e: PointerEvent) => {
      if (e.pointerType === 'touch') return;
      // While a feedback box is being drawn the model must hold still under it.
      if (regionFeedbackOpenRef.current) return;
      const nx = (e.clientX / window.innerWidth) * 2 - 1;
      const ny = -((e.clientY / window.innerHeight) * 2 - 1);
      cursorTargetRef.current = {
        x: Math.max(-1, Math.min(1, nx)),
        y: Math.max(-1, Math.min(1, ny)),
      };
    };
    window.addEventListener('pointermove', onPointerMove);
    return () => window.removeEventListener('pointermove', onPointerMove);
  }, []);

  // Optional showcase demo bridge (inert unless explicitly invoked)
  useEffect(() => {
    const win = window as unknown as Record<string, unknown>;
    win.__studioDemo = {
      setMockTracking: (
        payload: {
          enabled: boolean;
          params?: Partial<ParamValues>;
          telemetry?: TrackingTelemetry;
          landmarks?: Array<{ x: number; y: number; z: number }>;
        } | null
      ) => {
        if (!payload || !payload.enabled) {
          mockTrackingRef.current = null;
          setMockTrackingActive(false);
          setTelemetry((prev) => ({ ...prev, active: false, faceDetected: false, fps: 0 }));
          return;
        }
        mockTrackingRef.current = {
          enabled: true,
          params: payload.params ?? {},
          telemetry: payload.telemetry ?? {
            active: true,
            fps: 30,
            faceDetected: true,
            confidence: 0.98,
            headYaw: 0,
            headPitch: 0,
            headRoll: 0,
            jawOpen: 0,
            eyeBlinkL: 0,
            eyeBlinkR: 0,
          },
          landmarks: payload.landmarks ?? [],
        };
        setMockTrackingActive(true);
        trackingModeRef.current = 'webcam';
        setTrackingMode('webcam');
        const nextMockCfg = mergeTrackingConfig(trackingConfigRef.current, {
          privacyMode: true,
          showLandmarks: true,
        });
        trackingConfigRef.current = nextMockCfg;
        setTrackingConfig(nextMockCfg);
      },
      setRenderView: (zoom: number, panX = 0, panY = -0.06) => {
        setRenderOptions((p) => ({ ...p, zoom, panX, panY }));
      },
      setCursorTarget: (x: number, y: number) => {
        cursorTargetRef.current = { x, y };
      },
    };
    return () => {
      delete win.__studioDemo;
    };
  }, []);

  const drawLandmarksOverlay = useCallback(
    (
      landmarks: Array<{ x: number; y: number; z: number }>,
      privacyMode: boolean,
      hands: Array<Array<{ x: number; y: number; z: number }>> = [],
      pose: Array<{ x: number; y: number; z: number }> = []
    ) => {
      const cv = overlayCanvasRef.current;
      if (!cv) return;
      const ctx = cv.getContext('2d');
      if (!ctx) return;
      ctx.clearRect(0, 0, cv.width, cv.height);
      if (!landmarks.length && !hands.length && !pose.length) return;

      // Pose upper/full-body skeleton (soft amber)
      if (pose.length >= 29) {
        const poseEdges = [
          [11, 12], [11, 13], [13, 15], [12, 14], [14, 16],
          [11, 23], [12, 24], [23, 24], [23, 25], [25, 27], [24, 26], [26, 28],
        ];
        ctx.strokeStyle = 'rgba(250, 204, 21, 0.72)';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        for (const [a, b] of poseEdges) {
          const pa = pose[a];
          const pb = pose[b];
          if (!pa || !pb) continue;
          ctx.moveTo(pa.x * cv.width, pa.y * cv.height);
          ctx.lineTo(pb.x * cv.width, pb.y * cv.height);
        }
        ctx.stroke();
      }

      // Dual-hand 21-point landmarks (vivid coral-pink)
      if (hands.length > 0) {
        const handChains = [
          [0, 1, 2, 3, 4],
          [0, 5, 6, 7, 8],
          [0, 9, 10, 11, 12],
          [0, 13, 14, 15, 16],
          [0, 17, 18, 19, 20],
        ];
        ctx.strokeStyle = 'rgba(244, 114, 182, 0.9)';
        ctx.lineWidth = 1.4;
        for (const hand of hands) {
          for (const chain of handChains) {
            ctx.beginPath();
            chain.forEach((idx, ci) => {
              const p = hand[idx];
              if (!p) return;
              if (ci === 0) ctx.moveTo(p.x * cv.width, p.y * cv.height);
              else ctx.lineTo(p.x * cv.width, p.y * cv.height);
            });
            ctx.stroke();
          }
        }
      }

      if (!landmarks.length) return;

      const drawContour = (indices: number[], color: string, lineWidth: number, closed = false) => {
        ctx.beginPath();
        let started = false;
        for (const idx of indices) {
          const lm = landmarks[idx];
          if (!lm) continue;
          const x = lm.x * cv.width;
          const y = lm.y * cv.height;
          if (!started) {
            ctx.moveTo(x, y);
            started = true;
          } else {
            ctx.lineTo(x, y);
          }
        }
        if (closed) ctx.closePath();
        ctx.strokeStyle = color;
        ctx.lineWidth = lineWidth;
        ctx.stroke();
      };

      if (privacyMode) {
        const faceOval = [10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377, 152, 148, 176, 149, 150, 136, 172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109];
        const leftEye = [33, 246, 161, 160, 159, 158, 157, 173, 133, 155, 154, 153, 145, 144, 163, 7];
        const rightEye = [362, 398, 384, 385, 386, 387, 388, 466, 263, 249, 390, 373, 374, 380, 381, 382];
        const leftBrow = [70, 63, 105, 66, 107];
        const rightBrow = [300, 293, 334, 296, 336];
        const outerLip = [61, 185, 40, 39, 37, 0, 267, 269, 270, 409, 291, 375, 321, 405, 314, 17, 84, 181, 91, 146];
        const noseBridge = [168, 6, 197, 195, 5, 4, 1];

        drawContour(faceOval, 'rgba(95, 211, 243, 0.45)', 1.2, true);
        drawContour(leftBrow, 'rgba(118, 204, 248, 0.85)', 1.5, false);
        drawContour(rightBrow, 'rgba(118, 204, 248, 0.85)', 1.5, false);
        drawContour(leftEye, 'rgba(110, 242, 76, 0.92)', 1.4, true);
        drawContour(rightEye, 'rgba(110, 242, 76, 0.92)', 1.4, true);
        drawContour(outerLip, 'rgba(95, 211, 243, 0.9)', 1.4, true);
        drawContour(noseBridge, 'rgba(95, 211, 243, 0.55)', 1.1, false);
      }

      ctx.fillStyle = privacyMode ? 'rgba(95, 211, 243, 0.5)' : 'rgba(95, 211, 243, 0.78)';
      const step = privacyMode ? 4 : 3;
      for (let i = 0; i < landmarks.length; i += step) {
        const lm = landmarks[i];
        ctx.beginPath();
        ctx.arc(lm.x * cv.width, lm.y * cv.height, privacyMode ? 1.1 : 1.2, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.fillStyle = '#6EF24C';
      const keyIndices = [33, 133, 159, 145, 362, 263, 386, 374, 13, 14, 61, 291, 1, 468, 473];
      for (const idx of keyIndices) {
        const lm = landmarks[idx];
        if (!lm) continue;
        ctx.beginPath();
        ctx.arc(lm.x * cv.width, lm.y * cv.height, privacyMode ? 2.4 : 2.1, 0, Math.PI * 2);
        ctx.fill();
      }
    },
    []
  );

  // Main 60-120 FPS animation loop (zero per-frame React FPS state re-renders, zero working-object alloc)
  useEffect(() => {
    const activeWin = pipWindow && !pipWindow.closed ? pipWindow : window;
    let rafId = 0;
    let lastTime = activeWin.performance.now();
    let uiSyncAccum = 0;
    let lastDetectedState = false;
    let hadLiveTelemetry = false;

    const frame = (now: number) => {
      rafId = activeWin.requestAnimationFrame(frame);
      const dt = Math.max(0, Math.min((now - lastTime) / 1000, 0.05));
      lastTime = now;

      if (targetExprRef.current) {
        const alpha = 1 - Math.exp(-11 * dt);
        let maxDiff = 0;
        for (const [k, targetVal] of Object.entries(targetExprRef.current)) {
          const id = k as ParamId;
          const cur = manualParamsRef.current[id];
          const next = lerp(cur, targetVal as number, alpha);
          manualParamsRef.current[id] = next;
          maxDiff = Math.max(maxDiff, Math.abs(next - (targetVal as number)));
        }
        if (maxDiff < 0.004) {
          for (const [k, targetVal] of Object.entries(targetExprRef.current)) {
            manualParamsRef.current[k as ParamId] = targetVal as number;
          }
          targetExprRef.current = null;
        }
      }

      const mode = trackingModeRef.current;
      const working = workingParamsRef.current;
      Object.assign(working, manualParamsRef.current);
      let allowAutoBlink = true;
      let externalForce: PhysicsExternalForce | undefined;

      if (mode === 'cursor') {
        const cAlpha = 1 - Math.exp(-8.5 * dt);
        cursorSmoothRef.current.x = lerp(cursorSmoothRef.current.x, cursorTargetRef.current.x, cAlpha);
        cursorSmoothRef.current.y = lerp(cursorSmoothRef.current.y, cursorTargetRef.current.y, cAlpha);
        const cx = cursorSmoothRef.current.x;
        const cy = cursorSmoothRef.current.y;

        working.ParamAngleX = cx * 24;
        working.ParamAngleY = cy * 18;
        working.ParamAngleZ = cx * -7.5;
        working.ParamBodyAngleX = cx * 9.5;
        working.ParamBodyAngleY = cy * 4.5;
        working.ParamBodyAngleZ = cx * -5.5;
        working.ParamEyeBallX = cx * 0.88;
        working.ParamEyeBallY = cy * 0.75;
        working.ParamArmL = -cx * 0.14 + cy * 0.08;
        working.ParamArmR = cx * 0.14 + cy * 0.08;
      } else if (mode === 'gyro' && gyroTrackerRef.current.isRunning()) {
        const gyroSample = gyroTrackerRef.current.step(
          dt,
          trackingConfigRef.current.headSensitivity
        );
        Object.assign(working, gyroSample.params);
        externalForce = gyroSample.externalForce;
      } else if (mode === 'demo') {
        const tSec = now / 1000;
        working.ParamAngleX = Math.sin(tSec * 0.92) * 16 + Math.sin(tSec * 0.37) * 4;
        working.ParamAngleY = Math.sin(tSec * 1.2) * 8;
        working.ParamAngleZ = Math.cos(tSec * 0.78) * 7.5;
        working.ParamBodyAngleX = Math.sin(tSec * 0.92 - 0.35) * 7.5;
        working.ParamBodyAngleY = Math.sin(tSec * 1.2 - 0.4) * 3.5;
        working.ParamBodyAngleZ = Math.cos(tSec * 0.78 - 0.32) * 5.2;
        working.ParamArmL = Math.sin(tSec * 1.15) * 0.2;
        working.ParamArmR = Math.sin(tSec * 1.15 + 0.6) * 0.2;
        working.ParamEyeBallX = Math.sin(tSec * 1.35) * 0.7;
        working.ParamEyeBallY = Math.sin(tSec * 0.85) * 0.32;
        const talkGate = Math.max(0, Math.sin(tSec * 0.85));
        const syllable = Math.max(0, Math.sin(tSec * 5.2) * 0.5 + 0.5) * talkGate;
        working.ParamMouthOpenY = Math.max(working.ParamMouthOpenY, syllable * 0.68);
        working.ParamMouthFunnel = Math.max(working.ParamMouthFunnel, Math.max(0, Math.cos(tSec * 2.1)) * 0.4 * talkGate);
        working.ParamMouthForm = lerp(working.ParamMouthForm, 0.35 + Math.sin(tSec * 1.7) * 0.5, talkGate * 0.6);
      }

      let latestTelemetry: TrackingTelemetry | null = null;
      const effectiveSource = resolveEffectiveTrackingSource({
        trackingSource: trackingSourceRef.current,
        isMobile: isMobileRef.current,
        isObsMode,
      });
      const useIphoneNow =
        iphoneTrackerRef.current.isReceiving() &&
        (isObsMode || (mode === 'webcam' && effectiveSource === 'iphone'));
      const iphoneWaiting =
        !isObsMode &&
        mode === 'webcam' &&
        effectiveSource === 'iphone' &&
        iphoneStatusRef.current.connected;

      if (mode === 'webcam' && mockTrackingRef.current?.enabled) {
        const mock = mockTrackingRef.current;
        latestTelemetry = mock.telemetry;
        allowAutoBlink = false;
        Object.assign(working, mock.params);
        drawLandmarksOverlay(mock.landmarks, trackingConfigRef.current.privacyMode);
      } else if (useIphoneNow || iphoneWaiting) {
        const { params: tracked, telemetry: tel } = iphoneTrackerRef.current.step(
          trackingConfigRef.current
        );
        latestTelemetry = tel;
        if (tracked && tel.faceDetected) {
          allowAutoBlink = false;
          const baseCheek = working.ParamCheek;
          Object.assign(working, tracked);
          working.ParamCheek = Math.max(baseCheek, tracked.ParamCheek ?? 0);
        }
      } else if (mode === 'webcam' && trackerRef.current.isRunning()) {
        const curManifest = baseManifestRef.current;
        const { params: tracked, telemetry: tel, decision } = trackerRef.current.step(
          trackingConfigRef.current,
          {
            petEyeCompensation: miniStageOpenRef.current,
            availableParts: curManifest ? availablePartsSetRef.current : undefined,
          }
        );
        latestTelemetry = tel;
        if (tracked && (tel.faceDetected || tel.handDetected || tel.poseDetected)) {
          if (tel.faceDetected) allowAutoBlink = false;
          Object.assign(working, tracked);
        }

        // Apply debounced gesture part/expression swaps (Mode 1) and keep partStatesRef in sync immediately
        let emittedPartVis: Record<string, boolean> | undefined;
        let streamedExprParams: Partial<ParamValues> | undefined;
        if (decision?.partPatch) {
          const resolved = resolvePartVisibilityWithRules(
            partStatesRef.current,
            decision.partPatch,
            curManifest,
            activePackRef.current.props,
            { autoHiddenParts: autoHiddenPartsRef.current }
          );
          const diff: Record<string, boolean> = {};
          for (const [k, v] of Object.entries(resolved)) {
            if (partStatesRef.current[k]?.visible !== v.visible) diff[k] = v.visible;
          }
          partStatesRef.current = resolved;
          setPartStates(resolved);
          if (Object.keys(diff).length > 0) emittedPartVis = diff;
        }
        if (decision?.expressionId) {
          const matchedExpr = EXPRESSION_PRESETS.find((e) => e.id === decision.expressionId);
          if (matchedExpr) {
            setActiveExpressionId(matchedExpr.id);
            targetExprRef.current = resolveExpressionParams(matchedExpr);
            // Immediately apply non-face-tracked accent params (like ParamEyeStarry) so starry eyes glow live!
            if (typeof matchedExpr.params.ParamEyeStarry === 'number') {
              working.ParamEyeStarry = matchedExpr.params.ParamEyeStarry;
              streamedExprParams = { ParamEyeStarry: matchedExpr.params.ParamEyeStarry };
            }
            const altReset: Record<string, boolean> = {};
            if (curManifest) {
              for (const pt of curManifest.parts) {
                if (pt.id.includes('_alt_')) altReset[pt.id] = false;
              }
            }
            const exprPatch = { ...altReset, ...(matchedExpr.partOverrides ?? {}) };
            if (Object.keys(exprPatch).length > 0) {
              const resolvedExpr = resolvePartVisibilityWithRules(
                partStatesRef.current,
                exprPatch,
                curManifest,
                activePackRef.current.props,
                { autoHiddenParts: autoHiddenPartsRef.current }
              );
              partStatesRef.current = resolvedExpr;
              setPartStates(resolvedExpr);
              emittedPartVis = { ...(emittedPartVis ?? {}), ...exprPatch };
            }
          }
        }

        // Stream live 60fps mocap params + part switches to Stage LED iframe via /pet-ws
        mocapStreamAccumRef.current += dt;
        if (tracked && (mocapStreamAccumRef.current >= 0.016 || emittedPartVis)) {
          mocapStreamAccumRef.current = 0;
          const mergedStream = streamedExprParams ? { ...tracked, ...streamedExprParams } : tracked;
          petSocketRef.current?.send({
            type: 'frame:params',
            frame: {
              source: 'mocap',
              mouthOnly: false,
              params: mergedStream,
              ...(emittedPartVis ? { partVisibility: emittedPartVis } : {}),
              ts: Date.now(),
            },
          });
        }

        drawLandmarksOverlay(
          trackerRef.current.getLandmarks(),
          trackingConfigRef.current.privacyMode,
          trackerRef.current.getHandLandmarks(),
          trackerRef.current.getPoseLandmarks()
        );
      }

      // Manual quick Hat-Tip / Hat-Pop pulse animation (streams cleanly to Stage LED too!)
      if (hatTipPulseRef.current > 0.001) {
        hatTipPulseRef.current = Math.max(0, hatTipPulseRef.current - dt * 1.45);
        const env = Math.sin(hatTipPulseRef.current * Math.PI);
        const hatLift = env * 0.85;
        const hatTilt = env * 0.72;
        const hatOff = env * 0.48;
        working.ParamHatLift = Math.max(working.ParamHatLift ?? 0, hatLift);
        working.ParamHatTilt = Math.max(working.ParamHatTilt ?? 0, hatTilt);
        working.ParamHatOffsetX = Math.max(working.ParamHatOffsetX ?? 0, hatOff);
        petSocketRef.current?.send({
          type: 'frame:params',
          frame: {
            source: 'mocap',
            mouthOnly: false,
            params: {
              ParamHatLift: working.ParamHatLift,
              ParamHatTilt: working.ParamHatTilt,
              ParamHatOffsetX: working.ParamHatOffsetX,
            },
            ts: Date.now(),
          },
        });
      }

      if (audioActiveRef.current) {
        const lip = audioRef.current.getMouthOpen();
        if (lip > 0.03) {
          working.ParamMouthOpenY = Math.max(working.ParamMouthOpenY, lip);
        }
      }

      const isPetOpen = petOpenRef.current;

      // Speech synthesis viseme override takes priority over face/audio/manual mouth values
      if (!isPetOpen && speechEngine.sampleMouth(speechMouth, dt)) {
        working.ParamMouthOpenY = speechMouth.open;
        working.ParamMouthForm = speechMouth.form;
        working.ParamMouthFunnel = speechMouth.funnel;
        working.ParamMouthPucker = speechMouth.pucker;
      }

      // Autonomous AI Agent driver (keyframes, lip-sync, semantic idle motion, blend-out)
      if (!isPetOpen && agentDriverRef.current?.sample(working, dt)) {
        if (agentDriverRef.current.isControllingEyes()) {
          allowAutoBlink = false;
        }
      }

      // Active declarative / sandbox plugin motion timeline
      const pluginMotion = activePluginMotionRef.current;
      if (!isPetOpen && pluginMotion) {
        pluginMotion.elapsed += dt;
        const tSample = pluginMotion.loop
          ? pluginMotion.elapsed % Math.max(0.05, pluginMotion.durationSec)
          : pluginMotion.elapsed;
        const sampled = evaluateAgentKeyframes(pluginMotion.keyframes, tSample);
        for (const [k, v] of Object.entries(sampled)) {
          if (typeof v === 'number') working[k as ParamId] = v;
        }
        if (!pluginMotion.loop && pluginMotion.elapsed >= pluginMotion.durationSec) {
          activePluginMotionRef.current = null;
          setActiveMotionKey(null);
        }
      }

      // Active approved sandbox plugin parameter overrides (bounded & auto-cleared on stop)
      if (!isPetOpen && sandboxParamOverridesRef.current.size > 0) {
        for (const patch of sandboxParamOverridesRef.current.values()) {
          for (const [k, v] of Object.entries(patch)) {
            if (typeof v === 'number') working[k as ParamId] = v;
          }
        }
      }

      if (isPetOpen) {
        uiSyncAccum += dt;
        if (uiSyncAccum >= 0.08) {
          uiSyncAccum = 0;
          setUiParams({ ...manualParamsRef.current });
        }
        return;
      }

      // Stage cast: `working` is the one live control frame. Linked actors follow it together;
      // an unlinked actor replays the frame it last followed and keeps its own idle blink.
      const cast = stageCastRef.current;
      const castActive = cast.guests.length > 0;
      const lookAtCursor = mode === 'cursor';
      let mainInput = working;
      let mainAutoBlink = allowAutoBlink;
      if (castActive) {
        if (cast.main.linked) {
          const scratch = mainScratchParamsRef.current;
          if (cast.main.mirror) mirrorParams(working, scratch);
          else Object.assign(scratch, working);
          if (lookAtCursor) {
            const shift = cast.main.offsetX * renderOptionsRef.current.zoom;
            applyLookShift(scratch, cast.main.mirror ? -shift : shift);
          }
          Object.assign(mainHeldParamsRef.current, scratch);
          mainInput = scratch;
        } else {
          mainInput = mainHeldParamsRef.current;
          mainAutoBlink = true;
        }
      }

      const finalParams = physicsRef.current.update(
        dt,
        mainInput,
        physicsConfigRef.current,
        mainAutoBlink,
        castActive && !cast.main.linked ? undefined : externalForce
      );
      liveParamsRef.current = finalParams;

      const sheetOpen = isMobileRef.current && mobileSheetRef.current !== null;
      const targetPanYOffset = sheetOpen
        ? mobileSheetRef.current === 'expr' || mobileSheetRef.current === 'params'
          ? 0.1
          : 0.08
        : 0;
      const camAlpha = 1 - Math.exp(-9 * dt);
      sheetAutoOffsetRef.current.panY = lerp(sheetAutoOffsetRef.current.panY, targetPanYOffset, camAlpha);

      const baseOpts = renderOptionsRef.current;
      const effectiveOpts: RenderOptions =
        sheetOpen || Math.abs(sheetAutoOffsetRef.current.panY) > 0.002
          ? {
              ...baseOpts,
              zoom: baseOpts.zoom + sheetAutoOffsetRef.current.zoomAdd,
              panY: baseOpts.panY + sheetAutoOffsetRef.current.panY,
            }
          : baseOpts;

      if (miniStageOpenRef.current) {
        miniStageRenderRef.current?.(finalParams);
      } else if (holoCardOpenRef.current) {
        // Always fit 100% of the Live2D rig cleanly inside clip space across every viewport size
        // (desktop, split-screen <1024px, tablet, and mobile) so tall hair/ears/ahoge are never clipped;
        // HoloCardStage's alpha-bbox normalizer then frames the tight silhouette isotropically to 5:7.
        const cardLiveOpts: RenderOptions = {
          ...effectiveOpts,
          backgroundStyle: 'transparent',
          zoom: 0.94,
          panX: 0,
          panY: 0,
        };
        rendererRef.current?.render(finalParams, cardLiveOpts);
        holoCardRenderRef.current?.({
          dtSec: dt,
          timeSec: now / 1000,
          mode,
          params: finalParams,
          pointerNormX: cursorSmoothRef.current.x,
          pointerNormY: cursorSmoothRef.current.y,
          live2dCanvas: canvasRef.current,
        });
      } else if (castActive) {
        rendererRef.current?.render(
          finalParams,
          applyActorView(effectiveOpts, cast.main, mainViewRef.current)
        );
        // Guests never draw debug overlays; they share the stage zoom / pan.
        const stageView = stageViewRef.current;
        stageView.zoom = effectiveOpts.zoom;
        stageView.panX = effectiveOpts.panX;
        stageView.panY = effectiveOpts.panY;
        for (let i = 0; i < cast.guests.length; i++) {
          const guest = cast.guests[i];
          guestRuntimesRef.current.get(guest.key)?.step(
            dt,
            working,
            guest,
            stageView,
            physicsConfigRef.current,
            allowAutoBlink,
            externalForce,
            lookAtCursor
          );
        }
      } else {
        rendererRef.current?.render(finalParams, effectiveOpts);
      }

      uiSyncAccum += dt;
      const detectedChanged =
        latestTelemetry !== null && latestTelemetry.faceDetected !== lastDetectedState;
      const telemetryDropped = latestTelemetry === null && hadLiveTelemetry;
      if (uiSyncAccum >= 0.066 || detectedChanged || telemetryDropped) {
        if (uiSyncAccum >= 0.066) {
          uiSyncAccum = 0;
          // While the main character holds its pose, the panel must keep showing the frame
          // that is still being edited (it drives the linked guests).
          setUiParams(castActive && !cast.main.linked ? { ...working } : { ...finalParams });
        }
        if (latestTelemetry) {
          hadLiveTelemetry = true;
          lastDetectedState = latestTelemetry.faceDetected;
          setTelemetry(latestTelemetry);
        } else if (hadLiveTelemetry) {
          hadLiveTelemetry = false;
          lastDetectedState = false;
          setTelemetry((prev) => (prev.error ? prev : IDLE_TELEMETRY));
        }
      }
    };

    rafId = activeWin.requestAnimationFrame(frame);
    return () => {
      try {
        activeWin.cancelAnimationFrame(rafId);
      } catch {
        // Ignore if PiP window was already torn down
      }
    };
  }, [audioRef, drawLandmarksOverlay, guestRuntimesRef, gyroTrackerRef, iphoneTrackerRef, isObsMode, liveParamsRef, mainHeldParamsRef, mainScratchParamsRef, mainViewRef, manualParamsRef, physicsRef, pipWindow, stageViewRef, trackerRef, workingParamsRef]);

  const clearCamera = useCallback(() => {
    cameraStartRef.current = null;
    trackerRef.current.stop();
    setWebcamRunning(false);
    setCameraStarting(false);
    restorePrivacyMode();
  }, [restorePrivacyMode, trackerRef]);

  const showCameraError = useCallback((err: unknown) => {
    const error = err instanceof Error ? err.message : t.toastCameraFailed;
    setWebcamRunning(false);
    setTelemetry({ ...IDLE_TELEMETRY, error });
    showToast(t.toastCameraFailed);
  }, [showToast, t.toastCameraFailed]);

  useEffect(() => {
    const video = miniStageOpen ? (pipVideoRef.current ?? videoRef.current) : videoRef.current;
    const tracker = trackerRef.current;
    if (!video || (!tracker.isRunning() && !cameraStartRef.current)) return;
    void tracker.attachVideo(video).catch((err: unknown) => {
      const currentTarget = miniStageOpenRef.current
        ? (pipVideoRef.current ?? videoRef.current)
        : videoRef.current;
      if (currentTarget !== video) return;
      clearCamera();
      showCameraError(err);
    });
  }, [isMobile, miniStageOpen, clearCamera, showCameraError, trackerRef]);

  const startWebcam = useCallback(async () => {
    const video = miniStageOpenRef.current
      ? (pipVideoRef.current ?? videoRef.current)
      : videoRef.current;
    if (!video || cameraStartRef.current) return;
    const tracker = trackerRef.current;
    const start = tracker.start(video, t.cameraUnsupported, trackingConfigRef.current.poseMode);
    cameraStartRef.current = start;
    setCameraStarting(true);
    setTelemetry((prev) => ({ ...prev, error: undefined }));
    try {
      await start;
      if (cameraStartRef.current !== start || !tracker.isRunning()) return;
      if (!isObsMode && trackingSourceRef.current !== 'webcam') {
        trackingSourceRef.current = 'webcam';
        setTrackingSource('webcam');
      }
      trackingModeRef.current = 'webcam';
      setWebcamRunning(true);
      setTrackingMode('webcam');
      setTelemetry({ ...IDLE_TELEMETRY, active: true });
      showToast(t.toastTrackingOn);
    } catch (err) {
      if (cameraStartRef.current === start) showCameraError(err);
    } finally {
      if (cameraStartRef.current === start) {
        cameraStartRef.current = null;
        setCameraStarting(false);
      }
    }
  }, [isObsMode, showCameraError, showToast, t.cameraUnsupported, t.toastTrackingOn, trackerRef]);

  const stopWebcam = useCallback((nextMode: TrackingMode = 'cursor') => {
    clearCamera();
    setTelemetry(IDLE_TELEMETRY);
    trackingModeRef.current = nextMode;
    setTrackingMode(nextMode);
    showToast(t.toastTrackingOff);
  }, [clearCamera, showToast, t.toastTrackingOff]);

  const handleToggleCamera = useCallback(() => {
    if (petOpenRef.current) {
      const nextStop = petStatusRef.current.webcamActive;
      petSocketRef.current?.send({
        type: 'tracking:command',
        action: nextStop ? 'stop-webcam' : 'start-webcam',
      });
      if (!nextStop) {
        setTrackingMode('webcam');
      } else {
        restorePrivacyMode();
        if (trackingModeRef.current === 'webcam') {
          setTrackingMode('cursor');
        }
      }
      return;
    }
    if (trackerRef.current.isRunning()) {
      stopWebcam();
    } else {
      void startWebcam();
    }
  }, [restorePrivacyMode, startWebcam, stopWebcam, trackerRef]);

  const handleSelectCharacter = useCallback(
    (id: CharacterId) => {
      if (id === targetCharacterId) return;
      setTargetCharacterId(id);
      pushSharedControl({ characterId: id });
      const nextCopy = resolvePackCopy(getCharacterPack(id), locale);
      showToast(`${t.characterSwitched} ${nextCopy.name}`);
    },
    [locale, pushSharedControl, showToast, t.characterSwitched, targetCharacterId]
  );

  const handleChangeRenderOptions = useCallback((patch: Partial<RenderOptions>) => {
    setRenderOptions((prev) => ({ ...prev, ...patch }));
  }, []);

  const handleToggleTheme = useCallback(() => {
    setTheme((prev) => (prev === 'light' ? 'dark' : 'light'));
  }, []);

  const handleChangeTrackingConfig = useCallback(
    (patch: Partial<FaceTrackingConfig>) => {
      if (
        shouldPromptBeforeDisablingPrivacy({
          currentPrivacyMode: trackingConfigRef.current.privacyMode,
          requestedPrivacyMode: patch.privacyMode,
          warnDismissed: readPrivacyWarnDismissed(),
        })
      ) {
        setPrivacyConfirmOpen(true);
        return;
      }
      applyTrackingConfigPatch(patch);
      // If switching Full-Body 720p <-> Upper-Body while webcam is live, restart stream cleanly
      if (
        patch.poseMode &&
        trackerRef.current.isRunning() &&
        trackerRef.current.getPoseMode() !== patch.poseMode
      ) {
        void startWebcam();
      }
    },
    [applyTrackingConfigPatch, startWebcam, trackerRef]
  );

  const handleTriggerHatTip = useCallback(() => {
    hatTipPulseRef.current = 1.0;
    trackerRef.current.triggerHatPop(1.0);
    petSocketRef.current?.send({
      type: 'frame:params',
      frame: {
        source: 'mocap',
        mouthOnly: false,
        params: { ParamHatLift: 0.85, ParamHatTilt: 0.72, ParamHatOffsetX: 0.48 },
        ts: Date.now(),
      },
    });
  }, [trackerRef]);

  const handleCancelPrivacyOff = useCallback(() => {
    setPrivacyConfirmOpen(false);
  }, []);

  const handleConfirmPrivacyOff = useCallback(
    (dontShowAgain: boolean) => {
      if (dontShowAgain) {
        writePrivacyWarnDismissed();
      }
      setPrivacyConfirmOpen(false);
      applyTrackingConfigPatch({ privacyMode: false });
    },
    [applyTrackingConfigPatch]
  );

  const handleChangePartState = useCallback(
    (id: string, patch: { visible?: boolean; opacity?: number }) => {
      if (typeof patch.visible === 'boolean') {
        const hiddenByProp = activePackRef.current.props.some(
          (p) => partStatesRef.current[p.id]?.visible && p.hidesParts?.includes(id)
        );
        if (!hiddenByProp) {
          autoHiddenPartsRef.current.delete(id);
        }
      }
      setPartStates((prev) => {
        const nextPart = { ...(prev[id] ?? { visible: true, opacity: 1 }), ...patch };
        if (typeof patch.visible === 'boolean') {
          pushSharedControl({ partVisibility: { [id]: nextPart.visible } });
        }
        return { ...prev, [id]: nextPart };
      });
    },
    [pushSharedControl]
  );

  const handleTogglePartGroup = useCallback(
    (groupLabel: string, partIds: string[], visible: boolean) => {
      pushHistory(groupLabel);
      const visPatch: Record<string, boolean> = {};
      for (const id of partIds) {
        const hiddenByProp = activePackRef.current.props.some(
          (p) => partStatesRef.current[p.id]?.visible && p.hidesParts?.includes(id)
        );
        if (!hiddenByProp) {
          autoHiddenPartsRef.current.delete(id);
        }
      }
      setPartStates((prev) => {
        const next = { ...prev };
        for (const id of partIds) {
          next[id] = { ...(next[id] ?? { visible: true, opacity: 1 }), visible };
          visPatch[id] = visible;
        }
        return next;
      });
      pushSharedControl({ partVisibility: visPatch });
      showToast(`${visible ? extras.toastGroupShown : extras.toastGroupHidden}: ${groupLabel}`, { canUndo: true });
    },
    [extras.toastGroupHidden, extras.toastGroupShown, pushHistory, pushSharedControl, showToast]
  );

  const handleToggleProp = useCallback(
    (propId: string) => {
      const prop = activePack.props.find((p) => p.id === propId);
      const label = prop ? resolvePropLabel(prop, locale) : propId;
      const curVisible = !!partStatesRef.current[propId]?.visible;
      const nextVisible = !curVisible;
      pushHistory(label);
      const nextStates = resolvePartVisibilityWithRules(
        partStatesRef.current,
        { [propId]: nextVisible },
        baseManifestRef.current,
        activePack.props,
        { autoHiddenParts: autoHiddenPartsRef.current }
      );
      const visDiff: Record<string, boolean> = {};
      for (const [k, v] of Object.entries(nextStates)) {
        if (partStatesRef.current[k]?.visible !== v.visible) {
          visDiff[k] = v.visible;
        }
      }
      partStatesRef.current = nextStates;
      setPartStates(nextStates);
      pushSharedControl({ partVisibility: Object.keys(visDiff).length > 0 ? visDiff : { [propId]: nextVisible } });
      petSocketRef.current?.send({
        type: 'frame:params',
        frame: {
          source: 'mocap',
          mouthOnly: false,
          params: {},
          partVisibility: Object.keys(visDiff).length > 0 ? visDiff : { [propId]: nextVisible },
          ts: Date.now(),
        },
      });
      showToast(
        `${nextVisible ? extras.toastPropEnabled : extras.toastPropDisabled}: ${prop ? `${prop.icon} ` : ''}${label}`,
        { canUndo: true }
      );
    },
    [activePack.props, extras.toastPropDisabled, extras.toastPropEnabled, locale, pushHistory, pushSharedControl, showToast]
  );

  const handleToggleAllProps = useCallback(
    (visible: boolean) => {
      if (activePack.props.length === 0) return;
      pushHistory(extras.propsTitle);
      const rawPatch: Record<string, boolean> = {};
      for (const prop of activePack.props) {
        rawPatch[prop.id] = visible;
      }
      const nextStates = resolvePartVisibilityWithRules(
        partStatesRef.current,
        rawPatch,
        baseManifestRef.current,
        activePack.props,
        { autoHiddenParts: autoHiddenPartsRef.current }
      );
      const visDiff: Record<string, boolean> = {};
      for (const [k, v] of Object.entries(nextStates)) {
        if (partStatesRef.current[k]?.visible !== v.visible) visDiff[k] = v.visible;
      }
      partStatesRef.current = nextStates;
      setPartStates(nextStates);
      pushSharedControl({ partVisibility: Object.keys(visDiff).length > 0 ? visDiff : rawPatch });
      petSocketRef.current?.send({
        type: 'frame:params',
        frame: {
          source: 'manual',
          mouthOnly: false,
          params: {},
          partVisibility: Object.keys(visDiff).length > 0 ? visDiff : rawPatch,
          ts: Date.now(),
        },
      });
      showToast(visible ? extras.toastPropsAllOn : extras.toastPropsAllOff, { canUndo: true });
    },
    [activePack.props, extras.propsTitle, extras.toastPropsAllOff, extras.toastPropsAllOn, pushHistory, pushSharedControl, showToast]
  );

  /** One tap takes every outfit accessory off; tapping again once all are off puts them back. */
  const handleToggleOutfitAccessories = useCallback(() => {
    if (outfitAccessoryIds.length === 0) return;
    const visible = countWornOutfitAccessories(outfitAccessoryIds, partStatesRef.current) === 0;
    pushHistory(extras.outfitAccessoriesTitle);
    const visPatch: Record<string, boolean> = {};
    for (const id of outfitAccessoryIds) {
      visPatch[id] = visible;
      const hiddenByProp = activePackRef.current.props.some(
        (p) => partStatesRef.current[p.id]?.visible && p.hidesParts?.includes(id)
      );
      if (!hiddenByProp) {
        autoHiddenPartsRef.current.delete(id);
      }
    }
    setPartStates((prev) => {
      const next = { ...prev };
      for (const id of outfitAccessoryIds) {
        next[id] = { ...(next[id] ?? { visible: true, opacity: 1 }), visible };
      }
      return next;
    });
    pushSharedControl({ partVisibility: visPatch });
    showToast(visible ? extras.toastOutfitAccessoriesOn : extras.toastOutfitAccessoriesOff, { canUndo: true });
  }, [
    extras.outfitAccessoriesTitle,
    extras.toastOutfitAccessoriesOff,
    extras.toastOutfitAccessoriesOn,
    outfitAccessoryIds,
    pushHistory,
    pushSharedControl,
    showToast,
  ]);

  const handleResetParts = useCallback(() => {
    if (!manifest) return;
    pushHistory(extras.resetLayers);
    const resetMap: Record<string, { visible: boolean; opacity: number }> = {};
    const visPatch: Record<string, boolean> = {};
    for (const p of manifest.parts) {
      resetMap[p.id] = { visible: p.visible, opacity: p.opacity };
      visPatch[p.id] = p.visible;
    }
    autoHiddenPartsRef.current.clear();
    partStatesRef.current = resetMap;
    setPartStates(resetMap);
    pushSharedControl({ partVisibility: visPatch });
    showToast(extras.toastLayersReset, { canUndo: true });
  }, [extras.resetLayers, extras.toastLayersReset, manifest, pushHistory, pushSharedControl, showToast]);

  const handleChangePhysics = useCallback((patch: Partial<PhysicsConfig>) => {
    setPhysicsConfig((prev) => ({ ...prev, ...patch }));
  }, []);

  const handleResetPhysics = useCallback(() => {
    pushHistory(extras.resetPhysics);
    setPhysicsConfig({ ...DEFAULT_PHYSICS_CONFIG });
    physicsRef.current.reset();
    showToast(extras.toastPhysicsReset, { canUndo: true });
  }, [extras.resetPhysics, extras.toastPhysicsReset, physicsRef, pushHistory, showToast]);

  const handleChangeTrackingSource = useCallback(
    (src: TrackingSource) => {
      trackingSourceRef.current = src;
      setTrackingSource(src);
      try {
        window.localStorage.setItem(TRACKING_SOURCE_STORAGE_KEY, src);
      } catch {
        // ignore storage errors
      }
      const plan = planTrackingSourceSwitch({
        nextSource: src,
        webcamRunning: trackerRef.current.isRunning(),
        webcamStarting: Boolean(cameraStartRef.current),
        iphoneConnected: iphoneStatusRef.current.connected,
        petOpen: petOpenRef.current,
      });
      if (plan.stopWebcam) {
        clearCamera();
      } else if (src === 'iphone') {
        restorePrivacyMode();
      }
      if (plan.resetTelemetry) {
        setTelemetry(IDLE_TELEMETRY);
      }
    },
    [clearCamera, restorePrivacyMode, trackerRef]
  );

  const stopGyro = useCallback(
    (showNotice = false) => {
      gyroStartSeqRef.current += 1;
      const wasRunning = gyroTrackerRef.current.isRunning();
      gyroTrackerRef.current.stop();
      setGyroActive(false);
      if (showNotice && wasRunning) {
        showToast(t.toastGyroOff);
      }
    },
    [gyroTrackerRef, showToast, t.toastGyroOff]
  );

  const handleChangeMode = useCallback(
    (mode: TrackingMode) => {
      if (petOpenRef.current) {
        const nextMode = mode === 'gyro' ? 'cursor' : mode;
        setTrackingMode(nextMode);
        if (nextMode === 'webcam' && !petStatusRef.current.webcamActive) {
          petSocketRef.current?.send({ type: 'tracking:command', action: 'start-webcam' });
        } else if (shouldRestorePrivacyOnModeChange(nextMode)) {
          if (petStatusRef.current.webcamActive) {
            petSocketRef.current?.send({ type: 'tracking:command', action: 'stop-webcam' });
          }
          restorePrivacyMode();
        }
        return;
      }

      if (mode === 'gyro') {
        if (trackingModeRef.current === 'gyro' && gyroTrackerRef.current.isRunning()) {
          gyroTrackerRef.current.calibrateNeutral();
          showToast(t.toastGyroCalibrated);
          return;
        }
        if (trackerRef.current.isRunning() || cameraStartRef.current) {
          clearCamera();
          setTelemetry(IDLE_TELEMETRY);
        } else {
          restorePrivacyMode();
        }
        const seq = ++gyroStartSeqRef.current;
        void gyroTrackerRef.current
          .start({
            onUnavailable: () => {
              if (gyroStartSeqRef.current !== seq) return;
              setGyroActive(false);
              if (trackingModeRef.current === 'gyro') {
                trackingModeRef.current = 'cursor';
                setTrackingMode('cursor');
              }
              showToast(t.toastGyroUnsupported);
            },
          })
          .then((res) => {
            if (gyroStartSeqRef.current !== seq) {
              if (res.ok) gyroTrackerRef.current.stop();
              return;
            }
            if (!res.ok) {
              setGyroActive(false);
              if (res.reason === 'insecure_context') {
                showToast(t.toastGyroHttpsRequired);
              } else if (res.reason === 'denied') {
                showToast(t.toastGyroDenied);
              } else {
                showToast(t.toastGyroUnsupported);
              }
              return;
            }
            if (
              shouldResetTelemetryOnModeChange({
                nextMode: 'gyro',
                petOpen: petOpenRef.current,
                webcamRunning: trackerRef.current.isRunning(),
                webcamStarting: Boolean(cameraStartRef.current),
                telemetryActive: telemetryActiveRef.current,
              })
            ) {
              setTelemetry(IDLE_TELEMETRY);
            }
            setGyroActive(true);
            trackingModeRef.current = 'gyro';
            setTrackingMode('gyro');
            showToast(t.toastGyroOn);
          });
        return;
      }

      if (gyroTrackerRef.current.isRunning() || trackingModeRef.current === 'gyro') {
        stopGyro(false);
      }

      if (shouldRestorePrivacyOnModeChange(mode) && (trackerRef.current.isRunning() || cameraStartRef.current)) {
        stopWebcam(mode);
        return;
      }
      if (shouldRestorePrivacyOnModeChange(mode)) {
        restorePrivacyMode();
      }
      if (
        shouldResetTelemetryOnModeChange({
          nextMode: mode,
          petOpen: petOpenRef.current,
          webcamRunning: trackerRef.current.isRunning(),
          webcamStarting: Boolean(cameraStartRef.current),
          telemetryActive: telemetryActiveRef.current,
        })
      ) {
        setTelemetry(IDLE_TELEMETRY);
      }
      trackingModeRef.current = mode;
      setTrackingMode(mode);
      const effectiveSource = resolveEffectiveTrackingSource({
        trackingSource: trackingSourceRef.current,
        isMobile: isMobileRef.current,
        isObsMode,
      });
      if (mode === 'webcam' && effectiveSource === 'webcam' && !trackerRef.current.isRunning()) {
        if (isMobileRef.current) {
          setMobileSheet('tracking');
        }
        void startWebcam();
      }
    },
    [
      clearCamera,
      gyroTrackerRef,
      isObsMode,
      restorePrivacyMode,
      showToast,
      startWebcam,
      stopGyro,
      stopWebcam,
      t.toastGyroCalibrated,
      t.toastGyroDenied,
      t.toastGyroHttpsRequired,
      t.toastGyroOn,
      t.toastGyroUnsupported,
      trackerRef,
    ]
  );

  const handleStartPrivacyTracking = useCallback(() => {
    handleChangeTrackingSource('webcam');
    applyTrackingConfigPatch({ privacyMode: true });
    handleChangeMode('webcam');
  }, [applyTrackingConfigPatch, handleChangeMode, handleChangeTrackingSource]);

  const handleSelectExpression = useCallback(
    (id: string) => {
      const preset = EXPRESSION_PRESETS.find((e) => e.id === id);
      pushHistory(t.exprNames[id] ?? preset?.nameZh ?? id);
      setActiveExpressionId(id);
      setActiveVowelId(null);
      if (preset) {
        const resolvedParams = resolveExpressionParams(preset);
        targetExprRef.current = resolvedParams;
        if (petOpenRef.current) {
          for (const [k, v] of Object.entries(resolvedParams)) {
            if (typeof v === 'number') manualParamsRef.current[k as ParamId] = v;
          }
        }
        // Apply alternative 3D eye/mouth overrides cleanly (resetting previous _alt_ parts on switch)
        const curManifest = baseManifestRef.current;
        if (curManifest) {
          const altPatch: Record<string, boolean> = {};
          for (const pt of curManifest.parts) {
            if (pt.id.includes('_alt_')) altPatch[pt.id] = false;
          }
          if (preset.partOverrides) {
            Object.assign(altPatch, preset.partOverrides);
          }
          if (Object.keys(altPatch).length > 0) {
            const nextStates = resolvePartVisibilityWithRules(
              partStatesRef.current,
              altPatch,
              curManifest,
              activePackRef.current.props,
              { autoHiddenParts: autoHiddenPartsRef.current }
            );
            partStatesRef.current = nextStates;
            setPartStates(nextStates);
            petSocketRef.current?.send({
              type: 'frame:params',
              frame: {
                source: 'manual',
                mouthOnly: false,
                params: resolvedParams,
                partVisibility: altPatch,
                ts: Date.now(),
              },
            });
          } else {
            petSocketRef.current?.send({
              type: 'frame:params',
              frame: {
                source: 'manual',
                mouthOnly: false,
                params: resolvedParams,
                ts: Date.now(),
              },
            });
          }
        } else {
          petSocketRef.current?.send({
            type: 'frame:params',
            frame: {
              source: 'manual',
              mouthOnly: false,
              params: resolvedParams,
              ts: Date.now(),
            },
          });
        }
      }
      pushSharedControl({ expressionId: id });
    },
    [manualParamsRef, pushHistory, pushSharedControl, t.exprNames]
  );

  const handleSelectVowel = useCallback((vowel: VowelPreset) => {
    setActiveVowelId(vowel.id);
    targetExprRef.current = { ...vowel.params };
    if (petOpenRef.current) {
      for (const [k, v] of Object.entries(vowel.params)) {
        if (typeof v === 'number') manualParamsRef.current[k as ParamId] = v;
      }
    }
  }, [manualParamsRef]);

  const handleChangeParam = useCallback((id: ParamId, value: number) => {
    targetExprRef.current = null;
    manualParamsRef.current[id] = value;
    setUiParams((prev) => ({ ...prev, [id]: value }));
    if (petOpenRef.current) {
      petSocketRef.current?.send({
        type: 'frame:params',
        frame: {
          source: 'manual',
          mouthOnly: false,
          params: { [id]: value },
          ts: Date.now(),
        },
      });
    }
    if (
      (trackingModeRef.current === 'cursor' ||
        trackingModeRef.current === 'gyro' ||
        trackingModeRef.current === 'demo') &&
      (id.startsWith('ParamAngle') ||
        id.startsWith('ParamBody') ||
        id.startsWith('ParamEyeBall') ||
        id.startsWith('ParamArm'))
    ) {
      handleChangeMode('manual');
    }
  }, [handleChangeMode, manualParamsRef]);

  const handleResetParamGroup = useCallback((groupId: ParamGroupId) => {
    pushHistory(t.reset);
    const defs = filterParamDefinitionsForCapabilities(groupId, capabilities);
    for (const def of defs) {
      manualParamsRef.current[def.id] = def.defaultValue;
    }
    if (targetExprRef.current) {
      const target = { ...targetExprRef.current };
      for (const def of defs) delete target[def.id];
      targetExprRef.current = Object.keys(target).length > 0 ? target : null;
    }
    if (groupId === 'physics') physicsRef.current.reset();
    setUiParams((prev) => {
      const next = { ...prev };
      for (const def of defs) next[def.id] = def.defaultValue;
      return next;
    });
    showToast(t.toastParamsReset, { canUndo: true });
  }, [capabilities, manualParamsRef, physicsRef, pushHistory, showToast, t.reset, t.toastParamsReset]);

  const handleResetParams = useCallback(() => {
    pushHistory(t.reset);
    const def = createDefaultParams();
    manualParamsRef.current = def;
    targetExprRef.current = null;
    physicsRef.current.reset();
    setActiveExpressionId('default');
    setActiveVowelId('REST');
    setUiParams(def);
    if (petOpenRef.current) {
      petSocketRef.current?.send({
        type: 'state:sync',
        state: buildPetSyncState({
          activeExpressionId: 'default',
          manualParams: def,
        }),
      });
    }
    showToast(t.toastParamsReset, { canUndo: true });
  }, [buildPetSyncState, manualParamsRef, physicsRef, pushHistory, showToast, t.reset, t.toastParamsReset]);

  const handleResetView = useCallback(() => {
    setRenderOptions((p) => ({
      ...p,
      zoom: isMobileRef.current ? MOBILE_STAGE.zoom : DESKTOP_STAGE.zoom,
      panX: 0,
      panY: isMobileRef.current ? MOBILE_STAGE.panY : DESKTOP_STAGE.panY,
    }));
    if (trackingModeRef.current === 'gyro' && gyroTrackerRef.current.isRunning()) {
      gyroTrackerRef.current.calibrateNeutral();
      showToast(t.toastGyroCalibrated);
    }
  }, [gyroTrackerRef, showToast, t.toastGyroCalibrated]);

  const handleToggleAudioLipSync = useCallback(async () => {
    if (petOpenRef.current) {
      const nextStop = petStatusRef.current.audioActive;
      petSocketRef.current?.send({
        type: 'tracking:command',
        action: nextStop ? 'stop-audio' : 'start-audio',
      });
      return;
    }
    if (audioActive) {
      audioRef.current.stop();
      setAudioActive(false);
      showToast(t.toastAudioOff);
    } else {
      try {
        await audioRef.current.start();
        setAudioActive(true);
        showToast(t.toastAudioOn);
      } catch {
        showToast(t.toastMicDenied);
      }
    }
  }, [audioActive, audioRef, showToast, t.toastAudioOff, t.toastAudioOn, t.toastMicDenied]);

  const handleCalibrate = useCallback(() => {
    if (petOpenRef.current) {
      petSocketRef.current?.send({ type: 'tracking:command', action: 'calibrate' });
      showToast(t.toastCalibrated);
      return;
    }
    trackerRef.current.calibrateNeutral();
    gyroTrackerRef.current.calibrateNeutral();
    iphoneTrackerRef.current.calibrateNeutral();
    pushSharedControl({ calibrateSeq: Date.now() });
    showToast(t.toastCalibrated);
  }, [gyroTrackerRef, iphoneTrackerRef, pushSharedControl, showToast, t.toastCalibrated, trackerRef]);

  const handleTogglePet = useCallback(async () => {
    if (petBusy || !petStatusRef.current.available) return;
    setPetBusy(true);
    try {
      if (petStatusRef.current.open) {
        const res = await requestClosePet();
        if (res.status) setPetStatus(res.status);
        setTelemetry(IDLE_TELEMETRY);
        restorePrivacyMode();
        showToast(t.toastPetClosed);
      } else {
        const hadWebcam = trackerRef.current.isRunning() || Boolean(cameraStartRef.current);
        const hadAudio = audioActiveRef.current;
        if (hadWebcam) {
          clearCamera();
        }
        if (gyroTrackerRef.current.isRunning()) {
          stopGyro(false);
        }
        if (hadAudio) {
          audioRef.current.stop();
          setAudioActive(false);
        }
        const initialState = buildPetSyncState({
          webcamEnabled: hadWebcam,
          audioLipSyncEnabled: hadAudio,
          ...(hadWebcam
            ? { trackingConfig: restorePrivacyModeConfig(trackingConfigRef.current) }
            : {}),
        });
        const res = await requestOpenPet(initialState);
        if (res.ok && res.status) {
          setHoloCardOpen(false);
          setPetStatus(res.status);
          showToast(t.toastPetOpened);
        } else {
          if (hadWebcam) setTelemetry(IDLE_TELEMETRY);
          if (res.error?.includes('ELECTRON_NOT_INSTALLED')) {
            showToast(t.toastPetElectronMissing);
          } else {
            showToast(t.toastPetFailed);
          }
        }
      }
    } finally {
      setPetBusy(false);
    }
  }, [
    audioRef,
    buildPetSyncState,
    clearCamera,
    petBusy,
    restorePrivacyMode,
    showToast,
    t.toastPetClosed,
    t.toastPetElectronMissing,
    t.toastPetFailed,
    t.toastPetOpened,
    gyroTrackerRef,
    stopGyro,
    trackerRef,
  ]);

  const handlePetCommand = useCallback(async (action: PetCommandAction) => {
    const res = await requestPetCommand(action);
    if (res.status) {
      setPetStatus(res.status);
    }
  }, []);

  const handleRecallMiniStage = useCallback(() => {
    if (miniStageCleanupRef.current) {
      miniStageCleanupRef.current();
    } else if (pipWindowRef.current) {
      closeMiniStageWindow(pipWindowRef.current);
      setPipWindow(null);
      showToast(t.toastMiniStageClosed);
    }
  }, [showToast, t.toastMiniStageClosed]);

  const handleToggleMiniStage = useCallback(async () => {
    if (miniStageBusy || petStatusRef.current.available) return;
    if (pipWindowRef.current) {
      handleRecallMiniStage();
      return;
    }
    if (!isDocumentPipSupported(window)) return;

    setMiniStageBusy(true);
    try {
      const win = await openMiniStageWindow({
        title: `${activeCopy.studioTitle} · ${t.miniStageMode}`,
        theme,
        lang: document.documentElement.lang,
      });

      let cleaned = false;
      const finalizeClose = (notify: boolean) => {
        if (cleaned) return;
        cleaned = true;
        win.removeEventListener('pagehide', onPageHide);
        if (miniStageCleanupRef.current === closeAndNotify) {
          miniStageCleanupRef.current = null;
        }
        setPipWindow((cur) => (cur === win ? null : cur));
        if (notify) {
          showToast(t.toastMiniStageClosed);
        }
      };
      const onPageHide = () => finalizeClose(true);
      const closeAndNotify = () => {
        closeMiniStageWindow(win);
        finalizeClose(true);
      };

      win.addEventListener('pagehide', onPageHide);
      miniStageCleanupRef.current = closeAndNotify;
      setHoloCardOpen(false);
      setPipWindow(win);
      showToast(t.toastMiniStageOpened);
    } catch {
      showToast(t.toastMiniStageFailed);
    } finally {
      setMiniStageBusy(false);
    }
  }, [
    activeCopy.studioTitle,
    handleRecallMiniStage,
    miniStageBusy,
    showToast,
    t.miniStageMode,
    t.toastMiniStageClosed,
    t.toastMiniStageFailed,
    t.toastMiniStageOpened,
    theme,
  ]);

  const handleMiniStageLookAt = useCallback((nx: number, ny: number) => {
    cursorTargetRef.current = { x: nx, y: ny };
  }, []);

  const handleToggleIphoneConnect = useCallback(async () => {
    if (iphoneStatusRef.current.connected) {
      setIphoneConnecting(true);
      try {
        const st = await iphoneTrackerRef.current.disconnectPhone();
        setIphoneStatus(st);
        setTelemetry(IDLE_TELEMETRY);
        showToast(t.toastIphoneDisconnected);
      } finally {
        setIphoneConnecting(false);
      }
      return;
    }

    const cleanIp = iphoneIpInput.trim();
    if (!cleanIp) {
      showToast(t.toastIphoneNeedIp);
      return;
    }
    try {
      window.localStorage.setItem(IPHONE_IP_STORAGE_KEY, cleanIp);
    } catch {
      // ignore storage errors
    }

    setIphoneConnecting(true);
    setTelemetry((prev) => ({ ...prev, error: undefined }));
    try {
      clearCamera();
      const portNum = Number(iphonePortInput.trim()) || 21412;
      const st = await iphoneTrackerRef.current.connectPhone(cleanIp, portNum);
      setIphoneBridgeAvailable(true);
      setIphoneStatus(st);
      trackingSourceRef.current = 'iphone';
      setTrackingSource('iphone');
      trackingModeRef.current = 'webcam';
      setTrackingMode('webcam');
      const partVis: Record<string, boolean> = {};
      for (const [id, ps] of Object.entries(partStatesRef.current)) {
        partVis[id] = ps.visible;
      }
      pushSharedControl({
        characterId: targetCharacterId,
        expressionId: activeExpressionRef.current,
        partVisibility: partVis,
        trackingConfig: trackingConfigRef.current,
      });
      showToast(t.toastIphoneRequested);
    } catch (err) {
      const code = err instanceof Error ? err.message : '';
      const msg =
        code === 'INVALID_IPV4'
          ? t.toastIphoneInvalidIp
          : code === 'BRIDGE_UNAVAILABLE'
            ? t.iphoneBridgeLocalOnly
            : code && code !== 'CONNECT_FAILED'
              ? code
              : t.toastIphoneConnectFailed;
      if (code === 'BRIDGE_UNAVAILABLE') {
        setIphoneBridgeAvailable(false);
      }
      setTelemetry({ ...IDLE_TELEMETRY, error: msg });
      showToast(msg);
    } finally {
      setIphoneConnecting(false);
    }
  }, [
    clearCamera,
    iphoneIpInput,
    iphonePortInput,
    iphoneTrackerRef,
    pushSharedControl,
    showToast,
    t.iphoneBridgeLocalOnly,
    t.toastIphoneConnectFailed,
    t.toastIphoneDisconnected,
    t.toastIphoneInvalidIp,
    t.toastIphoneNeedIp,
    t.toastIphoneRequested,
    targetCharacterId,
  ]);

  const handleCopyShareUrl = useCallback(() => {
    const url = new URL(window.location.href);
    url.search = '';
    url.hash = '';
    url.searchParams.set('char', targetCharacterId);
    url.searchParams.set('mode', trackingMode);
    url.searchParams.set('zoom', renderOptions.zoom.toFixed(2));
    url.searchParams.set('panX', renderOptions.panX.toFixed(2));
    url.searchParams.set('panY', renderOptions.panY.toFixed(2));
    if (renderOptions.backgroundStyle !== 'studio' && renderOptions.backgroundStyle !== 'image') {
      url.searchParams.set('bg', renderOptions.backgroundStyle);
    }
    if (stageCast.guests.length > 0) url.searchParams.set('cast', encodeCast(stageCast));
    if (loadedPackages.length > 0) {
      url.searchParams.set('pkg', loadedPackages.map((p) => p.repo.spec).join(','));
    } else if (activeAccessoryRepo) {
      url.searchParams.set('accessories', activeAccessoryRepo);
    }
    if (holoCardOpen) {
      url.searchParams.set('card', '1');
    }
    const shareUrl = url.toString();
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      void navigator.clipboard.writeText(shareUrl).then(
        () => showToast(t.toastShareCopied),
        () => showToast(shareUrl)
      );
    } else {
      showToast(shareUrl);
    }
  }, [
    holoCardOpen,
    renderOptions.backgroundStyle,
    renderOptions.panX,
    renderOptions.panY,
    renderOptions.zoom,
    showToast,
    stageCast,
    t.toastShareCopied,
    targetCharacterId,
    trackingMode,
  ]);

  const handleCopyObsUrl = useCallback(() => {
    const basePath = `${window.location.origin}${window.location.pathname}`;
    const obsUrl = `${basePath}?obs=1&char=${encodeURIComponent(targetCharacterId)}&zoom=1.25&panY=-0.18`;
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      void navigator.clipboard.writeText(obsUrl).then(
        () => showToast(t.toastObsUrlCopied),
        () => showToast(obsUrl)
      );
    } else {
      showToast(obsUrl);
    }
  }, [showToast, t.toastObsUrlCopied, targetCharacterId]);

  // Probe & subscribe to the local Vite iPhone UDP -> SSE bridge (gracefully skipped on static hosts)
  const shouldProbeBridge = isObsMode || effectiveTrackingSource === 'iphone' || isLocalBridgeHost();
  useEffect(() => {
    if (!shouldProbeBridge) return;
    let cancelled = false;
    let prevIphoneReceiving = false;
    const tracker = iphoneTrackerRef.current;

    async function initBridge() {
      const probed = await tracker.probeBridge();
      if (cancelled) return;
      if (!probed) {
        setIphoneBridgeAvailable(false);
        return;
      }
      setIphoneBridgeAvailable(true);
      setIphoneStatus(probed);
      if (probed.iphoneIp) {
        setIphoneIpInput((cur) => cur || probed.iphoneIp);
      }

      tracker.subscribe({
        onStatus: (st) => {
          setIphoneStatus(st);
          if (st.iphoneIp) {
            setIphoneIpInput((cur) => cur || st.iphoneIp);
          }
          const effectiveSource = resolveEffectiveTrackingSource({
            trackingSource: trackingSourceRef.current,
            isMobile: isMobileRef.current,
            isObsMode,
          });
          const autoMode = evaluateIphoneStatusAutoMode({
            isObsMode,
            petOpen: petOpenRef.current,
            effectiveSource,
            trackingMode: trackingModeRef.current,
            receiving: st.receiving,
            wasIphoneReceiving: prevIphoneReceiving,
          });
          prevIphoneReceiving = autoMode.nextIphoneReceiving;
          if (autoMode.shouldEnterWebcamMode) {
            trackingModeRef.current = 'webcam';
            setTrackingMode('webcam');
          }
          if (
            !st.connected &&
            !petOpenRef.current &&
            effectiveSource === 'iphone' &&
            !trackerRef.current.isRunning()
          ) {
            setTelemetry((prev) => (prev.error ? prev : IDLE_TELEMETRY));
          }
        },
        onControl: (ctrl) => {
          syncedControlRef.current = ctrl;
          if (!isObsMode) return;
          const syncedPack = findCharacterPack(ctrl.characterId);
          if (syncedPack) {
            setTargetCharacterId(syncedPack.id);
          }
          if (ctrl.expressionId) {
            setActiveExpressionId(ctrl.expressionId);
            setActiveVowelId(null);
            const preset = EXPRESSION_PRESETS.find((e) => e.id === ctrl.expressionId);
            if (preset) {
              targetExprRef.current = resolveExpressionParams(preset);
            }
          }
          if (ctrl.partVisibility && typeof ctrl.partVisibility === 'object') {
            const visPatch = ctrl.partVisibility;
            setPartStates((prev) => {
              const next = { ...prev };
              for (const [partId, visible] of Object.entries(visPatch)) {
                next[partId] = { ...(next[partId] ?? { visible: true, opacity: 1 }), visible };
              }
              return next;
            });
          }
          if (ctrl.trackingConfig) {
            const nextCtrlCfg = mergeTrackingConfig(trackingConfigRef.current, ctrl.trackingConfig);
            trackingConfigRef.current = nextCtrlCfg;
            setTrackingConfig(nextCtrlCfg);
          }
          if (ctrl.calibrateSeq && ctrl.calibrateSeq > lastAppliedCalibrateSeqRef.current) {
            lastAppliedCalibrateSeqRef.current = ctrl.calibrateSeq;
            tracker.calibrateNeutral();
          }
        },
        onHotkey: (hk) => {
          if (hk >= 1 && hk <= EXPRESSION_PRESETS.length) {
            const preset = EXPRESSION_PRESETS[hk - 1];
            if (preset) {
              setActiveExpressionId(preset.id);
              setActiveVowelId(null);
              targetExprRef.current = resolveExpressionParams(preset);
              if (!isObsMode) {
                pushSharedControl({ expressionId: preset.id });
              }
            }
          }
        },
      });
    }

    void initBridge();
    return () => {
      cancelled = true;
      tracker.unsubscribe();
    };
  }, [iphoneTrackerRef, isObsMode, pushSharedControl, shouldProbeBridge, trackerRef]);

  const activePackRef = useRef(activePack);
  activePackRef.current = activePack;

  // Local dev Agent Driver WebSocket bridge (Issue #54: AI Agent as Live2D Nakanohito)
  useEffect(() => {
    const engine = new AgentDriverEngine({
      role: 'studio',
      getCanvas: () => canvasRef.current,
      getCapabilities: () => {
        const pack = activePackRef.current;
        const states = partStatesRef.current;
        return {
          role: 'studio',
          characterId: pack.id,
          availableCharacters: CHARACTER_PACKS.map((p) => p.id),
          expressions: EXPRESSION_PRESETS.map((e) => e.id),
          props: pack.props.map((prop) => ({
            id: prop.id,
            label: prop.label.en,
            labelZh: prop.label['zh-CN'],
            visible: Boolean(states[prop.id]?.visible),
          })),
          canRecord: typeof MediaRecorder !== 'undefined',
        };
      },
      onExpression: (expressionId) => {
        const preset = EXPRESSION_PRESETS.find((e) => e.id === expressionId);
        if (!preset) return;
        const resolvedParams = resolveExpressionParams(preset);
        setActiveExpressionId(preset.id);
        setActiveVowelId(null);
        targetExprRef.current = resolvedParams;
        if (petOpenRef.current) {
          for (const [k, v] of Object.entries(resolvedParams)) {
            if (typeof v === 'number') manualParamsRef.current[k as ParamId] = v;
          }
        }
        const curManifest = baseManifestRef.current;
        let syncedAltPatch: Record<string, boolean> | undefined;
        if (curManifest) {
          const altPatch: Record<string, boolean> = {};
          for (const pt of curManifest.parts) {
            if (pt.id.includes('_alt_')) altPatch[pt.id] = false;
          }
          if (preset.partOverrides) Object.assign(altPatch, preset.partOverrides);
          if (Object.keys(altPatch).length > 0) {
            const nextStates = resolvePartVisibilityWithRules(
              partStatesRef.current,
              altPatch,
              curManifest,
              activePackRef.current.props,
              { autoHiddenParts: autoHiddenPartsRef.current }
            );
            partStatesRef.current = nextStates;
            setPartStates(nextStates);
            syncedAltPatch = altPatch;
          }
        }
        petSocketRef.current?.send({
          type: 'frame:params',
          frame: {
            source: 'manual',
            mouthOnly: false,
            params: resolvedParams,
            ...(syncedAltPatch ? { partVisibility: syncedAltPatch } : {}),
            ts: Date.now(),
          },
        });
        pushSharedControl({ expressionId: preset.id });
      },
      onProps: (propsPatch) => {
        const nextStates = resolvePartVisibilityWithRules(
          partStatesRef.current,
          propsPatch,
          baseManifestRef.current,
          activePackRef.current.props,
          { autoHiddenParts: autoHiddenPartsRef.current }
        );
        partStatesRef.current = nextStates;
        setPartStates(nextStates);
        pushSharedControl({ partVisibility: propsPatch });
      },
      onCharacter: (charId) => {
        const matched = findCharacterPack(charId);
        if (!matched) return;
        setTargetCharacterId(matched.id);
        pushSharedControl({ characterId: matched.id });
      },
    });

    agentDriverRef.current = engine;
    engine.connect();
    return () => {
      engine.dispose();
      if (agentDriverRef.current === engine) {
        agentDriverRef.current = null;
      }
    };
  }, [manualParamsRef, pushSharedControl]);

  useEffect(() => {
    agentDriverRef.current?.notifyCapabilitiesChanged();
  }, [activePack.id, partStates]);

  const handleSnapshot = useCallback(() => {
    const dataUrl = rendererRef.current?.captureSnapshot();
    const mainCanvas = canvasRef.current;
    if (!dataUrl || !mainCanvas) return;
    const filename = `${activePack.id}-live2d-${Date.now()}.png`;
    const download = (href: string) => {
      const a = document.createElement('a');
      a.href = href;
      a.download = filename;
      a.click();
      showToast(t.toastSnapshotSaved);
    };
    const backdropUrl =
      renderOptions.backgroundStyle === 'image' ? renderOptions.backgroundImageUrl : null;
    const guests = stageCast.guests;
    if (!backdropUrl && guests.length === 0) {
      download(dataUrl);
      return;
    }
    // Every actor canvas covers the whole stage at the same pixel size, so they stack 1:1.
    const compose = (backdrop: HTMLImageElement | null) => {
      const out = document.createElement('canvas');
      out.width = mainCanvas.width;
      out.height = mainCanvas.height;
      const ctx = out.getContext('2d');
      if (!ctx) {
        download(dataUrl);
        return;
      }
      if (backdrop && backdrop.width > 0 && backdrop.height > 0) {
        const scale = Math.max(out.width / backdrop.width, out.height / backdrop.height);
        const w = backdrop.width * scale;
        const h = backdrop.height * scale;
        ctx.drawImage(backdrop, (out.width - w) / 2, (out.height - h) / 2, w, h);
      }
      const drawGuests = (front: boolean) => {
        for (const guest of guests) {
          if (guest.front !== front) continue;
          const el = stageRef.current?.querySelector<HTMLCanvasElement>(
            `canvas[data-stage-guest="${guest.key}"]`
          );
          if (el && el.width > 0 && el.height > 0) ctx.drawImage(el, 0, 0, out.width, out.height);
        }
      };
      drawGuests(false);
      ctx.drawImage(mainCanvas, 0, 0);
      drawGuests(true);
      download(out.toDataURL('image/png'));
    };
    if (!backdropUrl) {
      compose(null);
      return;
    }
    const backdrop = new Image();
    backdrop.onload = () => compose(backdrop);
    backdrop.onerror = () => compose(null);
    backdrop.src = backdropUrl;
  }, [
    activePack.id,
    renderOptions.backgroundImageUrl,
    renderOptions.backgroundStyle,
    showToast,
    stageCast.guests,
    t.toastSnapshotSaved,
  ]);

  const handleExportRigJson = useCallback(() => {
    if (!manifest) return;
    const payload = {
      ...manifest,
      currentParams: liveParamsRef.current,
      physicsConfig,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${activePack.id}-live2d-rig.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast(t.toastExported);
  }, [activePack.id, liveParamsRef, manifest, physicsConfig, showToast, t.toastExported]);

  const [cubismExportBusy, setCubismExportBusy] = useState(false);
  const [cubismExportResult, setCubismExportResult] = useState<CubismExportSummary | null>(null);
  const cubismExportBusyRef = useRef(false);

  const handleExportCubism = useCallback(async () => {
    if (!manifest || cubismExportBusyRef.current) return;
    const copy = CUBISM_EXPORT_COPY[locale];
    cubismExportBusyRef.current = true;
    setCubismExportBusy(true);
    showToast(copy.working);
    try {
      // Loaded on demand: the PSD / ZIP encoders are only needed for this action.
      const { exportCubismPackage } = await import('./export/cubismExport');
      const result = await exportCubismPackage({ manifest, characterName: manifest.modelName, locale });
      const url = URL.createObjectURL(result.blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = result.filename;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
      setCubismExportResult({
        prompt: result.prompt,
        layerCount: result.layerCount,
        expressionCount: result.expressionCount,
      });
    } catch (err) {
      console.error('[cubism-export]', err);
      showToast(`${copy.failed}: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      cubismExportBusyRef.current = false;
      setCubismExportBusy(false);
    }
  }, [locale, manifest, showToast]);

  const handleCloseCubismExport = useCallback(() => setCubismExportResult(null), []);

  const handleToggleInspector = useCallback(() => {
    setInspectorOpen((v) => !v);
  }, []);
  const handleToggleChrome = useCallback(() => {
    setChromeHidden((v) => !v);
  }, []);
  const handleToggleHoloCard = useCallback(() => {
    setHoloCardOpen((v) => {
      const next = !v;
      if (next) {
        setRegionFeedbackOpen(false);
        setMobileSheet(null);
      } else {
        setHoloCardSettings((prev) => (prev.immersive ? { ...prev, immersive: false } : prev));
      }
      return next;
    });
  }, []);
  const handleChangeHoloCardSettings = useCallback((patch: Partial<HoloCardSettings>) => {
    setHoloCardSettings((prev) => ({ ...prev, ...patch }));
  }, []);
  const handleExitHoloCard = useCallback(() => {
    setHoloCardOpen(false);
    setHoloCardSettings((prev) => (prev.immersive ? { ...prev, immersive: false } : prev));
  }, []);

  const backgroundFileRef = useRef<HTMLInputElement>(null);
  const backgroundObjectUrlRef = useRef<string | null>(null);

  const handlePickBackground = useCallback(() => {
    backgroundFileRef.current?.click();
  }, []);

  const handleBackgroundFile = useCallback((file: File | undefined) => {
    if (!file || !file.type.startsWith('image/')) return;
    if (backgroundObjectUrlRef.current) URL.revokeObjectURL(backgroundObjectUrlRef.current);
    const url = URL.createObjectURL(file);
    backgroundObjectUrlRef.current = url;
    setRenderOptions((prev) => ({ ...prev, backgroundStyle: 'image', backgroundImageUrl: url }));
  }, []);

  useEffect(() => {
    return () => {
      if (backgroundObjectUrlRef.current) URL.revokeObjectURL(backgroundObjectUrlRef.current);
    };
  }, []);

  const defaultBgm = `${import.meta.env.BASE_URL}bgm/default.m4a`;

  const applyMusic = useCallback((choice: MusicChoice, customUrl = musicObjectUrlRef.current) => {
    const audio = bgmRef.current;
    if (!audio || isObsMode) return;
    if (choice === 'off') {
      audio.pause();
      return;
    }
    const next = choice === 'custom' && customUrl ? customUrl : defaultBgm;
    if (audio.getAttribute('data-src') !== next) {
      audio.setAttribute('data-src', next);
      audio.src = next;
      audio.loop = true;
      audio.volume = 0.5;
    }
    void audio.play().catch(() => undefined);
  }, [defaultBgm, isObsMode]);

  const handleChangeMusic = useCallback((choice: MusicChoice) => {
    if (choice === 'custom' && !musicObjectUrlRef.current) {
      musicFileRef.current?.click();
      return;
    }
    writeMusicConsent(choice === 'off' ? 'off' : 'on');
    setMusicPromptOpen(false);
    setMusicChoice(choice);
    applyMusic(choice);
  }, [applyMusic]);

  const handlePickMusic = useCallback(() => {
    musicFileRef.current?.click();
  }, []);

  const handleMusicFile = useCallback((file: File | undefined) => {
    if (!file) return;
    const audioFile = file.type.startsWith('audio/') || /\.(mp3|m4a|aac|wav|ogg|flac|webm)$/i.test(file.name);
    if (!audioFile) return;
    if (musicObjectUrlRef.current) URL.revokeObjectURL(musicObjectUrlRef.current);
    const url = URL.createObjectURL(file);
    musicObjectUrlRef.current = url;
    setCustomMusicUrl(url);
    writeMusicConsent('on');
    setMusicPromptOpen(false);
    setMusicChoice('custom');
    applyMusic('custom', url);
  }, [applyMusic]);

  useEffect(() => {
    if (isObsMode) return;
    applyMusic(musicChoiceRef.current);
    const onGesture = () => {
      const audio = bgmRef.current;
      if (!audio || musicChoiceRef.current === 'off' || !audio.paused) return;
      applyMusic(musicChoiceRef.current);
    };
    window.addEventListener('pointerdown', onGesture);
    return () => window.removeEventListener('pointerdown', onGesture);
  }, [applyMusic, isObsMode]);

  useEffect(() => {
    return () => {
      if (musicObjectUrlRef.current) URL.revokeObjectURL(musicObjectUrlRef.current);
    };
  }, []);

  const handleCloseCommandPalette = useCallback(() => setCommandPaletteOpen(false), []);
  const handleOpenShortcuts = useCallback(() => setShortcutsOpen(true), []);
  const handleCloseShortcuts = useCallback(() => setShortcutsOpen(false), []);
  const handleReplayTour = useCallback(() => setTourOpen(true), []);
  const handleCloseTour = useCallback((markDone: boolean) => {
    setTourOpen(false);
    if (!markDone) return;
    try {
      window.localStorage.setItem(TOUR_DONE_KEY, '1');
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    if (isObsMode || isMobile || musicPromptOpen || qqSupportOpen) return;
    try {
      if (window.localStorage.getItem(TOUR_DONE_KEY) === '1') return;
    } catch {
      return;
    }
    const id = window.setTimeout(() => setTourOpen(true), 500);
    return () => window.clearTimeout(id);
  }, [isObsMode, isMobile, musicPromptOpen, qqSupportOpen]);

  useEffect(() => {
    if (isObsMode || musicPromptOpen) return;
    if (readQqSupportSeen()) return;
    setQqSupportOpen(true);
  }, [isObsMode, musicPromptOpen]);

  useEffect(() => {
    if (!safariBleed.active || musicPromptOpen || qqSupportOpen) return;
    window.scrollTo(0, safariBleed.padTop + 1);
    const id = window.requestAnimationFrame(() => window.scrollTo(0, safariBleed.padTop));
    return () => window.cancelAnimationFrame(id);
  }, [musicPromptOpen, qqSupportOpen, safariBleed.active, safariBleed.padTop]);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.07 : 0.93;
      const [fx, fy] = clientToClip(canvasRef.current ?? stage, e.clientX, e.clientY);
      setRenderOptions((prev) => zoomViewAt(prev, prev.zoom * factor, fx, fy));
    };
    stage.addEventListener('wheel', onWheel, { passive: false });
    return () => stage.removeEventListener('wheel', onWheel);
  }, []);

  // Desktop drag pan (guarded strictly to canvas clicks so HUD buttons inside <main> never start drags)
  const handleStageMouseDown = (e: React.MouseEvent) => {
    if (e.button !== 0 || e.target !== canvasRef.current) return;
    isDraggingRef.current = true;
    dragStartRef.current = {
      x: e.clientX,
      y: e.clientY,
      panX: renderOptions.panX,
      panY: renderOptions.panY,
    };
  };

  const handleStageMouseMove = (e: React.MouseEvent) => {
    if (!isDraggingRef.current) return;
    const dx = ((e.clientX - dragStartRef.current.x) / window.innerWidth) * 2;
    const dy = -((e.clientY - dragStartRef.current.y) / window.innerHeight) * 2;
    setRenderOptions((prev) => ({
      ...prev,
      panX: clampPan(dragStartRef.current.panX + dx, prev.zoom),
      panY: clampPan(dragStartRef.current.panY + dy, prev.zoom),
    }));
  };

  const handleStageMouseUp = () => {
    isDraggingRef.current = false;
  };

  const handleStageDoubleClick = (e: React.MouseEvent) => {
    if (e.target !== canvasRef.current) return;
    handleResetView();
  };

  // Mobile native multi-touch gestures: 1-finger follow/pan, 2-finger pinch-zoom & pan, double-tap reset
  const handleStageTouchStart = (e: React.TouchEvent) => {
    if (e.target !== canvasRef.current) return;
    const g = touchGestureRef.current;
    if (e.touches.length === 1) {
      const touch = e.touches[0];
      const now = Date.now();
      if (now - g.lastTapTime < 280) {
        handleResetView();
        g.lastTapTime = 0;
        g.mode = 'none';
        return;
      }
      g.lastTapTime = now;
      g.mode = 'single';
      g.startX = touch.clientX;
      g.startY = touch.clientY;
      g.startPanX = renderOptionsRef.current.panX;
      g.startPanY = renderOptionsRef.current.panY;

      if (trackingModeRef.current === 'cursor') {
        const nx = (touch.clientX / window.innerWidth) * 2 - 1;
        const ny = -((touch.clientY / window.innerHeight) * 2 - 1);
        cursorTargetRef.current = {
          x: Math.max(-1, Math.min(1, nx)),
          y: Math.max(-1, Math.min(1, ny)),
        };
      }
    } else if (e.touches.length === 2) {
      const [t0, t1] = [e.touches[0], e.touches[1]];
      const dist = Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY);
      g.mode = 'pinch';
      g.startDist = Math.max(10, dist);
      g.startZoom = renderOptionsRef.current.zoom;
      g.startX = (t0.clientX + t1.clientX) * 0.5;
      g.startY = (t0.clientY + t1.clientY) * 0.5;
      g.startPanX = renderOptionsRef.current.panX;
      g.startPanY = renderOptionsRef.current.panY;
    }
  };

  const handleStageTouchMove = (e: React.TouchEvent) => {
    const g = touchGestureRef.current;
    if (g.mode === 'single' && e.touches.length === 1) {
      const touch = e.touches[0];
      if (trackingModeRef.current === 'cursor') {
        const nx = (touch.clientX / window.innerWidth) * 2 - 1;
        const ny = -((touch.clientY / window.innerHeight) * 2 - 1);
        cursorTargetRef.current = {
          x: Math.max(-1, Math.min(1, nx)),
          y: Math.max(-1, Math.min(1, ny)),
        };
      } else {
        const dx = ((touch.clientX - g.startX) / window.innerWidth) * 2;
        const dy = -((touch.clientY - g.startY) / window.innerHeight) * 2;
        setRenderOptions((prev) => ({
          ...prev,
          panX: clampPan(g.startPanX + dx, prev.zoom),
          panY: clampPan(g.startPanY + dy, prev.zoom),
        }));
      }
    } else if (g.mode === 'pinch' && e.touches.length === 2) {
      const [t0, t1] = [e.touches[0], e.touches[1]];
      const dist = Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY);
      const midX = (t0.clientX + t1.clientX) * 0.5;
      const midY = (t0.clientY + t1.clientY) * 0.5;
      const nextZoom = clampZoom(g.startZoom * (dist / g.startDist));
      const k = nextZoom / g.startZoom;
      // Keep the model point that was under the fingers at gesture start under their midpoint now.
      const [sx, sy] = clientToClip(canvasRef.current, g.startX, g.startY);
      const [mx, my] = clientToClip(canvasRef.current, midX, midY);
      setRenderOptions((prev) => ({
        ...prev,
        zoom: nextZoom,
        panX: clampPan(mx - (sx - g.startPanX) * k, nextZoom),
        panY: clampPan(my - (sy - g.startPanY) * k, nextZoom),
      }));
    }
  };

  const handleStageTouchEnd = (e: React.TouchEvent) => {
    if (e.touches.length === 0) {
      touchGestureRef.current.mode = 'none';
    }
  };

  const stageCopy = STAGE_COPY[locale];
  const handleChangeCast = useCallback((updater: (prev: StageCast) => StageCast) => {
    setStageCast(updater);
  }, []);
  const handleToggleCastPanel = useCallback(() => {
    setAccessoryPanelOpen(false);
    setCastPanelOpen((v) => !v);
  }, []);
  const handleCloseCastPanel = useCallback(() => setCastPanelOpen(false), []);
  const handleToggleAccessoryPanel = useCallback(() => {
    setCastPanelOpen(false);
    setAccessoryPanelOpen((v) => !v);
  }, []);
  const handleCloseAccessoryPanel = useCallback(() => setAccessoryPanelOpen(false), []);
  const handleChangeWornAccessories = useCallback(
    (updater: (prev: WornAccessory[]) => WornAccessory[]) => setWornAccessories(updater),
    []
  );
  const handleGuestLoadError = useCallback(
    (message: string) => showToast(stageCopy.guestLoadFailed.replace('{msg}', message)),
    [showToast, stageCopy.guestLoadFailed]
  );
  // Overlays that map screen points onto the main model (region feedback) need the main
  // actor's own view, not the stage-level zoom / pan.
  const mainActorView = useMemo<RenderOptions>(
    () =>
      stageCast.guests.length === 0
        ? renderOptions
        : applyActorView(renderOptions, stageCast.main, { ...renderOptions }),
    [renderOptions, stageCast.guests.length, stageCast.main]
  );

  const customBackgroundUrl =
    renderOptions.backgroundStyle === 'image' ? renderOptions.backgroundImageUrl : null;

  const stageBgClass = isObsMode
    ? ''
    : activeStageTheme
      ? ''
      : renderOptions.backgroundStyle === 'transparent'
        ? 'checker-backdrop'
        : renderOptions.backgroundStyle === 'studio'
          ? 'studio-stage-grid'
          : '';

  const stageBgStyle: React.CSSProperties = isObsMode
    ? { background: 'transparent' }
    : activeStageTheme?.backgroundImageUrl
      ? {
          backgroundColor: '#10141c',
          backgroundImage: `url("${activeStageTheme.backgroundImageUrl}")`,
          backgroundSize: 'cover',
          backgroundPosition: 'center',
          backgroundRepeat: 'no-repeat',
        }
      : activeStageTheme?.backgroundCss
        ? { background: activeStageTheme.backgroundCss }
        : customBackgroundUrl
          ? {
              backgroundColor: '#10141c',
              backgroundImage: `url("${customBackgroundUrl}")`,
              backgroundSize: 'cover',
              backgroundPosition: 'center',
              backgroundRepeat: 'no-repeat',
            }
          : renderOptions.backgroundStyle === 'dark'
            ? { background: 'radial-gradient(circle at 50% 40%, #17223a 0%, #090d16 100%)' }
            : renderOptions.backgroundStyle === 'chroma'
              ? { background: '#00b140' }
              : {};

  const miniStageAvailable = shouldShowMiniStageButton({
    petBridgeAvailable: petStatus.available,
    petBridgeChecked,
    isMobile,
    pipSupported,
  });

  // Auto-start webcam face tracking in OBS mode only when explicitly requested via ?obs=1&mode=webcam&source=webcam
  useEffect(() => {
    if (
      isObsMode &&
      initialQueryRef.current.mode === 'webcam' &&
      initialQueryRef.current.source === 'webcam'
    ) {
      void startWebcam();
    }
  }, [initialQueryRef, isObsMode, startWebcam]);

  // Global keyboard-first studio shortcuts
  useEffect(() => {
    if (isObsMode) return;
    const onKey = (e: KeyboardEvent) => {
      if (privacyConfirmOpen) {
        if (e.key === 'Escape') {
          e.preventDefault();
          setPrivacyConfirmOpen(false);
        }
        return;
      }
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setShortcutsOpen(false);
        setCommandPaletteOpen((v) => !v);
        return;
      }
      if (mod && e.key.toLowerCase() === 'z') {
        if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
        e.preventDefault();
        if (e.shiftKey) {
          handleRedo();
        } else {
          handleUndo();
        }
        return;
      }
      if (e.key === 'Escape') {
        if (commandPaletteOpen) {
          setCommandPaletteOpen(false);
          return;
        }
        if (shortcutsOpen) {
          setShortcutsOpen(false);
          return;
        }
        return;
      }
      if (commandPaletteOpen || shortcutsOpen) return;
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement ||
        e.target instanceof HTMLSelectElement
      ) {
        return;
      }
      if (mod || e.altKey) return;

      const lower = e.key.toLowerCase();
      if (e.key === '?') {
        e.preventDefault();
        setShortcutsOpen(true);
      } else if (lower === 'm' && CHARACTER_PACKS.length > 1) {
        e.preventDefault();
        handleSelectCharacter(getNextCharacterId(targetCharacterId));
      } else if (lower === 'w') {
        e.preventDefault();
        setRenderOptions((p) => ({ ...p, showMeshWireframe: !p.showMeshWireframe }));
      } else if (lower === 'd') {
        e.preventDefault();
        handleToggleTheme();
      } else if (lower === 'i') {
        e.preventDefault();
        handleToggleInspector();
      } else if (lower === 'h') {
        e.preventDefault();
        handleToggleChrome();
      } else if (lower === 'a' && outfitAccessoryIds.length > 0) {
        e.preventDefault();
        handleToggleOutfitAccessories();
      } else if (e.key === '0') {
        e.preventDefault();
        handleResetView();
      } else if (e.key === ' ') {
        e.preventDefault();
        handleChangeMode(trackingModeRef.current === 'demo' ? 'cursor' : 'demo');
      } else {
        const idx = parseInt(e.key, 10);
        if (idx >= 1 && idx <= EXPRESSION_PRESETS.length) {
          handleSelectExpression(EXPRESSION_PRESETS[idx - 1].id);
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [
    commandPaletteOpen,
    handleChangeMode,
    handleRedo,
    handleResetView,
    handleSelectCharacter,
    handleSelectExpression,
    handleToggleChrome,
    handleToggleInspector,
    handleToggleOutfitAccessories,
    handleToggleTheme,
    handleUndo,
    isObsMode,
    outfitAccessoryIds.length,
    privacyConfirmOpen,
    shortcutsOpen,
    targetCharacterId,
  ]);

  return (
    <div
      className={
        safariBleed.active
          ? 'relative w-full select-none'
          : 'fixed inset-0 overflow-hidden select-none'
      }
      style={safariBleed.active ? { height: safariBleed.bandH } : undefined}
    >
      {/* Hidden video element for headless OBS webcam mode */}
      {isObsMode && (
        <video
          ref={videoRef}
          playsInline
          autoPlay
          muted
          className="fixed w-px h-px opacity-0 pointer-events-none"
        />
      )}

      {/* Desktop Chrome (>= 1024px) */}
      {!isObsMode && !isMobile && (
        <div className={chromeHidden || (holoCardOpen && holoCardSettings.immersive) ? 'chrome-off' : 'contents'}>
        <>
          <TopToolbar
            activeCharacterId={targetCharacterId}
            onSelectCharacter={handleSelectCharacter}
            characterLoading={isSwitchingCharacter}
            showMeshWireframe={renderOptions.showMeshWireframe}
            backgroundStyle={renderOptions.backgroundStyle}
            hasCustomBackground={Boolean(renderOptions.backgroundImageUrl)}
            castOpen={castPanelOpen}
            castCount={stageCast.guests.length + 1}
            onToggleCast={handleToggleCastPanel}
            accessoryOpen={accessoryPanelOpen}
            accessoryCount={wornAccessories.length}
            onToggleAccessories={handleToggleAccessoryPanel}
            onUploadBackground={handlePickBackground}
            onChangeRenderOptions={handleChangeRenderOptions}
            musicChoice={musicChoice}
            hasCustomMusic={Boolean(customMusicUrl)}
            onChangeMusic={handleChangeMusic}
            onUploadMusic={handlePickMusic}
            theme={theme}
            onToggleTheme={handleToggleTheme}
            onSnapshot={handleSnapshot}
            onCopyShareUrl={handleCopyShareUrl}
            holoCardOpen={holoCardOpen}
            onToggleHoloCard={handleToggleHoloCard}
            petBridgeAvailable={petStatus.available}
            petOpen={petStatus.open}
            petBusy={petBusy}
            onTogglePet={() => void handleTogglePet()}
            miniStageAvailable={miniStageAvailable}
            miniStageOpen={miniStageOpen}
            miniStageBusy={miniStageBusy}
            onToggleMiniStage={() => void handleToggleMiniStage()}
            onReplayTour={handleReplayTour}
            onToggleChrome={handleToggleChrome}
          />

          {!holoCardOpen && (
            <>
              <TrackingDock
                activeExpressionId={activeExpressionId}
                onSelectExpression={handleSelectExpression}
                activeVowelId={activeVowelId}
                onSelectVowel={handleSelectVowel}
                characterProps={activePack.props}
                partStates={partStates}
                onToggleProp={handleToggleProp}
                onToggleAllProps={handleToggleAllProps}
                outfitAccessoryIds={outfitAccessoryIds}
                onToggleOutfitAccessories={handleToggleOutfitAccessories}
                trackingConfig={trackingConfig}
                onChangeTrackingConfig={handleChangeTrackingConfig}
                telemetry={telemetry}
                webcamActive={webcamActive}
                cameraStarting={cameraStarting}
                onToggleCamera={handleToggleCamera}
                onCalibrate={handleCalibrate}
                onToggleAudioLipSync={() => void handleToggleAudioLipSync()}
                audioActive={petStatus.open ? petStatus.audioActive : audioActive}
                videoRef={videoRef}
                overlayCanvasRef={overlayCanvasRef}
                trackingSource={trackingSource}
                onChangeTrackingSource={handleChangeTrackingSource}
                iphoneBridgeAvailable={iphoneBridgeAvailable}
                iphoneStatus={iphoneStatus}
                iphoneIpInput={iphoneIpInput}
                onChangeIphoneIpInput={setIphoneIpInput}
                iphonePortInput={iphonePortInput}
                onChangeIphonePortInput={setIphonePortInput}
                iphoneConnecting={iphoneConnecting}
                onToggleIphoneConnect={() => void handleToggleIphoneConnect()}
                onCopyObsUrl={handleCopyObsUrl}
                onTriggerHatTip={capabilities.necklessMascot ? handleTriggerHatTip : undefined}
              />

              <InspectorPanel
                open={inspectorOpen}
                onToggleOpen={handleToggleInspector}
                tab={inspectorTab}
                onChangeTab={setInspectorTab}
                capabilities={capabilities}
                params={uiParams}
                onChangeParam={handleChangeParam}
                onResetParamGroup={handleResetParamGroup}
                manifest={manifest}
                partStates={partStates}
                onChangePartState={handleChangePartState}
                onTogglePartGroup={handleTogglePartGroup}
                onResetParts={handleResetParts}
                physicsConfig={physicsConfig}
                onChangePhysics={handleChangePhysics}
                onResetPhysics={handleResetPhysics}
                onExportRigJson={handleExportRigJson}
                onExportCubism={handleExportCubism}
                cubismExportBusy={cubismExportBusy}
              />

              <WorkshopShelf placement="desktop" />
            </>
          )}
        </>
        </div>
      )}

      {/* Mobile & Compact Tablet Chrome (< 1024px) */}
      {!isObsMode && isMobile && !holoCardOpen && (
        <div
          className={
            chromeHidden
              ? 'chrome-off'
              : safariBleed.active
                ? 'absolute left-0 right-0 z-20 pointer-events-none'
                : 'contents'
          }
          style={
            !chromeHidden && safariBleed.active
              ? {
                  top: safariBleed.padTop,
                  height: safariBleed.visualH,
                  transform: 'translateZ(0)',
                }
              : undefined
          }
        >
        <MobileStudioChrome
          activeCharacterId={targetCharacterId}
          onSelectCharacter={handleSelectCharacter}
          characterLoading={isSwitchingCharacter}
          capabilities={capabilities}
          characterProps={activePack.props}
          onToggleProp={handleToggleProp}
          onToggleAllProps={handleToggleAllProps}
          outfitAccessoryIds={outfitAccessoryIds}
          onToggleOutfitAccessories={handleToggleOutfitAccessories}
          activeSheet={mobileSheet}
          onChangeSheet={setMobileSheet}
          trackingMode={trackingMode}
          onChangeMode={handleChangeMode}
          gyroActive={gyroActive}
          renderOptions={renderOptions}
          onUploadBackground={handlePickBackground}
          castCount={stageCast.guests.length + 1}
          onToggleCast={handleToggleCastPanel}
          accessoryCount={wornAccessories.length}
          onToggleAccessories={handleToggleAccessoryPanel}
          onChangeRenderOptions={handleChangeRenderOptions}
          musicChoice={musicChoice}
          hasCustomMusic={Boolean(customMusicUrl)}
          onChangeMusic={handleChangeMusic}
          onUploadMusic={handlePickMusic}
          onResetView={handleResetView}
          theme={theme}
          onToggleTheme={handleToggleTheme}
          onSnapshot={handleSnapshot}
          onCopyShareUrl={handleCopyShareUrl}
          holoCardOpen={holoCardOpen}
          onToggleHoloCard={handleToggleHoloCard}
          onlineLabel={onlineLabel}
          activeExpressionId={activeExpressionId}
          onSelectExpression={handleSelectExpression}
          activeVowelId={activeVowelId}
          onSelectVowel={handleSelectVowel}
          trackingConfig={trackingConfig}
          onChangeTrackingConfig={handleChangeTrackingConfig}
          telemetry={telemetry}
          webcamActive={webcamActive}
          cameraStarting={cameraStarting}
          onToggleCamera={handleToggleCamera}
          onCalibrate={handleCalibrate}
          onToggleAudioLipSync={() => void handleToggleAudioLipSync()}
          audioActive={petStatus.open ? petStatus.audioActive : audioActive}
          videoRef={videoRef}
          overlayCanvasRef={overlayCanvasRef}
          params={uiParams}
          onChangeParam={handleChangeParam}
          onResetParams={handleResetParams}
          manifest={manifest}
          partStates={partStates}
          onChangePartState={handleChangePartState}
          physicsConfig={physicsConfig}
          onChangePhysics={handleChangePhysics}
          onExportRigJson={handleExportRigJson}
          onExportCubism={handleExportCubism}
          cubismExportBusy={cubismExportBusy}
          onToggleChrome={handleToggleChrome}
        />
        </div>
      )}

      {/* Full-Bleed Live2D WebGL2 Stage (Mouse + Multi-Touch Pinch/Pan/Follow) */}
      <main
        data-tour="stage"
        ref={stageRef}
        className={`${safariBleed.active ? 'absolute inset-0' : 'fixed inset-0'} z-0 flex items-center justify-center touch-none cursor-grab active:cursor-grabbing ${stageBgClass}`}
        style={stageBgStyle}
        onMouseDown={handleStageMouseDown}
        onMouseMove={handleStageMouseMove}
        onMouseUp={handleStageMouseUp}
        onMouseLeave={handleStageMouseUp}
        onDoubleClick={handleStageDoubleClick}
        onTouchStart={handleStageTouchStart}
        onTouchMove={handleStageTouchMove}
        onTouchEnd={handleStageTouchEnd}
        onTouchCancel={handleStageTouchEnd}
      >
        {stageCast.guests.map((guest) => (
          <GuestActorCanvas
            key={guest.key}
            actor={guest}
            registry={guestRuntimesRef.current}
            hidden={petStatus.open || miniStageOpen || holoCardOpen}
            onError={handleGuestLoadError}
          />
        ))}
        <canvas
          ref={canvasRef}
          className={`w-full h-full block relative z-10 stage-canvas-transition ${
            petStatus.open || miniStageOpen || holoCardOpen ? 'opacity-0 pointer-events-none' : ''
          }`}
          style={{
            opacity:
              petStatus.open || miniStageOpen || holoCardOpen
                ? 0
                : isSwitchingCharacter
                  ? 0.65
                  : 1,
            transform: isSwitchingCharacter ? 'scale(0.985)' : 'scale(1)',
          }}
        />

        {holoCardOpen && !isObsMode && !petStatus.open && !miniStageOpen && (
          <Suspense fallback={null}>
            <LazyHoloCardStage
              characterName={activeCopy.name}
              characterSubtitle={activeCopy.tagline}
              characterId={targetCharacterId}
              characterLoading={isSwitchingCharacter}
              settings={holoCardSettings}
              isMobile={isMobile}
              chromeHidden={chromeHidden}
              renderHookRef={holoCardRenderRef}
              live2dCanvasRef={canvasRef}
              onChangeSettings={handleChangeHoloCardSettings}
              onExit={handleExitHoloCard}
              onToast={showToast}
            />
          </Suspense>
        )}

        {!petStatus.open && !isObsMode && miniStageOpen && (
          <div
            onMouseDown={(e) => e.stopPropagation()}
            onDoubleClick={(e) => e.stopPropagation()}
            className="absolute z-20 w-[372px] max-w-[90vw] rounded-[24px] hig-material-elevated p-6 flex flex-col items-center text-center gap-4"
          >
            <div
              className="w-12 h-12 rounded-2xl flex items-center justify-center"
              style={{
                background: 'var(--md-sys-color-primary-container)',
                color: 'var(--md-sys-color-on-primary-container)',
              }}
            >
              <PictureInPicture2 className="w-6 h-6" />
            </div>

            <div className="flex flex-col gap-1.5">
              <h2 className="text-[16px] font-semibold text-[var(--md-sys-color-on-surface)]">
                {t.miniStageStageTitle}
              </h2>
              <p className="text-[12.5px] leading-relaxed text-[var(--md-sys-color-on-surface-variant)]">
                {t.miniStageStageDesc}
              </p>
              <p
                className="text-[11.5px] leading-relaxed rounded-xl px-3 py-2 mt-1"
                style={{
                  background: 'var(--md-sys-color-surface-container)',
                  color: 'var(--md-sys-color-on-surface-variant)',
                }}
              >
                {t.miniStageLimitNote}
              </p>
            </div>

            <div className="flex flex-wrap items-center justify-center gap-1.5">
              <span
                className="px-2.5 py-0.5 rounded-full text-[11px] font-medium"
                style={{
                  background: 'var(--md-sys-color-secondary-container)',
                  color: 'var(--md-sys-color-on-secondary-container)',
                }}
              >
                {activeCopy.name}
              </span>
              {trackingMode === 'webcam' && telemetry.active && (
                <span
                  className="px-2.5 py-0.5 rounded-full text-[11px] font-medium"
                  style={{
                    background: 'var(--md-sys-color-tertiary-container)',
                    color: 'var(--md-sys-color-on-tertiary-container)',
                  }}
                >
                  {t.liveTracking}
                </span>
              )}
            </div>

            <div className="w-full pt-1">
              <button
                type="button"
                onClick={handleRecallMiniStage}
                className="md3-interactive w-full h-9 rounded-full text-[13px] font-medium cursor-pointer"
                style={{
                  background: 'var(--md-sys-color-primary)',
                  color: 'var(--md-sys-color-on-primary)',
                }}
              >
                {t.miniStageRecall}
              </button>
            </div>
          </div>
        )}

        {!isObsMode && !petStatus.open && (
          <RegionFeedback
            active={regionFeedbackOpen && !chromeHidden}
            onClose={closeRegionFeedback}
            canvasRef={canvasRef}
            manifest={manifest}
            view={mainActorView}
            getParams={() => liveParamsRef.current}
            characterName={activeCopy.name}
            locale={locale}
            onToast={showToast}
            onCountChange={setRegionFeedbackCount}
          />
        )}

        {petStatus.open && !isObsMode && (
          <div
            onMouseDown={(e) => e.stopPropagation()}
            className="absolute z-20 w-[360px] max-w-[90vw] rounded-[24px] hig-material-elevated p-6 flex flex-col items-center text-center gap-4"
          >
            <div
              className="w-12 h-12 rounded-2xl flex items-center justify-center"
              style={{
                background: 'var(--md-sys-color-primary-container)',
                color: 'var(--md-sys-color-on-primary-container)',
              }}
            >
              <PictureInPicture2 className="w-6 h-6" />
            </div>

            <div className="flex flex-col gap-1.5">
              <h2 className="text-[16px] font-semibold text-[var(--md-sys-color-on-surface)]">
                {t.petStageTitle}
              </h2>
              <p className="text-[12.5px] leading-relaxed text-[var(--md-sys-color-on-surface-variant)]">
                {t.petStageDesc}
              </p>
            </div>

            <div className="flex flex-wrap items-center justify-center gap-1.5">
              <span
                className="px-2.5 py-0.5 rounded-full text-[11px] font-medium"
                style={{
                  background: 'var(--md-sys-color-secondary-container)',
                  color: 'var(--md-sys-color-on-secondary-container)',
                }}
              >
                {activeCopy.name}
              </span>
              {petStatus.webcamActive && (
                <span
                  className="px-2.5 py-0.5 rounded-full text-[11px] font-medium"
                  style={{
                    background: 'var(--md-sys-color-tertiary-container)',
                    color: 'var(--md-sys-color-on-tertiary-container)',
                  }}
                >
                  {t.petTrackingActive}
                </span>
              )}
              {petStatus.clickThroughLocked && (
                <span
                  className="px-2.5 py-0.5 rounded-full text-[11px] font-medium"
                  style={{
                    background: 'var(--md-sys-color-surface-container-highest)',
                    color: 'var(--md-sys-color-on-surface)',
                  }}
                >
                  {t.petLockedBadge}
                </span>
              )}
              {!petStatus.visible && (
                <span
                  className="px-2.5 py-0.5 rounded-full text-[11px] font-medium"
                  style={{
                    background: 'var(--md-sys-color-error-container)',
                    color: 'var(--md-sys-color-on-error-container)',
                  }}
                >
                  {t.petHiddenBadge}
                </span>
              )}
            </div>

            <div className="w-full flex flex-col gap-2 pt-1">
              <button
                type="button"
                disabled={petBusy}
                onClick={() => void handleTogglePet()}
                className="md3-interactive w-full h-9 rounded-full text-[13px] font-medium cursor-pointer disabled:opacity-60"
                style={{
                  background: 'var(--md-sys-color-primary)',
                  color: 'var(--md-sys-color-on-primary)',
                }}
              >
                {t.petRecall}
              </button>

              <div className="grid grid-cols-3 gap-1.5">
                <button
                  type="button"
                  onClick={() => void handlePetCommand('toggle-visible')}
                  className="md3-interactive h-8 px-2 rounded-full text-[11.5px] font-medium flex items-center justify-center gap-1 cursor-pointer"
                  style={{
                    background: 'var(--md-sys-color-surface-container)',
                    color: 'var(--md-sys-color-on-surface)',
                    border: '1px solid var(--md-sys-color-outline-variant)',
                  }}
                >
                  {petStatus.visible ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                  <span className="truncate">{petStatus.visible ? t.petHide : t.petShow}</span>
                </button>

                <button
                  type="button"
                  onClick={() => void handlePetCommand('toggle-lock')}
                  className="md3-interactive h-8 px-2 rounded-full text-[11.5px] font-medium flex items-center justify-center gap-1 cursor-pointer"
                  style={{
                    background: petStatus.clickThroughLocked
                      ? 'var(--md-sys-color-secondary-container)'
                      : 'var(--md-sys-color-surface-container)',
                    color: petStatus.clickThroughLocked
                      ? 'var(--md-sys-color-on-secondary-container)'
                      : 'var(--md-sys-color-on-surface)',
                    border: '1px solid var(--md-sys-color-outline-variant)',
                  }}
                >
                  {petStatus.clickThroughLocked ? (
                    <Unlock className="w-3.5 h-3.5" />
                  ) : (
                    <Lock className="w-3.5 h-3.5" />
                  )}
                  <span className="truncate">
                    {petStatus.clickThroughLocked ? t.petUnlock : t.petLock}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => void handlePetCommand('reset-bounds')}
                  className="md3-interactive h-8 px-2 rounded-full text-[11.5px] font-medium flex items-center justify-center gap-1 cursor-pointer"
                  style={{
                    background: 'var(--md-sys-color-surface-container)',
                    color: 'var(--md-sys-color-on-surface)',
                    border: '1px solid var(--md-sys-color-outline-variant)',
                  }}
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span className="truncate">{t.reset}</span>
                </button>
              </div>
            </div>
          </div>
        )}

        {isInitialLoading && (
          <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-3 pointer-events-none">
            <div className="w-10 h-10 rounded-full border-[3px] border-[var(--md-sys-color-primary)] border-t-transparent animate-spin" />
            <p className="text-[13px] font-medium text-[var(--md-sys-color-on-surface-variant)]">
              {t.loadingModel}
            </p>
          </div>
        )}

        {loadError && (
          <div
            className="absolute z-20 px-4 py-3 rounded-[16px] text-[13px] font-medium"
            style={{
              background: 'var(--md-sys-color-error-container)',
              color: 'var(--md-sys-color-on-error-container)',
            }}
          >
            {t.loadFailed}: {loadError}
          </div>
        )}

        {/* Desktop Floating Bottom Stage HUD Pill */}
        {!isObsMode && !isMobile && !holoCardOpen && (
          <div
            data-tour="hud"
            className={`fixed bottom-4 left-1/2 -translate-x-1/2 z-20 flex items-center gap-2 ${
              chromeHidden ? 'chrome-off' : ''
            }`}
          >
          <DesktopModeCapsule
            trackingMode={trackingMode}
            onChangeMode={handleChangeMode}
            faceDetected={telemetry.faceDetected}
            gyroActive={gyroActive}
          />
          <div className="h-10 px-2 rounded-full hig-material flex items-center gap-1">
            <button
              type="button"
              onClick={handleUndo}
              disabled={!historyMeta.canUndo}
              className="md3-interactive w-7 h-7 rounded-full flex items-center justify-center cursor-pointer disabled:opacity-35 disabled:cursor-default hover:bg-black/5 dark:hover:bg-white/10"
              title={`${t.undo} (⌘Z)`}
              aria-label={t.undo}
            >
              <Undo2 className="w-3.5 h-3.5" />
            </button>

            <button
              type="button"
              onClick={handleRedo}
              disabled={!historyMeta.canRedo}
              className="md3-interactive w-7 h-7 rounded-full flex items-center justify-center cursor-pointer disabled:opacity-35 disabled:cursor-default hover:bg-black/5 dark:hover:bg-white/10"
              title={`${t.redo} (⌘⇧Z)`}
              aria-label={t.redo}
            >
              <Redo2 className="w-3.5 h-3.5" />
            </button>

            <button
              type="button"
              onClick={() => setRegionFeedbackOpen((v) => !v)}
              aria-pressed={regionFeedbackOpen}
              className="md3-interactive relative w-7 h-7 rounded-full flex items-center justify-center cursor-pointer hover:bg-black/5 dark:hover:bg-white/10"
              style={
                regionFeedbackOpen
                  ? { background: 'var(--md-sys-color-primary)', color: 'var(--md-sys-color-on-primary)' }
                  : undefined
              }
              title={REGION_FEEDBACK_COPY[locale].button}
              aria-label={REGION_FEEDBACK_COPY[locale].button}
            >
              <SquareDashedMousePointer className="w-3.5 h-3.5" />
              {regionFeedbackCount > 0 && (
                <span
                  className="absolute -top-1 -right-1 min-w-[14px] h-[14px] px-0.5 rounded-full text-[9px] font-bold font-mono-num flex items-center justify-center"
                  style={{ background: '#ff2d2d', color: '#fff' }}
                >
                  {regionFeedbackCount}
                </span>
              )}
            </button>

            <div className="w-px h-4 mx-0.5" style={{ background: 'var(--hig-separator)' }} />

            <button
              type="button"
              onClick={() =>
                setRenderOptions((p) => zoomView(p, p.zoom / ZOOM_BUTTON_STEP))
              }
              className="md3-interactive w-7 h-7 rounded-full flex items-center justify-center cursor-pointer hover:bg-black/5 dark:hover:bg-white/10"
              title={t.zoomOut}
            >
              <ZoomOut className="w-3.5 h-3.5" />
            </button>

            <span className="font-mono-num text-[11px] font-semibold w-11 text-center">
              {Math.round(renderOptions.zoom * 100)}%
            </span>

            <button
              type="button"
              onClick={() =>
                setRenderOptions((p) => zoomView(p, p.zoom * ZOOM_BUTTON_STEP))
              }
              className="md3-interactive w-7 h-7 rounded-full flex items-center justify-center cursor-pointer hover:bg-black/5 dark:hover:bg-white/10"
              title={t.zoomIn}
            >
              <ZoomIn className="w-3.5 h-3.5" />
            </button>

            <div className="w-px h-4 mx-0.5" style={{ background: 'var(--hig-separator)' }} />

            <button
              type="button"
              onClick={handleResetView}
              className="md3-interactive px-2 h-7 rounded-full text-[11px] font-medium flex items-center gap-1 cursor-pointer hover:bg-black/5 dark:hover:bg-white/10"
              title={`${t.recenter} (0)`}
            >
              <Maximize2 className="w-3 h-3" />
              <span>{t.recenter}</span>
            </button>

            {onlineLabel && (
              <>
                <div className="w-px h-4 mx-0.5" style={{ background: 'var(--hig-separator)' }} />
                <div className="flex items-center gap-1.5 px-2 text-[11px] font-mono-num text-[var(--md-sys-color-on-surface-variant)]">
                  <span className="w-2 h-2 rounded-full" style={{ background: '#49C936' }} />
                  <span>{onlineLabel}</span>
                </div>
              </>
            )}
          </div>
          </div>
        )}
      </main>

      {!isObsMode && !chromeHidden && !petStatus.open && !holoCardOpen && (
        <StageCastPanel
          open={castPanelOpen}
          onClose={handleCloseCastPanel}
          cast={stageCast}
          mainCharacterId={targetCharacterId}
          onChangeCast={handleChangeCast}
          isMobile={isMobile}
        />
      )}

      {!isObsMode && !chromeHidden && !petStatus.open && !holoCardOpen && (
        <ExtensionHubPanel
          open={accessoryPanelOpen}
          onClose={handleCloseAccessoryPanel}
          isMobile={isMobile}
          packages={loadedPackages}
          loadingRepo={loadingPackage}
          repoError={packageError}
          onLoadRepo={(spec) => loadGitHubPackageRepo(spec, { autoWear: false, autoSelectCharacter: false })}
          onUnloadRepo={handleUnloadPackageRepo}
          activeCharacterId={targetCharacterId}
          onSelectCharacter={(id) => setTargetCharacterId(id)}
          onAddCharacterToStage={(id) => {
            setStageCast((prev) => addGuest(prev, id));
            setCastPanelOpen(true);
          }}
          worn={wornAccessories}
          onChangeWorn={handleChangeWornAccessories}
          activeMotionKey={activeMotionKey}
          onPlayMotion={(motion: DeclarativeMotionPreset) => {
            activePluginMotionRef.current = {
              key: motion.key,
              keyframes: motion.keyframes,
              durationSec: motion.durationSec,
              loop: motion.loop,
              elapsed: 0,
            };
            setActiveMotionKey(motion.key);
          }}
          onStopMotion={() => {
            activePluginMotionRef.current = null;
            setActiveMotionKey(null);
          }}
          onTriggerDeclarativeExpression={(expr: DeclarativeExpressionPreset) => {
            targetExprRef.current = { ...expr.params };
            setActiveExpressionId(expr.id);
          }}
          activeThemeKey={activeStageTheme?.key ?? null}
          onApplyStageTheme={setActiveStageTheme}
          runningSandboxKeys={new Set(activeSandboxPlugins.map((i) => i.plugin.key))}
          onRequestRunSandbox={(plugin) => setPendingConsentPlugin(plugin)}
          onStopSandbox={(pluginKey) => {
            sandboxParamOverridesRef.current.delete(pluginKey);
            setActiveSandboxPlugins((prev) => prev.filter((i) => i.plugin.key !== pluginKey));
          }}
          onNotify={showToast}
        />
      )}

      <PluginConsentModal
        plugin={pendingConsentPlugin}
        onCancel={() => setPendingConsentPlugin(null)}
        onApprove={(plugin) => {
          setPendingConsentPlugin(null);
          void fetchSandboxPluginSource(plugin)
            .then((sourceCode) => {
              setActiveSandboxPlugins((prev) => [
                ...prev.filter((i) => i.plugin.key !== plugin.key),
                { plugin, sourceCode },
              ]);
            })
            .catch((err) => {
              showToast(err instanceof Error ? err.message : String(err));
            });
        }}
      />

      {!isObsMode && !petStatus.open && !holoCardOpen && (
        <PluginWidgetDock
          instances={activeSandboxPlugins}
          themeMode={theme}
          isMobile={isMobile}
          handlers={{
            getParams: () => ({ ...liveParamsRef.current }),
            setParams: (pluginKey, patch) => {
              const prev = sandboxParamOverridesRef.current.get(pluginKey) ?? {};
              sandboxParamOverridesRef.current.set(pluginKey, { ...prev, ...patch });
            },
            clearParams: (pluginKey) => {
              sandboxParamOverridesRef.current.delete(pluginKey);
            },
            triggerExpression: (exprId) => {
              const builtIn = EXPRESSION_PRESETS.find((e) => e.id === exprId);
              if (builtIn) {
                handleSelectExpression(builtIn.id);
                return true;
              }
              for (const pkg of loadedPackages) {
                for (const pl of pkg.plugins) {
                  if (pl.kind !== 'declarative') continue;
                  const found = pl.expressions.find((e) => e.id === exprId);
                  if (found) {
                    targetExprRef.current = { ...found.params };
                    setActiveExpressionId(found.id);
                    return true;
                  }
                }
              }
              return false;
            },
            playTimeline: (pluginKey, keyframes, loop) => {
              activePluginMotionRef.current = {
                key: `${pluginKey}:rpc`,
                keyframes,
                durationSec: Math.max(0.2, getKeyframesDurationSec(keyframes)),
                loop,
                elapsed: 0,
              };
              setActiveMotionKey(`${pluginKey}:rpc`);
            },
          }}
          onStopPlugin={(pluginKey) => {
            sandboxParamOverridesRef.current.delete(pluginKey);
            setActiveSandboxPlugins((prev) => prev.filter((i) => i.plugin.key !== pluginKey));
          }}
        />
      )}

      <input
        ref={backgroundFileRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(e) => {
          handleBackgroundFile(e.target.files?.[0]);
          e.target.value = '';
        }}
      />
      {!isObsMode && (
        <>
          <audio ref={bgmRef} preload="auto" loop />
          <input
            ref={musicFileRef}
            type="file"
            accept="audio/*"
            className="hidden"
            onChange={(e) => {
              handleMusicFile(e.target.files?.[0]);
              e.target.value = '';
            }}
          />
        </>
      )}

      {/* Command Palette (⌘K / Ctrl+K) */}
      {!isObsMode && (
        <CommandPalette
          open={commandPaletteOpen}
          onClose={handleCloseCommandPalette}
          activeCharacterId={targetCharacterId}
          onSelectCharacter={handleSelectCharacter}
          activeExpressionId={activeExpressionId}
          onSelectExpression={handleSelectExpression}
          characterProps={activePack.props}
          partStates={partStates}
          onToggleProp={handleToggleProp}
          onToggleAllProps={handleToggleAllProps}
          outfitAccessoryIds={outfitAccessoryIds}
          onToggleOutfitAccessories={handleToggleOutfitAccessories}
          trackingMode={trackingMode}
          onChangeMode={handleChangeMode}
          onStartPrivacyTracking={handleStartPrivacyTracking}
          onToggleAudioLipSync={() => void handleToggleAudioLipSync()}
          audioActive={petStatus.open ? petStatus.audioActive : audioActive}
          showMeshWireframe={renderOptions.showMeshWireframe}
          backgroundStyle={renderOptions.backgroundStyle}
          onChangeRenderOptions={handleChangeRenderOptions}
          onUploadBackground={handlePickBackground}
          onToggleCast={handleToggleCastPanel}
          onToggleAccessories={handleToggleAccessoryPanel}
          musicChoice={musicChoice}
          hasCustomMusic={Boolean(customMusicUrl)}
          onChangeMusic={handleChangeMusic}
          onUploadMusic={handlePickMusic}
          theme={theme}
          onToggleTheme={handleToggleTheme}
          onSnapshot={handleSnapshot}
          holoCardOpen={holoCardOpen}
          onToggleHoloCard={handleToggleHoloCard}
          onResetParams={handleResetParams}
          onResetView={handleResetView}
          onResetParts={handleResetParts}
          onResetPhysics={handleResetPhysics}
          onToggleInspector={handleToggleInspector}
          inspectorOpen={inspectorOpen}
          onExportRigJson={handleExportRigJson}
          onExportCubism={handleExportCubism}
          onUndo={handleUndo}
          onRedo={handleRedo}
          canUndo={historyMeta.canUndo}
          canRedo={historyMeta.canRedo}
          onOpenShortcuts={handleOpenShortcuts}
          onReplayTour={handleReplayTour}
          onToggleChrome={handleToggleChrome}
        />
      )}

      {!isObsMode && chromeHidden && (
        <button
          type="button"
          onClick={handleToggleChrome}
          aria-label={t.showChrome}
          title={`${t.showChrome} (H)`}
          className="md3-interactive pointer-events-auto z-[80] w-11 h-11 rounded-full flex items-center justify-center cursor-pointer"
          style={{
            position: safariBleed.active ? 'absolute' : 'fixed',
            right: 12,
            bottom: safariBleed.active
              ? safariBleed.padBottom + 16
              : 'max(12px, env(safe-area-inset-bottom, 0px))',
            background: 'var(--md-sys-color-primary)',
            color: 'var(--md-sys-color-on-primary)',
            boxShadow: 'var(--hig-shadow-md)',
          }}
        >
          <Eye className="w-4 h-4" />
        </button>
      )}

      {/* Keyboard Shortcuts Reference Modal (?) */}
      {!isObsMode && <ShortcutHelpModal open={shortcutsOpen} onClose={handleCloseShortcuts} />}
      {!isObsMode && <CubismExportDialog result={cubismExportResult} onClose={handleCloseCubismExport} />}
      {!isObsMode && (
        <PrivacyConfirmDialog
          open={privacyConfirmOpen}
          onCancel={handleCancelPrivacyOff}
          onConfirm={handleConfirmPrivacyOff}
        />
      )}
      {!isObsMode && !isMobile && (
        <StudioTour open={tourOpen} isMobile={false} onClose={handleCloseTour} />
      )}

      {qqSupportOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="qq-support-title"
          className={`${safariBleed.active ? 'absolute' : 'fixed'} inset-0 z-50 flex items-center justify-center p-4`}
          style={{ background: 'rgba(10, 15, 28, 0.44)', backdropFilter: 'blur(6px)' }}
          onClick={(e) => {
            if (e.target !== e.currentTarget) return;
            writeQqSupportSeen();
            setQqSupportOpen(false);
          }}
        >
          <div className="w-full max-w-[360px] rounded-[22px] hig-material-elevated p-4 flex flex-col gap-3 palette-enter">
            <div className="flex items-start gap-2.5">
              <span className="mt-0.5 shrink-0 text-[var(--md-sys-color-primary)]">
                <QQLogoIcon />
              </span>
              <div className="min-w-0">
                <h2 id="qq-support-title" className="text-[14px] font-semibold leading-tight">
                  {t.qqSupportTitle}
                </h2>
                <p className="mt-1 text-[12px] leading-snug text-[var(--md-sys-color-on-surface-variant)]">
                  {t.qqSupportBody}
                </p>
              </div>
            </div>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  writeQqSupportSeen();
                  setQqSupportOpen(false);
                }}
                className="md3-interactive h-8 px-3 rounded-full text-[12px] font-medium cursor-pointer"
                style={{
                  background: 'var(--md-sys-color-surface-container-high)',
                  color: 'var(--md-sys-color-on-surface)',
                }}
              >
                {t.qqSupportLater}
              </button>
              <a
                href={QQ_GROUP_URL}
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => {
                  writeQqSupportSeen();
                  setQqSupportOpen(false);
                }}
                className="md3-interactive h-8 px-3 rounded-full text-[12px] font-medium inline-flex items-center gap-1.5 cursor-pointer"
                style={{
                  background: 'var(--md-sys-color-primary)',
                  color: 'var(--md-sys-color-on-primary)',
                }}
              >
                <QQLogoIcon />
                {t.qqSupportJoin}
              </a>
            </div>
          </div>
        </div>
      )}

      {musicPromptOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="music-prompt-title"
          className={`${safariBleed.active ? 'absolute' : 'fixed'} inset-0 z-50 flex items-center justify-center p-4`}
          style={{ background: 'rgba(10, 15, 28, 0.44)', backdropFilter: 'blur(6px)' }}
          onClick={(e) => {
            if (e.target !== e.currentTarget) return;
            writeMusicConsent('off');
            setMusicPromptOpen(false);
            setMusicChoice('off');
            applyMusic('off');
          }}
        >
          <div className="w-full max-w-[360px] rounded-[22px] hig-material-elevated p-4 flex flex-col gap-3 palette-enter">
            <div className="flex items-start gap-2.5">
              <Music2 className="w-4 h-4 mt-0.5 shrink-0 text-[var(--md-sys-color-primary)]" />
              <div className="min-w-0">
                <h2 id="music-prompt-title" className="text-[14px] font-semibold leading-tight">
                  {t.musicPromptTitle}
                </h2>
                <p className="mt-1 text-[12px] leading-snug text-[var(--md-sys-color-on-surface-variant)]">
                  {t.musicPromptBody}
                </p>
              </div>
            </div>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  writeMusicConsent('off');
                  setMusicPromptOpen(false);
                  setMusicChoice('off');
                  applyMusic('off');
                }}
                className="md3-interactive h-8 px-3 rounded-full text-[12px] font-medium cursor-pointer"
                style={{
                  background: 'var(--md-sys-color-surface-container-high)',
                  color: 'var(--md-sys-color-on-surface)',
                }}
              >
                {t.musicPromptOff}
              </button>
              <button
                type="button"
                onClick={() => {
                  writeMusicConsent('on');
                  setMusicPromptOpen(false);
                  setMusicChoice('default');
                  applyMusic('default');
                }}
                className="md3-interactive h-8 px-3 rounded-full text-[12px] font-medium cursor-pointer"
                style={{
                  background: 'var(--md-sys-color-primary)',
                  color: 'var(--md-sys-color-on-primary)',
                }}
              >
                {t.musicPromptOn}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Adaptive Toast Notification with optional Undo button */}
      {toast && (
        <div
          className={`${safariBleed.active ? 'absolute' : 'fixed'} left-1/2 -translate-x-1/2 z-40 px-4 py-2 rounded-full hig-material-elevated flex items-center gap-2 text-[12px] font-medium whitespace-nowrap`}
          style={{
            color: 'var(--md-sys-color-on-surface)',
            ...(isMobile
              ? {
                  top: safariBleed.active
                    ? safariBleed.padTop + 58
                    : 'calc(max(8px, env(safe-area-inset-top)) + 58px)',
                }
              : { bottom: '64px' }),
          }}
        >
          <Sparkles className="w-3.5 h-3.5 text-[var(--md-sys-color-primary)]" />
          <span>{toast.message}</span>
          {toast.canUndo && (
            <button
              type="button"
              onClick={handleUndo}
              className="md3-interactive ml-1 px-2 py-0.5 rounded-full text-[11px] font-semibold cursor-pointer"
              style={{
                background: 'var(--md-sys-color-primary-container)',
                color: 'var(--md-sys-color-on-primary-container)',
              }}
            >
              {t.undo}
            </button>
          )}
        </div>
      )}
      {/* Document Picture-in-Picture Mini Stage Portal */}
      {pipWindow &&
        !pipWindow.closed &&
        createPortal(
          <MiniStagePipView
            pipWindow={pipWindow}
            manifest={manifest}
            renderConfig={activePack.render}
            partStates={partStates}
            showMeshWireframe={renderOptions.showMeshWireframe}
            webcamActive={webcamActive || cameraStarting}
            cameraStarting={cameraStarting}
            faceDetected={webcamActive && telemetry.faceDetected}
            renderHookRef={miniStageRenderRef}
            pipVideoRef={pipVideoRef}
            onToggleCamera={handleToggleCamera}
            onCalibrate={handleCalibrate}
            onRecall={handleRecallMiniStage}
            onPointerLookAt={handleMiniStageLookAt}
          />,
          pipWindow.document.body
        )}
    </div>
  );
}

export default App;
