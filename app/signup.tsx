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
import { createUserWithEmailAndPassword } from 'firebase/auth';
import { doc, setDoc } from 'firebase/firestore';
import { Ionicons } from '@expo/vector-icons';

import { auth, db } from '../config/firebase';
import { showAlert } from '../utils/showAlert';
import { AppTheme, useAppTheme } from '@/constants/theme';

export default function SignupScreen() {
  const theme = useAppTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);

  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const router = useRouter();

  const handleSignup = async () => {
    if (!name || !email || !password) return showAlert('Error', 'Please fill all fields');
    if (password.length < 6) {
      return showAlert('Error', 'Password must be at least 6 characters');
    }
    setLoading(true);
    try {
      const result = await createUserWithEmailAndPassword(auth, email, password);
      await setDoc(doc(db, 'users', result.user.uid), {
        name,
        email,
        createdAt: new Date().toISOString(),
      });
      router.replace('/(tabs)');
    } catch (e: unknown) {
      const err = e as { code?: string; message?: string };
      console.error('Signup error:', err?.code, err?.message);
      const errorCode = err?.code;
      let message = 'Signup failed: ' + (err?.code || err?.message);
      if (errorCode === 'auth/email-already-in-use') {
        message = 'An account already exists with this email. Please login.';
      } else if (errorCode === 'auth/invalid-email') {
        message = 'Please enter a valid email address.';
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
        <Text style={styles.title}>Create Account</Text>
        <Text style={styles.subtitle}>
          Because every woman deserves to feel safe
        </Text>
      </View>

      <View style={styles.card}>
        <TextInput
          placeholder="Your name"
          placeholderTextColor={theme.colors.textMuted}
          value={name}
          onChangeText={setName}
          style={styles.input}
        />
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
          placeholder="Password (min 6 characters)"
          placeholderTextColor={theme.colors.textMuted}
          value={password}
          onChangeText={setPassword}
          secureTextEntry
          style={styles.input}
        />

        <TouchableOpacity
          style={styles.button}
          onPress={handleSignup}
          disabled={loading}
        >
          <Text style={styles.btnText}>
            {loading ? 'Creating account...' : 'Sign Up'}
          </Text>
        </TouchableOpacity>
      </View>

      <TouchableOpacity
        style={styles.linkBtn}
        onPress={() => router.replace('/login')}
      >
        <Text style={styles.link}>Already have an account? Login</Text>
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
      marginBottom: 24,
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
