import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Animated,
  StatusBar,
  StyleSheet,
  Text,
  TouchableOpacity,
  Vibration,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Audio } from 'expo-av';
import * as Speech from 'expo-speech';
import * as Haptics from 'expo-haptics';
import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect } from 'expo-router';
import { collection, getDocs, query, where } from 'firebase/firestore';

import { auth, db } from '../../config/firebase';
import {
  getGuardiansOffline,
  saveGuardiansOffline,
} from '../../utils/guardianStorage';
import { setTriggerCallback, triggerSOS } from '../../utils/backgroundService';
import { AppTheme, useAppTheme } from '@/constants/theme';

type Guardian = { id: string; name: string; phone: string };

const CONVERSATION_LINES = [
  { text: 'Hello? Are you okay?', delay: 1000 },
  { text: 'I was just thinking about you. Where are you right now?', delay: 6000 },
  { text: 'Okay okay, I am coming. Just stay where you are.', delay: 14000 },
  { text: 'Do not worry. I will be there in 10 minutes.', delay: 22000 },
  { text: 'Just keep talking to me. Are you safe?', delay: 30000 },
];

export default function FakeCallScreen() {
  const theme = useAppTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);

  const [callState, setCallState] = useState<'idle' | 'ringing' | 'active'>('idle');
  const [caller, setCaller] = useState<Guardian | null>(null);
  const [guardians, setGuardians] = useState<Guardian[]>([]);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [duration, setDuration] = useState(0);
  const [delay, setDelay] = useState('5');
  const [loading, setLoading] = useState(true);
  const [muted, setMuted] = useState(false);
  const [speaker, setSpeaker] = useState(false);

  const mutedRef = useRef(false);
  const pulseAnim = useRef(new Animated.Value(1)).current;
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const soundRef = useRef<Audio.Sound | null>(null);
  const speechTimers = useRef<ReturnType<typeof setTimeout>[]>([]);

  useEffect(() => {
    mutedRef.current = muted;
  }, [muted]);

  const stopSound = useCallback(async () => {
    try {
      if (soundRef.current) {
        await soundRef.current.stopAsync();
        await soundRef.current.unloadAsync();
        soundRef.current = null;
      }
    } catch {
      // Ignore cleanup errors
    }
  }, []);

  const stopConversation = useCallback(() => {
    Speech.stop();
    speechTimers.current.forEach((t) => clearTimeout(t));
    speechTimers.current = [];
  }, []);

  const stopEverything = useCallback(() => {
    void stopSound();
    stopConversation();
    Vibration.cancel();
    if (timerRef.current) clearInterval(timerRef.current);
  }, [stopConversation, stopSound]);

  const fetchGuardians = useCallback(async () => {
    setLoading(true);
    try {
      const cached = (await getGuardiansOffline()) as Guardian[];
      if (cached.length > 0) setGuardians(cached);

      const user = auth.currentUser;
      if (!user) {
        await new Promise((resolve) => setTimeout(resolve, 1500));
        if (!auth.currentUser) {
          setLoading(false);
          return;
        }
      }

      const currentUser = auth.currentUser;
      if (!currentUser) {
        setLoading(false);
        return;
      }

      const q = query(collection(db, 'guardians'), where('uid', '==', currentUser.uid));
      const snap = await getDocs(q);
      const fresh = snap.docs.map((d) => ({
        id: d.id,
        ...(d.data() as Omit<Guardian, 'id'>),
      }));
      await saveGuardiansOffline(fresh);
      setGuardians(fresh);
    } catch {
      const cached = (await getGuardiansOffline()) as Guardian[];
      setGuardians(cached);
    } finally {
      setLoading(false);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      void fetchGuardians();
      setTriggerCallback((reason) => {
        void triggerSOS(reason);
      });
      return () => {
        stopEverything();
        setTriggerCallback(() => { });
      };
    }, [fetchGuardians, stopEverything])
  );

  const playRingtone = useCallback(async () => {
    try {
      await Audio.setAudioModeAsync({
        playsInSilentModeIOS: true,
        staysActiveInBackground: true,
        shouldDuckAndroid: false,
      });
      const { sound } = await Audio.Sound.createAsync(
        require('../../assets/sound/ringtone.mp3'),
        { isLooping: true, volume: 1.0 }
      );
      soundRef.current = sound;
      await sound.playAsync();
    } catch (e) {
      console.log('Ringtone error:', e);
    }
  }, []);

  const startConversation = useCallback(() => {
    void Audio.setAudioModeAsync({
      playsInSilentModeIOS: true,
      staysActiveInBackground: true,
      shouldDuckAndroid: false,
    });

    CONVERSATION_LINES.forEach(({ text, delay: lineDelay }) => {
      const t = setTimeout(() => {
        if (!mutedRef.current) {
          Speech.speak(text, {
            language: 'en-IN',
            pitch: 1.1,
            rate: 0.9,
          });
        }
      }, lineDelay);
      speechTimers.current.push(t);
    });
  }, []);

  useEffect(() => {
    if (callState === 'ringing') {
      void playRingtone();
      Vibration.vibrate([500, 1000, 500, 1000], true);
      Animated.loop(
        Animated.sequence([
          Animated.timing(pulseAnim, {
            toValue: 1.12,
            duration: 800,
            useNativeDriver: true,
          }),
          Animated.timing(pulseAnim, {
            toValue: 1,
            duration: 800,
            useNativeDriver: true,
          }),
        ])
      ).start();
    } else {
      void stopSound();
      Vibration.cancel();
      pulseAnim.stopAnimation();
      pulseAnim.setValue(1);
    }

    if (callState === 'active') {
      timerRef.current = setInterval(() => setDuration((d) => d + 1), 1000);
      startConversation();
    } else {
      if (timerRef.current) clearInterval(timerRef.current);
      setDuration(0);
      stopConversation();
    }
  }, [
    callState,
    playRingtone,
    pulseAnim,
    startConversation,
    stopConversation,
    stopSound,
  ]);

  const startFakeCall = () => {
    if (guardians.length === 0) return;
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    setCaller(guardians[selectedIndex]);
    const secs = parseInt(delay, 10) || 5;
    setTimeout(() => setCallState('ringing'), secs * 1000);
  };

  const answerCall = () => {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    setMuted(false);
    setSpeaker(false);
    setCallState('active');
  };

  const endCall = () => {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    stopEverything();
    setCallState('idle');
  };

  const formatDuration = (secs: number) => {
    const m = Math.floor(secs / 60)
      .toString()
      .padStart(2, '0');
    const s = (secs % 60).toString().padStart(2, '0');
    return `${m}:${s}`;
  };

  const CallerAvatar = ({ size = 120 }: { size?: number }) => (
    <Animated.View
      style={[
        styles.avatarOuter,
        { width: size + 24, height: size + 24, borderRadius: (size + 24) / 2 },
        callState === 'ringing' && { transform: [{ scale: pulseAnim }] },
      ]}
    >
      <View
        style={[
          styles.avatarInner,
          { width: size, height: size, borderRadius: size / 2 },
        ]}
      >
        <Text style={[styles.avatarLetter, { fontSize: size * 0.42 }]}>
          {caller?.name?.charAt(0).toUpperCase()}
        </Text>
      </View>
    </Animated.View>
  );

  // ─── IDLE SCREEN ─────────────────────────────────────────
  if (callState === 'idle') {
    return (
      <SafeAreaView style={styles.idleContainer} edges={['top']}>
        <Text style={styles.title}>Fake Call Escape</Text>
        <Text style={styles.sub}>
          Simulate a realistic incoming call from your guardian
        </Text>

        {loading ? (
          <Text style={styles.loadingText}>Loading guardians...</Text>
        ) : guardians.length === 0 ? (
          <View style={styles.emptyBox}>
            <Ionicons name="people-outline" size={32} color={theme.colors.sos} />
            <Text style={styles.emptyText}>No guardians found</Text>
            <Text style={styles.emptySubText}>
              Add guardians in the Guardians tab first.
            </Text>
          </View>
        ) : (
          <>
            <Text style={styles.label}>CHOOSE CALLER</Text>
            {guardians.map((g, i) => (
              <TouchableOpacity
                key={g.id}
                style={[styles.callerOption, selectedIndex === i && styles.callerSelected]}
                onPress={() => setSelectedIndex(i)}
              >
                <View style={styles.callerAvatar}>
                  <Text style={styles.callerAvatarText}>
                    {g.name.charAt(0).toUpperCase()}
                  </Text>
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={styles.callerName}>{g.name}</Text>
                  <Text style={styles.callerPhone}>{g.phone}</Text>
                </View>
                {selectedIndex === i && (
                  <Ionicons name="checkmark-circle" size={22} color={theme.colors.brand} />
                )}
              </TouchableOpacity>
            ))}

            <Text style={styles.label}>RING DELAY</Text>
            <View style={styles.delayRow}>
              {['3', '5', '10', '30'].map((d) => (
                <TouchableOpacity
                  key={d}
                  style={[styles.delayBtn, delay === d && styles.delaySelected]}
                  onPress={() => setDelay(d)}
                >
                  <Text
                    style={[
                      styles.delayText,
                      theme.typography.tabular,
                      delay === d && styles.delayTextSelected,
                    ]}
                  >
                    {d}s
                  </Text>
                </TouchableOpacity>
              ))}
            </View>

            <TouchableOpacity style={styles.startBtn} onPress={startFakeCall}>
              <Ionicons name="call" size={18} color={theme.colors.textInverse} />
              <Text style={styles.startBtnText}>Start Fake Call</Text>
            </TouchableOpacity>
            <Text style={styles.tip}>
              Lock screen or pocket phone — rings automatically in {delay}s
            </Text>
          </>
        )}
      </SafeAreaView>
    );
  }

  // ─── RINGING SCREEN ──────────────────────────────────────
  if (callState === 'ringing') {
    return (
      <View style={styles.callScreenRoot}>
        <StatusBar barStyle="light-content" translucent backgroundColor="transparent" />
        <SafeAreaView style={styles.callWrapper}>
          <Text style={styles.incomingLabel}>Incoming call</Text>
          <CallerAvatar size={120} />
          <Text style={styles.callerBigName}>{caller?.name}</Text>
          <Text style={styles.callerBigNumber}>{caller?.phone}</Text>
          <Text style={styles.mobileGuardianLabel}>Mobile • AMIRA HD</Text>
          <View style={{ flex: 1 }} />
          <View style={styles.ringBtnRow}>
            <View style={styles.ringBtnGroup}>
              <Animated.View style={{ transform: [{ scale: pulseAnim }] }}>
                <TouchableOpacity style={styles.declineBtn} onPress={endCall}>
                  <Ionicons
                    name="call"
                    size={32}
                    color="#FFFFFF"
                    style={{ transform: [{ rotate: '135deg' }] }}
                  />
                </TouchableOpacity>
              </Animated.View>
              <Text style={styles.ringBtnLabel}>Decline</Text>
            </View>
            <View style={styles.ringBtnGroup}>
              <Animated.View style={{ transform: [{ scale: pulseAnim }] }}>
                <TouchableOpacity style={styles.answerBtn} onPress={answerCall}>
                  <Ionicons name="call" size={32} color="#FFFFFF" />
                </TouchableOpacity>
              </Animated.View>
              <Text style={styles.ringBtnLabel}>Answer</Text>
            </View>
          </View>
          <View style={{ height: 30 }} />
        </SafeAreaView>
      </View>
    );
  }

  // ─── ACTIVE CALL SCREEN ──────────────────────────────────
  return (
    <View style={styles.callScreenRoot}>
      <StatusBar barStyle="light-content" translucent backgroundColor="transparent" />
      <SafeAreaView style={styles.callWrapper}>
        <Text style={[styles.callTimer, theme.typography.tabular]}>
          {formatDuration(duration)}
        </Text>
        <CallerAvatar size={120} />
        <Text style={styles.callerBigName}>{caller?.name}</Text>
        <Text style={styles.callerBigNumber}>{caller?.phone}</Text>
        <Text style={styles.mobileGuardianLabel}>Mobile • Connected</Text>
        <View style={{ flex: 1 }} />

        <View style={styles.gridContainer}>
          <View style={styles.gridRow}>
            <TouchableOpacity
              style={[styles.gridCircle, muted && styles.gridCircleActive]}
              onPress={() => {
                const newMuted = !muted;
                setMuted(newMuted);
                if (newMuted) Speech.stop();
              }}
            >
              <Ionicons
                name={muted ? 'mic-off' : 'mic-off-outline'}
                size={26}
                color={muted ? theme.colors.textInverse : theme.colors.text}
              />
              <Text
                style={[
                  styles.gridLabel,
                  muted && { color: theme.colors.textInverse },
                ]}
              >
                Mute
              </Text>
            </TouchableOpacity>

            <TouchableOpacity style={styles.gridCircle}>
              <Ionicons name="keypad-outline" size={26} color={theme.colors.text} />
              <Text style={styles.gridLabel}>Keypad</Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={[styles.gridCircle, speaker && styles.gridCircleActive]}
              onPress={() => setSpeaker((s) => !s)}
            >
              <Ionicons
                name={speaker ? 'volume-high' : 'volume-high-outline'}
                size={26}
                color={speaker ? theme.colors.textInverse : theme.colors.text}
              />
              <Text
                style={[
                  styles.gridLabel,
                  speaker && { color: theme.colors.textInverse },
                ]}
              >
                Speaker
              </Text>
            </TouchableOpacity>
          </View>

          <View style={styles.gridRow}>
            <TouchableOpacity style={styles.gridCircle}>
              <Ionicons name="add" size={26} color={theme.colors.textSecondary} />
              <Text style={styles.gridLabel}>Add call</Text>
            </TouchableOpacity>

            <TouchableOpacity style={styles.gridCircle}>
              <Ionicons
                name="videocam-outline"
                size={26}
                color={theme.colors.textSecondary}
              />
              <Text style={styles.gridLabel}>Video</Text>
            </TouchableOpacity>

            <TouchableOpacity style={styles.gridCircle}>
              <Ionicons
                name="person-outline"
                size={26}
                color={theme.colors.textSecondary}
              />
              <Text style={styles.gridLabel}>Contacts</Text>
            </TouchableOpacity>
          </View>
        </View>

        <TouchableOpacity style={styles.endCallBtn} onPress={endCall}>
          <Ionicons
            name="call"
            size={32}
            color="#FFFFFF"
            style={{ transform: [{ rotate: '135deg' }] }}
          />
        </TouchableOpacity>
        <View style={{ height: 30 }} />
      </SafeAreaView>
    </View>
  );
}

const createStyles = (theme: AppTheme) =>
  StyleSheet.create({
    idleContainer: {
      flex: 1,
      backgroundColor: theme.colors.background,
      padding: 20,
    },
    title: {
      fontSize: 24,
      fontWeight: '800',
      color: theme.colors.text,
      marginBottom: 4,
    },
    sub: {
      fontSize: 13,
      color: theme.colors.textSecondary,
      marginBottom: 20,
    },
    loadingText: {
      color: theme.colors.textSecondary,
      textAlign: 'center',
      marginTop: 40,
    },
    emptyBox: {
      backgroundColor: theme.colors.surface,
      borderRadius: theme.radii.lg,
      borderWidth: 1,
      borderColor: theme.colors.border,
      padding: 24,
      alignItems: 'center',
      marginTop: 20,
      gap: 8,
    },
    emptyText: { color: theme.colors.sos, fontSize: 16, fontWeight: '700' },
    emptySubText: {
      color: theme.colors.textSecondary,
      fontSize: 13,
      textAlign: 'center',
    },
    label: {
      color: theme.colors.textMuted,
      fontSize: 11,
      fontWeight: '700',
      letterSpacing: 1,
      marginBottom: 10,
      marginTop: 10,
    },
    callerOption: {
      minHeight: 60,
      backgroundColor: theme.colors.surface,
      borderRadius: theme.radii.md,
      padding: 12,
      marginBottom: 10,
      flexDirection: 'row',
      alignItems: 'center',
      borderWidth: 1,
      borderColor: theme.colors.border,
    },
    callerSelected: {
      borderColor: theme.colors.brand,
      backgroundColor: theme.colors.brandSoft,
    },
    callerAvatar: {
      width: 44,
      height: 44,
      borderRadius: 22,
      backgroundColor: theme.colors.surfaceElevated,
      borderWidth: 1,
      borderColor: theme.colors.borderStrong,
      alignItems: 'center',
      justifyContent: 'center',
      marginRight: 12,
    },
    callerAvatarText: {
      color: theme.colors.brand,
      fontWeight: '800',
      fontSize: 17,
    },
    callerName: { color: theme.colors.text, fontSize: 15, fontWeight: '700' },
    callerPhone: { color: theme.colors.textSecondary, fontSize: 12, marginTop: 2 },
    delayRow: { flexDirection: 'row', gap: 10, marginBottom: 22 },
    delayBtn: {
      flex: 1,
      minHeight: 48,
      backgroundColor: theme.colors.surface,
      borderRadius: theme.radii.md,
      alignItems: 'center',
      justifyContent: 'center',
      borderWidth: 1,
      borderColor: theme.colors.border,
    },
    delaySelected: {
      borderColor: theme.colors.brand,
      backgroundColor: theme.colors.brandSoft,
    },
    delayText: { color: theme.colors.textSecondary, fontWeight: '700' },
    delayTextSelected: { color: theme.colors.brand },
    startBtn: {
      minHeight: 52,
      flexDirection: 'row',
      gap: 8,
      backgroundColor: theme.colors.brand,
      borderRadius: theme.radii.md,
      alignItems: 'center',
      justifyContent: 'center',
      ...theme.shadows.brandGlow,
    },
    startBtnText: {
      color: theme.colors.textInverse,
      fontWeight: '800',
      fontSize: 16,
    },
    tip: {
      color: theme.colors.textMuted,
      fontSize: 12,
      textAlign: 'center',
      marginTop: 14,
    },
    callScreenRoot: {
      flex: 1,
      backgroundColor: '#0A0D14',
    },
    callWrapper: { flex: 1, alignItems: 'center', paddingTop: 24 },
    incomingLabel: {
      color: '#94A3B8',
      fontSize: 15,
      fontWeight: '600',
      marginBottom: 26,
      marginTop: 8,
    },
    callTimer: {
      color: '#10B981',
      fontSize: 20,
      fontWeight: '700',
      marginBottom: 22,
      marginTop: 8,
    },
    avatarOuter: {
      backgroundColor: 'rgba(6, 182, 212, 0.16)',
      borderWidth: 1,
      borderColor: 'rgba(6, 182, 212, 0.35)',
      alignItems: 'center',
      justifyContent: 'center',
      marginBottom: 20,
    },
    avatarInner: {
      backgroundColor: '#111827',
      borderWidth: 1,
      borderColor: 'rgba(255,255,255,0.14)',
      alignItems: 'center',
      justifyContent: 'center',
    },
    avatarLetter: { color: '#F8FAFC', fontWeight: '800' },
    callerBigName: {
      color: '#F8FAFC',
      fontSize: 32,
      fontWeight: '700',
      marginBottom: 6,
      textAlign: 'center',
    },
    callerBigNumber: {
      color: '#94A3B8',
      fontSize: 16,
      marginBottom: 4,
      textAlign: 'center',
    },
    mobileGuardianLabel: {
      color: '#64748B',
      fontSize: 13,
      textAlign: 'center',
    },
    ringBtnRow: {
      flexDirection: 'row',
      justifyContent: 'space-around',
      width: '80%',
      marginBottom: 16,
    },
    ringBtnGroup: { alignItems: 'center', gap: 10 },
    declineBtn: {
      width: 74,
      height: 74,
      borderRadius: 37,
      backgroundColor: '#EF4444',
      alignItems: 'center',
      justifyContent: 'center',
      elevation: 8,
      shadowColor: '#EF4444',
      shadowOpacity: 0.45,
      shadowRadius: 14,
    },
    answerBtn: {
      width: 74,
      height: 74,
      borderRadius: 37,
      backgroundColor: '#10B981',
      alignItems: 'center',
      justifyContent: 'center',
      elevation: 8,
      shadowColor: '#10B981',
      shadowOpacity: 0.45,
      shadowRadius: 14,
    },
    ringBtnLabel: { color: '#F8FAFC', fontSize: 13, fontWeight: '600' },
    gridContainer: { width: '88%', gap: 16, marginBottom: 28 },
    gridRow: { flexDirection: 'row', justifyContent: 'space-around' },
    gridCircle: {
      width: 80,
      height: 80,
      borderRadius: 40,
      backgroundColor: 'rgba(17, 24, 39, 0.85)',
      borderWidth: 1,
      borderColor: 'rgba(255,255,255,0.12)',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 4,
    },
    gridCircleActive: {
      backgroundColor: '#06B6D4',
      borderColor: '#06B6D4',
    },
    gridLabel: {
      color: '#CBD5E1',
      fontSize: 11,
      fontWeight: '600',
      marginTop: 2,
    },
    endCallBtn: {
      width: 72,
      height: 72,
      borderRadius: 36,
      backgroundColor: '#EF4444',
      alignItems: 'center',
      justifyContent: 'center',
      marginBottom: 8,
      elevation: 8,
      shadowColor: '#EF4444',
      shadowOpacity: 0.5,
      shadowRadius: 14,
    },
  });
