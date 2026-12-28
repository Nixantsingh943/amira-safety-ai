import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
import { WebView, WebViewMessageEvent } from 'react-native-webview';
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

const DEFAULT_REGION = {
  latitude: 28.6139,
  longitude: 77.209,
  latitudeDelta: 0.05,
  longitudeDelta: 0.05,
};

const CARTO_DARK_TILE_URL = 'https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}.png?key=cb1_5we8_1_ef0d701bf11fa14481b5445c';
const CARTO_VOYAGER_TILE_URL = 'https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}.png?key=cb1_5we8_1_ef0d701bf11fa14481b5445c';

function buildLeafletHtml(tileUrl: string, backgroundHex: string, isDark: boolean): string {
  const safeBg = backgroundHex;
  const attrBg = isDark ? 'rgba(17, 24, 39, 0.78)' : 'rgba(255, 255, 255, 0.86)';
  const attrColor = isDark ? '#94A3B8' : '#475569';

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no" />
  <link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css" />
  <script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"></script>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    html, body, #map {
      width: 100%;
      height: 100%;
      background: ${safeBg};
      overflow: hidden;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    }
    .leaflet-bottom.leaflet-right {
      bottom: 78px;
      right: 10px;
    }
    .leaflet-control-attribution {
      background: ${attrBg} !important;
      color: ${attrColor} !important;
      border-radius: 6px;
      padding: 2px 6px !important;
      font-size: 10px !important;
      backdrop-filter: blur(6px);
    }
    .leaflet-control-attribution a {
      color: #06B6D4 !important;
      text-decoration: none;
    }
    .amira-user-wrap {
      position: relative;
      width: 28px;
      height: 28px;
    }
    .amira-user-pulse {
      position: absolute;
      inset: 0;
      border-radius: 50%;
      background: rgba(239, 68, 68, 0.35);
      animation: amiraPulse 1.8s ease-out infinite;
    }
    .amira-user-dot {
      position: absolute;
      top: 7px;
      left: 7px;
      width: 14px;
      height: 14px;
      border-radius: 50%;
      background: #EF4444;
      border: 2.5px solid #FFFFFF;
      box-shadow: 0 0 10px rgba(239, 68, 68, 0.8);
    }
    @keyframes amiraPulse {
      0% { transform: scale(0.75); opacity: 0.9; }
      100% { transform: scale(1.9); opacity: 0; }
    }
    .amira-dest-pin {
      width: 18px;
      height: 18px;
      border-radius: 50%;
      background: #F59E0B;
      border: 3px solid #FFFFFF;
      box-shadow: 0 2px 10px rgba(245, 158, 11, 0.75);
    }
  </style>
</head>
<body>
  <div id="map"></div>
  <script>
    (function () {
      var map = L.map('map', {
        zoomControl: false,
        attributionControl: true
      }).setView([${DEFAULT_REGION.latitude}, ${DEFAULT_REGION.longitude}], 13);

      var tileLayer = L.tileLayer('${tileUrl}', {
        attribution: '&copy; OpenStreetMap contributors &copy; CARTO',
        subdomains: 'abcd',
        maxNativeZoom: 18,
        maxZoom: 20
      });

      tileLayer.on('tileerror', function (ev) {
        if (window.ReactNativeWebView) {
          window.ReactNativeWebView.postMessage(JSON.stringify({
            type: 'tileerror',
            url: ev && ev.tile ? ev.tile.src : 'unknown'
          }));
        }
      });

      tileLayer.addTo(map);

      var userMarker = null;
      var destMarker = null;
      var routeLayer = null;
      var placesLayer = L.layerGroup().addTo(map);
      var centeredOnce = false;
      var lastRouteKey = '';

      var userIcon = L.divIcon({
        className: '',
        html: '<div class="amira-user-wrap"><div class="amira-user-pulse"></div><div class="amira-user-dot"></div></div>',
        iconSize: [28, 28],
        iconAnchor: [14, 14]
      });

      var destIcon = L.divIcon({
        className: '',
        html: '<div class="amira-dest-pin"></div>',
        iconSize: [18, 18],
        iconAnchor: [9, 9]
      });

      window.amiraMap = {
        focusUser: function (lat, lng) {
          if (typeof lat === 'number' && typeof lng === 'number') {
            map.setView([lat, lng], 16, { animate: true });
          } else if (userMarker) {
            map.setView(userMarker.getLatLng(), 16, { animate: true });
          }
        },
        sync: function (state) {
          if (!state) return;

          if (state.userLocation) {
            var uLatLng = [state.userLocation.latitude, state.userLocation.longitude];
            if (!userMarker) {
              userMarker = L.marker(uLatLng, { icon: userIcon, zIndexOffset: 500 })
                .bindPopup('You are here')
                .addTo(map);
            } else {
              userMarker.setLatLng(uLatLng);
            }
            if (!centeredOnce && !state.destCoord && (!state.routeLatLngs || state.routeLatLngs.length === 0)) {
              centeredOnce = true;
              map.setView(uLatLng, 15, { animate: true });
            }
          }

          if (state.destCoord) {
            var dLatLng = [state.destCoord.latitude, state.destCoord.longitude];
            if (!destMarker) {
              destMarker = L.marker(dLatLng, { icon: destIcon, zIndexOffset: 450 })
                .bindPopup(state.destLabel || 'Destination')
                .addTo(map);
            } else {
              destMarker.setLatLng(dLatLng).setPopupContent(state.destLabel || 'Destination');
            }
          } else if (destMarker) {
            map.removeLayer(destMarker);
            destMarker = null;
          }

          var routePts = Array.isArray(state.routeLatLngs) ? state.routeLatLngs : [];
          if (routeLayer) {
            map.removeLayer(routeLayer);
            routeLayer = null;
          }
          if (routePts.length > 0) {
            routeLayer = L.polyline(routePts, {
              color: '#06B6D4',
              weight: 5,
              opacity: 0.9,
              lineCap: 'round',
              lineJoin: 'round'
            }).addTo(map);
          }

          placesLayer.clearLayers();
          if (Array.isArray(state.places)) {
            state.places.forEach(function (p) {
              var color = p.type === 'police' ? '#06B6D4' : '#10B981';
              var marker = L.circleMarker([p.lat, p.lon], {
                radius: 8,
                color: '#FFFFFF',
                weight: 2,
                fillColor: color,
                fillOpacity: 0.95
              });
              marker.bindPopup('<b>' + String(p.name || '') + '</b>' + (p.phone ? '<br/>' + String(p.phone) : ''));
              marker.addTo(placesLayer);
            });
          }

          var routeKey = (state.destCoord ? state.destCoord.latitude + ',' + state.destCoord.longitude : '') + '|' + routePts.length;
          if (routeKey !== '|' && routeKey !== lastRouteKey) {
            lastRouteKey = routeKey;
            var boundPts = [];
            if (state.userLocation) {
              boundPts.push([state.userLocation.latitude, state.userLocation.longitude]);
            }
            if (state.destCoord) {
              boundPts.push([state.destCoord.latitude, state.destCoord.longitude]);
            }
            routePts.forEach(function (pt) { boundPts.push(pt); });
            if (boundPts.length >= 2) {
              map.fitBounds(L.latLngBounds(boundPts), {
                paddingTopLeft: [48, 110],
                paddingBottomRight: [48, 120],
                maxZoom: 16,
                animate: true
              });
            } else if (boundPts.length === 1) {
              map.setView(boundPts[0], 15, { animate: true });
            }
          }
        }
      };

      if (window.ReactNativeWebView) {
        window.ReactNativeWebView.postMessage(JSON.stringify({ type: 'ready' }));
      }
    })();
  </script>
</body>
</html>`;
}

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

  const webViewRef = useRef<WebView>(null);
  const webViewReady = useRef(false);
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
    const updateUserCoord = (coords: Coord) => {
      setLocation(coords);
    };

    (async () => {
      try {
        const { status } = await Location.requestForegroundPermissionsAsync();
        if (status !== 'granted') {
          console.warn('[AMIRA Map] Location permission denied:', status);
          setErrorMsg('Permission denied. Please allow location access.');
          return;
        }
        const cached = await Location.getLastKnownPositionAsync();
        if (cached?.coords) {
          updateUserCoord({
            latitude: cached.coords.latitude,
            longitude: cached.coords.longitude,
          });
        }
        subscriber = await Location.watchPositionAsync(
          { accuracy: Location.Accuracy.High, timeInterval: 3000, distanceInterval: 5 },
          (loc) => {
            updateUserCoord({
              latitude: loc.coords.latitude,
              longitude: loc.coords.longitude,
            });
          }
        );
      } catch (err) {
        console.error('[AMIRA Map] Location watch error:', err);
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
        `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(destination.trim())}&format=json&limit=5`,
        { headers: { 'User-Agent': 'AmiraApp/1.0' } }
      );
      if (!res.ok) {
        console.error('[AMIRA Map] Nominatim search failed:', res.status);
        Alert.alert('Search Error', 'Destination search service returned an error.');
        return;
      }
      const data = (await res.json()) as NominatimResult[];
      setSearchResults(data);
      if (data.length === 0) {
        Alert.alert('No Results', 'No matching locations found. Try a more specific name.');
      }
    } catch (err) {
      console.error('[AMIRA Map] Nominatim search error:', err);
      Alert.alert('Error', 'Could not search location. Check internet.');
    }
  };

  const fetchRoute = async (dest: Coord) => {
    if (!location) {
      console.warn('[AMIRA Map] Cannot fetch OSRM route yet: user location not resolved.');
      return;
    }
    const url = `https://router.project-osrm.org/route/v1/foot/${location.longitude},${location.latitude};${dest.longitude},${dest.latitude}?overview=full&geometries=geojson`;
    try {
      const res = await fetch(url);
      if (!res.ok) {
        console.error('[AMIRA Map] OSRM route HTTP error:', res.status);
        Alert.alert('Route Error', 'Could not calculate walking route.');
        return;
      }
      const data = (await res.json()) as {
        code?: string;
        routes?: {
          duration: number;
          geometry: { coordinates: [number, number][] };
        }[];
      };
      if (data.routes && data.routes.length > 0) {
        // OSRM GeoJSON returns [longitude, latitude]; convert to { latitude, longitude }
        const coords = data.routes[0].geometry.coordinates.map(([lon, lat]) => ({
          latitude: lat,
          longitude: lon,
        }));
        console.log(
          `[AMIRA Map] OSRM route ready: ${coords.length} points, ~${Math.ceil(data.routes[0].duration / 60)} min`
        );
        setRouteCoords(coords);
        const mins = Math.ceil(data.routes[0].duration / 60);
        setTimerMinutes(String(mins + 5));
      } else {
        console.warn('[AMIRA Map] OSRM returned no routes:', data.code);
        setRouteCoords([location, dest]);
      }
    } catch (err) {
      console.error('[AMIRA Map] OSRM route fetch error:', err);
      Alert.alert('Error', 'Could not calculate route.');
    }
  };

  const selectDestination = async (item: NominatimResult) => {
    const coord = { latitude: parseFloat(item.lat), longitude: parseFloat(item.lon) };
    if (Number.isNaN(coord.latitude) || Number.isNaN(coord.longitude)) {
      console.error('[AMIRA Map] Invalid destination coordinates:', item);
      return;
    }
    setDestCoord(coord);
    setDestination(item.display_name.split(',')[0]);
    setSearchResults([]);
    await fetchRoute(coord);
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
    if (location) {
      webViewRef.current?.injectJavaScript(
        `window.amiraMap && window.amiraMap.focusUser(${location.latitude}, ${location.longitude}); true;`
      );
    } else {
      webViewRef.current?.injectJavaScript(
        `window.amiraMap && window.amiraMap.focusUser(); true;`
      );
    }
  };

  const syncMapState = useCallback(() => {
    if (!webViewReady.current) return;
    // Convert { latitude, longitude } objects to Leaflet [latitude, longitude] tuples
    const routeLatLngs = routeCoords.map((pt) => [pt.latitude, pt.longitude] as [number, number]);
    const payload = JSON.stringify({
      userLocation: location,
      destCoord,
      destLabel: destination || 'Destination',
      routeLatLngs,
      places,
    });
    webViewRef.current?.injectJavaScript(
      `window.amiraMap && window.amiraMap.sync(${payload}); true;`
    );
  }, [destCoord, destination, location, places, routeCoords]);

  useEffect(() => {
    syncMapState();
  }, [syncMapState]);

  const handleWebViewMessage = (event: WebViewMessageEvent) => {
    try {
      const msg = JSON.parse(event.nativeEvent.data) as { type?: string; url?: string };
      if (msg.type === 'ready') {
        console.log('[AMIRA Map] Leaflet WebView ready (CARTO tiles)');
        webViewReady.current = true;
        syncMapState();
      } else if (msg.type === 'tileerror') {
        console.warn('[AMIRA Map] CARTO tile error:', msg.url);
      }
    } catch {
      // Ignore unrelated messages
    }
  };

  const formatTime = (secs: number) => {
    const m = Math.floor(secs / 60);
    const s = secs % 60;
    return `${m}:${s < 10 ? '0' : ''}${s}`;
  };

  const isDark = theme.mode === 'dark';
  const tileUrl = isDark ? CARTO_DARK_TILE_URL : CARTO_VOYAGER_TILE_URL;
  const leafletHtml = useMemo(
    () => buildLeafletHtml(tileUrl, theme.colors.background, isDark),
    [isDark, theme.colors.background, tileUrl]
  );

  if (errorMsg) {
    return (
      <View style={styles.container}>
        <Text style={styles.error}>{errorMsg}</Text>
      </View>
    );
  }

  return (
    <View style={styles.mapContainer}>
      <WebView
        ref={webViewRef}
        style={styles.map}
        originWhitelist={['*']}
        source={{ html: leafletHtml }}
        javaScriptEnabled={true}
        domStorageEnabled={true}
        mixedContentMode="always"
        onMessage={handleWebViewMessage}
        onLoadEnd={() => {
          webViewReady.current = true;
          syncMapState();
        }}
        onError={(syntheticEvent) => {
          console.error('[AMIRA Map] WebView error:', syntheticEvent.nativeEvent);
        }}
      />

      {/* Top Glass Live Status Pill */}
      <SafeAreaView style={styles.topFloatingWrap} edges={['top']} pointerEvents="box-none">
        <View style={styles.badge}>
          {location ? (
            <View style={styles.liveDot} />
          ) : (
            <ActivityIndicator size="small" color={theme.colors.brand} />
          )}
          <Text style={styles.badgeText}>
            {location ? 'LIVE GPS COMMAND' : 'LOCATING GPS...'}
          </Text>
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
    mapContainer: {
      flex: 1,
      width: '100%',
      height: '100%',
      backgroundColor: theme.colors.background,
    },
    map: {
      ...StyleSheet.absoluteFillObject,
      width: '100%',
      height: '100%',
    },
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
    attributionPill: {
      position: 'absolute',
      bottom: 80,
      right: 16,
      backgroundColor: theme.colors.glass,
      borderWidth: 1,
      borderColor: theme.colors.border,
      paddingHorizontal: 8,
      paddingVertical: 3,
      borderRadius: theme.radii.sm,
    },
    attributionText: {
      color: theme.colors.textMuted,
      fontSize: 10,
      fontWeight: '500',
    },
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
