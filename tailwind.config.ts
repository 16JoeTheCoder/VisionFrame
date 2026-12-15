import type { Config } from 'tailwindcss'

const config: Config = {
  content: ['./src/renderer/index.html', './src/renderer/src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        obsidian: '#09090B',
        surface: {
          DEFAULT: '#111114',
          raised: '#18181B',
          hover: '#1F1F23'
        },
        line: {
          DEFAULT: '#27272A',
          soft: '#1E1E21'
        },
        accent: {
          DEFAULT: '#6366F1',
          bright: '#818CF8',
          deep: '#4F46E5'
        },
        live: '#EF4444',
        good: '#10B981'
      },
      fontFamily: {
        sans: [
          'Inter',
          'ui-sans-serif',
          'system-ui',
          '-apple-system',
          'Segoe UI',
          'Roboto',
          'Helvetica Neue',
          'Arial',
          'sans-serif'
        ],
        mono: [
          'JetBrains Mono',
          'SFMono-Regular',
          'ui-monospace',
          'Menlo',
          'Consolas',
          'Liberation Mono',
          'monospace'
        ]
      },
      boxShadow: {
        glow: '0 0 0 1px rgba(99,102,241,0.28), 0 12px 40px -12px rgba(99,102,241,0.45)',
        stage: '0 24px 80px -32px rgba(0,0,0,0.9)'
      },
      keyframes: {
        'live-ring': {
          '0%': { boxShadow: '0 0 0 0 rgba(239,68,68,0.45)' },
          '70%': { boxShadow: '0 0 0 8px rgba(239,68,68,0)' },
          '100%': { boxShadow: '0 0 0 0 rgba(239,68,68,0)' }
        },
        'fade-up': {
          '0%': { opacity: '0', transform: 'translateY(6px)' },
          '100%': { opacity: '1', transform: 'translateY(0)' }
        },
        'soft-pulse': {
          '0%,100%': { opacity: '0.55' },
          '50%': { opacity: '1' }
        },
        shimmer: {
          '0%': { backgroundPosition: '-200% 0' },
          '100%': { backgroundPosition: '200% 0' }
        }
      },
      animation: {
        'live-ring': 'live-ring 1.8s cubic-bezier(0.4, 0, 0.6, 1) infinite',
        'fade-up': 'fade-up 220ms ease-out both',
        'soft-pulse': 'soft-pulse 2.4s ease-in-out infinite',
        shimmer: 'shimmer 2.2s linear infinite'
      }
    }
  },
  plugins: []
}

export default config
