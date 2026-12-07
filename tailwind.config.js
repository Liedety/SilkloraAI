/** @type {import('tailwindcss').Config} */
export default {
  content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  theme: {
    extend: {
      colors: {
        silk: {
          950: 'rgba(var(--app-bg-rgb, 0, 0, 0), <alpha-value>)',
          900: 'rgba(var(--app-surface-rgb, 10, 10, 10), <alpha-value>)',
          850: 'rgba(var(--app-surface-elevated-rgb, 20, 20, 20), <alpha-value>)',
          800: 'rgba(var(--app-border-rgb, 38, 38, 38), <alpha-value>)',
          700: 'rgba(var(--app-border-subtle-rgb, 64, 64, 64), <alpha-value>)',
          600: 'rgba(var(--app-border-subtle-rgb, 82, 82, 82), <alpha-value>)',
          500: '#737373',
          400: '#a3a3a3',
          300: '#d4d4d4',
          200: '#e5e5e5',
          100: '#ffffff',
        },
        violet: {
          50: 'rgba(var(--theme-accent-rgb, 255, 255, 255), 0.1)',
          100: 'rgba(var(--theme-accent-rgb, 255, 255, 255), 0.15)',
          200: 'rgba(var(--theme-accent-rgb, 255, 255, 255), 0.28)',
          300: 'rgba(var(--theme-accent-light-rgb, 255, 255, 255), <alpha-value>)',
          400: 'rgba(var(--theme-accent-light-rgb, 255, 255, 255), <alpha-value>)',
          500: 'rgba(var(--theme-accent-hover-rgb, 219, 219, 219), <alpha-value>)',
          600: 'rgba(var(--theme-accent-rgb, 255, 255, 255), <alpha-value>)',
          700: 'rgba(var(--theme-accent-hover-rgb, 219, 219, 219), <alpha-value>)',
          800: 'rgba(var(--theme-accent-rgb, 255, 255, 255), 0.8)',
          900: 'rgba(var(--theme-accent-rgb, 255, 255, 255), 0.4)',
          950: 'rgba(var(--theme-accent-rgb, 255, 255, 255), 0.25)',
        }
      },
      fontFamily: {
        sans: ['var(--app-font)', 'system-ui', '-apple-system', 'BlinkMacSystemFont', 'Segoe UI', 'Roboto', 'sans-serif'],
        pixel: ['"Tiny5"', 'ui-sans-serif', 'system-ui', 'sans-serif'],
      }
    },
  },
  plugins: [],
}
