import React, { useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  Crosshair,
  FlipHorizontal2,
  Mic,
  MicOff,
  Smile,
  Video,
  VideoOff,
  AlertCircle,
  CheckCircle2,
  Shield,
  Shirt,
  Eye,
  Smartphone,
  Copy,
  Wifi,
  WifiOff,
} from 'lucide-react';
import {
  EXPRESSION_PRESETS,
  VOWEL_PRESETS,
  type FaceTrackingConfig,
  type IPhoneBridgeStatus,
  type TrackingSource,
  type TrackingTelemetry,
  type VowelPreset,
} from '../types/live2d';
import { StudioSlider } from './StudioSlider';
import { useI18n } from '../i18n/translations';
import type { CharacterPropSpec } from '../characters/types';
import { resolvePropLabel } from '../characters/registry';
import type { EyeChannelValue, FacialValues, MouthChannelValue } from '../engine/expressionCompositor';
import type { RigCapabilities, RigManifest } from '../types/live2d';
import { extractPoseQuickItems, getAvailableFacialChannelOptions, poseLabelKey } from './studioPanelModel';
import { EXPRESSION_CONTROLS, useStudioExtras } from './studioI18nExtras';
import { isDockSourceTelemetryActive } from '../engine/trackingSourceState';
import { countWornOutfitAccessories } from '../characters/outfitAccessories';

export interface ExpressionControlProps {
  facialChannels: FacialValues;
  onSelectFacialChannel: (channel: keyof FacialValues, value: EyeChannelValue | MouthChannelValue) => void;
  onSelectPosePart: (partId: string) => void;
  grooveActive?: boolean;
  onToggleGrooveDance?: () => void;
  onTriggerHatTip?: () => void;
}

interface RigProps {
  manifest?: RigManifest | null;
  capabilities?: RigCapabilities;
}

function QuickButton({ active, onClick, children }: {
  active?: boolean; onClick: () => void; children: React.ReactNode;
}) {
  return (
    <button type="button" aria-pressed={active} onClick={onClick}
      className="md3-interactive cursor-pointer rounded-2xl px-2 py-1 min-h-9 lg:min-h-7 text-[11px] font-medium leading-tight"
      style={{
        color: active ? 'var(--md-sys-color-on-primary-container)' : 'var(--md-sys-color-on-surface)',
        background: active ? 'var(--md-sys-color-primary-container)' : 'var(--md-sys-color-surface-container)',
        border: `1px solid var(--md-sys-color-${active ? 'primary' : 'outline-variant'})`,
      }}
    >
      {children}
    </button>
  );
}

export function ModularExpressionBar({ manifest, capabilities, facialChannels, onSelectFacialChannel }:
  RigProps & Pick<ExpressionControlProps, 'facialChannels' | 'onSelectFacialChannel'>) {
  const { locale } = useI18n();
  const labels = EXPRESSION_CONTROLS[locale];
  const options = getAvailableFacialChannelOptions(manifest, capabilities);
  return (
    <section className="grid gap-2 shrink-0">
      <h3 className="text-xs font-semibold">{labels.mix}</h3>
      {(['leftEye', 'rightEye', 'mouth'] as const).map(channel => (
        <div key={channel} role="group" aria-label={labels[channel]} className="flex gap-1.5 items-start">
          <span className="text-[11px] font-medium w-10 pt-1.5 shrink-0">{labels[channel]}</span>
          <div className="flex flex-wrap gap-1">
            {options[channel].map(value => (
              <QuickButton key={value} active={facialChannels[channel] === value}
                onClick={() => onSelectFacialChannel(channel, value)}>{labels[value]}</QuickButton>
            ))}
          </div>
        </div>
      ))}
    </section>
  );
}

export function PoseActionGrid({ manifest, capabilities, partStates, onSelectPosePart,
  onTriggerHatTip, grooveActive, onToggleGrooveDance }: RigProps &
  Omit<ExpressionControlProps, 'facialChannels' | 'onSelectFacialChannel'> & Pick<TrackingDockProps, 'partStates'>) {
  const { locale } = useI18n();
  const labels = EXPRESSION_CONTROLS[locale];
  const poses = extractPoseQuickItems(manifest);
  const hatTip = capabilities?.necklessMascot && onTriggerHatTip;
  if (!poses.length && !hatTip && !onToggleGrooveDance) return null;
  return (
    <section className="grid gap-1.5 shrink-0">
      <h3 className="text-xs font-semibold">{labels.poses}</h3>
      {(['both', 'left', 'right'] as const).map(side => {
        const items = poses.filter(item => item.side === side);
        if (!items.length) return null;
        return (
          <div key={side} role="group" aria-label={labels[side]} className="grid gap-1">
            <span className="text-[11px] font-medium">{labels[side]}</span>
            <div className="grid grid-cols-2 gap-1">
              {items.map(item => {
                const key = poseLabelKey(item);
                const name = Object.hasOwn(labels, key) ? labels[key as keyof typeof labels]
                  : locale.startsWith('zh') ? item.nameZh : item.name;
                return (
                  <QuickButton key={item.id} active={!!partStates[item.id]?.visible}
                    onClick={() => onSelectPosePart(item.id)}>{item.icon} {name}</QuickButton>
                );
              })}
            </div>
          </div>
        );
      })}
      {(hatTip || onToggleGrooveDance) && (
        <>
          <span className="text-[11px] font-medium">{labels.actions}</span>
          <div className="grid grid-cols-2 gap-1">
            {hatTip && <QuickButton onClick={hatTip}>{labels.hatTip}</QuickButton>}
            {onToggleGrooveDance && <QuickButton active={!!grooveActive} onClick={onToggleGrooveDance}>
              {labels.groove}
            </QuickButton>}
          </div>
        </>
      )}
    </section>
  );
}

interface TrackingDockProps extends ExpressionControlProps, RigProps {
  activeExpressionId: string;
  onSelectExpression: (id: string) => void;
  activeVowelId: VowelPreset['id'] | null;
  onSelectVowel: (vowel: VowelPreset) => void;
  characterProps: readonly CharacterPropSpec[];
  partStates: Record<string, { visible: boolean; opacity: number }>;
  onToggleProp: (propId: string) => void;
  onToggleAllProps: (visible: boolean) => void;
  outfitAccessoryIds: readonly string[];
  onToggleOutfitAccessories: () => void;
  trackingConfig: FaceTrackingConfig;
  onChangeTrackingConfig: (patch: Partial<FaceTrackingConfig>) => void;
  telemetry: TrackingTelemetry;
  webcamActive?: boolean;
  cameraStarting: boolean;
  onToggleCamera: () => void;
  onCalibrate: () => void;
  onToggleAudioLipSync: () => void;
  audioActive: boolean;
  videoRef: React.RefObject<HTMLVideoElement | null>;
  overlayCanvasRef: React.RefObject<HTMLCanvasElement | null>;
  trackingSource: TrackingSource;
  onChangeTrackingSource: (src: TrackingSource) => void;
  iphoneBridgeAvailable: boolean | null;
  iphoneStatus: IPhoneBridgeStatus;
  iphoneIpInput: string;
  onChangeIphoneIpInput: (ip: string) => void;
  iphonePortInput: string;
  onChangeIphonePortInput: (port: string) => void;
  iphoneConnecting: boolean;
  onToggleIphoneConnect: () => void;
  onCopyObsUrl: () => void;
}

const MOCAP_UI_LABELS = {
  'zh-TW': {
    fullBody: '🧍 全身 720p',
    halfBody: '💃 半身補腳',
    autoSwap: '✨ 自動換裝 M1',
    manualSwap: '🎛️ 手動換裝 M3',
    handOn: '✋ 手勢開',
    handOff: '✋ 手勢關',
    poseOn: '🕺 姿態開',
    poseOff: '🕺 姿態關',
    micLock: '🎤 鎖麥中',
    micFree: '🎤 自由麥',
    hatTip: '🎩 活體禮帽彈飛 / 脫帽致意',
    degraded: '降級',
  },
  'zh-CN': {
    fullBody: '🧍 全身 720p',
    halfBody: '💃 半身补脚',
    autoSwap: '✨ 自动换装 M1',
    manualSwap: '🎛️ 手动换装 M3',
    handOn: '✋ 手势开',
    handOff: '✋ 手势关',
    poseOn: '🕺 姿态开',
    poseOff: '🕺 姿态关',
    micLock: '🎤 锁麦中',
    micFree: '🎤 自由麦',
    hatTip: '🎩 活体礼帽弹飞 / 脱帽致意',
    degraded: '降级',
  },
  en: {
    fullBody: '🧍 Full 720p',
    halfBody: '💃 Half-Body',
    autoSwap: '✨ Auto Swap M1',
    manualSwap: '🎛️ Manual M3',
    handOn: '✋ Hands On',
    handOff: '✋ Hands Off',
    poseOn: '🕺 Pose On',
    poseOff: '🕺 Pose Off',
    micLock: '🎤 Mic Lock',
    micFree: '🎤 Free Mic',
    hatTip: '🎩 Alive Hat Pop / Tip',
    degraded: 'Degraded',
  },
  ja: {
    fullBody: '🧍 全身 720p',
    halfBody: '💃 半身ステップ',
    autoSwap: '✨ 自動切替 M1',
    manualSwap: '🎛️ 手動切替 M3',
    handOn: '✋ ハンドON',
    handOff: '✋ ハンドOFF',
    poseOn: '🕺 ポーズON',
    poseOff: '🕺 ポーズOFF',
    micLock: '🎤 マイク固定',
    micFree: '🎤 自由マイク',
    hatTip: '🎩 帽子ポップ / 脱帽お辞儀',
    degraded: '負荷軽減',
  },
  ko: {
    fullBody: '🧍 전신 720p',
    halfBody: '💃 반신 스텝',
    autoSwap: '✨ 자동 전환 M1',
    manualSwap: '🎛️ 수동 전환 M3',
    handOn: '✋ 손 추적 ON',
    handOff: '✋ 손 추적 OFF',
    poseOn: '🕺 포즈 ON',
    poseOff: '🕺 포즈 OFF',
    micLock: '🎤 마이크 고정',
    micFree: '🎤 자유 마이크',
    hatTip: '🎩 모자 팝 / 인사',
    degraded: '성능 제한',
  },
} as const;

export const TrackingDock: React.FC<TrackingDockProps> = React.memo(({
  activeExpressionId,
  onSelectExpression,
  activeVowelId,
  onSelectVowel,
  characterProps,
  partStates,
  onToggleProp,
  onToggleAllProps,
  outfitAccessoryIds,
  onToggleOutfitAccessories,
  trackingConfig,
  onChangeTrackingConfig,
  telemetry,
  webcamActive,
  cameraStarting,
  onToggleCamera,
  onCalibrate,
  onToggleAudioLipSync,
  audioActive,
  videoRef,
  overlayCanvasRef,
  trackingSource,
  onChangeTrackingSource,
  iphoneBridgeAvailable,
  iphoneStatus,
  iphoneIpInput,
  onChangeIphoneIpInput,
  iphonePortInput,
  onChangeIphonePortInput,
  iphoneConnecting,
  onToggleIphoneConnect,
  onCopyObsUrl,
  onTriggerHatTip,
  ...controls
}) => {
  const { locale, t } = useI18n();
  const extras = useStudioExtras(locale);
  const mocapText =
    MOCAP_UI_LABELS[locale as keyof typeof MOCAP_UI_LABELS] ?? MOCAP_UI_LABELS.en;
  const [expressionsOpen, setExpressionsOpen] = useState(true);
  const [trackingOpen, setTrackingOpen] = useState(true);
  const expressionName = t.exprNames[activeExpressionId] ?? activeExpressionId;
  const cameraActive = webcamActive ?? telemetry.active;
  const trackingOn = isDockSourceTelemetryActive({
    trackingSource,
    cameraActive,
    iphoneConnected: iphoneStatus.connected,
    iphoneReceiving: iphoneStatus.receiving,
    telemetryActive: telemetry.active,
  });
  const activeTelemetry = trackingOn ? telemetry : null;
  const showCameraViewport = trackingOpen && trackingSource !== 'iphone';

  return (
    <aside
      data-tour="dock"
      className="fixed top-[76px] bottom-[76px] left-3 z-20 w-[264px] max-w-[calc(100vw-1.5rem)] flex flex-col gap-2.5 min-h-0 pointer-events-none"
    >
      {expressionsOpen ? (
      <section
        className={`pointer-events-auto rounded-[20px] hig-material p-3 flex flex-col gap-2.5 min-h-0 overflow-hidden ${
          trackingOpen ? 'max-h-[40%] shrink-0' : 'flex-1'
        }`}
      >
        <div className="flex items-center gap-1.5 shrink-0">
          <Smile className="w-3.5 h-3.5 text-[var(--md-sys-color-primary)]" />
          <h2 className="text-[12.5px] font-semibold tracking-[-0.01em] flex-1">{t.expressions}</h2>
          <button
            type="button"
            onClick={() => setExpressionsOpen(false)}
            aria-label={t.expressions}
            title={t.expressions}
            className="md3-interactive w-6 h-6 rounded-full flex items-center justify-center cursor-pointer shrink-0"
            style={{ color: 'var(--md-sys-color-on-surface-variant)' }}
          >
            <ChevronUp className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto studio-scroll flex flex-col gap-2.5 pr-0.5">
        <div className="grid grid-cols-2 gap-1.5 shrink-0">
          {EXPRESSION_PRESETS.map((preset) => {
            const active = activeExpressionId === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                onClick={() => onSelectExpression(preset.id)}
                className="md3-interactive h-8 px-2.5 rounded-[11px] text-[12px] font-medium cursor-pointer flex items-center justify-center truncate"
                style={{
                  background: active
                    ? 'var(--md-sys-color-primary-container)'
                    : 'var(--md-sys-color-surface-container)',
                  color: active
                    ? 'var(--md-sys-color-on-primary-container)'
                    : 'var(--md-sys-color-on-surface)',
                  border: active
                    ? '1px solid var(--md-sys-color-primary)'
                    : '1px solid var(--md-sys-color-outline-variant)',
                }}
              >
                {t.exprNames[preset.id] ?? preset.nameZh}
              </button>
            );
          })}
        </div>

        <ModularExpressionBar {...controls} />

        {/* AIUEO Vowel Quick Row */}
        <div
          className="pt-2 border-t flex flex-col gap-1.5"
          style={{ borderColor: 'var(--hig-separator)' }}
        >
          <span className="text-[11px] font-medium text-[var(--md-sys-color-on-surface-variant)]">
            {t.vowels}
          </span>
          <div className="grid grid-cols-6 gap-1">
            {VOWEL_PRESETS.map((v) => {
              const active = activeVowelId === v.id;
              return (
                <button
                  key={v.id}
                  type="button"
                  onClick={() => onSelectVowel(v)}
                  className="md3-interactive h-8 rounded-[10px] text-[11px] font-semibold flex items-center justify-center cursor-pointer truncate px-0.5"
                  style={{
                    background: active
                      ? 'var(--md-sys-color-secondary-container)'
                      : 'var(--md-sys-color-surface-container)',
                    color: active
                      ? 'var(--md-sys-color-on-secondary-container)'
                      : 'var(--md-sys-color-on-surface)',
                    border: active
                      ? '1px solid var(--md-sys-color-secondary)'
                      : '1px solid var(--md-sys-color-outline-variant)',
                  }}
                >
                  {v.id === 'REST' ? t.vowelRest : v.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* Outfit accessories: one tap takes them all off (hidden when the rig has none) */}
        {outfitAccessoryIds.length > 0 && (() => {
          const wornCount = countWornOutfitAccessories(outfitAccessoryIds, partStates);
          const anyWorn = wornCount > 0;
          return (
            <div
              className="pt-2 border-t flex items-center justify-between gap-1.5"
              style={{ borderColor: 'var(--hig-separator)' }}
            >
              <span className="text-[11px] font-medium text-[var(--md-sys-color-on-surface-variant)] truncate">
                {extras.outfitAccessoriesTitle} ({wornCount}/{outfitAccessoryIds.length})
              </span>
              <button
                type="button"
                data-testid="outfit-accessories-toggle"
                aria-pressed={!anyWorn}
                onClick={onToggleOutfitAccessories}
                title={`${anyWorn ? extras.outfitAccessoriesOff : extras.outfitAccessoriesOn} (A)`}
                className="md3-interactive h-7 px-2.5 rounded-full text-[11px] font-semibold cursor-pointer flex items-center gap-1 shrink-0"
                style={{
                  background: anyWorn
                    ? 'var(--md-sys-color-primary-container)'
                    : 'var(--md-sys-color-secondary-container)',
                  color: anyWorn
                    ? 'var(--md-sys-color-on-primary-container)'
                    : 'var(--md-sys-color-on-secondary-container)',
                }}
              >
                <Shirt className="w-3 h-3" />
                <span>{anyWorn ? extras.outfitAccessoriesOff : extras.outfitAccessoriesOn}</span>
              </button>
            </div>
          );
        })()}

        <PoseActionGrid {...controls} partStates={partStates} onTriggerHatTip={onTriggerHatTip} />

        {/* Declarative Character Props (progressive disclosure — hidden when pack declares none) */}
        {characterProps.length > 0 && (() => {
          const activeCount = characterProps.filter((p) => partStates[p.id]?.visible).length;
          const allOn = activeCount === characterProps.length;
          return (
            <div
              className="pt-2 border-t flex flex-col gap-1.5"
              style={{ borderColor: 'var(--hig-separator)' }}
            >
              <div className="flex items-center justify-between gap-1">
                <span className="text-[11px] font-medium text-[var(--md-sys-color-on-surface-variant)]">
                  {extras.propsTitle}
                  {activeCount > 0 ? ` (${activeCount}/${characterProps.length})` : ''}
                </span>
                <button
                  type="button"
                  onClick={() => onToggleAllProps(!allOn)}
                  className="md3-interactive px-2 py-0.5 rounded-full text-[10px] font-semibold cursor-pointer"
                  style={{
                    background: allOn
                      ? 'var(--md-sys-color-secondary-container)'
                      : 'var(--md-sys-color-primary-container)',
                    color: allOn
                      ? 'var(--md-sys-color-on-secondary-container)'
                      : 'var(--md-sys-color-on-primary-container)',
                  }}
                >
                  {allOn ? extras.propsAllOff : extras.propsAllOn}
                </button>
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                {characterProps.map((prop) => {
                  const active = !!partStates[prop.id]?.visible;
                  const label = resolvePropLabel(prop, locale);
                  return (
                    <button
                      key={prop.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() => onToggleProp(prop.id)}
                      title={label}
                      className="md3-interactive h-7.5 px-2 rounded-[10px] text-[11px] font-medium cursor-pointer flex items-center gap-1.5 truncate"
                      style={{
                        background: active
                          ? 'var(--md-sys-color-tertiary-container)'
                          : 'var(--md-sys-color-surface-container)',
                        color: active
                          ? 'var(--md-sys-color-on-tertiary-container)'
                          : 'var(--md-sys-color-on-surface)',
                        border: active
                          ? '1px solid var(--md-sys-color-tertiary)'
                          : '1px solid var(--md-sys-color-outline-variant)',
                      }}
                    >
                      <span className="text-[12.5px] leading-none shrink-0" aria-hidden="true">
                        {prop.icon}
                      </span>
                      <span className="truncate">{label}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          );
        })()}
        </div>
      </section>
      ) : (
        <button
          type="button"
          onClick={() => setExpressionsOpen(true)}
          aria-label={t.expressions}
          className="pointer-events-auto w-full h-11 px-3 rounded-[16px] hig-material flex items-center gap-2 cursor-pointer text-left shrink-0"
          style={{ color: 'var(--md-sys-color-on-surface)' }}
        >
          <Smile className="w-3.5 h-3.5 shrink-0 text-[var(--md-sys-color-primary)]" />
          <span className="text-[12px] font-semibold shrink-0">{t.expressions}</span>
          <span className="text-[11px] truncate" style={{ color: 'var(--md-sys-color-on-surface-variant)' }}>
            {expressionName}
          </span>
          <ChevronDown className="w-3.5 h-3.5 ml-auto shrink-0" />
        </button>
      )}

      {/* Keep <section> and <video ref={videoRef}> mounted so collapsing never pauses/detaches webcam tracking */}
      <section
        className={
          trackingOpen
            ? 'relative pointer-events-auto flex-1 min-h-0 rounded-[20px] hig-material p-3 flex flex-col gap-2 overflow-y-auto studio-scroll'
            : 'relative pointer-events-auto w-full h-11 rounded-[16px] hig-material overflow-hidden shrink-0'
        }
      >
        {trackingOpen ? (
          <div className="flex items-center justify-between gap-2 shrink-0">
            <div className="flex items-center gap-1.5 min-w-0">
              <Video className="w-3.5 h-3.5 text-[var(--md-sys-color-primary)] shrink-0" />
              <h2 className="text-[12.5px] font-semibold tracking-[-0.01em] truncate">{t.tracking}</h2>
            </div>

            <div className="flex items-center gap-1.5">
              {activeTelemetry && (
                <span
                  className="font-mono-num text-[10px] font-semibold px-2 py-0.5 rounded-full flex items-center gap-1"
                  style={{
                    background: activeTelemetry.faceDetected
                      ? 'var(--md-sys-color-tertiary-container)'
                      : 'var(--md-sys-color-error-container)',
                    color: activeTelemetry.faceDetected
                      ? 'var(--md-sys-color-on-tertiary-container)'
                      : 'var(--md-sys-color-on-error-container)',
                  }}
                >
                  {activeTelemetry.faceDetected ? (
                    <>
                      <CheckCircle2 className="w-3 h-3" />
                      {activeTelemetry.fps > 0 ? `${activeTelemetry.fps} FPS` : t.captured}
                    </>
                  ) : (
                    t.waitingFace
                  )}
                </span>
              )}
              <button
                type="button"
                onClick={() => setTrackingOpen(false)}
                aria-label={t.tracking}
                aria-expanded={true}
                title={t.tracking}
                className="md3-interactive w-6 h-6 rounded-full flex items-center justify-center cursor-pointer shrink-0"
                style={{ color: 'var(--md-sys-color-on-surface-variant)' }}
              >
                <ChevronUp className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => setTrackingOpen(true)}
            aria-label={t.tracking}
            aria-expanded={false}
            className="md3-interactive w-full h-full px-3 flex items-center gap-2 cursor-pointer text-left"
            style={{ color: 'var(--md-sys-color-on-surface)' }}
          >
            <Video className="w-3.5 h-3.5 shrink-0 text-[var(--md-sys-color-primary)]" />
            <span className="text-[12px] font-semibold shrink-0">{t.tracking}</span>
            <span className="text-[11px] truncate" style={{ color: 'var(--md-sys-color-on-surface-variant)' }}>
              {activeTelemetry ? (activeTelemetry.faceDetected ? t.captured : t.waitingFace) : t.cameraOff}
            </span>
            <ChevronDown className="w-3.5 h-3.5 ml-auto shrink-0" />
          </button>
        )}

        {/* Tracking Source Switcher: Local Webcam vs iPhone VTube Studio ARKit 52 */}
        {trackingOpen && (
          <div
            className="grid grid-cols-2 p-0.5 rounded-full gap-0.5 shrink-0"
            style={{
              background: 'var(--md-sys-color-surface-container-high)',
              border: '1px solid var(--md-sys-color-outline-variant)',
            }}
          >
            <button
              type="button"
              onClick={() => onChangeTrackingSource('webcam')}
              className="md3-interactive h-7 rounded-full text-[11px] font-medium flex items-center justify-center gap-1 cursor-pointer"
              style={{
                background:
                  trackingSource === 'webcam' ? 'var(--md-sys-color-primary-container)' : 'transparent',
                color:
                  trackingSource === 'webcam'
                    ? 'var(--md-sys-color-on-primary-container)'
                    : 'var(--md-sys-color-on-surface-variant)',
              }}
            >
              <Video className="w-3 h-3" />
              <span>{t.sourceWebcam}</span>
            </button>
            <button
              type="button"
              onClick={() => onChangeTrackingSource('iphone')}
              className="md3-interactive h-7 rounded-full text-[11px] font-medium flex items-center justify-center gap-1 cursor-pointer"
              style={{
                background:
                  trackingSource === 'iphone' ? 'var(--md-sys-color-primary-container)' : 'transparent',
                color:
                  trackingSource === 'iphone'
                    ? 'var(--md-sys-color-on-primary-container)'
                    : 'var(--md-sys-color-on-surface-variant)',
              }}
            >
              <Smartphone className="w-3 h-3" />
              <span>{t.sourceIphoneVts}</span>
            </button>
          </div>
        )}

        {/* Camera / Privacy Landmarks Viewport (always mounted with non-zero box so webcam stream survives collapse & tab toggle) */}
        <div
          aria-hidden={!showCameraViewport}
          className={
            showCameraViewport
              ? 'relative w-full aspect-[16/9] rounded-[13px] overflow-hidden shrink-0'
              : 'pointer-events-none absolute top-2 left-4 w-px h-px overflow-hidden opacity-[0.001]'
          }
          style={
            showCameraViewport
              ? {
                  background:
                    cameraActive && trackingConfig.privacyMode
                      ? 'radial-gradient(circle at 50% 45%, #162238 0%, #0a101c 100%)'
                      : 'var(--md-sys-color-surface-container-highest)',
                  border: '1px solid var(--md-sys-color-outline-variant)',
                }
              : undefined
          }
        >
          <video
            ref={videoRef}
            playsInline
            autoPlay
            muted
            className="w-full h-full object-cover transition-opacity duration-200"
            style={{
              transform: trackingConfig.mirror ? 'scaleX(-1)' : 'none',
              opacity: cameraActive && !trackingConfig.privacyMode ? 1 : 0,
            }}
          />
          <canvas
            ref={overlayCanvasRef}
            width={320}
            height={200}
            className="absolute inset-0 w-full h-full pointer-events-none"
            style={{
              transform: trackingConfig.mirror ? 'scaleX(-1)' : 'none',
              opacity:
                showCameraViewport && cameraActive && (trackingConfig.showLandmarks || trackingConfig.privacyMode)
                  ? 1
                  : 0,
            }}
          />

          {/* Privacy Mode Indicator Pill inside preview */}
          {showCameraViewport && cameraActive && trackingConfig.privacyMode && (
            <div
              className="absolute top-2 left-2 px-2 py-0.5 rounded-full text-[10px] font-medium flex items-center gap-1 pointer-events-none"
              style={{
                background: 'rgba(15, 23, 42, 0.72)',
                color: '#76CCF8',
                border: '1px solid rgba(118, 204, 248, 0.28)',
              }}
            >
              <Shield className="w-2.5 h-2.5" />
              <span>{t.privacyLandmarksOnly}</span>
            </div>
          )}

          {showCameraViewport && !cameraActive && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-1.5">
              <VideoOff className="w-4 h-4 text-[var(--md-sys-color-on-surface-variant)] opacity-70" />
              <span className="text-[11px] text-[var(--md-sys-color-on-surface-variant)]">
                {t.cameraOff}
              </span>
            </div>
          )}
        </div>

        {trackingOpen && (
          <>

        {/* iPhone VTube Studio Direct UDP ARKit 52 Panel */}
        {trackingSource === 'iphone' && (
          <div
            className="rounded-[13px] p-2.5 flex flex-col gap-2 shrink-0"
            style={{
              background: 'var(--md-sys-color-surface-container-low)',
              border: '1px solid var(--md-sys-color-outline-variant)',
            }}
          >
            <div className="flex items-center justify-between gap-1 text-[10.5px]">
              <span className="font-medium text-[var(--md-sys-color-on-surface-variant)]">
                {t.iphoneIpLabel}
              </span>
              <span className="font-mono-num text-[10px] text-[var(--md-sys-color-on-surface-variant)]">
                {iphoneStatus.pcIps[0]
                  ? `PC ${iphoneStatus.pcIps[0]}`
                  : `UDP ${iphoneStatus.listenPort || 11125}`}
              </span>
            </div>

            {iphoneBridgeAvailable === false && (
              <div
                className="flex items-start gap-1.5 p-2 rounded-[10px] text-[10.5px] leading-snug"
                style={{
                  background: 'var(--md-sys-color-surface-container-high)',
                  color: 'var(--md-sys-color-on-surface-variant)',
                }}
              >
                <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-[var(--md-sys-color-primary)]" />
                <span>{t.iphoneBridgeLocalOnly}</span>
              </div>
            )}

            <div className="flex items-center gap-1.5">
              <input
                type="text"
                value={iphoneIpInput}
                onChange={(e) => onChangeIphoneIpInput(e.target.value)}
                placeholder={t.iphoneIpPlaceholder}
                className="flex-1 min-w-0 h-8 px-2.5 rounded-[10px] text-[12px] font-mono-num outline-none"
                style={{
                  background: 'var(--md-sys-color-surface-container-lowest)',
                  color: 'var(--md-sys-color-on-surface)',
                  border: '1px solid var(--md-sys-color-outline-variant)',
                }}
              />
              <input
                type="text"
                value={iphonePortInput}
                onChange={(e) => onChangeIphonePortInput(e.target.value)}
                placeholder="21412"
                aria-label="iPhone UDP Port"
                className="w-[58px] h-8 px-2 rounded-[10px] text-[11.5px] font-mono-num text-center outline-none shrink-0"
                style={{
                  background: 'var(--md-sys-color-surface-container-lowest)',
                  color: 'var(--md-sys-color-on-surface)',
                  border: '1px solid var(--md-sys-color-outline-variant)',
                }}
              />
            </div>

            <button
              type="button"
              onClick={onToggleIphoneConnect}
              disabled={iphoneConnecting || iphoneBridgeAvailable === false}
              className="md3-interactive w-full h-8.5 rounded-full text-[12px] font-semibold flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
              style={{
                background: iphoneStatus.connected
                  ? 'var(--md-sys-color-error-container)'
                  : 'var(--md-sys-color-primary)',
                color: iphoneStatus.connected
                  ? 'var(--md-sys-color-on-error-container)'
                  : 'var(--md-sys-color-on-primary)',
                opacity: iphoneConnecting ? 0.7 : undefined,
              }}
            >
              {iphoneStatus.connected ? (
                <WifiOff className="w-3.5 h-3.5" />
              ) : (
                <Wifi className="w-3.5 h-3.5" />
              )}
              <span>
                {iphoneConnecting
                  ? t.iphoneConnecting
                  : iphoneStatus.connected
                    ? iphoneStatus.receiving
                      ? `${t.iphoneDisconnect} (${iphoneStatus.pps || 60} FPS)`
                      : t.iphoneWaitingData
                    : t.iphoneConnect}
              </span>
            </button>

            <button
              type="button"
              onClick={onCopyObsUrl}
              className="md3-interactive w-full h-7.5 rounded-full text-[11px] font-medium flex items-center justify-center gap-1.5 cursor-pointer"
              style={{
                background: 'var(--md-sys-color-secondary-container)',
                color: 'var(--md-sys-color-on-secondary-container)',
              }}
            >
              <Copy className="w-3 h-3" />
              <span>{t.copyObsUrl}</span>
            </button>
          </div>
        )}

        {telemetry.error && (
          <div
            className="flex items-start gap-1.5 p-2 rounded-[11px] text-[11px] leading-snug"
            style={{
              background: 'var(--md-sys-color-error-container)',
              color: 'var(--md-sys-color-on-error-container)',
            }}
          >
            <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
            <span>{telemetry.error}</span>
          </div>
        )}

        {trackingSource === 'webcam' && (
          <button
            type="button"
            onClick={onToggleCamera}
            disabled={cameraStarting}
            className="md3-interactive w-full h-8.5 rounded-full text-[12px] font-semibold flex items-center justify-center gap-1.5 cursor-pointer shrink-0"
            style={{
              background: cameraActive
                ? 'var(--md-sys-color-error-container)'
                : 'var(--md-sys-color-primary)',
              color: cameraActive
                ? 'var(--md-sys-color-on-error-container)'
                : 'var(--md-sys-color-on-primary)',
              opacity: cameraStarting ? 0.7 : 1,
            }}
          >
            {cameraActive ? <VideoOff className="w-3.5 h-3.5" /> : <Video className="w-3.5 h-3.5" />}
            <span>
              {cameraStarting ? t.startingCamera : cameraActive ? t.stopTracking : t.startTracking}
            </span>
          </button>
        )}

        {/* 4-Button Utility Row: Privacy / Calibrate / Mirror / Audio */}
        <div className="grid grid-cols-4 gap-1 shrink-0">
          <button
            type="button"
            aria-pressed={trackingConfig.privacyMode}
            onClick={() =>
              onChangeTrackingConfig({ privacyMode: !trackingConfig.privacyMode })
            }
            className="md3-interactive flex flex-col items-center justify-center gap-0.5 py-1.5 rounded-[11px] text-[10px] font-medium cursor-pointer"
            style={{
              background: trackingConfig.privacyMode
                ? 'var(--md-sys-color-primary-container)'
                : 'var(--md-sys-color-surface-container)',
              color: trackingConfig.privacyMode
                ? 'var(--md-sys-color-on-primary-container)'
                : 'var(--md-sys-color-on-surface)',
              border: '1px solid var(--md-sys-color-outline-variant)',
            }}
            title={t.privacyLandmarksOnly}
          >
            <Shield className="w-3.5 h-3.5" />
            <span className="truncate max-w-full px-0.5">{t.privacy}</span>
          </button>

          <button
            type="button"
            onClick={onCalibrate}
            disabled={!trackingOn}
            className="md3-interactive flex flex-col items-center justify-center gap-0.5 py-1.5 rounded-[11px] text-[10px] font-medium cursor-pointer disabled:opacity-40"
            style={{
              background: 'var(--md-sys-color-surface-container)',
              color: 'var(--md-sys-color-on-surface)',
              border: '1px solid var(--md-sys-color-outline-variant)',
            }}
          >
            <Crosshair className="w-3.5 h-3.5" />
            <span className="truncate max-w-full px-0.5">{t.calibrate}</span>
          </button>

          <button
            type="button"
            onClick={() => onChangeTrackingConfig({ mirror: !trackingConfig.mirror })}
            className="md3-interactive flex flex-col items-center justify-center gap-0.5 py-1.5 rounded-[11px] text-[10px] font-medium cursor-pointer"
            style={{
              background: trackingConfig.mirror
                ? 'var(--md-sys-color-secondary-container)'
                : 'var(--md-sys-color-surface-container)',
              color: trackingConfig.mirror
                ? 'var(--md-sys-color-on-secondary-container)'
                : 'var(--md-sys-color-on-surface)',
              border: '1px solid var(--md-sys-color-outline-variant)',
            }}
          >
            <FlipHorizontal2 className="w-3.5 h-3.5" />
            <span className="truncate max-w-full px-0.5">{t.mirror}</span>
          </button>

          <button
            type="button"
            onClick={onToggleAudioLipSync}
            className="md3-interactive flex flex-col items-center justify-center gap-0.5 py-1.5 rounded-[11px] text-[10px] font-medium cursor-pointer"
            style={{
              background: audioActive
                ? 'var(--md-sys-color-tertiary-container)'
                : 'var(--md-sys-color-surface-container)',
              color: audioActive
                ? 'var(--md-sys-color-on-tertiary-container)'
                : 'var(--md-sys-color-on-surface)',
              border: '1px solid var(--md-sys-color-outline-variant)',
            }}
          >
            {audioActive ? <Mic className="w-3.5 h-3.5" /> : <MicOff className="w-3.5 h-3.5" />}
            <span className="truncate max-w-full px-0.5">{t.audioLipSync}</span>
          </button>
        </div>

        {/* Full/Half-body Mocap Controls & Mode 1/3 + Mic Lock */}
        {trackingSource === 'webcam' && (
          <div
            className="p-2 rounded-[11px] flex flex-col gap-1.5 shrink-0"
            style={{
              background: 'var(--md-sys-color-surface-container)',
              border: '1px solid var(--md-sys-color-outline-variant)',
            }}
          >
            <div className="grid grid-cols-2 gap-1">
              <button
                type="button"
                onClick={() =>
                  onChangeTrackingConfig({
                    poseMode: trackingConfig.poseMode === 'full' ? 'upper' : 'full',
                  })
                }
                className="md3-interactive h-7 rounded-[9px] text-[10.5px] font-semibold cursor-pointer px-1.5 truncate"
                style={{
                  background:
                    trackingConfig.poseMode === 'full'
                      ? 'var(--md-sys-color-primary-container)'
                      : 'var(--md-sys-color-secondary-container)',
                  color:
                    trackingConfig.poseMode === 'full'
                      ? 'var(--md-sys-color-on-primary-container)'
                      : 'var(--md-sys-color-on-secondary-container)',
                }}
              >
                {trackingConfig.poseMode === 'full' ? mocapText.fullBody : mocapText.halfBody}
              </button>
              <button
                type="button"
                onClick={() =>
                  onChangeTrackingConfig({ autoGestureSwap: !trackingConfig.autoGestureSwap })
                }
                className="md3-interactive h-7 rounded-[9px] text-[10.5px] font-semibold cursor-pointer px-1.5 truncate"
                style={{
                  background: trackingConfig.autoGestureSwap
                    ? 'var(--md-sys-color-primary-container)'
                    : 'var(--md-sys-color-surface-container-high)',
                  color: trackingConfig.autoGestureSwap
                    ? 'var(--md-sys-color-on-primary-container)'
                    : 'var(--md-sys-color-on-surface-variant)',
                }}
              >
                {trackingConfig.autoGestureSwap ? mocapText.autoSwap : mocapText.manualSwap}
              </button>
            </div>

            <div className="grid grid-cols-3 gap-1">
              <button
                type="button"
                onClick={() =>
                  onChangeTrackingConfig({ enableHandTracking: !trackingConfig.enableHandTracking })
                }
                className="md3-interactive h-6.5 rounded-[8px] text-[10px] font-medium cursor-pointer"
                style={{
                  background: trackingConfig.enableHandTracking
                    ? 'var(--md-sys-color-secondary-container)'
                    : 'transparent',
                  color: 'var(--md-sys-color-on-surface)',
                  border: '1px solid var(--md-sys-color-outline-variant)',
                }}
              >
                {trackingConfig.enableHandTracking ? mocapText.handOn : mocapText.handOff}
              </button>
              <button
                type="button"
                onClick={() =>
                  onChangeTrackingConfig({ enablePoseTracking: !trackingConfig.enablePoseTracking })
                }
                className="md3-interactive h-6.5 rounded-[8px] text-[10px] font-medium cursor-pointer"
                style={{
                  background: trackingConfig.enablePoseTracking
                    ? 'var(--md-sys-color-secondary-container)'
                    : 'transparent',
                  color: 'var(--md-sys-color-on-surface)',
                  border: '1px solid var(--md-sys-color-outline-variant)',
                }}
              >
                {trackingConfig.enablePoseTracking ? mocapText.poseOn : mocapText.poseOff}
              </button>
              <button
                type="button"
                onClick={() => onChangeTrackingConfig({ micLocked: !trackingConfig.micLocked })}
                className="md3-interactive h-6.5 rounded-[8px] text-[10px] font-medium cursor-pointer"
                style={{
                  background: trackingConfig.micLocked
                    ? 'var(--md-sys-color-tertiary-container)'
                    : 'transparent',
                  color: 'var(--md-sys-color-on-surface)',
                  border: '1px solid var(--md-sys-color-outline-variant)',
                }}
              >
                {trackingConfig.micLocked ? mocapText.micLock : mocapText.micFree}
              </button>
            </div>

            {onTriggerHatTip && (
              <button
                type="button"
                onClick={onTriggerHatTip}
                className="md3-interactive h-6.5 rounded-[8px] text-[10px] font-medium cursor-pointer"
                style={{
                  background: 'var(--md-sys-color-surface-container-high)',
                  color: 'var(--md-sys-color-on-surface)',
                  border: '1px solid var(--md-sys-color-outline-variant)',
                }}
              >
                {mocapText.hatTip}
              </button>
            )}

            {activeTelemetry && (
              <div className="flex items-center justify-between gap-1 text-[9.5px] font-mono-num px-0.5 text-[var(--md-sys-color-on-surface-variant)]">
                <span>
                  F:{activeTelemetry.faceDetected ? '✓' : '·'} H:{activeTelemetry.handDetected ? '✓' : '·'} P:{activeTelemetry.poseDetected ? '✓' : '·'}
                </span>
                <span>
                  {activeTelemetry.activeGestureLabel
                    ? activeTelemetry.activeGestureLabel
                    : activeTelemetry.degradedLevel && activeTelemetry.degradedLevel !== 'none'
                      ? `${mocapText.degraded}:${activeTelemetry.degradedLevel}`
                      : `${activeTelemetry.fps}fps`}
                </span>
              </div>
            )}
          </div>
        )}

        {activeTelemetry && (
          <div
            className="grid grid-cols-3 gap-1 p-1.5 rounded-[11px] text-center shrink-0"
            style={{ background: 'var(--md-sys-color-surface-container)' }}
          >
            <div>
              <div className="text-[9px] text-[var(--md-sys-color-on-surface-variant)]">YAW</div>
              <div className="font-mono-num text-[11px] font-semibold">
                {activeTelemetry.headYaw.toFixed(1)}°
              </div>
            </div>
            <div>
              <div className="text-[9px] text-[var(--md-sys-color-on-surface-variant)]">PITCH</div>
              <div className="font-mono-num text-[11px] font-semibold">
                {activeTelemetry.headPitch.toFixed(1)}°
              </div>
            </div>
            <div>
              <div className="text-[9px] text-[var(--md-sys-color-on-surface-variant)]">ROLL</div>
              <div className="font-mono-num text-[11px] font-semibold">
                {activeTelemetry.headRoll.toFixed(1)}°
              </div>
            </div>
          </div>
        )}

        <div
          className="pt-1.5 border-t flex flex-col gap-0.5 shrink-0"
          style={{ borderColor: 'var(--hig-separator)' }}
        >
          <div className="flex items-center justify-between mb-0.5">
            <span className="text-[11px] font-medium text-[var(--md-sys-color-on-surface-variant)]">
              {t.sensitivity}
            </span>
            {!trackingConfig.privacyMode && (
              <button
                type="button"
                onClick={() =>
                  onChangeTrackingConfig({ showLandmarks: !trackingConfig.showLandmarks })
                }
                className="flex items-center gap-1 text-[10px] font-medium px-1.5 py-0.5 rounded-md cursor-pointer"
                style={{
                  background: trackingConfig.showLandmarks
                    ? 'var(--md-sys-color-primary-container)'
                    : 'var(--md-sys-color-surface-container)',
                  color: trackingConfig.showLandmarks
                    ? 'var(--md-sys-color-on-primary-container)'
                    : 'var(--md-sys-color-on-surface-variant)',
                }}
              >
                <Eye className="w-3 h-3" />
                <span>{t.landmarks}</span>
              </button>
            )}
          </div>

          <StudioSlider
            label={t.smoothing}
            value={trackingConfig.smoothing}
            min={0.05}
            max={0.85}
            step={0.02}
            defaultValue={0.35}
            onChange={(v) => onChangeTrackingConfig({ smoothing: v })}
          />
          <StudioSlider
            label={t.headGain}
            value={trackingConfig.headSensitivity}
            min={0.5}
            max={2.0}
            step={0.05}
            defaultValue={1.15}
            onChange={(v) => onChangeTrackingConfig({ headSensitivity: v })}
          />
          <StudioSlider
            label={t.exprGain}
            value={trackingConfig.mouthSensitivity}
            min={0.5}
            max={2.0}
            step={0.05}
            defaultValue={1.15}
            onChange={(v) => onChangeTrackingConfig({ mouthSensitivity: v, eyeSensitivity: v })}
          />
        </div>
          </>
        )}
      </section>
    </aside>
  );
});
