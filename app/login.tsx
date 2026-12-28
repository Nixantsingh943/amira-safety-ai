import { useMemo, useState } from 'react';
import {
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import { signInWithEmailAndPassword } from 'firebase/auth';
import { Ionicons } from '@expo/vector-icons';

import { auth } from '../config/firebase';
import { showAlert } from '../utils/showAlert';
import { AppTheme, useAppTheme } from '@/constants/theme';

export default function LoginScreen() {
  const theme = useAppTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const router = useRouter();

  const handleLogin = async () => {
    if (!email || !password) return showAlert('Error', 'Please fill all fields');
    setLoading(true);
    try {
      await signInWithEmailAndPassword(auth, email, password);
      router.replace('/(tabs)');
    } catch (e: unknown) {
      const err = e as { code?: string; message?: string };
      console.log('Login error:', err?.code, err?.message);
      const errorCode = err?.code;
      let message = 'Login failed. Please try again.';
      if (
        errorCode === 'auth/user-not-found' ||
        errorCode === 'auth/invalid-credential'
      ) {
        message = 'No account found. Please sign up first.';
      } else if (errorCode === 'auth/wrong-password') {
        message = 'Incorrect password. Please try again.';
      } else if (errorCode === 'auth/invalid-email') {
        message = 'Please enter a valid email.';
      }
      showAlert('Error', message);
    }
    setLoading(false);
  };

  return (
    <SafeAreaView style={styles.container}>
      <View style={styles.brandHeader}>
        <View style={styles.shieldMark}>
          <Ionicons name="shield-checkmark" size={32} color={theme.colors.brand} />
        </View>
        <Text style={styles.brandName}>AMIRA</Text>
        <Text style={styles.title}>Welcome Back</Text>
        <Text style={styles.subtitle}>
          Sign in to activate your 24/7 safety shield
        </Text>
      </View>

      <View style={styles.card}>
        <TextInput
          placeholder="Email address"
          placeholderTextColor={theme.colors.textMuted}
          value={email}
          onChangeText={setEmail}
          keyboardType="email-address"
          autoCapitalize="none"
          style={styles.input}
        />
        <TextInput
          placeholder="Password"
          placeholderTextColor={theme.colors.textMuted}
          value={password}
          onChangeText={setPassword}
          secureTextEntry
          style={styles.input}
        />

        <TouchableOpacity
          style={styles.button}
          onPress={handleLogin}
          disabled={loading}
        >
          <Text style={styles.btnText}>{loading ? 'Logging in...' : 'Login'}</Text>
        </TouchableOpacity>
      </View>

      <TouchableOpacity
        style={styles.linkBtn}
        onPress={() => router.replace('/signup')}
      >
        <Text style={styles.link}>No account? Sign up here</Text>
      </TouchableOpacity>
    </SafeAreaView>
  );
}

const createStyles = (theme: AppTheme) =>
  StyleSheet.create({
    container: {
      flex: 1,
      justifyContent: 'center',
      padding: 24,
      backgroundColor: theme.colors.background,
    },
    brandHeader: {
      alignItems: 'center',
      marginBottom: 28,
    },
    shieldMark: {
      width: 68,
      height: 68,
      borderRadius: 22,
      backgroundColor: theme.colors.brandSoft,
      borderWidth: 1,
      borderColor: theme.statusColors.fallback.border,
      alignItems: 'center',
      justifyContent: 'center',
      marginBottom: 14,
      ...theme.shadows.brandGlow,
    },
    brandName: {
      fontSize: 13,
      fontWeight: '800',
      letterSpacing: 3,
      color: theme.colors.brand,
      marginBottom: 6,
    },
    title: {
      fontSize: 28,
      fontWeight: '800',
      color: theme.colors.text,
      marginBottom: 6,
    },
    subtitle: {
      fontSize: 14,
      color: theme.colors.textSecondary,
      textAlign: 'center',
    },
    card: {
      backgroundColor: theme.colors.surface,
      borderWidth: 1,
      borderColor: theme.colors.border,
      borderRadius: theme.radii.xl,
      padding: 18,
      ...theme.shadows.card,
    },
    input: {
      minHeight: 50,
      backgroundColor: theme.colors.background,
      color: theme.colors.text,
      borderWidth: 1,
      borderColor: theme.colors.borderStrong,
      borderRadius: theme.radii.md,
      paddingHorizontal: 14,
      marginBottom: 14,
      fontSize: 15,
    },
    button: {
      minHeight: 52,
      backgroundColor: theme.colors.brand,
      borderRadius: theme.radii.md,
      alignItems: 'center',
      justifyContent: 'center',
      marginTop: 4,
      ...theme.shadows.brandGlow,
    },
    btnText: {
      color: theme.colors.textInverse,
      fontSize: 16,
      fontWeight: '800',
    },
    linkBtn: {
      minHeight: 48,
      alignItems: 'center',
      justifyContent: 'center',
      marginTop: 12,
    },
    link: {
      color: theme.colors.brand,
      fontSize: 14,
      fontWeight: '700',
    },
  });
