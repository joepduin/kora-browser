import React, { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown } from 'lucide-react';

export interface PopoverMenuItem<T extends string = string> {
  value: T;
  label: string;
  description?: string;
  badge?: string;
  icon?: React.ReactNode;
}

interface PopoverMenuProps<T extends string = string> {
  items: PopoverMenuItem<T>[];
  value: T;
  onSelect: (value: T) => void;
  triggerLabel?: string;
  triggerIcon?: React.ReactNode;
  placement?: 'top' | 'bottom';
  align?: 'left' | 'right';
  header?: string;
  title?: string;
  disabled?: boolean;
  compact?: boolean;
}

export function PopoverMenu<T extends string = string>({
  items,
  value,
  onSelect,
  triggerLabel,
  triggerIcon,
  placement = 'top',
  align = 'left',
  header,
  title,
  disabled = false,
  compact = true,
}: PopoverMenuProps<T>) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const handleMouseDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', handleMouseDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleMouseDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  const activeItem = items.find((i) => i.value === value);
  const label = triggerLabel ?? activeItem?.label ?? 'Kiezen';

  return (
    <div className="popover-anchor" ref={rootRef}>
      <button
        type="button"
        className={`popover-trigger ${compact ? 'compact' : ''} ${open ? 'open' : ''}`}
        title={title}
        disabled={disabled}
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        {triggerIcon && <span className="popover-trigger-icon">{triggerIcon}</span>}
        <span className="popover-trigger-label">{label}</span>
        <ChevronDown size={12} className="popover-chevron" />
      </button>

      {open && (
        <div
          className={`popover-menu placement-${placement} align-${align}`}
          role="listbox"
        >
          {header && <div className="popover-header">{header}</div>}
          <div className="popover-list">
            {items.length === 0 ? (
              <div className="popover-empty">Geen opties beschikbaar</div>
            ) : (
              items.map((item) => {
                const selected = item.value === value;
                return (
                  <button
                    key={item.value}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    className={`popover-item ${selected ? 'selected' : ''}`}
                    onClick={() => {
                      onSelect(item.value);
                      setOpen(false);
                    }}
                  >
                    <div className="popover-item-main">
                      {item.icon && <span className="popover-item-icon">{item.icon}</span>}
                      <div className="popover-item-text">
                        <div className="popover-item-top">
                          <span className="popover-item-label">{item.label}</span>
                          {item.badge && <span className="popover-item-badge">{item.badge}</span>}
                        </div>
                        {item.description && (
                          <span className="popover-item-desc">{item.description}</span>
                        )}
                      </div>
                    </div>
                    <span className="popover-item-check">
                      {selected ? <Check size={14} strokeWidth={2.4} /> : null}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}
