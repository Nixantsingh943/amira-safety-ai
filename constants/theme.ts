import { Platform, TextStyle, ViewStyle } from 'react-native';
import { useColorScheme } from '@/hooks/use-color-scheme';

export type ThemeMode = 'dark' | 'light';

export interface PaletteColors {
  background: string;
  backgroundDeep: string;
  surface: string;
  surfaceElevated: string;
  glass: string;
  border: string;
  borderStrong: string;
  text: string;
  textSecondary: string;
  textMuted: string;
  textInverse: string;
  brand: string;
  brandSecondary: string;
  brandSoft: string;
  sos: string;
  sosGlow: string;
  sosSurface: string;
  warning: string;
  warningSoft: string;
  safe: string;
  safeSoft: string;
  info: string;
  infoSoft: string;
  tint: string;
  icon: string;
  tabIconDefault: string;
  tabIconSelected: string;
}

export interface StatusColorToken {
  bg: string;
  text: string;
  border: string;
}

export type StatusColorKey =
  | 'ok'
  | 'retrying'
  | 'fallback'
  | 'failed'
  | 'low'
  | 'elevated'
  | 'critical';

export interface AppTheme {
  mode: ThemeMode;
  colors: PaletteColors;
  statusColors: Record<StatusColorKey, StatusColorToken>;
  spacing: {
    xxs: number;
    xs: number;
    sm: number;
    md: number;
    lg: number;
    xl: number;
    xxl: number;
  };
  radii: {
    sm: number;
    md: number;
    lg: number;
    xl: number;
    pill: number;
  };
  typography: {
    display: TextStyle;
    h1: TextStyle;
    h2: TextStyle;
    h3: TextStyle;
    body: TextStyle;
    caption: TextStyle;
    micro: TextStyle;
    tabular: TextStyle;
  };
  shadows: {
    card: ViewStyle;
    sosGlow: ViewStyle;
    brandGlow: ViewStyle;
    tabBar: ViewStyle;
  };
}

export const spacing = {
  xxs: 4,
  xs: 8,
  sm: 12,
  md: 16,
  lg: 20,
  xl: 24,
  xxl: 32,
} as const;

export const radii = {
  sm: 10,
  md: 14,
  lg: 18,
  xl: 24,
  pill: 9999,
} as const;

export const typography: AppTheme['typography'] = {
  display: {
    fontSize: 34,
    lineHeight: 40,
    fontWeight: '800',
    letterSpacing: -0.6,
  },
  h1: {
    fontSize: 24,
    lineHeight: 30,
    fontWeight: '800',
    letterSpacing: -0.4,
  },
  h2: {
    fontSize: 18,
    lineHeight: 24,
    fontWeight: '700',
    letterSpacing: -0.2,
  },
  h3: {
    fontSize: 15,
    lineHeight: 20,
    fontWeight: '700',
  },
  body: {
    fontSize: 14,
    lineHeight: 20,
    fontWeight: '500',
  },
  caption: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '600',
    letterSpacing: 0.2,
  },
  micro: {
    fontSize: 10,
    lineHeight: 14,
    fontWeight: '700',
    letterSpacing: 0.8,
  },
  tabular: {
    fontVariant: ['tabular-nums'],
  },
};

export const colors: Record<ThemeMode, PaletteColors> = {
  dark: {
    background: '#0A0D14',
    backgroundDeep: '#06080D',
    surface: '#111827',
    surfaceElevated: '#1A2234',
    glass: 'rgba(17, 24, 39, 0.82)',
    border: 'rgba(255, 255, 255, 0.08)',
    borderStrong: 'rgba(255, 255, 255, 0.16)',
    text: '#F8FAFC',
    textSecondary: '#94A3B8',
    textMuted: '#64748B',
    textInverse: '#0A0D14',
    brand: '#06B6D4',
    brandSecondary: '#F59E0B',
    brandSoft: 'rgba(6, 182, 212, 0.15)',
    sos: '#EF4444',
    sosGlow: '#EF444433',
    sosSurface: 'rgba(239, 68, 68, 0.14)',
    warning: '#F59E0B',
    warningSoft: 'rgba(245, 158, 11, 0.16)',
    safe: '#10B981',
    safeSoft: 'rgba(16, 185, 129, 0.15)',
    info: '#38BDF8',
    infoSoft: 'rgba(56, 189, 248, 0.15)',
    tint: '#06B6D4',
    icon: '#94A3B8',
    tabIconDefault: '#64748B',
    tabIconSelected: '#06B6D4',
  },
  light: {
    background: '#F8FAFC',
    backgroundDeep: '#EEF2F6',
    surface: '#FFFFFF',
    surfaceElevated: '#F1F5F9',
    glass: 'rgba(255, 255, 255, 0.85)',
    border: 'rgba(15, 23, 42, 0.08)',
    borderStrong: 'rgba(15, 23, 42, 0.16)',
    text: '#0F172A',
    textSecondary: '#475569',
    textMuted: '#94A3B8',
    textInverse: '#FFFFFF',
    brand: '#0891B2',
    brandSecondary: '#4F46E5',
    brandSoft: 'rgba(8, 145, 178, 0.12)',
    sos: '#DC2626',
    sosGlow: '#DC262633',
    sosSurface: 'rgba(220, 38, 38, 0.10)',
    warning: '#D97706',
    warningSoft: 'rgba(217, 119, 6, 0.12)',
    safe: '#059669',
    safeSoft: 'rgba(5, 150, 105, 0.12)',
    info: '#0284C7',
    infoSoft: 'rgba(2, 132, 199, 0.12)',
    tint: '#0891B2',
    icon: '#475569',
    tabIconDefault: '#94A3B8',
    tabIconSelected: '#0891B2',
  },
};

export const statusColors: Record<StatusColorKey, StatusColorToken> = {
  ok: {
    bg: 'rgba(16, 185, 129, 0.16)',
    text: '#10B981',
    border: 'rgba(16, 185, 129, 0.35)',
  },
  retrying: {
    bg: 'rgba(245, 158, 11, 0.16)',
    text: '#F59E0B',
    border: 'rgba(245, 158, 11, 0.35)',
  },
  fallback: {
    bg: 'rgba(6, 182, 212, 0.16)',
    text: '#06B6D4',
    border: 'rgba(6, 182, 212, 0.38)',
  },
  failed: {
    bg: 'rgba(239, 68, 68, 0.16)',
    text: '#EF4444',
    border: 'rgba(239, 68, 68, 0.38)',
  },
  low: {
    bg: 'rgba(16, 185, 129, 0.15)',
    text: '#10B981',
    border: 'rgba(16, 185, 129, 0.32)',
  },
  elevated: {
    bg: 'rgba(245, 158, 11, 0.15)',
    text: '#F59E0B',
    border: 'rgba(245, 158, 11, 0.35)',
  },
  critical: {
    bg: 'rgba(239, 68, 68, 0.18)',
    text: '#EF4444',
    border: 'rgba(239, 68, 68, 0.45)',
  },
};

function buildShadows(mode: ThemeMode): AppTheme['shadows'] {
  const c = colors[mode];
  return {
    card: Platform.select({
      ios: {
        shadowColor: mode === 'dark' ? '#000000' : '#0F172A',
        shadowOffset: { width: 0, height: 8 },
        shadowOpacity: mode === 'dark' ? 0.36 : 0.08,
        shadowRadius: 16,
      },
      android: { elevation: mode === 'dark' ? 6 : 3 },
      default: {},
    }) as ViewStyle,
    sosGlow: Platform.select({
      ios: {
        shadowColor: c.sos,
        shadowOffset: { width: 0, height: 8 },
        shadowOpacity: 0.48,
        shadowRadius: 24,
      },
      android: { elevation: 14 },
      default: {},
    }) as ViewStyle,
    brandGlow: Platform.select({
      ios: {
        shadowColor: c.brand,
        shadowOffset: { width: 0, height: 6 },
        shadowOpacity: 0.35,
        shadowRadius: 18,
      },
      android: { elevation: 8 },
      default: {},
    }) as ViewStyle,
    tabBar: Platform.select({
      ios: {
        shadowColor: '#000000',
        shadowOffset: { width: 0, height: -4 },
        shadowOpacity: 0.25,
        shadowRadius: 12,
      },
      android: { elevation: 10 },
      default: {},
    }) as ViewStyle,
  };
}

export const darkTheme: AppTheme = {
  mode: 'dark',
  colors: colors.dark,
  statusColors,
  spacing,
  radii,
  typography,
  shadows: buildShadows('dark'),
};

export const lightTheme: AppTheme = {
  mode: 'light',
  colors: colors.light,
  statusColors,
  spacing,
  radii,
  typography,
  shadows: buildShadows('light'),
};

/**
 * Returns the active Obsidian Command theme tokens (dark-first, respecting system scheme).
 */
export function useAppTheme(forceMode?: ThemeMode): AppTheme {
  const systemScheme = useColorScheme();
  const mode: ThemeMode = forceMode ?? (systemScheme === 'light' ? 'light' : 'dark');
  return mode === 'light' ? lightTheme : darkTheme;
}

// Compatibility palette exports for shared themed UI primitives (`useThemeColor`, `ThemedText`, `ThemedView`)
export const Colors = {
  light: {
    text: colors.light.text,
    background: colors.light.background,
    tint: colors.light.tint,
    icon: colors.light.icon,
    tabIconDefault: colors.light.tabIconDefault,
    tabIconSelected: colors.light.tabIconSelected,
  },
  dark: {
    text: colors.dark.text,
    background: colors.dark.background,
    tint: colors.dark.tint,
    icon: colors.dark.icon,
    tabIconDefault: colors.dark.tabIconDefault,
    tabIconSelected: colors.dark.tabIconSelected,
  },
};

export const Fonts = Platform.select({
  ios: {
    sans: 'system-ui',
    serif: 'ui-serif',
    rounded: 'ui-rounded',
    mono: 'ui-monospace',
  },
  default: {
    sans: 'normal',
    serif: 'serif',
    rounded: 'normal',
    mono: 'monospace',
  },
  web: {
    sans: "system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif",
    serif: "Georgia, 'Times New Roman', serif",
    rounded: "'SF Pro Rounded', 'Hiragino Maru Gothic ProN', Meiryo, 'MS PGothic', sans-serif",
    mono: "SFMono-Regular, Menlo, Monaco, Consolas, 'Liberation Mono', 'Courier New', monospace",
  },
});
