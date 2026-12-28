import { Accelerometer } from 'expo-sensors';
import * as Location from 'expo-location';
import * as Battery from 'expo-battery';
import { Vibration, PermissionsAndroid, Platform } from 'react-native';
import *  as SMS from 'expo-sms';
import { getGuardiansOffline, saveLastLocation, getLastLocation } from './guardianStorage';
import { auth, db } from '../config/firebase';
import { collection, query, where, getDocs } from 'firebase/firestore';
import { addToQueue, retryQueue, sendWhatsAppMessage, QueuedMessage } from './sosQueue';
import NetInfo from '@react-native-community/netinfo';
import { rtdb } from '../config/firebase';
import { ref, set, remove } from 'firebase/database';
import { Audio } from 'expo-av';
import * as Crypto from 'expo-crypto';
import { File } from 'expo-file-system';
import { io, Socket } from 'socket.io-client';

export const BACKEND_API_URL = 'https://amira-backend-ou6t.onrender.com';
export const TRACKING_WEB_BASE_URL = 'https://amira-22213.web.app/track/';
const CLOUDINARY_CLOUD_NAME = 'nqirt20v';
const CLOUDINARY_UPLOAD_PRESET = 'amira_audio';
const CLOUDINARY_UPLOAD_URL = `https://api.cloudinary.com/v1_1/${CLOUDINARY_CLOUD_NAME}/auto/upload`;

const SHAKE_THRESHOLD = 2.5;
const FALL_FREE_FALL_THRESHOLD = 0.3;
const FALL_IMPACT_THRESHOLD = 2.8;
const SAFE_ZONE_RADIUS_METERS = 500;

let isFalling = false;
let fallTimer: any = null;
let lastTriggerTime = 0;
let safeZoneCenter: { latitude: number; longitude: number } | null = null;
let safeZoneAlertSent = false;
let batteryAlertSent = false;
let accelerometerSubscription: any = null;
let batterySubscription: any = null;
let locationSubscription: any = null;
let isRunning = false;
let liveTrackingInterval: any = null;
let liveTrackingTimeout: any = null;
let liveSocket: Socket | null = null;
let activeSosId: string | null = null;
let recordingInstance: Audio.Recording | null = null;

type GuardianTarget = { name: string; phone: string };

type BackendTriggerSource =
  | 'MANUAL_SOS'
  | 'VOICE_DISTRESS'
  | 'SHAKE'
  | 'FALL'
  | 'SAFE_WALK_ANOMALY'
  | 'SILENT_FAKE_CALL'
  | 'BATTERY_LOW'
  | 'GEOFENCE_EXIT';

const mapReasonToTriggerSource = (reason: string): BackendTriggerSource => {
  const r = reason.toLowerCase();
  if (r.includes('shake')) return 'SHAKE';
  if (r.includes('fall')) return 'FALL';
  if (r.includes('voice')) return 'VOICE_DISTRESS';
  if (r.includes('safe walk')) return 'SAFE_WALK_ANOMALY';
  if (r.includes('fake call') || r.includes('silent')) return 'SILENT_FAKE_CALL';
  if (r.includes('battery')) return 'BATTERY_LOW';
  if (r.includes('safe zone') || r.includes('geofence')) return 'GEOFENCE_EXIT';
  return 'MANUAL_SOS';
};

let onTriggerCallback: ((reason: string) => void) | null = null;
export const setTriggerCallback = (cb: (reason: string) => void) => {
  onTriggerCallback = cb;
};
const fireTrigger = (reason: string) => {
  if (onTriggerCallback) onTriggerCallback(reason);
  else triggerSOS(reason);
};

const getGuardians = async (): Promise<GuardianTarget[]> => {
  try {
    const net = await NetInfo.fetch();
    if (net.isConnected) {
      const user = auth.currentUser;
      if (user) {
        const q = query(collection(db, 'guardians'), where('uid', '==', user.uid));
        const snap = await getDocs(q);
        if (!snap.empty) {
          return snap.docs
            .map((d) => {
              const data = d.data() as { name?: string; phone?: string };
              return {
                name: (data.name || 'Guardian').trim() || 'Guardian',
                phone: String(data.phone || '').trim(),
              };
            })
            .filter((g) => g.phone.length >= 7);
        }
      }
    }
  } catch {}
  const offline = await getGuardiansOffline();
  return (offline as Array<{ name?: string; phone?: string }>)
    .map((g) => ({
      name: (g.name || 'Guardian').trim() || 'Guardian',
      phone: String(g.phone || '').trim(),
    }))
    .filter((g) => g.phone.length >= 7);
};

const getNumbers = async (): Promise<string[]> => {
  const guardians = await getGuardians();
  return guardians.map((g) => g.phone);
};

const requestSmsPermission = async (): Promise<boolean> => {
  if (Platform.OS !== 'android') return false;
  try {
    const granted = await PermissionsAndroid.request(
      PermissionsAndroid.PERMISSIONS.SEND_SMS,
      {
        title: 'SMS Permission',
        message: 'AMIRA needs SMS permission to send emergency alerts.',
        buttonPositive: 'Allow',
      }
    );
    return granted === PermissionsAndroid.RESULTS.GRANTED;
  } catch {
    return false;
  }
};

const sendSMS = async (numbers: string[], message: string) => {
  const isAvailable = await SMS.isAvailableAsync();
  if (!isAvailable) return;
  await SMS.sendSMSAsync(numbers, message);
};
const getDistance = (lat1: number, lon1: number, lat2: number, lon2: number): number => {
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

export const startLiveTracking = async (
  uid: string,
  options?: { sosId?: string | null; idToken?: string | null }
) => {
  if (options?.sosId) {
    activeSosId = options.sosId;
  }

  if (options?.idToken && activeSosId && (!liveSocket || !liveSocket.connected)) {
    try {
      liveSocket?.disconnect();
      liveSocket = io(`${BACKEND_API_URL}/track`, {
        transports: ['websocket', 'polling'],
        auth: { idToken: options.idToken },
        reconnection: true,
        reconnectionAttempts: Infinity,
        reconnectionDelay: 1500,
        reconnectionDelayMax: 10000,
      });
      liveSocket.on('connect', () => {
        console.log('🔌 Socket.io /track connected for SOS:', activeSosId);
      });
      liveSocket.on('connect_error', (err) => {
        console.warn('[AMIRA Socket] /track connect_error:', err?.message || err);
      });
    } catch (e) {
      console.warn('[AMIRA Socket] Init error:', e);
    }
  }

  if (liveTrackingInterval) return; // already running

  const writeLocation = async () => {
    try {
      const loc = await Location.getCurrentPositionAsync({
        accuracy: Location.Accuracy.High,
      });
      let batteryPct: number | null = null;
      try {
        const lvl = await Battery.getBatteryLevelAsync();
        if (lvl >= 0) batteryPct = Math.round(lvl * 100);
      } catch {}

      if (liveSocket?.connected && activeSosId) {
        liveSocket.emit('location:emit', {
          sosId: activeSosId,
          lat: loc.coords.latitude,
          lng: loc.coords.longitude,
          speed: loc.coords.speed ?? 0,
          heading: loc.coords.heading ?? null,
          accuracy: loc.coords.accuracy ?? 12,
          batteryPct,
          audioRecording: Boolean(recordingInstance),
          timestamp: Date.now(),
        });
      }

      if (uid && uid !== 'unknown') {
        await set(ref(rtdb, `locations/${uid}`), {
          lat: loc.coords.latitude,
          lng: loc.coords.longitude,
          timestamp: Date.now(),
        });
      }
    } catch (e) {
      console.log('Live tracking write error:', e);
    }
  };

  await writeLocation(); // write immediately on SOS
  liveTrackingInterval = setInterval(writeLocation, 5000); // then every 5s

  // Auto-stop after 30 minutes
  liveTrackingTimeout = setTimeout(() => {
    void stopLiveTracking(uid);
  }, 30 * 60 * 1000);

  console.log('📍 Live tracking started');
};

export const stopLiveTracking = async (uid: string) => {
  if (liveTrackingInterval) {
    clearInterval(liveTrackingInterval);
    liveTrackingInterval = null;
  }
  if (liveTrackingTimeout) {
    clearTimeout(liveTrackingTimeout);
    liveTrackingTimeout = null;
  }
  if (liveSocket) {
    liveSocket.disconnect();
    liveSocket = null;
  }
  activeSosId = null;
  try {
    if (uid && uid !== 'unknown') {
      await remove(ref(rtdb, `locations/${uid}`));
    }
  } catch (e) {
    console.log('Stop tracking error:', e);
  }
  console.log('🛑 Live tracking stopped');
};

const computeAudioSha256 = async (uri: string): Promise<string | undefined> => {
  try {
    const bytes = await new File(uri).bytes();
    const digest = await Crypto.digest(Crypto.CryptoDigestAlgorithm.SHA256, bytes);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  } catch {
    try {
      return await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, uri);
    } catch {
      return undefined;
    }
  }
};

export const startAudioEvidence = async (
  uid: string,
  options?: { sosId?: string | null; idToken?: string | null }
): Promise<string | null> => {
  const targetSosId = options?.sosId ?? activeSosId;
  const fallbackToken = options?.idToken ?? null;
  try {
    const { granted } = await Audio.requestPermissionsAsync();
    if (!granted) {
      console.log('Audio permission denied');
      return null;
    }

    await Audio.setAudioModeAsync({
      allowsRecordingIOS: true,
      playsInSilentModeIOS: true,
    });

    const { recording } = await Audio.Recording.createAsync(
      Audio.RecordingOptionsPresets.HIGH_QUALITY
    );
    recordingInstance = recording;
    console.log('🎙️ Audio evidence recording started - 5 mins');

    // Stop after 5 minutes, upload to Cloudinary, finalize backend forensics, and send SMS link
    setTimeout(async () => {
      try {
        if (!recordingInstance) return;
        await recordingInstance.stopAndUnloadAsync();
        const uri = recordingInstance.getURI();
        recordingInstance = null;
        if (!uri) return;

        console.log('🎙️ Recording complete, uploading to Cloudinary...');

        const sha256 = await computeAudioSha256(uri);

        // Upload to Cloudinary
        const formData = new FormData();
        formData.append('file', {
          uri,
          type: 'audio/m4a',
          name: `evidence_${Date.now()}.m4a`,
        } as any);
        formData.append('upload_preset', CLOUDINARY_UPLOAD_PRESET);

        const response = await fetch(CLOUDINARY_UPLOAD_URL, {
          method: 'POST',
          body: formData,
        });
        if (!response.ok) {
          console.warn('[AMIRA] Audio upload failed with status:', response.status);
          return;
        }
        const data = (await response.json()) as { secure_url?: unknown };
        const audioUrl =
          typeof data?.secure_url === 'string' && data.secure_url.trim().length > 0
            ? data.secure_url.trim()
            : undefined;

        if (!audioUrl) {
          console.warn('[AMIRA] Audio upload did not return a secure_url; skipping SMS link.');
          return;
        }

        console.log('✅ Audio uploaded:', audioUrl);

        // Finalize with amira-backend to generate PDF report and expose audioUrl on guardian dashboard
        const finalSosId = targetSosId || activeSosId;
        if (finalSosId) {
          try {
            const freshToken =
              (auth.currentUser ? await auth.currentUser.getIdToken(true) : null) ||
              fallbackToken;
            if (freshToken) {
              const finalizeRes = await fetch(`${BACKEND_API_URL}/v1/evidence/finalize`, {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  Authorization: `Bearer ${freshToken}`,
                  'Idempotency-Key': `finalize_${finalSosId}_${Date.now()}`,
                },
                body: JSON.stringify({
                  sosId: finalSosId,
                  audioUrl,
                  sha256,
                }),
              });
              if (!finalizeRes.ok) {
                console.warn('[AMIRA] Evidence finalize returned status:', finalizeRes.status);
              } else {
                console.log('✅ Backend forensic evidence finalized for:', finalSosId);
              }
            }
          } catch (finalizeErr) {
            console.warn('[AMIRA] Evidence finalize request error:', finalizeErr);
          }
        }

        // Send SMS with audio link when available
        const numbers = await getNumbers();
        if (numbers.length > 0) {
          const audioMessage = `🚨 AMIRA Audio Evidence: ${audioUrl}`;
          await sendSMS(numbers, audioMessage);
          console.log('✅ Audio evidence link sent via SMS to all guardians');
        }
      } catch (e) {
        console.log('Audio upload error:', e);
      }
    }, 5 * 60 * 1000); // 5 minutes

    return 'recording_started';
  } catch (e) {
    console.log('Audio evidence error:', e);
    return null;
  }
};
    

const triggerBackendIncident = async (params: {
  idToken: string;
  userName: string;
  userPhone?: string;
  reason: string;
  lat: number;
  lng: number;
  speedMs: number | null;
  batteryPct: number | null;
  guardians: GuardianTarget[];
}): Promise<{ sosId: string; shareToken: string; trackingUrl: string } | null> => {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 6000);
  try {
    const idempotencyKey = `sos_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
    const res = await fetch(`${BACKEND_API_URL}/v1/incidents/trigger`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${params.idToken}`,
        'Idempotency-Key': idempotencyKey,
      },
      body: JSON.stringify({
        userName: params.userName,
        userPhone: params.userPhone,
        reason: params.reason,
        triggerSource: mapReasonToTriggerSource(params.reason),
        latitude: params.lat,
        longitude: params.lng,
        speedMs: params.speedMs,
        batteryPct: params.batteryPct,
        guardians: params.guardians.slice(0, 5),
      }),
      signal: controller.signal,
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      console.warn('[AMIRA SOS] Backend trigger failed:', res.status, errText);
      return null;
    }

    const data = (await res.json()) as {
      sosId?: string;
      shareToken?: string;
      trackingUrl?: string;
    };
    if (!data?.sosId || !data?.shareToken) return null;

    const validTrackingUrl =
      data.trackingUrl &&
      !data.trackingUrl.includes('localhost') &&
      !data.trackingUrl.includes('127.0.0.1')
        ? data.trackingUrl
        : `${TRACKING_WEB_BASE_URL}?token=${encodeURIComponent(data.shareToken)}`;

    return {
      sosId: data.sosId,
      shareToken: data.shareToken,
      trackingUrl: validTrackingUrl,
    };
  } catch (err) {
    console.warn('[AMIRA SOS] Backend trigger unreachable, falling back to offline SMS/GPS:', err);
    return null;
  } finally {
    clearTimeout(timeout);
  }
};

export const triggerSOS = async (reason: string) => {
  try {
    let lat: number;
    let lng: number;
    let speedMs: number | null = null;
    try {
      const loc = await Location.getCurrentPositionAsync({
        accuracy: Location.Accuracy.High,
      });
      lat = loc.coords.latitude;
      lng = loc.coords.longitude;
      speedMs = loc.coords.speed ?? null;
      await saveLastLocation({ lat, lng });
    } catch {
      const last = await getLastLocation();
      if (!last) return;
      lat = last.lat;
      lng = last.lng;
    }

    const guardians = await getGuardians();
    const numbers = guardians.map((g) => g.phone);
    if (!numbers.length) return;

    const user = auth.currentUser;
    const uid = user?.uid || 'unknown';

    let batteryPct: number | null = null;
    try {
      const lvl = await Battery.getBatteryLevelAsync();
      if (lvl >= 0) batteryPct = Math.round(lvl * 100);
    } catch {}

    let idToken: string | null = null;
    let backendIncident: { sosId: string; shareToken: string; trackingUrl: string } | null = null;
    const net = await NetInfo.fetch();
    if (net.isConnected && user) {
      try {
        idToken = await user.getIdToken();
        backendIncident = await triggerBackendIncident({
          idToken,
          userName: user.displayName || user.email?.split('@')[0] || 'AMIRA User',
          userPhone: user.phoneNumber || undefined,
          reason,
          lat,
          lng,
          speedMs,
          batteryPct,
          guardians,
        });
      } catch (e) {
        console.warn('[AMIRA SOS] Token/incident setup warning:', e);
      }
    }

    // Start live tracking (Socket.IO /track stream + Firebase RTDB fallback)
    if (user || backendIncident?.sosId) {
      await startLiveTracking(uid, {
        sosId: backendIncident?.sosId ?? null,
        idToken,
      });
    }
    // Start audio evidence
    startAudioEvidence(uid, {
      sosId: backendIncident?.sosId ?? null,
      idToken,
    }); // don't await — runs in background

    const mapsLocationUrl = `https://maps.google.com/?q=${lat},${lng}`;
    const audioStatusLine = '🎙️ Audio evidence recording in progress (5 min)';

    const smsLines = [
      `🚨 SOS EMERGENCY! (${reason})`,
      'I need immediate help!',
      ...(backendIncident?.trackingUrl
        ? [`📍 Track me LIVE: ${backendIncident.trackingUrl}`]
        : []),
      `🗺️ GPS Location: ${mapsLocationUrl}`,
      audioStatusLine,
      '- Sent from AMIRA app',
    ];
    const smsMessage = smsLines.join('\n');

    const whatsappLines = [
      `🚨 *SOS EMERGENCY!* (${reason})`,
      'I need immediate help!',
      ...(backendIncident?.trackingUrl
        ? [`📍 *Track me LIVE:* ${backendIncident.trackingUrl}`]
        : []),
      `🗺️ *GPS Location:* ${mapsLocationUrl}`,
      audioStatusLine,
      '- Sent from AMIRA app',
    ];
    const whatsappMessage = whatsappLines.join('\n');

    // Step 1 — Send SMS first
    await sendSMS(numbers, smsMessage);

    // Step 2 — Queue WhatsApp for each guardian
    if (net.isConnected) {
      for (const phone of numbers) {
        await sendWhatsAppMessage(phone, whatsappMessage);
      }
    } else {
      for (const phone of numbers) {
        await addToQueue('SOS', 'WHATSAPP_LOCATION_LINK', phone, {
          lat,
          lng,
          message: whatsappMessage,
        });
      }
    }
  } catch (e) {
    console.log('SOS error:', e);
  }
};

const triggerBatteryAlert = async (pct: number) => {
  await triggerSOS(`Battery Low ${pct}%`);
};

const triggerSafeZoneAlert = async (_lat: number, _lng: number) => {
  await triggerSOS('Safe Zone Exited');
};

export const startBackgroundProtection = async () => {
  if (Platform.OS === 'web') return;
  if (isRunning) return;
  isRunning = true;
   
  const { status } = await Location.requestForegroundPermissionsAsync();
  if (status !== 'granted') {
    console.log('Location permission not granted');
    isRunning = false;
    return;
  }

  try {
    const loc = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High });
    safeZoneCenter = { latitude: loc.coords.latitude, longitude: loc.coords.longitude };
    await saveLastLocation({ lat: loc.coords.latitude, lng: loc.coords.longitude });
  } catch {
    const last = await getLastLocation();
    if (last) safeZoneCenter = { latitude: last.lat, longitude: last.lng };
  }

  Accelerometer.setUpdateInterval(100);
  accelerometerSubscription = Accelerometer.addListener(({ x, y, z }) => {
    const total = Math.sqrt(x * x + y * y + z * z);
    const now = Date.now();

    if (total > SHAKE_THRESHOLD && now - lastTriggerTime > 3000) {
      lastTriggerTime = now;
      Vibration.vibrate([0, 200, 100, 200]);
      fireTrigger('Shake Detected');
    }

    if (total < FALL_FREE_FALL_THRESHOLD && !isFalling) {
      isFalling = true;
      fallTimer = setTimeout(() => { isFalling = false; }, 1000);
    }

    if (isFalling && total > FALL_IMPACT_THRESHOLD) {
      isFalling = false;
      clearTimeout(fallTimer);
      if (now - lastTriggerTime > 3000) {
        lastTriggerTime = now;
        Vibration.vibrate([0, 500, 200, 500, 200, 500]);
        fireTrigger('Fall Detected');
      }
    }
  });

  batterySubscription = Battery.addBatteryLevelListener(async ({ batteryLevel }) => {
    const pct = Math.round(batteryLevel * 100);
    if (pct <= 20 && !batteryAlertSent) {
      batteryAlertSent = true;
      await triggerBatteryAlert(pct);
    }
    if (pct > 20) batteryAlertSent = false;
  });

  locationSubscription = await Location.watchPositionAsync(
    { accuracy: Location.Accuracy.High, timeInterval: 10000, distanceInterval: 50 },
    async (loc) => {
      const { latitude, longitude } = loc.coords;
      await saveLastLocation({ lat: latitude, lng: longitude });
      if (!safeZoneCenter) return;
      const dist = getDistance(latitude, longitude, safeZoneCenter.latitude, safeZoneCenter.longitude);
      if (dist > SAFE_ZONE_RADIUS_METERS && !safeZoneAlertSent) {
        safeZoneAlertSent = true;
        await triggerSafeZoneAlert(latitude, longitude);
      }
      if (dist <= SAFE_ZONE_RADIUS_METERS) safeZoneAlertSent = false;
    }
  );

  console.log('✅ AMIRA protection started');
};

export const stopBackgroundProtection = async () => {
  isRunning = false;
  accelerometerSubscription?.remove();
  batterySubscription?.remove();
  locationSubscription?.remove();
  clearTimeout(fallTimer);
  console.log('🛑 AMIRA protection stopped');
};