import React from 'react';
import type { Language, ThemeConfig } from '../types';
import { hexToRgba, lineHeightNumeric } from '../utils/themePersistence';

interface ChatPreviewCardProps {
  theme: ThemeConfig;
  language?: Language;
}

export const ChatPreviewCard: React.FC<ChatPreviewCardProps> = ({ theme, language = 'en' }) => {
  const isRu = language === 'ru';

  const formatText = (text: string) => {
    const parts = text.split(/(\*[^*]+\*)/g);
    return parts.map((part, i) => {
      if (part.startsWith('*') && part.endsWith('*')) {
        return (
          <span
            key={i}
            style={{ color: theme.actionColor || '#d2b18d' }}
          >
            {part}
          </span>
        );
      }
      return <span key={i}>{part}</span>;
    });
  };

  const fontFamilyStyle = 'inherit';
  const lineHeightStyle = lineHeightNumeric(theme.lineHeight);

  return (
    <div
      className="relative w-full rounded-xl overflow-hidden border hairline-border p-4 select-none"
      style={{
        backgroundColor: theme.appBgColor || '#0d0d0f',
      }}
    >
      <div className="flex items-center justify-between mb-3">
        <span className="text-xs font-medium text-silk-400">
          {isRu ? 'Превью диалога' : 'Live chat preview'}
        </span>
        <span className="text-[11px] font-mono text-silk-500 tabular-nums">
          {theme.fontSize}px · {theme.bubbleRadius}px
        </span>
      </div>

      <div className="space-y-2.5" style={{ fontSize: `${theme.fontSize}px`, fontFamily: fontFamilyStyle }}>
        <div className="flex justify-end">
          <div
            className="max-w-[85%] px-3.5 py-2.5 text-[#ededee] border border-white/10"
            style={{
              backgroundColor: hexToRgba(theme.bubbleUserBg, theme.bubbleOpacity),
              borderRadius: `${theme.bubbleRadius}px`,
            }}
          >
            <p style={{ lineHeight: lineHeightStyle }}>
              {formatText(
                isRu
                  ? '*Проверяю замок старой двери.* Здесь безопасно?'
                  : '*Checks the heavy brass lock.* Is it safe inside?'
              )}
            </p>
          </div>
        </div>

        <div className="flex justify-start">
          <div
            className="max-w-[85%] px-3.5 py-2.5 text-[#ededee] border border-white/10"
            style={{
              backgroundColor: hexToRgba(theme.bubbleBotBg, theme.bubbleOpacity),
              borderRadius: `${theme.bubbleRadius}px`,
            }}
          >
            <div className="text-[11px] font-medium mb-1" style={{ color: theme.actionColor || '#d2b18d' }}>
              {isRu ? 'Эвелин' : 'Evelyn'}
            </div>
            <p style={{ lineHeight: lineHeightStyle }}>
              {formatText(
                isRu
                  ? '*Отступает в сторону и прикручивает фитиль лампы.* Относительно. Входи, пока дождь не усилился.'
                  : '*Steps back and dims the lantern.* Safe enough. Come in before the rain picks up.'
              )}
            </p>
          </div>
        </div>
      </div>
    </div>
  );
};
