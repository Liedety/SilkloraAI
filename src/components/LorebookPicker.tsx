import React from 'react';
import { BookOpen, Check } from 'lucide-react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../db';
import { translations } from '../i18n';
import type { Language } from '../types';

interface LorebookPickerProps {
  language: Language;
  selectedIds: string[];
  onChange: (nextIds: string[]) => void;
  title?: string;
  description?: string;
}

export const LorebookPicker: React.FC<LorebookPickerProps> = ({
  language,
  selectedIds,
  onChange,
  title,
  description,
}) => {
  const t = translations[language];
  const books = useLiveQuery(() => db.lorebooks.orderBy('name').toArray()) || [];
  const entries = useLiveQuery(() => db.lorebookEntries.toArray()) || [];

  const countByBook = new Map<string, number>();
  for (const entry of entries) {
    countByBook.set(entry.lorebookId, (countByBook.get(entry.lorebookId) || 0) + 1);
  }

  const toggle = (bookId: string) => {
    const exists = selectedIds.includes(bookId);
    const next = exists ? selectedIds.filter((id) => id !== bookId) : [...selectedIds, bookId];
    onChange(next);
  };

  return (
    <div className="p-3.5 ui-card-radius bg-silk-900 border hairline-border space-y-2.5">
      <div className="flex items-center gap-2 text-xs font-medium text-[#ededee]">
        <BookOpen className="w-3.5 h-3.5 text-silk-400 shrink-0" strokeWidth={1.6} />
        <span>{title || t.lorebooksAttachedTitle}</span>
        {selectedIds.length > 0 && (
          <span className="ml-auto font-mono text-[11px] text-silk-400 tabular-nums">
            {selectedIds.length}
          </span>
        )}
      </div>
      <p className="text-[11px] text-silk-400 leading-snug">
        {description || t.lorebooksAttachedDesc}
      </p>

      {books.length === 0 ? (
        <p className="text-[11px] ui-control-radius text-silk-500 border hairline-border bg-silk-950 px-3 py-2">
          {t.lorebooksNoneCreated}
        </p>
      ) : (
        <div className="flex flex-wrap gap-2">
          {books.map((b) => {
            const active = selectedIds.includes(b.id);
            const cnt = countByBook.get(b.id) || 0;
            return (
              <button
                key={b.id}
                type="button"
                onClick={() => toggle(b.id)}
                className={`flex items-center gap-1.5 px-2.5 py-1.5 ui-control-radius border text-xs font-medium transition-colors ${
                  active
                    ? 'bg-silk-850 border-white/30 text-[#ededee]'
                    : 'bg-silk-950 hairline-border text-silk-400 hover:text-[#ededee]'
                }`}
              >
                <span className="truncate max-w-[160px]">{b.name}</span>
                <span className="font-mono text-[10px] text-silk-500 tabular-nums">{cnt}</span>
                {active && (
                  <Check
                    className="w-3 h-3 shrink-0"
                    style={{ color: 'var(--theme-accent-light)' }}
                    strokeWidth={1.8}
                  />
                )}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
};
