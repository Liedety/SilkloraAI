import React from 'react';
import { Users, FolderGit2, BookOpen, Settings as SettingsIcon } from 'lucide-react';
import { translations } from '../i18n';
import type { Language } from '../types';

export type TabType = 'characters' | 'groups' | 'lorebooks' | 'settings';

interface NavigationProps {
  activeTab: TabType;
  onChangeTab: (tab: TabType) => void;
  language: Language;
  hasUpdate?: boolean;
  appVersion?: string;
}

export const Navigation: React.FC<NavigationProps> = ({
  activeTab,
  onChangeTab,
  language,
  hasUpdate = false,
  appVersion = '2.2.0-beta.1',
}) => {
  const t = translations[language];

  const items = [
    { id: 'characters' as TabType, label: t.navCharacters, icon: Users },
    { id: 'groups' as TabType, label: t.navGroups, icon: FolderGit2 },
    { id: 'lorebooks' as TabType, label: t.navLorebooks, icon: BookOpen },
    { id: 'settings' as TabType, label: t.navSettings, icon: SettingsIcon },
  ];

  return (
    <>
      {/* Desktop Sidebar Rail (>= 900px) */}
      <aside className="hidden min-[900px]:flex w-[224px] shrink-0 flex-col justify-between bg-silk-900 border-r hairline-border px-3 py-4 select-none">
        <div className="space-y-6">
          <div className="flex items-center gap-2.5 px-2 min-w-0">
            <img
              src="/icon.png"
              alt="SilkloraAI"
              className="w-7 h-7 pixel-logo border border-white/25 shrink-0 object-cover"
            />
            <div className="min-w-0">
              <div className="text-[15px] font-medium tracking-tight text-[#ededee] leading-tight">
                SilkloraAI
              </div>
              <div className="text-[10px] font-mono text-silk-500 tabular-nums leading-tight mt-0.5 truncate">
                v{appVersion}
              </div>
            </div>
          </div>

          <nav className="flex flex-col gap-1" aria-label="Primary navigation">
            {items.map((item) => {
              const Icon = item.icon;
              const isActive = activeTab === item.id;
              const showDot = item.id === 'settings' && hasUpdate;
              return (
                <button
                  key={item.id}
                  onClick={() => onChangeTab(item.id)}
                  type="button"
                  className={`flex items-center justify-between h-9 px-2.5 rounded-lg text-[14px] transition-colors ${
                    isActive
                      ? 'bg-silk-850 text-[#ededee] font-medium border hairline-border shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]'
                      : 'text-silk-400 hover:text-[#ededee] hover:bg-silk-850/50 border border-transparent'
                  }`}
                >
                  <span className="flex items-center gap-2.5 min-w-0">
                    <span className="w-5 flex items-center justify-center shrink-0">
                      <Icon
                        className="w-[18px] h-[18px]"
                        strokeWidth={1.6}
                        style={isActive ? { color: 'var(--theme-accent-light)' } : undefined}
                      />
                    </span>
                    <span className="truncate">{item.label}</span>
                  </span>
                  {showDot && (
                    <span
                      className="text-[10px] font-mono px-1.5 py-0.5 theme-accent-bg text-[var(--theme-on-accent)] border border-white/20 shrink-0"
                    >
                      {t.updatesBadgeNew}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>
        </div>

        <div className="px-2 pt-3 border-t hairline-border flex items-center justify-between text-[11px] text-silk-500">
          <span>Local-first RP</span>
          <span className="font-mono tabular-nums">v{appVersion}</span>
        </div>
      </aside>

      {/* Mobile Bottom Navigation (< 900px) */}
      <nav
        className="min-[900px]:hidden fixed bottom-0 left-0 right-0 z-30 bg-silk-900 border-t hairline-border px-3 py-1.5 pb-safe"
        aria-label="Mobile navigation"
      >
        <div className="max-w-md mx-auto flex items-center justify-around gap-1">
          {items.map((item) => {
            const Icon = item.icon;
            const isActive = activeTab === item.id;
            const showDot = item.id === 'settings' && hasUpdate;
            return (
              <button
                key={item.id}
                onClick={() => onChangeTab(item.id)}
                type="button"
                className={`relative flex flex-col items-center justify-center flex-1 py-1.5 px-2 rounded-lg transition-colors ${
                  isActive
                    ? 'bg-silk-850 text-[#ededee] font-medium border hairline-border shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]'
                    : 'text-silk-400 hover:text-[#ededee] border border-transparent'
                }`}
              >
                <div className="relative p-0.5">
                  <Icon
                    className="w-[18px] h-[18px]"
                    strokeWidth={1.6}
                    style={isActive ? { color: 'var(--theme-accent-light)' } : undefined}
                  />
                  {showDot && (
                    <span className="absolute -top-0.5 -right-1 w-2 h-2 theme-accent-bg" />
                  )}
                </div>
                <span className="text-[11px] mt-0.5 tracking-normal">{item.label}</span>
              </button>
            );
          })}
        </div>
      </nav>
    </>
  );
};
