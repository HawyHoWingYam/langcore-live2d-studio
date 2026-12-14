import React from 'react';
import {
  Camera,
  CircleHelp,
  Compass,
  EyeOff,
  Gem,
  Grid3X3,
  Link2,
  Layers,
  Music2,
  MousePointer2,
  Moon,
  PictureInPicture2,
  SlidersHorizontal,
  Sparkles,
  Sun,
  Users,
  Ribbon,
  Video,
} from 'lucide-react';
import type { CharacterId, RenderOptions, TrackingMode } from '../types/live2d';
import { useI18n } from '../i18n/translations';
import { LanguageSwitcher } from './LanguageSwitcher';
import {
  BrandLinkWithGuide,
  BilibiliLogoIcon,
  BILIBILI_URL,
  DiscordLogoIcon,
  DISCORD_URL,
  GitHubLogoIcon,
  GITHUB_REPO_URL,
  QQLogoIcon,
  QQ_GROUP_URL,
  XLogoIcon,
  X_POST_URL,
} from './BrandLinkWithGuide';
import { CharacterSwitcher } from './CharacterSwitcher';
import { STAGE_COPY } from '../stage/stageI18n';
import { ACCESSORY_COPY } from '../accessories/accessoryI18n';
import { OptionMenu, type MusicChoice } from './OptionMenu';

interface TopToolbarProps {
  activeCharacterId: CharacterId;
  onSelectCharacter: (id: CharacterId) => void;
  characterLoading?: boolean;
  showMeshWireframe: boolean;
  backgroundStyle: RenderOptions['backgroundStyle'];
  hasCustomBackground?: boolean;
  castOpen?: boolean;
  castCount?: number;
  onToggleCast?: () => void;
  accessoryOpen?: boolean;
  accessoryCount?: number;
  onToggleAccessories?: () => void;
  onUploadBackground: () => void;
  onChangeRenderOptions: (patch: Partial<RenderOptions>) => void;
  musicChoice: MusicChoice;
  hasCustomMusic?: boolean;
  onChangeMusic: (choice: MusicChoice) => void;
  onUploadMusic: () => void;
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
  onSnapshot: () => void;
  onCopyShareUrl: () => void;
  holoCardOpen?: boolean;
  onToggleHoloCard?: () => void;
  petBridgeAvailable?: boolean;
  petOpen?: boolean;
  petBusy?: boolean;
  onTogglePet?: () => void;
  miniStageAvailable?: boolean;
  miniStageOpen?: boolean;
  miniStageBusy?: boolean;
  onToggleMiniStage?: () => void;
  onReplayTour?: () => void;
  onToggleChrome?: () => void;
}

const MODE_ITEMS: Array<{ id: TrackingMode; icon: React.ReactNode }> = [
  { id: 'cursor', icon: <MousePointer2 className="w-3.5 h-3.5" /> },
  { id: 'gyro', icon: <Compass className="w-3.5 h-3.5" /> },
  { id: 'demo', icon: <Sparkles className="w-3.5 h-3.5" /> },
  { id: 'webcam', icon: <Video className="w-3.5 h-3.5" /> },
  { id: 'manual', icon: <SlidersHorizontal className="w-3.5 h-3.5" /> },
];

interface DesktopModeCapsuleProps {
  trackingMode: TrackingMode;
  onChangeMode: (mode: TrackingMode) => void;
  faceDetected: boolean;
  gyroActive?: boolean;
}

export const DesktopModeCapsule: React.FC<DesktopModeCapsuleProps> = React.memo(
  ({ trackingMode, onChangeMode, faceDetected, gyroActive = false }) => {
    const { getModeLabel } = useI18n();
    return (
      <nav
        aria-label="Mode"
        className="h-10 px-1 rounded-full hig-material flex items-center gap-0.5 shrink-0"
      >
        {MODE_ITEMS.map((item) => {
          const active = trackingMode === item.id;
          const label = getModeLabel(item.id);
          const showLiveDot =
            (item.id === 'webcam' && faceDetected) || (item.id === 'gyro' && gyroActive);
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onChangeMode(item.id)}
              aria-label={label}
              title={label}
              className="md3-interactive relative flex items-center justify-center w-8 h-8 rounded-full cursor-pointer"
              style={{
                background: active ? 'var(--md-sys-color-primary)' : 'transparent',
                color: active
                  ? 'var(--md-sys-color-on-primary)'
                  : 'var(--md-sys-color-on-surface-variant)',
                boxShadow: active ? 'var(--hig-shadow-sm)' : 'none',
              }}
            >
              {item.icon}
              {showLiveDot && (
                <span
                  className="absolute top-1.5 right-1.5 w-1.5 h-1.5 rounded-full"
                  style={{ background: active ? '#6EF24C' : '#238626' }}
                />
              )}
            </button>
          );
        })}
      </nav>
    );
  },
);

const BG_CYCLE: Array<RenderOptions['backgroundStyle']> = ['studio', 'dark', 'transparent', 'chroma'];

export const TopToolbar: React.FC<TopToolbarProps> = React.memo(
  ({
    activeCharacterId,
    onSelectCharacter,
    characterLoading = false,
    showMeshWireframe,
    backgroundStyle,
    hasCustomBackground = false,
    castOpen = false,
    castCount = 1,
    onToggleCast,
    accessoryOpen = false,
    accessoryCount = 0,
    onToggleAccessories,
    onUploadBackground,
    onChangeRenderOptions,
    musicChoice,
    hasCustomMusic = false,
    onChangeMusic,
    onUploadMusic,
    theme,
    onToggleTheme,
    onSnapshot,
    onCopyShareUrl,
    holoCardOpen = false,
    onToggleHoloCard,
    petBridgeAvailable = false,
    petOpen = false,
    petBusy = false,
    onTogglePet,
    miniStageAvailable = false,
    miniStageOpen = false,
    miniStageBusy = false,
    onToggleMiniStage,
    onReplayTour,
    onToggleChrome,
  }) => {
    const { t, getBgLabel, locale } = useI18n();
    const stageCopy = STAGE_COPY[locale];
    const backgroundItems = [
      ...BG_CYCLE.map((id) => ({
        id,
        label: getBgLabel(id),
        active: backgroundStyle === id,
        onSelect: () => onChangeRenderOptions({ backgroundStyle: id }),
      })),
      ...(hasCustomBackground
        ? [{
            id: 'image',
            label: getBgLabel('image'),
            active: backgroundStyle === 'image',
            onSelect: () => onChangeRenderOptions({ backgroundStyle: 'image' }),
          }]
        : []),
      {
        id: 'upload',
        label: t.uploadBg,
        onSelect: onUploadBackground,
      },
    ];
    const musicItems = [
      {
        id: 'default',
        label: t.musicDefault,
        active: musicChoice === 'default',
        onSelect: () => onChangeMusic('default'),
      },
      ...(hasCustomMusic
        ? [{
            id: 'custom',
            label: t.musicCustom,
            active: musicChoice === 'custom',
            onSelect: () => onChangeMusic('custom'),
          }]
        : []),
      {
        id: 'upload',
        label: t.musicUpload,
        onSelect: onUploadMusic,
      },
      {
        id: 'off',
        label: t.musicOff,
        active: musicChoice === 'off',
        onSelect: () => onChangeMusic('off'),
      },
    ];
    return (
      <header
        data-tour="header"
        className="fixed top-3 left-3 right-3 z-30 h-13 px-2.5 min-[1720px]:px-3 rounded-[18px] hig-material flex items-center justify-between gap-2"
      >
        {/* Left: Brand Link + Character Switcher Capsule */}
        <div className="flex items-center gap-1.5 min-[1720px]:gap-2 shrink-0 pl-0.5 min-[1720px]:pl-1">
          <BrandLinkWithGuide />
          <CharacterSwitcher
            activeCharacterId={activeCharacterId}
            onSelectCharacter={onSelectCharacter}
            loading={characterLoading}
          />
        </div>

        {/* Right: Stage Actions + Utilities */}
        <div className="flex items-center gap-1 min-[1720px]:gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => onChangeRenderOptions({ showMeshWireframe: !showMeshWireframe })}
            className="md3-interactive flex items-center justify-center gap-1.5 h-8.5 px-2 min-[1720px]:px-2.5 rounded-full text-[12px] font-medium cursor-pointer shrink-0"
            style={{
              background: showMeshWireframe
                ? 'var(--md-sys-color-secondary-container)'
                : 'var(--md-sys-color-surface-container)',
              color: showMeshWireframe
                ? 'var(--md-sys-color-on-secondary-container)'
                : 'var(--md-sys-color-on-surface-variant)',
              border: '1px solid var(--md-sys-color-outline-variant)',
            }}
            aria-label={t.wireframe}
            title={`${t.wireframe} (W)`}
          >
            <Grid3X3 className="w-3.5 h-3.5" />
            <span className="hidden min-[1720px]:inline">{t.wireframe}</span>
          </button>

          <OptionMenu
            ariaLabel={t.switchBg}
            icon={<Layers className="w-3.5 h-3.5" />}
            label={getBgLabel(backgroundStyle)}
            highlighted={backgroundStyle === 'image'}
            items={backgroundItems}
          />

          {onToggleCast && (
            <button
              type="button"
              data-stage-cast-toggle=""
              onClick={onToggleCast}
              aria-pressed={castOpen}
              aria-label={stageCopy.castTitle}
              className="md3-interactive flex items-center justify-center gap-1.5 h-8.5 px-2 min-[1720px]:px-2.5 rounded-full text-[12px] font-medium cursor-pointer shrink-0"
              style={{
                background: castOpen || castCount > 1
                  ? 'var(--md-sys-color-primary-container)'
                  : 'var(--md-sys-color-surface-container)',
                color: castOpen || castCount > 1
                  ? 'var(--md-sys-color-on-primary-container)'
                  : 'var(--md-sys-color-on-surface-variant)',
                border: '1px solid var(--md-sys-color-outline-variant)',
              }}
              title={stageCopy.castTitle}
            >
              <Users className="w-3.5 h-3.5" />
              <span className="hidden min-[1720px]:inline">{stageCopy.castButton}</span>
              {castCount > 1 && <span className="tabular-nums">{castCount}</span>}
            </button>
          )}

          {onToggleAccessories && (
            <button
              type="button"
              data-accessory-library-toggle=""
              onClick={onToggleAccessories}
              aria-pressed={accessoryOpen}
              aria-label={ACCESSORY_COPY[locale].title}
              className="md3-interactive flex items-center justify-center gap-1.5 h-8.5 px-2 min-[1720px]:px-2.5 rounded-full text-[12px] font-medium cursor-pointer shrink-0"
              style={{
                background: accessoryOpen || accessoryCount > 0
                  ? 'var(--md-sys-color-primary-container)'
                  : 'var(--md-sys-color-surface-container)',
                color: accessoryOpen || accessoryCount > 0
                  ? 'var(--md-sys-color-on-primary-container)'
                  : 'var(--md-sys-color-on-surface-variant)',
                border: '1px solid var(--md-sys-color-outline-variant)',
              }}
              title={ACCESSORY_COPY[locale].title}
            >
              <Ribbon className="w-3.5 h-3.5" />
              <span className="hidden min-[1720px]:inline">{ACCESSORY_COPY[locale].button}</span>
              {accessoryCount > 0 && <span className="tabular-nums">{accessoryCount}</span>}
            </button>
          )}

          <OptionMenu
            ariaLabel={t.music}
            icon={<Music2 className="w-3.5 h-3.5" />}
            label={t.music}
            highlighted={musicChoice !== 'off'}
            items={musicItems}
          />

          <button
            type="button"
            onClick={onCopyShareUrl}
            className="md3-interactive flex items-center justify-center gap-1.5 h-8.5 px-2 min-[1720px]:px-3 rounded-full text-[12px] font-medium cursor-pointer shrink-0"
            style={{
              background: 'var(--md-sys-color-surface-container)',
              color: 'var(--md-sys-color-on-surface-variant)',
              border: '1px solid var(--md-sys-color-outline-variant)',
            }}
            title={t.shareLink}
            aria-label={t.shareLink}
          >
            <Link2 className="w-3.5 h-3.5" />
            <span className="hidden min-[1720px]:inline">{t.shareLink}</span>
          </button>

          {onToggleHoloCard && (
            <button
              type="button"
              onClick={onToggleHoloCard}
              aria-pressed={holoCardOpen}
              aria-label={t.holoCardMode}
              className="md3-interactive flex items-center justify-center gap-1.5 h-8.5 px-2 min-[1720px]:px-3 rounded-full text-[12px] font-medium cursor-pointer whitespace-nowrap shrink-0"
              style={{
                background: holoCardOpen
                  ? 'var(--md-sys-color-primary)'
                  : 'var(--md-sys-color-surface-container)',
                color: holoCardOpen
                  ? 'var(--md-sys-color-on-primary)'
                  : 'var(--md-sys-color-on-surface-variant)',
                border: holoCardOpen
                  ? '1px solid var(--md-sys-color-primary)'
                  : '1px solid var(--md-sys-color-outline-variant)',
                boxShadow: holoCardOpen ? 'var(--hig-shadow-sm)' : 'none',
              }}
              title={t.holoCardModeTooltip}
            >
              <Gem className="w-3.5 h-3.5" />
              <span className="hidden min-[1720px]:inline">{t.holoCardMode}</span>
            </button>
          )}

          <button
            type="button"
            onClick={onSnapshot}
            aria-label={t.snapshot}
            className="md3-interactive flex items-center justify-center gap-1.5 h-8.5 px-2 min-[1720px]:px-3 rounded-full text-[12px] font-medium cursor-pointer shrink-0"
            style={{
              background: 'var(--md-sys-color-primary-container)',
              color: 'var(--md-sys-color-on-primary-container)',
            }}
            title={t.snapshot}
          >
            <Camera className="w-3.5 h-3.5" />
            <span className="hidden min-[1720px]:inline">{t.snapshot}</span>
          </button>

          {petBridgeAvailable && onTogglePet ? (
            <button
              type="button"
              disabled={petBusy}
              onClick={onTogglePet}
              aria-label={petOpen ? t.petRunning : t.petMode}
              className="md3-interactive flex items-center justify-center gap-1.5 h-8.5 px-2 min-[1720px]:px-3 rounded-full text-[12px] font-medium cursor-pointer disabled:opacity-60 whitespace-nowrap shrink-0"
              style={{
                background: petOpen
                  ? 'var(--md-sys-color-primary)'
                  : 'var(--md-sys-color-secondary-container)',
                color: petOpen
                  ? 'var(--md-sys-color-on-primary)'
                  : 'var(--md-sys-color-on-secondary-container)',
                boxShadow: petOpen ? 'var(--hig-shadow-sm)' : 'none',
              }}
              title={petOpen ? t.petRecall : t.petMode}
            >
              <PictureInPicture2 className="w-3.5 h-3.5" />
              <span className="hidden min-[1720px]:inline">{petOpen ? t.petRunning : t.petMode}</span>
              {petOpen && (
                <span className="w-1.5 h-1.5 rounded-full animate-pulse" style={{ background: '#6EF24C' }} />
              )}
            </button>
          ) : (
            miniStageAvailable &&
            onToggleMiniStage && (
              <button
                type="button"
                disabled={miniStageBusy}
                onClick={onToggleMiniStage}
                aria-label={miniStageOpen ? t.miniStageRunning : t.miniStageMode}
                className="md3-interactive flex items-center justify-center gap-1.5 h-8.5 px-2 min-[1720px]:px-3 rounded-full text-[12px] font-medium cursor-pointer disabled:opacity-60 whitespace-nowrap shrink-0"
                style={{
                  background: miniStageOpen
                    ? 'var(--md-sys-color-primary)'
                    : 'var(--md-sys-color-secondary-container)',
                  color: miniStageOpen
                    ? 'var(--md-sys-color-on-primary)'
                    : 'var(--md-sys-color-on-secondary-container)',
                  boxShadow: miniStageOpen ? 'var(--hig-shadow-sm)' : 'none',
                }}
                title={miniStageOpen ? t.miniStageRecall : t.miniStageTooltip}
              >
                <PictureInPicture2 className="w-3.5 h-3.5" />
                <span className="hidden min-[1720px]:inline">
                  {miniStageOpen ? t.miniStageRunning : t.miniStageMode}
                </span>
                {miniStageOpen && (
                  <span className="w-1.5 h-1.5 rounded-full animate-pulse" style={{ background: '#6EF24C' }} />
                )}
              </button>
            )
          )}

          <a
            href={GITHUB_REPO_URL}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={t.githubTooltip}
            title={t.githubTooltip}
            className="md3-interactive flex w-8.5 h-8.5 rounded-full items-center justify-center cursor-pointer shrink-0"
            style={{
              background: 'var(--md-sys-color-surface-container)',
              color: 'var(--md-sys-color-on-surface)',
              border: '1px solid var(--md-sys-color-outline-variant)',
            }}
          >
            <GitHubLogoIcon />
          </a>

          <a
            href={BILIBILI_URL}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={t.biliTooltip}
            title={t.biliTooltip}
            className="md3-interactive flex w-8.5 h-8.5 rounded-full items-center justify-center cursor-pointer shrink-0"
            style={{
              background: 'var(--md-sys-color-surface-container)',
              color: 'var(--md-sys-color-on-surface)',
              border: '1px solid var(--md-sys-color-outline-variant)',
            }}
          >
            <BilibiliLogoIcon />
          </a>

          <a
            href={X_POST_URL}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={t.xPostTooltip}
            title={t.xPostTooltip}
            className="md3-interactive flex w-8.5 h-8.5 rounded-full items-center justify-center cursor-pointer shrink-0"
            style={{
              background: 'var(--md-sys-color-surface-container)',
              color: 'var(--md-sys-color-on-surface)',
              border: '1px solid var(--md-sys-color-outline-variant)',
            }}
          >
            <XLogoIcon />
          </a>

          <a
            href={QQ_GROUP_URL}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={t.qqTooltip}
            title={t.qqTooltip}
            className="md3-interactive flex w-8.5 h-8.5 rounded-full items-center justify-center cursor-pointer shrink-0"
            style={{
              background: 'var(--md-sys-color-surface-container)',
              color: 'var(--md-sys-color-on-surface)',
              border: '1px solid var(--md-sys-color-outline-variant)',
            }}
          >
            <QQLogoIcon />
          </a>

          <a
            href={DISCORD_URL}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={t.discordTooltip}
            title={t.discordTooltip}
            className="md3-interactive flex w-8.5 h-8.5 rounded-full items-center justify-center cursor-pointer shrink-0"
            style={{
              background: 'var(--md-sys-color-surface-container)',
              color: 'var(--md-sys-color-on-surface)',
              border: '1px solid var(--md-sys-color-outline-variant)',
            }}
          >
            <DiscordLogoIcon />
          </a>

          <LanguageSwitcher />

          {onToggleChrome && (
            <button
              type="button"
              onClick={onToggleChrome}
              aria-label={t.hideChrome}
              title={`${t.hideChrome} (H)`}
              className="md3-interactive w-8.5 h-8.5 rounded-full flex items-center justify-center cursor-pointer"
              style={{
                background: 'var(--md-sys-color-surface-container)',
                color: 'var(--md-sys-color-on-surface)',
                border: '1px solid var(--md-sys-color-outline-variant)',
              }}
            >
              <EyeOff className="w-4 h-4" />
            </button>
          )}

          {onReplayTour && (
            <button
              type="button"
              onClick={onReplayTour}
              aria-label={t.tourReplay}
              title={t.tourReplay}
              className="md3-interactive w-8.5 h-8.5 rounded-full flex items-center justify-center cursor-pointer"
              style={{
                background: 'var(--md-sys-color-surface-container)',
                color: 'var(--md-sys-color-on-surface)',
                border: '1px solid var(--md-sys-color-outline-variant)',
              }}
            >
              <CircleHelp className="w-4 h-4" />
            </button>
          )}

          <button
            type="button"
            onClick={onToggleTheme}
            aria-label={t.toggleTheme}
            title={`${t.toggleTheme} (D)`}
            className="md3-interactive w-8.5 h-8.5 rounded-full flex items-center justify-center cursor-pointer"
            style={{
              background: 'var(--md-sys-color-surface-container)',
              color: 'var(--md-sys-color-on-surface)',
              border: '1px solid var(--md-sys-color-outline-variant)',
            }}
          >
            {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </button>
        </div>
      </header>
    );
  }
);
