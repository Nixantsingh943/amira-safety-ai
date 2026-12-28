import { DarkTheme, DefaultTheme, ThemeProvider } from '@react-navigation/native';
import { ErrorBoundaryProps, Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { Linking, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import 'react-native-reanimated';

import { useColorScheme } from '@/hooks/use-color-scheme';
import { useAppTheme } from '@/constants/theme';

export function ErrorBoundary({ error, retry }: ErrorBoundaryProps) {
  const theme = useAppTheme();

  return (
    <View style={[styles.errorRoot, { backgroundColor: theme.colors.background }]}>
      <View
        style={[
          styles.errorCard,
          {
            backgroundColor: theme.colors.surface,
            borderColor: theme.statusColors.critical.border,
          },
        ]}
      >
        <Text style={[styles.errorTitle, { color: theme.colors.sos }]}>
          AMIRA Recovery Mode
        </Text>
        <Text style={[styles.errorMessage, { color: theme.colors.textSecondary }]}>
          {error.message || 'An unexpected error occurred.'}
        </Text>
        <TouchableOpacity
          style={[styles.retryBtn, { backgroundColor: theme.colors.brand }]}
          onPress={retry}
        >
          <Text style={[styles.retryText, { color: theme.colors.textInverse }]}>
            Reload Shield
          </Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={[styles.sosFallbackBtn, { backgroundColor: theme.colors.sos }]}
          onPress={() => void Linking.openURL('tel:112')}
        >
          <Text style={styles.sosFallbackText}>Call Emergency 112</Text>
        </TouchableOpacity>
      </View>
    </View>
  );
}

export default function RootLayout() {
  const colorScheme = useColorScheme();

  return (
    <ThemeProvider value={colorScheme === 'dark' ? DarkTheme : DefaultTheme}>
      <Stack>
        <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
        <Stack.Screen name="login" options={{ headerShown: false }} />
        <Stack.Screen name="signup" options={{ headerShown: false }} />
        <Stack.Screen name="modal" options={{ presentation: 'modal' }} />
      </Stack>
      <StatusBar style="auto" />
    </ThemeProvider>
  );
}

const styles = StyleSheet.create({
  errorRoot: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  errorCard: {
    width: '100%',
    borderWidth: 1.5,
    borderRadius: 20,
    padding: 24,
    gap: 12,
  },
  errorTitle: {
    fontSize: 20,
    fontWeight: '800',
  },
  errorMessage: {
    fontSize: 14,
    lineHeight: 20,
  },
  retryBtn: {
    minHeight: 48,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 6,
  },
  retryText: {
    fontSize: 15,
    fontWeight: '800',
  },
  sosFallbackBtn: {
    minHeight: 48,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sosFallbackText: {
    color: '#FFFFFF',
    fontSize: 15,
    fontWeight: '800',
  },
});
