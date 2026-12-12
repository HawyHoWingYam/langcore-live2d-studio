import React, { useEffect, useRef, useState } from 'react';
import { Check } from 'lucide-react';

export type MusicChoice = 'default' | 'custom' | 'off';

export interface OptionMenuItem {
  id: string;
  label: string;
  active?: boolean;
  onSelect: () => void;
}

interface OptionMenuProps {
  ariaLabel: string;
  title?: string;
  icon: React.ReactNode;
  label?: string;
  highlighted?: boolean;
  compact?: boolean;
  items: OptionMenuItem[];
}

export const OptionMenu: React.FC<OptionMenuProps> = ({
  ariaLabel,
  title,
  icon,
  label,
  highlighted = false,
  compact = false,
  items,
}) => {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-label={ariaLabel}
        aria-expanded={open}
        aria-haspopup="menu"
        title={title ?? ariaLabel}
        className={
          compact
            ? 'md3-interactive w-8.5 h-8.5 rounded-full flex items-center justify-center cursor-pointer shrink-0'
            : 'md3-interactive flex items-center justify-center gap-1.5 h-8.5 px-2 min-[1720px]:px-2.5 rounded-full text-[12px] font-medium cursor-pointer shrink-0'
        }
        style={{
          background: highlighted || open
            ? 'var(--md-sys-color-primary-container)'
            : 'var(--md-sys-color-surface-container)',
          color: highlighted || open
            ? 'var(--md-sys-color-on-primary-container)'
            : 'var(--md-sys-color-on-surface-variant)',
          border: compact ? 'none' : '1px solid var(--md-sys-color-outline-variant)',
        }}
      >
        {icon}
        {!compact && label && <span className="hidden min-[1720px]:inline">{label}</span>}
      </button>
      {open && (
        <div
          role="menu"
          aria-label={ariaLabel}
          className="absolute right-0 mt-2 min-w-36 p-1.5 rounded-[16px] hig-material z-50 flex flex-col gap-0.5"
          style={{ boxShadow: 'var(--hig-shadow-lg)' }}
        >
          {items.map((item) => (
            <button
              key={item.id}
              type="button"
              role="menuitemradio"
              aria-checked={Boolean(item.active)}
              onClick={() => {
                item.onSelect();
                setOpen(false);
              }}
              className="md3-interactive w-full h-8 px-2.5 rounded-[10px] text-[12.5px] font-medium flex items-center justify-between gap-3 cursor-pointer whitespace-nowrap"
              style={{
                background: item.active ? 'var(--md-sys-color-primary-container)' : 'transparent',
                color: item.active
                  ? 'var(--md-sys-color-on-primary-container)'
                  : 'var(--md-sys-color-on-surface)',
              }}
            >
              <span>{item.label}</span>
              {item.active && <Check className="w-3.5 h-3.5 shrink-0" />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
};
