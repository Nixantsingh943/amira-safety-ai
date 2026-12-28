import { useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { onAuthStateChanged, signOut, User } from 'firebase/auth';
import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  getDoc,
  onSnapshot,
  query,
  where,
} from 'firebase/firestore';
import { useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';

import { auth, db } from '../../config/firebase';
import {
  getGuardiansOffline,
  saveGuardiansOffline,
} from '../../utils/guardianStorage';
import { setTriggerCallback, triggerSOS } from '../../utils/backgroundService';
import { showAlert } from '../../utils/showAlert';
import { AppTheme, useAppTheme } from '@/constants/theme';

type Guardian = { id: string; name: string; phone: string };

export default function ProfileScreen() {
  const theme = useAppTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);

  const [guardians, setGuardians] = useState<Guardian[]>([]);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [loading, setLoading] = useState(false);
  const [userName, setUserName] = useState('');
  const [user, setUser] = useState<User | null>(auth.currentUser);
  const router = useRouter();

  useEffect(() => {
    const unsubAuth = onAuthStateChanged(auth, (currentUser) => {
      setUser(currentUser);
    });
    return () => unsubAuth();
  }, []);

  useEffect(() => {
    setTriggerCallback((reason) => {
      void triggerSOS(reason);
    });
    return () => setTriggerCallback(() => {});
  }, []);

  useEffect(() => {
    if (!user) return;

    const loadCached = async () => {
      const cached = (await getGuardiansOffline()) as Partial<Guardian>[];
      if (cached.length > 0) {
        setGuardians(
          cached.map((g, idx) => ({
            id: g.id || `${g.phone || 'guardian'}-${idx}`,
            name: g.name || 'Guardian',
            phone: g.phone || '',
          }))
        );
      }
    };
    void loadCached();

    const fetchName = async () => {
      try {
        const docRef = doc(db, 'users', user.uid);
        const docSnap = await getDoc(docRef);
        if (docSnap.exists()) {
          setUserName(docSnap.data().name || '');
        }
      } catch {
        // Offline or network transient; keep default label
      }
    };
    void fetchName();

    const q = query(collection(db, 'guardians'), where('uid', '==', user.uid));
    const unsub = onSnapshot(
      q,
      async (snap) => {
        const data = snap.docs.map((d) => ({
          ...(d.data() as Omit<Guardian, 'id'>),
          id: d.id,
        }));
        setGuardians(data);
        await saveGuardiansOffline(data);
      },
      (err) => {
        console.error('Guardian snapshot error:', err);
      }
    );
    return () => unsub();
  }, [user]);

  const addGuardian = async () => {
    if (!name.trim() || !phone.trim()) {
      showAlert('Error', 'Please enter both name and phone number.');
      return;
    }
    const digitsOnly = phone.replace(/\D/g, '');
    const localNumber =
      digitsOnly.length === 12 && digitsOnly.startsWith('91')
        ? digitsOnly.slice(2)
        : digitsOnly;
    if (localNumber.length !== 10) {
      showAlert(
        'Error',
        'Please enter a valid 10-digit mobile number (with or without country code 91).'
      );
      return;
    }
    if (guardians.length >= 5) {
      showAlert('Error', 'Maximum 5 guardians allowed.');
      return;
    }
    if (!user) {
      console.error('[ProfileScreen] Cannot add guardian: auth user is not signed in.');
      showAlert(
        'Session Required',
        'You are not signed in. Please log in again before adding a guardian.'
      );
      return;
    }

    const formattedPhone = `+91${localNumber}`;
    const trimmedName = name.trim();
    setLoading(true);
    try {
      await addDoc(collection(db, 'guardians'), {
        uid: user.uid,
        name: trimmedName,
        phone: formattedPhone,
      });
      setName('');
      setPhone('');
      showAlert('Guardian Added', `${trimmedName} has been saved to your trusted guardians.`);
    } catch (err: unknown) {
      const firebaseErr = err as { code?: string; message?: string };
      console.error(
        '[ProfileScreen] Failed to save guardian to Firestore:',
        firebaseErr?.code || 'unknown',
        firebaseErr?.message || err
      );
      showAlert(
        'Failed to Save Guardian',
        firebaseErr?.code === 'permission-denied'
          ? 'Firestore permission denied. Check your Firestore security rules or sign-in state.'
          : firebaseErr?.message || 'Could not save guardian right now. Please check your connection and try again.'
      );
    } finally {
      setLoading(false);
    }
  };

  const removeGuardianById = async (id: string) => {
    try {
      await deleteDoc(doc(db, 'guardians', id));
    } catch (err: unknown) {
      console.error('[ProfileScreen] Failed to remove guardian:', err);
      showAlert('Error', 'Could not remove guardian. Check connection.');
    }
  };

  const deleteGuardian = (id: string) => {
    if (Platform.OS === 'web') {
      if (window.confirm('Remove Guardian\nAre you sure?')) {
        void removeGuardianById(id);
      }
      return;
    }
    Alert.alert('Remove Guardian', 'Are you sure?', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Remove',
        style: 'destructive',
        onPress: () => {
          void removeGuardianById(id);
        },
      },
    ]);
  };

  const handleLogout = async () => {
    await signOut(auth);
    router.replace('/login');
  };

  const getInitials = () => {
    if (userName) return userName.charAt(0).toUpperCase();
    if (user?.email) return user.email.charAt(0).toUpperCase();
    return '?';
  };

  return (
    <SafeAreaView style={styles.container} edges={['top']}>
      <ScrollView showsVerticalScrollIndicator={false}>
        <View style={styles.profileCard}>
          <View style={styles.avatarCircle}>
            <Text style={styles.avatarText}>{getInitials()}</Text>
          </View>
          <Text style={styles.userName}>{userName || 'AMIRA User'}</Text>
          <Text style={styles.userEmail}>{user?.email}</Text>
          <View style={styles.statusRow}>
            <View style={styles.greenDot} />
            <Text style={styles.statusText}>Protected &amp; Synced</Text>
          </View>
          <TouchableOpacity style={styles.logoutBtn} onPress={handleLogout}>
            <Ionicons name="log-out-outline" size={16} color={theme.colors.sos} />
            <Text style={styles.logoutText}>Logout</Text>
          </TouchableOpacity>
        </View>

        <View style={styles.statsRow}>
          <View style={styles.statBox}>
            <Text style={[styles.statNumber, theme.typography.tabular]}>
              {guardians.length}/5
            </Text>
            <Text style={styles.statLabel}>Guardians</Text>
          </View>
          <View style={styles.statBox}>
            <Text style={[styles.statNumber, theme.typography.tabular]}>24/7</Text>
            <Text style={styles.statLabel}>Protection</Text>
          </View>
          <View style={styles.statBox}>
            <Ionicons name="radio" size={22} color={theme.colors.safe} />
            <Text style={[styles.statLabel, { marginTop: 4 }]}>Online</Text>
          </View>
        </View>

        <Text style={styles.sectionTitle}>Trusted Guardians</Text>
        <Text style={styles.sub}>
          They receive your SOS alerts, live tracking link &amp; audio evidence
        </Text>

        <View style={styles.inputBox}>
          <TextInput
            style={styles.input}
            placeholder="Guardian Name"
            placeholderTextColor={theme.colors.textMuted}
            value={name}
            onChangeText={setName}
          />
          <TextInput
            style={styles.input}
            placeholder="Phone e.g. 919876543210"
            placeholderTextColor={theme.colors.textMuted}
            value={phone}
            onChangeText={setPhone}
            keyboardType="phone-pad"
          />
          <TouchableOpacity
            style={styles.addBtn}
            onPress={addGuardian}
            disabled={loading}
          >
            <Ionicons
              name="person-add-outline"
              size={18}
              color={theme.colors.textInverse}
            />
            <Text style={styles.addBtnText}>
              {loading ? 'Adding...' : 'Add Guardian'}
            </Text>
          </TouchableOpacity>
        </View>

        {guardians.length === 0 ? (
          <Text style={styles.empty}>
            No guardians yet. Add up to 5 trusted contacts.
          </Text>
        ) : (
          guardians.map((item, index) => (
            <View key={item.id || `${item.phone}-${index}`} style={styles.card}>
              <View style={styles.cardAvatar}>
                <Text style={styles.cardAvatarText}>
                  {item.name.charAt(0).toUpperCase()}
                </Text>
              </View>
              <View style={{ flex: 1 }}>
                <Text style={styles.cardName}>{item.name}</Text>
                <Text style={[styles.cardPhone, theme.typography.tabular]}>
                  {item.phone}
                </Text>
              </View>
              <TouchableOpacity
                accessibilityLabel={`Remove ${item.name}`}
                style={styles.deleteBtn}
                onPress={() => deleteGuardian(item.id)}
              >
                <Ionicons name="trash-outline" size={18} color={theme.colors.sos} />
              </TouchableOpacity>
            </View>
          ))
        )}

        <View style={{ height: 30 }} />
      </ScrollView>
    </SafeAreaView>
  );
}

const createStyles = (theme: AppTheme) =>
  StyleSheet.create({
    container: {
      flex: 1,
      backgroundColor: theme.colors.background,
      paddingHorizontal: 18,
    },
    profileCard: {
      alignItems: 'center',
      backgroundColor: theme.colors.surface,
      borderWidth: 1,
      borderColor: theme.colors.border,
      borderRadius: theme.radii.xl,
      padding: 22,
      marginTop: 10,
      marginBottom: 14,
      ...theme.shadows.card,
    },
    avatarCircle: {
      width: 76,
      height: 76,
      borderRadius: 38,
      backgroundColor: theme.colors.brandSoft,
      alignItems: 'center',
      justifyContent: 'center',
      marginBottom: 12,
      borderWidth: 2,
      borderColor: theme.colors.brand,
    },
    avatarText: { color: theme.colors.brand, fontSize: 32, fontWeight: '800' },
    userName: {
      color: theme.colors.text,
      fontSize: 21,
      fontWeight: '800',
      marginBottom: 2,
    },
    userEmail: {
      color: theme.colors.textSecondary,
      fontSize: 13,
      marginBottom: 10,
    },
    statusRow: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: theme.colors.safeSoft,
      borderWidth: 1,
      borderColor: theme.statusColors.ok.border,
      paddingHorizontal: 12,
      paddingVertical: 5,
      borderRadius: theme.radii.pill,
      marginBottom: 16,
    },
    greenDot: {
      width: 7,
      height: 7,
      borderRadius: 4,
      backgroundColor: theme.colors.safe,
      marginRight: 6,
    },
    statusText: { color: theme.colors.safe, fontSize: 12, fontWeight: '700' },
    logoutBtn: {
      minHeight: 48,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 8,
      backgroundColor: theme.colors.sosSurface,
      paddingHorizontal: 22,
      borderRadius: theme.radii.pill,
      borderWidth: 1,
      borderColor: theme.statusColors.failed.border,
    },
    logoutText: { color: theme.colors.sos, fontWeight: '700', fontSize: 13 },
    statsRow: { flexDirection: 'row', gap: 10, marginBottom: 20 },
    statBox: {
      flex: 1,
      backgroundColor: theme.colors.surface,
      borderWidth: 1,
      borderColor: theme.colors.border,
      borderRadius: theme.radii.md,
      padding: 14,
      alignItems: 'center',
      justifyContent: 'center',
    },
    statNumber: {
      color: theme.colors.text,
      fontSize: 20,
      fontWeight: '800',
      marginBottom: 2,
    },
    statLabel: { color: theme.colors.textSecondary, fontSize: 12, fontWeight: '600' },
    sectionTitle: {
      fontSize: 19,
      fontWeight: '800',
      color: theme.colors.text,
      marginBottom: 4,
    },
    sub: { fontSize: 13, color: theme.colors.textSecondary, marginBottom: 14 },
    inputBox: {
      backgroundColor: theme.colors.surface,
      borderWidth: 1,
      borderColor: theme.colors.border,
      borderRadius: theme.radii.lg,
      padding: 14,
      marginBottom: 18,
    },
    input: {
      minHeight: 48,
      backgroundColor: theme.colors.background,
      color: theme.colors.text,
      borderWidth: 1,
      borderColor: theme.colors.borderStrong,
      borderRadius: theme.radii.md,
      paddingHorizontal: 14,
      marginBottom: 10,
      fontSize: 14,
    },
    addBtn: {
      minHeight: 48,
      flexDirection: 'row',
      gap: 8,
      backgroundColor: theme.colors.brand,
      borderRadius: theme.radii.md,
      alignItems: 'center',
      justifyContent: 'center',
    },
    addBtnText: {
      color: theme.colors.textInverse,
      fontWeight: '800',
      fontSize: 15,
    },
    card: {
      backgroundColor: theme.colors.surface,
      borderWidth: 1,
      borderColor: theme.colors.border,
      borderRadius: theme.radii.md,
      padding: 14,
      marginBottom: 10,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
    },
    cardAvatar: {
      width: 44,
      height: 44,
      borderRadius: 22,
      backgroundColor: theme.colors.brandSoft,
      borderWidth: 1,
      borderColor: theme.statusColors.fallback.border,
      alignItems: 'center',
      justifyContent: 'center',
    },
    cardAvatarText: {
      color: theme.colors.brand,
      fontSize: 17,
      fontWeight: '800',
    },
    cardName: { color: theme.colors.text, fontSize: 15, fontWeight: '700' },
    cardPhone: { color: theme.colors.textSecondary, fontSize: 13, marginTop: 2 },
    deleteBtn: {
      minWidth: 48,
      minHeight: 48,
      borderRadius: theme.radii.md,
      backgroundColor: theme.colors.sosSurface,
      borderWidth: 1,
      borderColor: theme.statusColors.failed.border,
      alignItems: 'center',
      justifyContent: 'center',
    },
    empty: {
      color: theme.colors.textMuted,
      textAlign: 'center',
      marginTop: 18,
      fontSize: 13,
    },
  });
