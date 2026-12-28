import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Linking,
  Modal,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import MapView, { Marker, Polyline, UrlTile } from 'react-native-maps';
import * as Location from 'expo-location';
import * as SMS from 'expo-sms';
import { Ionicons } from '@expo/vector-icons';
import { collection, getDocs, query, where } from 'firebase/firestore';

import { auth, db } from '../../config/firebase';
import { setTriggerCallback, triggerSOS } from '../../utils/backgroundService';
import { getGuardiansOffline } from '../../utils/guardianStorage';
import { AppTheme, useAppTheme } from '@/constants/theme';

type Place = {
  id: string;
  name: string;
  lat: number;
  lon: number;
  type: 'police' | 'hospital';
  phone?: string;
};

type Coord = { latitude: number; longitude: number };

interface NominatimResult {
  place_id?: number;
  display_name: string;
  lat: string;
  lon: string;
}

interface OverpassResponse {
  elements?: {
    id: number;
    lat: number;
    lon: number;
    tags?: Record<string, string>;
  }[];
}

export default function MapScreen() {
  const theme = useAppTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);

  const [location, setLocation] = useState<Coord | null>(null);
  const [errorMsg, setErrorMsg] = useState('');
  const [sending, setSending] = useState(false);
  const [places, setPlaces] = useState<Place[]>([]);
  const [walkActive, setWalkActive] = useState(false);
  const [walkSeconds, setWalkSeconds] = useState(0);
  const [destination, setDestination] = useState('');
  const [destCoord, setDestCoord] = useState<Coord | null>(null);
  const [routeCoords, setRouteCoords] = useState<Coord[]>([]);
  const [showWalkModal, setShowWalkModal] = useState(false);
  const [showPlacesModal, setShowPlacesModal] = useState(false);
  const [searchResults, setSearchResults] = useState<NominatimResult[]>([]);
  const [timerMinutes, setTimerMinutes] = useState('15');
  const [sosTriggered, setSosTriggered] = useState(false);

  const mapRef = useRef<MapView>(null);
  const walkTimer = useRef<ReturnType<typeof setInterval> | null>(null);
  const walkEndTime = useRef<number | null>(null);

  useEffect(() => {
    setTriggerCallback((reason) => {
      void triggerSOS(reason);
    });
    return () => setTriggerCallback(() => { });
  }, []);

  useEffect(() => {
    let subscriber: Location.LocationSubscription | null = null;
    (async () => {
      try {
        const { status } = await Location.requestForegroundPermissionsAsync();
        if (status !== 'granted') {
          setErrorMsg('Permission denied. Please allow location access.');
          return;
        }
        subscriber = await Location.watchPositionAsync(
          { accuracy: Location.Accuracy.High, timeInterval: 3000, distanceInterval: 5 },
          (loc) => {
            setLocation(loc.coords);
          }
        );
      } catch {
        setErrorMsg('Unable to start GPS tracking. Enable device location services.');
      }
    })();
    return () => {
      subscriber?.remove();
      if (walkTimer.current) clearInterval(walkTimer.current);
    };
  }, []);

  const searchDestination = async () => {
    if (!destination.trim()) return;
    try {
      const res = await fetch(
        `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(destination)}&format=json&limit=5`,
        { headers: { 'User-Agent': 'AmiraApp/1.0' } }
      );
      const data = (await res.json()) as NominatimResult[];
      setSearchResults(data);
    } catch {
      Alert.alert('Error', 'Could not search location. Check internet.');
    }
  };

  const fetchRoute = async (dest: Coord) => {
    if (!location) return;
    try {
      const res = await fetch(
        `https://router.project-osrm.org/route/v1/foot/${location.longitude},${location.latitude};${dest.longitude},${dest.latitude}?overview=full&geometries=geojson`
      );
      const data = (await res.json()) as {
        routes?: {
          duration: number;
          geometry: { coordinates: number[][] };
        }[];
      };
      if (data.routes && data.routes.length > 0) {
        const coords = data.routes[0].geometry.coordinates.map((c) => ({
          latitude: c[1],
          longitude: c[0],
        }));
        setRouteCoords(coords);
        const mins = Math.ceil(data.routes[0].duration / 60);
        setTimerMinutes(String(mins + 5));
      }
    } catch {
      Alert.alert('Error', 'Could not calculate route.');
    }
  };

  const selectDestination = async (item: NominatimResult) => {
    const coord = { latitude: parseFloat(item.lat), longitude: parseFloat(item.lon) };
    setDestCoord(coord);
    setDestination(item.display_name.split(',')[0]);
    setSearchResults([]);
    await fetchRoute(coord);
    if (location) {
      mapRef.current?.fitToCoordinates([location, coord], {
        edgePadding: { top: 80, right: 40, bottom: 150, left: 40 },
        animated: true,
      });
    }
  };

  const startSafeWalk = () => {
    if (!destCoord) {
      Alert.alert('No Destination', 'Please search and select a destination first.');
      return;
    }
    const mins = parseInt(timerMinutes, 10);
    if (Number.isNaN(mins) || mins < 1) {
      Alert.alert('Invalid Time', 'Please enter a valid time in minutes.');
      return;
    }
    setShowWalkModal(false);
    setWalkActive(true);
    setSosTriggered(false);

    const endTime = Date.now() + mins * 60 * 1000;
    walkEndTime.current = endTime;
    setWalkSeconds(mins * 60);

    walkTimer.current = setInterval(() => {
      const remaining = Math.ceil(((walkEndTime.current ?? 0) - Date.now()) / 1000);
      if (remaining <= 0) {
        if (walkTimer.current) clearInterval(walkTimer.current);
        setWalkActive(false);
        setSosTriggered(true);
        setWalkSeconds(0);
        void triggerSOS('Safe Walk Expired');
      } else {
        setWalkSeconds(remaining);
      }
    }, 1000);
  };

  const imSafe = () => {
    if (walkTimer.current) clearInterval(walkTimer.current);
    setWalkActive(false);
    setSosTriggered(false);
    setWalkSeconds(0);
    Alert.alert('✅ Glad you are safe!', 'Safe Walk mode ended.');
  };

  const getGuardianNumbers = async (): Promise<string[]> => {
    try {
      const user = auth.currentUser;
      if (user) {
        const q = query(collection(db, 'guardians'), where('uid', '==', user.uid));
        const snap = await getDocs(q);
        if (!snap.empty) {
          return snap.docs
            .map((d) => d.data().phone as string)
            .filter(Boolean);
        }
      }
    } catch {
      // Fall back to cached guardians when offline
    }
    const cached = (await getGuardiansOffline()) as { phone?: string }[];
    return cached.map((g) => g.phone).filter((p): p is string => Boolean(p));
  };

  const shareLocation = async () => {
    if (!location) {
      Alert.alert('Error', 'Location not found yet.');
      return;
    }
    setSending(true);
    try {
      const numbers = await getGuardianNumbers();
      if (numbers.length === 0) {
        Alert.alert('No Guardians', 'Please add guardians in Profile tab first.');
        return;
      }
      const isAvailable = await SMS.isAvailableAsync();
      if (!isAvailable) {
        Alert.alert('Unavailable', 'SMS is not available on this device.');
        return;
      }
      const message = `🚨 EMERGENCY! I need help!\nMy location:\nhttps://maps.google.com/?q=${location.latitude},${location.longitude}\n- Sent from AMIRA app`;
      await SMS.sendSMSAsync(numbers, message);
      Alert.alert('✅ Sent!', `Location shared with ${numbers.length} guardian(s).`);
    } catch {
      Alert.alert('Error', 'Could not open SMS composer.');
    } finally {
      setSending(false);
    }
  };

  const fetchNearbyPlaces = async () => {
    if (!location) return;
    try {
      const { latitude, longitude } = location;
      const overpassQuery = `[out:json][timeout:25];(node["amenity"="police"](around:5000,${latitude},${longitude});node["amenity"="hospital"](around:5000,${latitude},${longitude}););out body 15;`;

      const servers = [
        'https://overpass-api.de/api/interpreter',
        'https://overpass.kumi.systems/api/interpreter',
        'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
      ];

      let data: OverpassResponse | null = null;

      for (const server of servers) {
        try {
          const controller = new AbortController();
          const timeout = setTimeout(() => controller.abort(), 8000);
          const res = await fetch(server, {
            method: 'POST',
            body: overpassQuery,
            signal: controller.signal,
          });
          clearTimeout(timeout);
          data = (await res.json()) as OverpassResponse;
          if (data?.elements) break;
        } catch {
          continue;
        }
      }

      if (!data?.elements) {
        Alert.alert('Error', 'Could not fetch nearby places. Try again.');
        return;
      }

      const fetched: Place[] = data.elements.map((el) => ({
        id: String(el.id),
        name:
          el.tags?.name ||
          (el.tags?.amenity === 'police' ? 'Police Station' : 'Hospital'),
        lat: el.lat,
        lon: el.lon,
        type: el.tags?.amenity === 'police' ? 'police' : 'hospital',
        phone: el.tags?.phone || el.tags?.['contact:phone'] || undefined,
      }));

      setPlaces(fetched);
      setShowPlacesModal(true);

      if (fetched.length === 0) {
        Alert.alert('No places found', 'No police stations or hospitals found within 5km.');
      }
    } catch {
      Alert.alert('Error', 'Could not fetch nearby places. Check internet.');
    }
  };

  const callEmergency = (number: string, name: string) => {
    Alert.alert(`Call ${name}`, `Are you sure you want to call ${number}?`, [
      { text: 'Cancel' },
      {
        text: 'Call Now 📞',
        style: 'destructive',
        onPress: () => void Linking.openURL(`tel:${number}`),
      },
    ]);
  };

  const goToMyLocation = () => {
    if (location && mapRef.current) {
      mapRef.current.animateToRegion(
        {
          latitude: location.latitude,
          longitude: location.longitude,
          latitudeDelta: 0.005,
          longitudeDelta: 0.005,
        },
        1000
      );
    }
  };

  const formatTime = (secs: number) => {
    const m = Math.floor(secs / 60);
    const s = secs % 60;
    return `${m}:${s < 10 ? '0' : ''}${s}`;
  };

  if (errorMsg) {
    return (
      <View style={styles.container}>
        <Text style={styles.error}>{errorMsg}</Text>
      </View>
    );
  }

  if (!location) {
    return (
      <View style={styles.container}>
        <ActivityIndicator size="large" color={theme.colors.brand} />
        <Text style={styles.sub}>Getting your live location...</Text>
      </View>
    );
  }

  const tileUrl =
    theme.mode === 'dark'
      ? 'https://basemaps.cartocdn.com/dark_all/{z}/{x}/{y}.png'
      : 'https://cartodb-basemaps-a.global.ssl.fastly.net/light_all/{z}/{x}/{y}.png';

  return (
    <View style={styles.mapContainer}>
      <MapView
        ref={mapRef}
        style={styles.map}
        showsUserLocation
        showsMyLocationButton={false}
        initialRegion={{
          latitude: location.latitude,
          longitude: location.longitude,
          latitudeDelta: 0.005,
          longitudeDelta: 0.005,
        }}
        mapType="none"
      >
        <UrlTile urlTemplate={tileUrl} maximumZ={19} flipY={false} />
        <Marker coordinate={location} title="You are here" pinColor={theme.colors.sos} />
        {destCoord && (
          <Marker
            coordinate={destCoord}
            title="Destination"
            pinColor={theme.colors.brandSecondary}
          />
        )}
        {routeCoords.length > 0 && (
          <Polyline
            coordinates={routeCoords}
            strokeColor={theme.colors.brand}
            strokeWidth={5}
          />
        )}
        {places.map((place) => (
          <Marker
            key={place.id}
            coordinate={{ latitude: place.lat, longitude: place.lon }}
            title={place.name}
            pinColor={
              place.type === 'police' ? theme.colors.brand : theme.colors.safe
            }
          />
        ))}
      </MapView>

      {/* Top Glass Live Status Pill */}
      <SafeAreaView style={styles.topFloatingWrap} edges={['top']} pointerEvents="box-none">
        <View style={styles.badge}>
          <View style={styles.liveDot} />
          <Text style={styles.badgeText}>LIVE GPS COMMAND</Text>
        </View>

        {walkActive && (
          <View style={styles.timerBox}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <Ionicons name="walk" size={20} color={theme.colors.brand} />
              <Text style={[styles.timerText, theme.typography.tabular]}>
                {formatTime(walkSeconds)}
              </Text>
            </View>
            <TouchableOpacity style={styles.safeBtn} onPress={imSafe}>
              <Ionicons name="checkmark-circle" size={16} color="#FFFFFF" />
              <Text style={styles.safeBtnText}>I&apos;m Safe!</Text>
            </TouchableOpacity>
          </View>
        )}

        {sosTriggered && (
          <View style={styles.sosBox}>
            <Text style={styles.sosText}>🚨 SOS Sent to Guardians!</Text>
            <View style={styles.callRow}>
              <TouchableOpacity
                style={styles.callBtn}
                onPress={() => callEmergency('100', 'Police')}
              >
                <Text style={styles.callBtnText}>Call Police 100</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.callBtn, { backgroundColor: theme.colors.safe }]}
                onPress={() => callEmergency('108', 'Ambulance')}
              >
                <Text style={styles.callBtnText}>Call 108</Text>
              </TouchableOpacity>
            </View>
            <TouchableOpacity
              onPress={() => setSosTriggered(false)}
              style={{ minHeight: 48, justifyContent: 'center' }}
            >
              <Text style={styles.dismissText}>I am safe, dismiss</Text>
            </TouchableOpacity>
          </View>
        )}
      </SafeAreaView>

      {/* My Location FAB */}
      <TouchableOpacity
        accessibilityLabel="Center on my location"
        style={styles.myLocationBtn}
        onPress={goToMyLocation}
      >
        <Ionicons name="locate" size={22} color={theme.colors.brand} />
      </TouchableOpacity>

      {/* Bottom Floating Glass Pill Bar */}
      <View style={styles.bottomBar}>
        <TouchableOpacity style={styles.smallBtn} onPress={fetchNearbyPlaces}>
          <Ionicons name="medkit-outline" size={16} color={theme.colors.safe} />
          <Text style={styles.smallBtnText}>Nearby</Text>
        </TouchableOpacity>
        {!walkActive && (
          <TouchableOpacity
            style={styles.smallBtn}
            onPress={() => setShowWalkModal(true)}
          >
            <Ionicons name="walk-outline" size={16} color={theme.colors.brand} />
            <Text style={styles.smallBtnText}>Safe Walk</Text>
          </TouchableOpacity>
        )}
        <TouchableOpacity
          style={styles.shareBtn}
          onPress={shareLocation}
          disabled={sending}
        >
          <Ionicons name="send" size={15} color="#FFFFFF" />
          <Text style={styles.shareBtnText}>{sending ? 'Sending...' : 'Share'}</Text>
        </TouchableOpacity>
      </View>

      {/* Safe Walk Modal */}
      <Modal visible={showWalkModal} transparent animationType="slide">
        <View style={styles.modalOverlay}>
          <View style={styles.modalBox}>
            <Text style={styles.modalTitle}>Safe Walk Setup</Text>

            <TextInput
              style={styles.modalInput}
              placeholder="Search destination..."
              placeholderTextColor={theme.colors.textMuted}
              value={destination}
              onChangeText={setDestination}
              onSubmitEditing={searchDestination}
              returnKeyType="search"
            />
            <TouchableOpacity style={styles.searchBtn} onPress={searchDestination}>
              <Ionicons name="search" size={16} color={theme.colors.text} />
              <Text style={styles.searchBtnText}>Search Destination</Text>
            </TouchableOpacity>

            {searchResults.map((item, i) => (
              <TouchableOpacity
                key={item.place_id ?? i}
                style={styles.resultItem}
                onPress={() => void selectDestination(item)}
              >
                <Ionicons name="location-outline" size={16} color={theme.colors.brand} />
                <Text style={styles.resultText} numberOfLines={2}>
                  {item.display_name}
                </Text>
              </TouchableOpacity>
            ))}

            {destCoord && (
              <>
                <Text style={styles.destSelected}>Destination: {destination}</Text>
                <Text style={styles.modalLabel}>Time limit (minutes):</Text>
                <TextInput
                  style={styles.modalInput}
                  value={timerMinutes}
                  onChangeText={setTimerMinutes}
                  keyboardType="numeric"
                  placeholderTextColor={theme.colors.textMuted}
                />
                <TouchableOpacity style={styles.startBtn} onPress={startSafeWalk}>
                  <Text style={styles.startBtnText}>Start Safe Walk</Text>
                </TouchableOpacity>
              </>
            )}

            <TouchableOpacity
              style={styles.cancelWrap}
              onPress={() => {
                setShowWalkModal(false);
                setSearchResults([]);
              }}
            >
              <Text style={styles.cancelText}>Cancel</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      {/* Nearby Places Modal */}
      <Modal visible={showPlacesModal} transparent animationType="slide">
        <View style={styles.modalOverlay}>
          <View style={styles.modalBox}>
            <View style={styles.modalHeaderRow}>
              <Text style={[styles.modalTitle, { marginBottom: 0 }]}>
                Nearby Safe Places
              </Text>
              <TouchableOpacity
                onPress={() => setShowPlacesModal(false)}
                style={styles.closeCircleBtn}
              >
                <Ionicons name="close" size={20} color="#FFFFFF" />
              </TouchableOpacity>
            </View>

            <Text style={styles.legendText}>
              Police Stations &amp; Hospitals within 5 km
            </Text>

            <View style={styles.callRow}>
              <TouchableOpacity
                style={styles.callBtn}
                onPress={() => callEmergency('100', 'Police')}
              >
                <Text style={styles.callBtnText}>Police 100</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.callBtn, { backgroundColor: theme.colors.safe }]}
                onPress={() => callEmergency('108', 'Ambulance')}
              >
                <Text style={styles.callBtnText}>Ambulance 108</Text>
              </TouchableOpacity>
            </View>

            <FlatList
              data={places}
              keyExtractor={(item) => item.id}
              style={{ maxHeight: 300, marginTop: 8 }}
              ListEmptyComponent={
                <Text style={styles.emptyPlaces}>No places found nearby.</Text>
              }
              renderItem={({ item }) => {
                const defaultPhone = item.type === 'police' ? '100' : '108';
                const phoneToCall = item.phone || defaultPhone;
                return (
                  <View style={styles.placeCard}>
                    <View
                      style={[
                        styles.poiBadge,
                        {
                          backgroundColor:
                            item.type === 'police'
                              ? theme.colors.brandSoft
                              : theme.colors.safeSoft,
                        },
                      ]}
                    >
                      <Ionicons
                        name={item.type === 'police' ? 'shield' : 'medkit'}
                        size={16}
                        color={
                          item.type === 'police'
                            ? theme.colors.brand
                            : theme.colors.safe
                        }
                      />
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.placeName}>{item.name}</Text>
                      <Text style={styles.placePhone}>{phoneToCall}</Text>
                    </View>
                    <TouchableOpacity
                      style={styles.callSmallBtn}
                      onPress={() => void Linking.openURL(`tel:${phoneToCall}`)}
                    >
                      <Ionicons name="call" size={14} color="#FFFFFF" />
                      <Text style={styles.callSmallText}>Call</Text>
                    </TouchableOpacity>
                  </View>
                );
              }}
            />

            <TouchableOpacity
              style={styles.closeFullBtn}
              onPress={() => setShowPlacesModal(false)}
            >
              <Text style={styles.closeFullText}>Close</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const createStyles = (theme: AppTheme) =>
  StyleSheet.create({
    container: {
      flex: 1,
      backgroundColor: theme.colors.background,
      alignItems: 'center',
      justifyContent: 'center',
    },
    mapContainer: { flex: 1, backgroundColor: theme.colors.background },
    map: { flex: 1, width: '100%' },
    sub: { color: theme.colors.textSecondary, marginTop: 12, fontSize: 15 },
    error: {
      color: theme.colors.sos,
      fontSize: 15,
      textAlign: 'center',
      padding: 20,
    },
    topFloatingWrap: {
      position: 'absolute',
      top: 0,
      left: 16,
      right: 16,
      alignItems: 'center',
      gap: 10,
    },
    badge: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      backgroundColor: theme.colors.glass,
      borderWidth: 1,
      borderColor: theme.colors.borderStrong,
      paddingHorizontal: 14,
      paddingVertical: 8,
      borderRadius: theme.radii.pill,
      marginTop: 6,
      ...theme.shadows.card,
    },
    liveDot: {
      width: 8,
      height: 8,
      borderRadius: 4,
      backgroundColor: theme.colors.sos,
    },
    badgeText: {
      color: theme.colors.text,
      fontSize: 11,
      fontWeight: '800',
      letterSpacing: 0.8,
    },
    myLocationBtn: {
      position: 'absolute',
      top: 118,
      right: 16,
      backgroundColor: theme.colors.glass,
      borderWidth: 1,
      borderColor: theme.colors.borderStrong,
      width: 48,
      height: 48,
      borderRadius: 24,
      alignItems: 'center',
      justifyContent: 'center',
      ...theme.shadows.card,
    },
    timerBox: {
      width: '100%',
      backgroundColor: theme.colors.glass,
      borderWidth: 1,
      borderColor: theme.statusColors.fallback.border,
      borderRadius: theme.radii.lg,
      paddingHorizontal: 14,
      paddingVertical: 10,
      alignItems: 'center',
      justifyContent: 'space-between',
      flexDirection: 'row',
      ...theme.shadows.card,
    },
    timerText: {
      color: theme.colors.text,
      fontSize: 20,
      fontWeight: '800',
    },
    safeBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      minHeight: 48,
      backgroundColor: theme.colors.safe,
      paddingHorizontal: 16,
      borderRadius: theme.radii.pill,
    },
    safeBtnText: { color: '#FFFFFF', fontWeight: '800', fontSize: 13 },
    sosBox: {
      width: '100%',
      backgroundColor: theme.colors.surfaceElevated,
      borderWidth: 1.5,
      borderColor: theme.colors.sos,
      borderRadius: theme.radii.lg,
      padding: 16,
      alignItems: 'center',
      ...theme.shadows.sosGlow,
    },
    sosText: {
      color: theme.colors.sos,
      fontSize: 16,
      fontWeight: '800',
      marginBottom: 12,
    },
    dismissText: {
      color: theme.colors.textSecondary,
      fontSize: 13,
      fontWeight: '600',
    },
    callRow: { flexDirection: 'row', gap: 10, marginBottom: 6 },
    callBtn: {
      flex: 1,
      minHeight: 48,
      backgroundColor: theme.colors.brandSecondary,
      paddingHorizontal: 14,
      borderRadius: theme.radii.md,
      alignItems: 'center',
      justifyContent: 'center',
    },
    callBtnText: { color: '#FFFFFF', fontWeight: '700', fontSize: 13 },
    bottomBar: {
      position: 'absolute',
      bottom: 24,
      left: 16,
      right: 16,
      flexDirection: 'row',
      justifyContent: 'center',
      gap: 10,
    },
    smallBtn: {
      flex: 1,
      minHeight: 48,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 6,
      backgroundColor: theme.colors.glass,
      borderWidth: 1,
      borderColor: theme.colors.borderStrong,
      paddingHorizontal: 14,
      borderRadius: theme.radii.pill,
      ...theme.shadows.card,
    },
    smallBtnText: { color: theme.colors.text, fontWeight: '700', fontSize: 13 },
    shareBtn: {
      flex: 1,
      minHeight: 48,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 6,
      backgroundColor: theme.colors.sos,
      paddingHorizontal: 14,
      borderRadius: theme.radii.pill,
      ...theme.shadows.sosGlow,
    },
    shareBtnText: { color: '#FFFFFF', fontWeight: '800', fontSize: 13 },
    modalOverlay: {
      flex: 1,
      backgroundColor: 'rgba(6, 8, 13, 0.78)',
      justifyContent: 'flex-end',
    },
    modalBox: {
      backgroundColor: theme.colors.surface,
      borderTopLeftRadius: theme.radii.xl,
      borderTopRightRadius: theme.radii.xl,
      borderTopWidth: 1,
      borderColor: theme.colors.borderStrong,
      padding: 20,
      maxHeight: '85%',
    },
    modalHeaderRow: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      marginBottom: 8,
    },
    closeCircleBtn: {
      width: 48,
      height: 48,
      borderRadius: 24,
      backgroundColor: theme.colors.sos,
      alignItems: 'center',
      justifyContent: 'center',
    },
    legendText: {
      color: theme.colors.textSecondary,
      marginBottom: 12,
      fontSize: 12,
    },
    modalTitle: {
      color: theme.colors.text,
      fontSize: 20,
      fontWeight: '800',
      marginBottom: 14,
    },
    modalInput: {
      backgroundColor: theme.colors.background,
      color: theme.colors.text,
      borderWidth: 1,
      borderColor: theme.colors.borderStrong,
      borderRadius: theme.radii.md,
      paddingHorizontal: 14,
      minHeight: 48,
      marginBottom: 10,
      fontSize: 14,
    },
    modalLabel: {
      color: theme.colors.textSecondary,
      fontSize: 13,
      fontWeight: '600',
      marginBottom: 6,
    },
    searchBtn: {
      minHeight: 48,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 8,
      backgroundColor: theme.colors.surfaceElevated,
      borderWidth: 1,
      borderColor: theme.colors.borderStrong,
      borderRadius: theme.radii.md,
      marginBottom: 10,
    },
    searchBtnText: { color: theme.colors.text, fontWeight: '700' },
    resultItem: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      backgroundColor: theme.colors.surfaceElevated,
      borderWidth: 1,
      borderColor: theme.colors.border,
      padding: 12,
      borderRadius: theme.radii.md,
      marginBottom: 6,
      minHeight: 48,
    },
    resultText: { color: theme.colors.text, fontSize: 13, flex: 1 },
    destSelected: {
      color: theme.colors.safe,
      fontSize: 13,
      fontWeight: '600',
      marginBottom: 12,
    },
    startBtn: {
      minHeight: 48,
      backgroundColor: theme.colors.brand,
      borderRadius: theme.radii.md,
      alignItems: 'center',
      justifyContent: 'center',
      marginBottom: 10,
    },
    startBtnText: { color: theme.colors.textInverse, fontWeight: '800', fontSize: 15 },
    cancelWrap: {
      minHeight: 48,
      alignItems: 'center',
      justifyContent: 'center',
    },
    cancelText: { color: theme.colors.textSecondary, fontWeight: '600' },
    emptyPlaces: {
      color: theme.colors.textMuted,
      textAlign: 'center',
      paddingVertical: 20,
    },
    placeCard: {
      backgroundColor: theme.colors.surfaceElevated,
      borderWidth: 1,
      borderColor: theme.colors.border,
      borderRadius: theme.radii.md,
      padding: 12,
      marginBottom: 8,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
    },
    poiBadge: {
      width: 36,
      height: 36,
      borderRadius: theme.radii.sm,
      alignItems: 'center',
      justifyContent: 'center',
    },
    placeName: { color: theme.colors.text, fontSize: 14, fontWeight: '700' },
    placePhone: { color: theme.colors.textSecondary, fontSize: 12, marginTop: 2 },
    callSmallBtn: {
      minHeight: 48,
      minWidth: 68,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 5,
      backgroundColor: theme.colors.safe,
      paddingHorizontal: 12,
      borderRadius: theme.radii.md,
    },
    callSmallText: { color: '#FFFFFF', fontSize: 12, fontWeight: '700' },
    closeFullBtn: {
      minHeight: 48,
      backgroundColor: theme.colors.surfaceElevated,
      borderWidth: 1,
      borderColor: theme.colors.borderStrong,
      borderRadius: theme.radii.md,
      alignItems: 'center',
      justifyContent: 'center',
      marginTop: 12,
    },
    closeFullText: { color: theme.colors.text, fontWeight: '700' },
  });
