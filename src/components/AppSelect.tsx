import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, Search, X } from 'lucide-react';
import { AvatarImage } from './AvatarImage';

export interface AppSelectOption {
  value: string;
  label: string;
  sublabel?: string;
  avatar?: string;
  disabled?: boolean;
}

interface AppSelectProps {
  value: string;
  options: AppSelectOption[];
  onChange: (value: string) => void;
  title?: string;
  placeholder?: string;
  searchPlaceholder?: string;
  emptyLabel?: string;
  disabled?: boolean;
  className?: string;
}

/**
 * Custom modal picker replacing native Android/OS `<select>` popups with
 * cohesive monochrome pixel styling and optional avatar thumbnails.
 */
export const AppSelect: React.FC<AppSelectProps> = ({
  value,
  options,
  onChange,
  title = 'Select option',
  placeholder = 'Select...',
  searchPlaceholder = 'Filter options...',
  emptyLabel = 'No matching options',
  disabled = false,
  className = '',
}) => {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');

  const selected = useMemo(
    () => options.find((opt) => opt.value === value) || null,
    [options, value]
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return options;
    return options.filter(
      (opt) =>
        opt.label.toLowerCase().includes(q) ||
        (opt.sublabel && opt.sublabel.toLowerCase().includes(q))
    );
  }, [options, query]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open]);

  const handleOpen = () => {
    if (disabled) return;
    setQuery('');
    setOpen(true);
  };

  return (
    <>
      <button
        type="button"
        disabled={disabled}
        onClick={handleOpen}
        aria-haspopup="listbox"
        aria-expanded={open}
        className={`w-full min-h-[38px] px-3 py-2 bg-silk-950 border hairline-border hover:border-white/30 disabled:opacity-50 rounded-lg text-xs text-[#ededee] flex items-center justify-between gap-2 text-left ${className}`}
      >
        <span className="flex items-center gap-2 min-w-0 flex-1">
          {selected?.avatar !== undefined && (
            <span className="w-5 h-5 shrink-0 overflow-hidden bg-silk-850 border hairline-border">
              <AvatarImage
                src={selected.avatar}
                alt={selected.label}
                className="w-full h-full object-cover"
              />
            </span>
          )}
          <span className={`truncate ${selected ? 'text-[#ededee]' : 'text-silk-500'}`}>
            {selected ? selected.label : placeholder}
          </span>
        </span>
        <ChevronDown className="w-4 h-4 text-silk-400 shrink-0" strokeWidth={1.6} />
      </button>

      {open &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            className="fixed inset-0 z-[80] bg-black/80 flex items-end sm:items-center justify-center p-3 animate-fade-in"
            onClick={() => setOpen(false)}
          >
            <div
              role="dialog"
              aria-modal="true"
              aria-label={title}
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-md bg-silk-950 border border-white/25 flex flex-col overflow-hidden"
            >
              <div className="px-4 py-3 border-b hairline-border bg-silk-900 flex items-center justify-between gap-3 shrink-0">
                <h3 className="text-sm font-medium text-[#ededee] truncate">{title}</h3>
                <button
                  type="button"
                  onClick={() => setOpen(false)}
                  className="p-1.5 text-silk-400 hover:text-[#ededee] bg-silk-850 border hairline-border"
                >
                  <X className="w-4 h-4" strokeWidth={1.6} />
                </button>
              </div>

              {options.length > 8 && (
                <div className="p-3 border-b hairline-border bg-silk-900/60 shrink-0">
                  <div className="relative">
                    <Search className="w-3.5 h-3.5 text-silk-500 absolute left-3 top-1/2 -translate-y-1/2" strokeWidth={1.6} />
                    <input
                      type="text"
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                      placeholder={searchPlaceholder}
                      className="w-full pl-8 pr-3 py-2 bg-silk-950 border hairline-border text-xs text-[#ededee] placeholder-silk-500 focus:outline-none focus:border-white/35"
                      autoFocus
                    />
                  </div>
                </div>
              )}

              <div role="listbox" className="max-h-[60vh] overflow-y-auto divide-y divide-white/10">
                {filtered.length === 0 ? (
                  <div className="px-4 py-8 text-center text-xs text-silk-500">{emptyLabel}</div>
                ) : (
                  filtered.map((opt) => {
                    const isSelected = opt.value === value;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        role="option"
                        aria-selected={isSelected}
                        disabled={opt.disabled}
                        onClick={() => {
                          if (opt.disabled) return;
                          onChange(opt.value);
                          setOpen(false);
                        }}
                        className={`w-full min-h-[44px] px-4 py-2.5 flex items-center justify-between gap-3 text-left transition-colors disabled:opacity-40 ${
                          isSelected
                            ? 'bg-silk-850 text-[#ededee]'
                            : 'bg-silk-950 text-silk-300 hover:bg-silk-900 hover:text-[#ededee]'
                        }`}
                      >
                        <div className="flex items-center gap-3 min-w-0 flex-1">
                          {opt.avatar !== undefined && (
                            <span className="w-7 h-7 shrink-0 overflow-hidden bg-silk-850 border hairline-border">
                              <AvatarImage
                                src={opt.avatar}
                                alt={opt.label}
                                className="w-full h-full object-cover"
                              />
                            </span>
                          )}
                          <div className="min-w-0 flex-1">
                            <div className="text-xs font-medium truncate">{opt.label}</div>
                            {opt.sublabel && (
                              <div className="text-[11px] font-mono text-silk-500 truncate mt-0.5">
                                {opt.sublabel}
                              </div>
                            )}
                          </div>
                        </div>

                        <span
                          className={`w-5 h-5 shrink-0 border flex items-center justify-center ${
                            isSelected
                              ? 'theme-accent-bg border-white/40 text-[var(--theme-on-accent)]'
                              : 'bg-silk-900 border-white/20 text-transparent'
                          }`}
                        >
                          <Check className="w-3.5 h-3.5" strokeWidth={2} />
                        </span>
                      </button>
                    );
                  })
                )}
              </div>
            </div>
          </div>,
          document.body
        )}
    </>
  );
};
