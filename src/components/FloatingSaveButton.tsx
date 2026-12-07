import React from 'react';
import { Save, Check } from 'lucide-react';

interface FloatingSaveButtonProps {
  visible: boolean;
  onSave: () => void;
  saved?: boolean;
  label?: string;
  savedLabel?: string;
  accentColor?: string;
}

export const FloatingSaveButton: React.FC<FloatingSaveButtonProps> = ({
  visible,
  onSave,
  saved = false,
  label = 'Save',
  savedLabel = 'Saved',
  accentColor = 'var(--theme-accent)',
}) => {
  if (!visible) return null;

  return (
    <button
      onClick={onSave}
      type="button"
      className="fixed bottom-20 min-[900px]:bottom-6 right-5 z-40 flex items-center gap-2 px-4 py-2 rounded-lg font-medium text-sm transition-[background-color,border-color,opacity,transform] border animate-fade-in"
      style={{
        backgroundColor: saved ? '#1f5138' : accentColor,
        borderColor: saved ? '#2d7250' : 'rgba(255, 255, 255, 0.14)',
        color: saved ? '#f4f4f5' : 'var(--theme-on-accent, #0d0d0f)',
        boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.14)',
      }}
    >
      {saved ? (
        <>
          <Check className="w-4 h-4" strokeWidth={1.75} />
          <span>{savedLabel}</span>
        </>
      ) : (
        <>
          <Save className="w-4 h-4" strokeWidth={1.75} />
          <span>{label}</span>
        </>
      )}
    </button>
  );
};
