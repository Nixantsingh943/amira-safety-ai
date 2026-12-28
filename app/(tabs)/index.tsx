import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Dimensions,
  StyleSheet,
  Text,
  TouchableOpacity,
  Vibration,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useFocusEffect, useRouter } from 'expo-router';
import { onAuthStateChanged, signOut } from 'firebase/auth';
import { collection, getDocs, query, where } from 'firebase/firestore';
import * as Location from 'expo-location';
import * as Battery from 'expo-battery';
import * as Haptics from 'expo-haptics';
import NetInfo from '@react-native-community/netinfo';
import { Ionicons } from '@expo/vector-icons';
import Animated, {
  Easing,
  interpolate,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withSpring,
  withTiming,
} from 'react-native-reanimated';

import { auth, db } from '../../config/firebase';
import {
  getLastLocation,
  saveGuardiansOffline,
  saveLastLocation,
} from '../../utils/guardianStorage';
import {
  setTriggerCallback,
  startBackgroundProtection,
  stopBackgroundProtection,
  triggerSOS,
} from '../../utils/backgroundService';
import { retryQueue, sendWhatsAppMessage } from '../../utils/sosQueue';
import { showAlert } from '../../utils/showAlert';
import { AppTheme, useAppTheme } from '@/constants/theme';

type SpeechRecognitionResultEvent = {
  results?: { transcript?: string }[];
};

type SpeechRecognitionErrorEvent = {
  error?: string;
};

type SpeechRecognitionHook = {
  (eventName: 'result', listener: (event: SpeechRecognitionResultEvent) => void): void;
  (eventName: 'end', listener: () => void): void;
  (eventName: 'error', listener: (event: SpeechRecognitionErrorEvent) => void): void;
};

type SpeechRecognitionModuleLike = {
  requestPermissionsAsync: () => Promise<{ granted: boolean }>;
  start: (options: Record<string, unknown>) => void;
  abort: () => void;
};

let ExpoSpeechRecognitionModule: SpeechRecognitionModuleLike | null = null;
const noopSpeechRecognitionEvent: SpeechRecognitionHook = () => {};
let useSpeechRecognitionEvent: SpeechRecognitionHook = noopSpeechRecognitionEvent;

try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const speechPkg = require('expo-speech-recognition') as {
    ExpoSpeechRecognitionModule?: SpeechRecognitionModuleLike;
    useSpeechRecognitionEvent?: SpeechRecognitionHook;
  };
  if (speechPkg?.ExpoSpeechRecognitionModule) {
    ExpoSpeechRecognitionModule = speechPkg.ExpoSpeechRecognitionModule;
  }
  if (typeof speechPkg?.useSpeechRecognitionEvent === 'function') {
    useSpeechRecognitionEvent = speechPkg.useSpeechRecognitionEvent;
  }
} catch (err) {
  console.warn('[HomeScreen] expo-speech-recognition unavailable in Expo Go:', err);
}

const SAFE_ZONE_RADIUS_METERS = 500;
const { width } = Dimensions.get('window');
const VOICE_KEYWORDS = ['help', 'bachao', 'emergency'];

export default function HomeScreen() {
  const router = useRouter();
  const theme = useAppTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);

  const [batteryLevel, setBatteryLevel] = useState<number | null>(null);
  const [safeZone, setSafeZone] = useState<{ latitude: number; longitude: number } | null>(
    null
  );
  const [isOffline, setIsOffline] = useState(false);
  const [sosStatus, setSosStatus] = useState<'idle' | 'countdown' | 'sending' | 'sent'>(
    'idle'
  );
  const [countdown, setCountdown] = useState(5);
  const [authReady, setAuthReady] = useState(false);
  const [voiceActive, setVoiceActive] = useState(false);

  const safeZoneRef = useRef<{ latitude: number; longitude: number } | null>(null);
  const batteryAlertSent = useRef(false);
  const safeZoneAlertSent = useRef(false);
  const countdownInterval = useRef<ReturnType<typeof setInterval> | null>(null);
  const cancelSOS = useRef(false);
  const batterySubscription = useRef<Battery.Subscription | null>(null);
  const sosStatusRef = useRef<'idle' | 'countdown' | 'sending' | 'sent'>('idle');

  const pulseProgress = useSharedValue(0);
  const shieldScale = useSharedValue(0.88);
  const countdownGlow = useSharedValue(0);

  useEffect(() => {
    sosStatusRef.current = sosStatus;
  }, [sosStatus]);

  useEffect(() => {
    safeZoneRef.current = safeZone;
  }, [safeZone]);

  // ── Reanimated Ambient & Armed Pulse ───────────────────────────────────
  useEffect(() => {
    shieldScale.value = withSpring(1, { damping: 14, stiffness: 120 });
    pulseProgress.value = withRepeat(
      withTiming(1, { duration: 2200, easing: Easing.out(Easing.ease) }),
      -1,
      false
    );
  }, [pulseProgress, shieldScale]);

  useEffect(() => {
    if (sosStatus === 'countdown' || sosStatus === 'sending') {
      countdownGlow.value = withRepeat(
        withTiming(1, { duration: 450, easing: Easing.inOut(Easing.ease) }),
        -1,
        true
      );
    } else {
      countdownGlow.value = 0;
    }
  }, [countdownGlow, sosStatus]);

  const outerPulseStyle = useAnimatedStyle(() => ({
    transform: [{ scale: interpolate(pulseProgress.value, [0, 1], [1, 1.32]) }],
    opacity: interpolate(pulseProgress.value, [0, 0.7, 1], [0.45, 0.16, 0]),
  }));

  const shieldWrapperStyle = useAnimatedStyle(() => ({
    transform: [{ scale: shieldScale.value }],
  }));

  const countdownBorderStyle = useAnimatedStyle(() => ({
    opacity: interpolate(countdownGlow.value, [0, 1], [0.88, 1]),
  }));

  // ── Voice Listener ─────────────────────────────────────────────────────
  const startVoiceListening = useCallback(async (userInitiated = false) => {
    if (!ExpoSpeechRecognitionModule) {
      setVoiceActive(false);
      if (userInitiated) {
        showAlert(
          'Voice Trigger Unavailable',
          'Live voice keyword detection ("help" / "bachao") is not supported in Expo Go. Use the SOS button, Shake, or Fall triggers — or run a development build.'
        );
      }
      return;
    }
    try {
      const result = await ExpoSpeechRecognitionModule.requestPermissionsAsync();
      if (!result.granted) {
        if (userInitiated) {
          showAlert(
            'Permission Needed',
            'Please allow microphone and speech recognition permissions to enable Voice SOS.'
          );
        }
        return;
      }
      ExpoSpeechRecognitionModule.start({
        lang: 'en-IN',
        interimResults: true,
        continuous: true,
        androidIntentOptions: {
          EXTRA_LANGUAGE_MODEL: 'web_search',
        },
      });
      setVoiceActive(true);
    } catch {
      setVoiceActive(false);
      if (userInitiated) {
        showAlert('Voice Unavailable', 'Could not start speech recognition on this device.');
      }
    }
  }, []);

  const handleVoicePress = useCallback(() => {
    if (!ExpoSpeechRecognitionModule) {
      void startVoiceListening(true);
      return;
    }
    if (voiceActive) {
      ExpoSpeechRecognitionModule.abort();
      setVoiceActive(false);
      return;
    }
    void startVoiceListening(true);
  }, [startVoiceListening, voiceActive]);

  const sendSOS = useCallback(async (reason = 'Manual SOS') => {
    setSosStatus('sending');
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
    try {
      await triggerSOS(reason);
      setSosStatus('sent');
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    } catch (e) {
      console.log('SOS error:', e);
      setSosStatus('idle');
    } finally {
      setTimeout(() => {
        setSosStatus('idle');
        void startVoiceListening();
      }, 3000);
    }
  }, [startVoiceListening]);

  const triggerSOSWithCountdown = useCallback((reason = 'Manual SOS') => {
    if (sosStatusRef.current !== 'idle') return;
    cancelSOS.current = false;
    setSosStatus('countdown');
    setCountdown(5);
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy);
    let count = 5;
    countdownInterval.current = setInterval(() => {
      count -= 1;
      setCountdown(count);
      if (count > 0) {
        void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
      }
      if (count <= 0) {
        if (countdownInterval.current) clearInterval(countdownInterval.current);
        if (!cancelSOS.current) void sendSOS(reason);
        else {
          setSosStatus('idle');
          setCountdown(5);
        }
      }
    }, 1000);
  }, [sendSOS]);

  const cancelSOSAlert = () => {
    cancelSOS.current = true;
    if (countdownInterval.current) clearInterval(countdownInterval.current);
    Vibration.cancel();
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    setSosStatus('idle');
    setCountdown(5);
    setTimeout(() => void startVoiceListening(), 1000);
  };

  useFocusEffect(
    useCallback(() => {
      setTriggerCallback((reason) => {
        if (sosStatusRef.current === 'idle') triggerSOSWithCountdown(reason);
      });
    }, [triggerSOSWithCountdown])
  );

  // 🌐 Offline monitor + retry queue on reconnect
  useEffect(() => {
    const unsub = NetInfo.addEventListener(async (state) => {
      setIsOffline(!state.isConnected);
      if (state.isConnected) {
        await retryQueue(async (msg) => {
          if (msg.taskType === 'WHATSAPP_LOCATION_LINK') {
            return sendWhatsAppMessage(msg.recipient, String(msg.payload.message));
          }
          return false;
        });
      }
    });
    return () => unsub();
  }, []);

  // 🔐 Auth
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (user) => {
      setAuthReady(true);
      if (!user) router.replace('/login' as never);
    });
    return unsub;
  }, [router]);

  // 💾 Cache guardians
  useEffect(() => {
    if (!authReady) return;
    const load = async () => {
      try {
        const net = await NetInfo.fetch();
        if (!net.isConnected) return;
        const user = auth.currentUser;
        if (!user) return;
        const q = query(collection(db, 'guardians'), where('uid', '==', user.uid));
        const snap = await getDocs(q);
        if (!snap.empty) {
          await saveGuardiansOffline(
            snap.docs.map((d) => ({ ...d.data(), id: d.id }))
          );
        }
      } catch (e) {
        console.log('Guardian cache error:', e);
      }
    };
    void load();
  }, [authReady]);

  // 🛡️ Start background protection once auth is ready
  useEffect(() => {
    if (!authReady) return;
    void startBackgroundProtection();
  }, [authReady]);

  const sendBatteryAlert = async (pct: number) => {
    try {
      await triggerSOS(`Battery Low ${pct}%`);
    } catch (e) {
      console.log('Battery alert error:', e);
    }
  };

  const sendSafeZoneAlert = async () => {
    try {
      await triggerSOS('Safe Zone Exited');
    } catch (e) {
      console.log('Safe zone error:', e);
    }
  };

  // 🔋 Battery monitor
  useEffect(() => {
    let mounted = true;
    const startBattery = async () => {
      try {
        const level = await Battery.getBatteryLevelAsync();
        if (mounted) setBatteryLevel(Math.round(level * 100));
        batterySubscription.current = Battery.addBatteryLevelListener(
          ({ batteryLevel: lvl }) => {
            if (!mounted) return;
            const pct = Math.round(lvl * 100);
            setBatteryLevel(pct);
            if (pct <= 20 && !batteryAlertSent.current) {
              batteryAlertSent.current = true;
              void sendBatteryAlert(pct);
            }
            if (pct > 20) batteryAlertSent.current = false;
          }
        );
      } catch (e) {
        console.log('Battery error:', e);
      }
    };
    void startBattery();
    return () => {
      mounted = false;
      batterySubscription.current?.remove();
    };
  }, []);

  // 📍 Location + safe zone
  useEffect(() => {
    let locationSub: Location.LocationSubscription | null = null;
    const watch = async () => {
      try {
        const { status } = await Location.requestForegroundPermissionsAsync();
        if (status !== 'granted') return;
        const last = await getLastLocation();
        if (last && !safeZoneRef.current) {
          setSafeZone({ latitude: last.lat, longitude: last.lng });
        }
        try {
          const initial = await Location.getCurrentPositionAsync({});
          setSafeZone({
            latitude: initial.coords.latitude,
            longitude: initial.coords.longitude,
          });
          await saveLastLocation({
            lat: initial.coords.latitude,
            lng: initial.coords.longitude,
          });
        } catch {
          // GPS may be warming up or off indoors; rely on watchPositionAsync / cached location
        }
        locationSub = await Location.watchPositionAsync(
          { accuracy: Location.Accuracy.High, timeInterval: 10000, distanceInterval: 50 },
          async (loc) => {
            await saveLastLocation({
              lat: loc.coords.latitude,
              lng: loc.coords.longitude,
            });
            const currentZone = safeZoneRef.current;
            if (!currentZone) return;
            const dist = getDistance(
              loc.coords.latitude,
              loc.coords.longitude,
              currentZone.latitude,
              currentZone.longitude
            );
            if (dist > SAFE_ZONE_RADIUS_METERS && !safeZoneAlertSent.current) {
              safeZoneAlertSent.current = true;
              void sendSafeZoneAlert();
            }
            if (dist <= SAFE_ZONE_RADIUS_METERS) safeZoneAlertSent.current = false;
          }
        );
      } catch (e) {
        console.log('Location watch error:', e);
      }
    };
    void watch();
    return () => {
      locationSub?.remove();
    };
  }, []);

  // 🎤 Voice Recognition — start when auth is ready
  useEffect(() => {
    if (!authReady) return;
    void startVoiceListening();
    return () => {
      ExpoSpeechRecognitionModule?.abort();
    };
  }, [authReady, startVoiceListening]);

  // 🎤 Voice result listener
  useSpeechRecognitionEvent('result', (event) => {
    const transcript = event.results?.[0]?.transcript?.toLowerCase() || '';
    const triggered = VOICE_KEYWORDS.some((keyword) => transcript.includes(keyword));
    if (triggered && sosStatusRef.current === 'idle') {
      ExpoSpeechRecognitionModule?.abort();
      setVoiceActive(false);
      Vibration.vibrate([0, 300, 100, 300]);
      triggerSOSWithCountdown('Voice Distress');
    }
  });

  useSpeechRecognitionEvent('end', () => {
    if (sosStatusRef.current === 'idle') {
      setTimeout(() => void startVoiceListening(), 500);
    }
  });

  useSpeechRecognitionEvent('error', (event) => {
    console.log('Voice error:', event.error);
    setVoiceActive(false);
    if (sosStatusRef.current === 'idle') {
      setTimeout(() => void startVoiceListening(), 3000);
    }
  });

  const getDistance = (lat1: number, lon1: number, lat2: number, lon2: number) => {
    const R = 6371000;
    const dLat = ((lat2 - lat1) * Math.PI) / 180;
    const dLon = ((lon2 - lon1) * Math.PI) / 180;
    const a =
      Math.sin(dLat / 2) ** 2 +
      Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) ** 2;
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  };

  const getGreeting = () => {
    const h = new Date().getHours();
    if (h < 12) return 'Good Morning';
    if (h < 17) return 'Good Afternoon';
    return 'Good Evening';
  };

  if (!authReady) return null;

  const isLowBattery = batteryLevel !== null && batteryLevel <= 20;
  const isArmed = sosStatus === 'countdown' || sosStatus === 'sending';

  return (
    <SafeAreaView style={styles.container} edges={['top']}>
      {isOffline && (
        <View style={styles.offlineBanner}>
          <Ionicons name="cloud-offline-outline" size={16} color={theme.colors.warning} />
          <Text style={styles.offlineText}>
            Offline mode — SOS uses local SMS &amp; cached guardians
          </Text>
        </View>
      )}

      {/* Header */}
      <View style={styles.header}>
        <Animated.View style={[styles.logoRow, shieldWrapperStyle]}>
          <View style={styles.brandMark}>
            <Ionicons name="shield-checkmark" size={20} color={theme.colors.brand} />
          </View>
          <View>
            <Text style={styles.appName}>AMIRA</Text>
            <Text style={styles.sub}>{getGreeting()} • Shield Active</Text>
          </View>
        </Animated.View>

        <View style={styles.headerRight}>
          <View style={[styles.protectedBadge, isArmed && styles.armedBadge]}>
            <View
              style={[
                styles.statusDot,
                {
                  backgroundColor: isArmed ? theme.colors.sos : theme.colors.safe,
                },
              ]}
            />
            <Text
              style={[
                styles.protectedText,
                { color: isArmed ? theme.colors.sos : theme.colors.safe },
              ]}
            >
              {isArmed ? 'ARMED' : 'GUARDED'}
            </Text>
          </View>

          <TouchableOpacity
            accessibilityLabel="Logout"
            onPress={async () => {
              await stopBackgroundProtection();
              await signOut(auth);
            }}
            style={styles.logoutBtn}
          >
            <Ionicons name="log-out-outline" size={18} color={theme.colors.sos} />
          </TouchableOpacity>
        </View>
      </View>

      {/* Telemetry Status Cards */}
      <View style={styles.statusRow}>
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel="Toggle voice SOS listener"
          activeOpacity={0.75}
          onPress={handleVoicePress}
          style={[
            styles.chip,
            {
              borderColor: voiceActive
                ? theme.statusColors.ok.border
                : theme.colors.border,
            },
          ]}
        >
          <Ionicons
            name={voiceActive ? 'mic' : 'mic-off-outline'}
            size={14}
            color={voiceActive ? theme.colors.safe : theme.colors.textMuted}
          />
          <Text style={styles.chipText}>{voiceActive ? 'Voice On' : 'Voice Off'}</Text>
        </TouchableOpacity>

        <View
          style={[
            styles.chip,
            {
              borderColor: isLowBattery
                ? theme.statusColors.retrying.border
                : theme.colors.border,
            },
          ]}
        >
          <Ionicons
            name={isLowBattery ? 'battery-dead' : 'battery-charging-outline'}
            size={14}
            color={isLowBattery ? theme.colors.warning : theme.colors.brand}
          />
          <Text style={[styles.chipText, theme.typography.tabular]}>
            {batteryLevel ?? '--'}%
          </Text>
        </View>

        <View
          style={[
            styles.chip,
            {
              borderColor: safeZone ? theme.statusColors.ok.border : theme.colors.border,
            },
          ]}
        >
          <Ionicons
            name="location-outline"
            size={14}
            color={safeZone ? theme.colors.safe : theme.colors.textMuted}
          />
          <Text style={styles.chipText}>{safeZone ? 'Safe Zone' : 'Locating'}</Text>
        </View>

        <View
          style={[
            styles.chip,
            {
              borderColor: isOffline
                ? theme.statusColors.retrying.border
                : theme.statusColors.fallback.border,
            },
          ]}
        >
          <Ionicons
            name={isOffline ? 'cellular-outline' : 'wifi-outline'}
            size={14}
            color={isOffline ? theme.colors.warning : theme.colors.brand}
          />
          <Text style={styles.chipText}>{isOffline ? 'SMS Only' : 'Online'}</Text>
        </View>
      </View>

      {/* Center Home Shield / SOS Trigger */}
      <View style={styles.centerSection}>
        <View style={styles.shieldStage}>
          <Animated.View style={[styles.pulseRing, outerPulseStyle]} />
          <TouchableOpacity
            accessibilityRole="button"
            accessibilityLabel="Trigger Emergency SOS with 5 second countdown"
            activeOpacity={0.85}
            onPress={() => triggerSOSWithCountdown('Manual SOS')}
            style={styles.outerRing}
          >
            <View style={styles.innerRing}>
              <Ionicons name="shield-checkmark" size={38} color={theme.colors.brand} />
              <Text style={styles.activeText}>TAP SOS</Text>
              <Text style={styles.activeSubText}>5s safe cancel window</Text>
            </View>
          </TouchableOpacity>
        </View>

        <View style={styles.triggersRow}>
          <View style={styles.triggerItem}>
            <View style={styles.triggerIconWrap}>
              <Ionicons name="phone-portrait-outline" size={18} color={theme.colors.brand} />
            </View>
            <Text style={styles.triggerLabel}>SHAKE</Text>
          </View>
          <TouchableOpacity
            accessibilityRole="button"
            accessibilityLabel="Voice SOS trigger"
            activeOpacity={0.75}
            onPress={handleVoicePress}
            style={styles.triggerItem}
          >
            <View style={styles.triggerIconWrap}>
              <Ionicons
                name="mic-outline"
                size={18}
                color={voiceActive ? theme.colors.safe : theme.colors.textMuted}
              />
            </View>
            <Text style={styles.triggerLabel}>VOICE</Text>
          </TouchableOpacity>
          <View style={styles.triggerItem}>
            <View style={styles.triggerIconWrap}>
              <Ionicons name="trending-down-outline" size={18} color={theme.colors.brand} />
            </View>
            <Text style={styles.triggerLabel}>FALL</Text>
          </View>
        </View>
      </View>

      {/* Countdown / Dispatch Feedback Overlay */}
      {sosStatus === 'countdown' && (
        <Animated.View style={[styles.countdownBox, countdownBorderStyle]}>
          <Text style={styles.countdownBadge}>EMERGENCY ARMED</Text>
          <Text style={[styles.countdownNum, theme.typography.tabular]}>{countdown}</Text>
          <Text style={styles.countdownLabel}>
            Sending SOS &amp; audio capture in {countdown}s...
          </Text>
          <TouchableOpacity style={styles.cancelBtn} onPress={cancelSOSAlert}>
            <Ionicons name="close-circle" size={18} color="#FFFFFF" />
            <Text style={styles.cancelText}>CANCEL SOS</Text>
          </TouchableOpacity>
        </Animated.View>
      )}

      {sosStatus === 'sending' && (
        <View style={styles.countdownBox}>
          <Ionicons name="radio-outline" size={32} color={theme.colors.warning} />
          <Text style={styles.sendingText}>Dispatching SOS Alerts...</Text>
        </View>
      )}

      {sosStatus === 'sent' && (
        <View style={[styles.countdownBox, { borderColor: theme.colors.safe }]}>
          <Ionicons name="checkmark-circle" size={34} color={theme.colors.safe} />
          <Text style={styles.sentText}>SOS Sent to Guardians</Text>
        </View>
      )}

      {/* Quick Navigation Grid */}
      <View style={styles.grid}>
        <TouchableOpacity
          style={styles.card}
          activeOpacity={0.82}
          onPress={() => router.push('/(tabs)/map')}
        >
          <View style={[styles.cardIconBox, { backgroundColor: theme.colors.brandSoft }]}>
            <Ionicons name="map-outline" size={20} color={theme.colors.brand} />
          </View>
          <Text style={styles.cardTitle}>Live GPS</Text>
          <Text style={styles.cardSub}>Real-time tracking</Text>
        </TouchableOpacity>

        <TouchableOpacity
          style={styles.card}
          activeOpacity={0.82}
          onPress={() => router.push('/(tabs)/map')}
        >
          <View
            style={[
              styles.cardIconBox,
              { backgroundColor: 'rgba(245, 158, 11, 0.16)' },
            ]}
          >
            <Ionicons name="navigate-outline" size={20} color={theme.colors.brandSecondary} />
          </View>
          <Text style={styles.cardTitle}>Safe Route</Text>
          <Text style={styles.cardSub}>Walk timer &amp; POIs</Text>
        </TouchableOpacity>

        <TouchableOpacity
          style={styles.card}
          activeOpacity={0.82}
          onPress={() => router.push('/(tabs)/fakecall')}
        >
          <View style={[styles.cardIconBox, { backgroundColor: theme.colors.safeSoft }]}>
            <Ionicons name="call-outline" size={20} color={theme.colors.safe} />
          </View>
          <Text style={styles.cardTitle}>Fake Call</Text>
          <Text style={styles.cardSub}>Escape situations</Text>
        </TouchableOpacity>

        <TouchableOpacity
          style={styles.card}
          activeOpacity={0.82}
          onPress={() => router.push('/(tabs)/profile')}
        >
          <View style={[styles.cardIconBox, { backgroundColor: theme.colors.warningSoft }]}>
            <Ionicons name="people-outline" size={20} color={theme.colors.warning} />
          </View>
          <Text style={styles.cardTitle}>Guardians</Text>
          <Text style={styles.cardSub}>Manage contacts</Text>
        </TouchableOpacity>
      </View>
    </SafeAreaView>
  );
}

const createStyles = (theme: AppTheme) =>
  StyleSheet.create({
    container: {
      flex: 1,
      backgroundColor: theme.colors.background,
      paddingHorizontal: theme.spacing.md,
      paddingBottom: theme.spacing.sm,
    },
    offlineBanner: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      backgroundColor: theme.colors.warningSoft,
      borderRadius: theme.radii.md,
      paddingVertical: 9,
      paddingHorizontal: 12,
      marginBottom: 10,
      borderWidth: 1,
      borderColor: theme.statusColors.retrying.border,
    },
    offlineText: {
      color: theme.colors.warning,
      fontSize: 12,
      fontWeight: '600',
      flex: 1,
    },
    header: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      marginBottom: 14,
      paddingTop: 6,
    },
    logoRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
    },
    brandMark: {
      width: 40,
      height: 40,
      borderRadius: theme.radii.md,
      backgroundColor: theme.colors.brandSoft,
      borderWidth: 1,
      borderColor: theme.statusColors.fallback.border,
      alignItems: 'center',
      justifyContent: 'center',
    },
    appName: {
      fontSize: 20,
      fontWeight: '800',
      color: theme.colors.text,
      letterSpacing: 2,
    },
    sub: {
      fontSize: 12,
      color: theme.colors.textSecondary,
      marginTop: 1,
    },
    headerRight: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
    },
    protectedBadge: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: theme.colors.safeSoft,
      borderWidth: 1,
      borderColor: theme.statusColors.ok.border,
      paddingHorizontal: 10,
      paddingVertical: 7,
      borderRadius: theme.radii.pill,
      gap: 6,
    },
    armedBadge: {
      backgroundColor: theme.colors.sosSurface,
      borderColor: theme.statusColors.critical.border,
    },
    statusDot: {
      width: 7,
      height: 7,
      borderRadius: 4,
    },
    protectedText: {
      fontSize: 10,
      fontWeight: '800',
      letterSpacing: 0.8,
    },
    logoutBtn: {
      minWidth: 48,
      minHeight: 48,
      backgroundColor: theme.colors.sosSurface,
      borderWidth: 1,
      borderColor: theme.statusColors.failed.border,
      borderRadius: theme.radii.md,
      alignItems: 'center',
      justifyContent: 'center',
    },
    statusRow: {
      flexDirection: 'row',
      gap: 8,
      marginBottom: 14,
      flexWrap: 'wrap',
    },
    chip: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      backgroundColor: theme.colors.surface,
      borderWidth: 1,
      borderRadius: theme.radii.pill,
      paddingHorizontal: 11,
      paddingVertical: 7,
    },
    chipText: {
      color: theme.colors.text,
      fontSize: 12,
      fontWeight: '600',
    },
    centerSection: {
      flex: 1,
      alignItems: 'center',
      justifyContent: 'center',
    },
    shieldStage: {
      alignItems: 'center',
      justifyContent: 'center',
    },
    pulseRing: {
      position: 'absolute',
      width: 184,
      height: 184,
      borderRadius: 92,
      borderWidth: 2,
      borderColor: theme.colors.brand,
      backgroundColor: theme.colors.brandSoft,
    },
    outerRing: {
      width: 176,
      height: 176,
      borderRadius: 88,
      borderWidth: 1.5,
      borderColor: theme.statusColors.fallback.border,
      backgroundColor: theme.colors.surface,
      justifyContent: 'center',
      alignItems: 'center',
      ...theme.shadows.brandGlow,
    },
    innerRing: {
      width: 140,
      height: 140,
      borderRadius: 70,
      borderWidth: 1,
      borderColor: theme.colors.borderStrong,
      backgroundColor: theme.colors.surfaceElevated,
      justifyContent: 'center',
      alignItems: 'center',
      gap: 4,
    },
    activeText: {
      color: theme.colors.text,
      fontSize: 14,
      fontWeight: '800',
      letterSpacing: 2,
      marginTop: 2,
    },
    activeSubText: {
      color: theme.colors.textSecondary,
      fontSize: 10,
      fontWeight: '600',
    },
    triggersRow: {
      flexDirection: 'row',
      gap: 24,
      marginTop: 22,
    },
    triggerItem: {
      alignItems: 'center',
      gap: 5,
    },
    triggerIconWrap: {
      width: 40,
      height: 40,
      borderRadius: 20,
      backgroundColor: theme.colors.surface,
      borderWidth: 1,
      borderColor: theme.colors.border,
      alignItems: 'center',
      justifyContent: 'center',
    },
    triggerLabel: {
      color: theme.colors.textMuted,
      fontSize: 10,
      fontWeight: '700',
      letterSpacing: 1,
    },
    countdownBox: {
      position: 'absolute',
      top: '28%',
      left: 20,
      right: 20,
      backgroundColor: theme.colors.surfaceElevated,
      borderWidth: 1.5,
      borderColor: theme.colors.sos,
      borderRadius: theme.radii.xl,
      padding: 24,
      alignItems: 'center',
      zIndex: 99,
      gap: 8,
      ...theme.shadows.sosGlow,
    },
    countdownBadge: {
      color: theme.colors.sos,
      fontSize: 11,
      fontWeight: '800',
      letterSpacing: 1.2,
    },
    countdownNum: {
      fontSize: 64,
      fontWeight: '900',
      color: theme.colors.sos,
      lineHeight: 72,
    },
    countdownLabel: {
      color: theme.colors.text,
      fontSize: 14,
      fontWeight: '600',
      textAlign: 'center',
      marginBottom: 8,
    },
    cancelBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 8,
      minHeight: 48,
      backgroundColor: theme.colors.sos,
      paddingHorizontal: 28,
      paddingVertical: 12,
      borderRadius: theme.radii.pill,
    },
    cancelText: {
      color: '#FFFFFF',
      fontSize: 14,
      fontWeight: '800',
      letterSpacing: 1,
    },
    sendingText: {
      color: theme.colors.warning,
      fontSize: 18,
      fontWeight: '700',
    },
    sentText: {
      color: theme.colors.safe,
      fontSize: 18,
      fontWeight: '700',
    },
    grid: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      justifyContent: 'space-between',
      rowGap: 10,
      marginTop: 8,
    },
    card: {
      width: (width - 44) / 2,
      backgroundColor: theme.colors.surface,
      borderRadius: theme.radii.lg,
      padding: 14,
      minHeight: 98,
      borderWidth: 1,
      borderColor: theme.colors.border,
      ...theme.shadows.card,
    },
    cardIconBox: {
      width: 36,
      height: 36,
      borderRadius: theme.radii.sm,
      alignItems: 'center',
      justifyContent: 'center',
      marginBottom: 10,
    },
    cardTitle: {
      fontSize: 14,
      fontWeight: '700',
      color: theme.colors.text,
      marginBottom: 2,
    },
    cardSub: {
      fontSize: 11,
      color: theme.colors.textSecondary,
    },
  });
