import { Router, Response } from 'express';
import ngeohash from 'ngeohash';
import { z } from 'zod';
import { AuthedRequest, requireFirebaseAuth } from '../middleware/authGuard';
import { store } from '../services/redisClient';
import { SafeHavenPoi } from '../agents/types';

export const routingRouter = Router();

const OSRM_MIRRORS = [
  process.env.OSRM_BASE_URL ?? 'https://router.project-osrm.org',
  'https://routing.openstreetmap.de/routed-foot',
];

const OVERPASS_MIRRORS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
];

const GEOHASH_PRECISION = 6; // ~1.2 km x 0.6 km
const TILE_TTL_SEC = 24 * 60 * 60;
const ROUTE_CACHE_TTL_SEC = 5 * 60;

export interface SafetyPoi {
  id: string;
  name: string;
  lat: number;
  lng: number;
  type: 'police' | 'hospital';
  phone?: string;
}

interface GeoTileData {
  lamps: Array<{ lat: number; lng: number }>;
  commercialCount: number;
  emergencyPois: SafetyPoi[];
}

export interface ScoredRoute {
  id: string;
  label: 'SAFEST' | 'FASTEST' | 'ALTERNATE';
  safetyScore: number;
  durationSec: number;
  distanceMeters: number;
  coordinates: Array<{ latitude: number; longitude: number }>;
  factors: {
    lightingScore: number;
    emergencyProximityScore: number;
    mainRoadDensityScore: number;
    nightPenaltyApplied: boolean;
  };
  nearbyEmergencyCount: number;
}

const safeRouteSchema = z.object({
  origin: z.object({
    latitude: z.number().min(-90).max(90),
    longitude: z.number().min(-180).max(180),
  }),
  destination: z.object({
    latitude: z.number().min(-90).max(90),
    longitude: z.number().min(-180).max(180),
  }),
  profile: z.enum(['foot', 'driving']).default('foot'),
  localHour: z.number().int().min(0).max(23).optional(),
});

const nearbySchema = z.object({
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
});

export function haversineMeters(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number
): number {
  const R = 6371000;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

async function fetchJsonWithTimeout<T>(
  url: string,
  init: RequestInit,
  timeoutMs = 2500
): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...init, signal: controller.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return (await res.json()) as T;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchTileFromOverpass(gh6: string): Promise<GeoTileData> {
  const [minLat, minLon, maxLat, maxLon] = ngeohash.decode_bbox(gh6);
  const bbox = `${minLat},${minLon},${maxLat},${maxLon}`;

  const query = `
    [out:json][timeout:10];
    (
      node["highway"="street_lamp"](${bbox});
      way["lit"="yes"](${bbox});
      node["amenity"~"police|hospital"](${bbox});
      way["amenity"~"police|hospital"](${bbox});
      node["shop"](${bbox});
    );
    out center 160;
  `;

  for (const mirror of OVERPASS_MIRRORS) {
    try {
      const data = await fetchJsonWithTimeout<{
        elements?: Array<{
          id: number;
          lat?: number;
          lon?: number;
          center?: { lat: number; lon: number };
          tags?: Record<string, string>;
        }>;
      }>(mirror, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain' },
        body: query,
      });

      const tile: GeoTileData = { lamps: [], commercialCount: 0, emergencyPois: [] };
      for (const el of data.elements ?? []) {
        const lat = el.lat ?? el.center?.lat;
        const lng = el.lon ?? el.center?.lon;
        if (lat === undefined || lng === undefined) continue;
        const tags = el.tags ?? {};

        if (tags.highway === 'street_lamp' || tags.lit === 'yes') {
          tile.lamps.push({ lat, lng });
        } else if (tags.amenity === 'police' || tags.amenity === 'hospital') {
          tile.emergencyPois.push({
            id: String(el.id),
            name:
              tags.name ??
              (tags.amenity === 'police' ? 'Police Station' : 'Hospital / Clinic'),
            lat,
            lng,
            type: tags.amenity,
            phone: tags.phone ?? tags['contact:phone'],
          });
        } else if (tags.shop) {
          tile.commercialCount += 1;
        }
      }
      return tile;
    } catch {
      // Try next Overpass mirror
    }
  }

  return { lamps: [], commercialCount: 0, emergencyPois: [] };
}

async function getTilesCached(geohashes: string[]): Promise<Map<string, GeoTileData>> {
  const unique = Array.from(new Set(geohashes)).slice(0, 18);
  const result = new Map<string, GeoTileData>();
  if (unique.length === 0) return result;

  const keys = unique.map((g) => `geo:safety:v1:${g}`);
  const cachedValues = await store.mget(keys);

  const misses: string[] = [];
  unique.forEach((gh, i) => {
    const raw = cachedValues[i];
    if (raw) {
      result.set(gh, JSON.parse(raw) as GeoTileData);
    } else {
      misses.push(gh);
    }
  });

  if (misses.length > 0) {
    const fetched = await Promise.all(
      misses.map(async (gh) => ({ gh, tile: await fetchTileFromOverpass(gh) }))
    );
    await Promise.all(
      fetched.map(async ({ gh, tile }) => {
        result.set(gh, tile);
        await store.set(`geo:safety:v1:${gh}`, JSON.stringify(tile), TILE_TTL_SEC);
      })
    );
  }

  return result;
}

/**
 * Shared geohash-cached emergency POI tool invoked by both /v1/routing/nearby-places
 * and the autonomous DispatchAgent (`lookup_nearest_safe_havens`).
 */
export async function findNearestEmergencyPois(
  latitude: number,
  longitude: number,
  limit = 6
): Promise<{ pois: SafeHavenPoi[]; cacheSource: 'geohash_cache_or_overpass' | 'emergency_fallback' }> {
  try {
    const centerHash = ngeohash.encode(latitude, longitude, GEOHASH_PRECISION);
    const neighbors = ngeohash.neighbors(centerHash);
    const tiles = await getTilesCached([centerHash, ...neighbors]);

    const seen = new Map<string, SafetyPoi>();
    for (const tile of tiles.values()) {
      for (const poi of tile.emergencyPois) {
        seen.set(poi.id, poi);
      }
    }

    const pois: SafeHavenPoi[] = Array.from(seen.values())
      .map((p) => ({
        id: p.id,
        name: p.name,
        type: p.type,
        lat: p.lat,
        lng: p.lng,
        distanceMeters: Math.round(haversineMeters(latitude, longitude, p.lat, p.lng)),
        phone: p.phone ?? (p.type === 'police' ? '112' : '108'),
      }))
      .sort((a, b) => a.distanceMeters - b.distanceMeters)
      .slice(0, limit);

    if (pois.length > 0) {
      return { pois, cacheSource: 'geohash_cache_or_overpass' };
    }
  } catch {
    // Fall through to national emergency helpline fallback
  }

  return {
    pois: [
      {
        id: 'fallback_112',
        name: 'Emergency Police Control Room (112)',
        type: 'police',
        lat: latitude,
        lng: longitude,
        distanceMeters: 0,
        phone: '112',
      },
      {
        id: 'fallback_108',
        name: 'Emergency Medical Dispatch (108)',
        type: 'hospital',
        lat: latitude,
        lng: longitude,
        distanceMeters: 0,
        phone: '108',
      },
    ],
    cacheSource: 'emergency_fallback',
  };
}

function sampleRoutePoints(
  coords: Array<[number, number]>,
  intervalMeters = 120
): Array<{ lat: number; lng: number }> {
  if (coords.length === 0) return [];
  const sampled: Array<{ lat: number; lng: number }> = [
    { lat: coords[0][1], lng: coords[0][0] },
  ];
  let acc = 0;

  for (let i = 1; i < coords.length; i++) {
    const prev = coords[i - 1];
    const curr = coords[i];
    acc += haversineMeters(prev[1], prev[0], curr[1], curr[0]);
    if (acc >= intervalMeters || i === coords.length - 1) {
      sampled.push({ lat: curr[1], lng: curr[0] });
      acc = 0;
    }
  }
  return sampled;
}

interface OsrmRoute {
  duration: number;
  distance: number;
  geometry: { coordinates: Array<[number, number]> };
  legs?: Array<{
    steps?: Array<{ name?: string; distance: number }>;
  }>;
}

function scoreCandidateRoute(
  route: OsrmRoute,
  index: number,
  tiles: Map<string, GeoTileData>,
  isNight: boolean
): { scored: ScoredRoute; pois: SafetyPoi[] } {
  const samples = sampleRoutePoints(route.geometry.coordinates, 120);
  const allLamps: Array<{ lat: number; lng: number }> = [];
  const poiMap = new Map<string, SafetyPoi>();
  let totalCommercial = 0;

  const touchedHashes = new Set(
    samples.map((p) => ngeohash.encode(p.lat, p.lng, GEOHASH_PRECISION))
  );
  for (const gh of touchedHashes) {
    const tile = tiles.get(gh);
    if (!tile) continue;
    allLamps.push(...tile.lamps);
    totalCommercial += tile.commercialCount;
    for (const poi of tile.emergencyPois) {
      poiMap.set(poi.id, poi);
    }
  }

  const pois = Array.from(poiMap.values());

  let litSamples = 0;
  let emergencyCoveredSamples = 0;
  for (const pt of samples) {
    if (allLamps.some((l) => haversineMeters(pt.lat, pt.lng, l.lat, l.lng) <= 110)) {
      litSamples += 1;
    }
    if (pois.some((p) => haversineMeters(pt.lat, pt.lng, p.lat, p.lng) <= 650)) {
      emergencyCoveredSamples += 1;
    }
  }

  const sampleCount = Math.max(1, samples.length);
  const lightingScore = Math.round((litSamples / sampleCount) * 100);
  const emergencyProximityScore = Math.round((emergencyCoveredSamples / sampleCount) * 100);

  const steps = route.legs?.flatMap((l) => l.steps ?? []) ?? [];
  const namedDist = steps
    .filter((s) => s.name && s.name.trim().length > 0)
    .reduce((sum, s) => sum + s.distance, 0);
  const namedRatio = route.distance > 0 ? Math.min(1, namedDist / route.distance) : 0.6;
  const shopDensityBoost = Math.min(1, totalCommercial / Math.max(8, touchedHashes.size * 6));
  const mainRoadDensityScore = Math.round((namedRatio * 0.65 + shopDensityBoost * 0.35) * 100);

  const rawScore = isNight
    ? 0.4 * lightingScore + 0.35 * emergencyProximityScore + 0.25 * mainRoadDensityScore
    : 0.22 * lightingScore + 0.38 * emergencyProximityScore + 0.4 * mainRoadDensityScore;

  const nightPenalty = isNight && lightingScore < 25 ? 10 : 0;
  const safetyScore = Math.max(15, Math.min(99, Math.round(rawScore - nightPenalty)));

  return {
    scored: {
      id: `route_${index}`,
      label: 'ALTERNATE',
      safetyScore,
      durationSec: Math.round(route.duration),
      distanceMeters: Math.round(route.distance),
      coordinates: route.geometry.coordinates.map(([lng, lat]) => ({
        latitude: lat,
        longitude: lng,
      })),
      factors: {
        lightingScore,
        emergencyProximityScore,
        mainRoadDensityScore,
        nightPenaltyApplied: nightPenalty > 0,
      },
      nearbyEmergencyCount: pois.length,
    },
    pois,
  };
}

routingRouter.post(
  '/safe-routes',
  requireFirebaseAuth,
  async (req: AuthedRequest, res: Response) => {
    const parsed = safeRouteSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid route request', details: parsed.error.flatten() });
      return;
    }

    const { origin, destination, profile, localHour } = parsed.data;
    const hour = localHour ?? new Date().getHours();
    const isNight = hour >= 20 || hour < 6;

    const cacheKey = `route_cache:v1:${profile}:${isNight ? 'N' : 'D'}:${ngeohash.encode(
      origin.latitude,
      origin.longitude,
      7
    )}:${ngeohash.encode(destination.latitude, destination.longitude, 7)}`;

    const cached = await store.get(cacheKey);
    if (cached) {
      res.json(JSON.parse(cached));
      return;
    }

    let osrmRoutes: OsrmRoute[] = [];
    for (const base of OSRM_MIRRORS) {
      try {
        const url =
          `${base}/route/v1/${profile}/` +
          `${origin.longitude},${origin.latitude};${destination.longitude},${destination.latitude}` +
          `?alternatives=3&steps=true&overview=full&geometries=geojson`;
        const data = await fetchJsonWithTimeout<{ routes?: OsrmRoute[] }>(url, { method: 'GET' });
        if (data.routes && data.routes.length > 0) {
          osrmRoutes = data.routes;
          break;
        }
      } catch {
        // Fallback mirror
      }
    }

    if (osrmRoutes.length === 0) {
      res.status(502).json({ error: 'Routing providers temporarily unavailable' });
      return;
    }

    const allHashes = new Set<string>();
    for (const r of osrmRoutes) {
      for (const pt of sampleRoutePoints(r.geometry.coordinates, 180)) {
        allHashes.add(ngeohash.encode(pt.lat, pt.lng, GEOHASH_PRECISION));
      }
    }

    const tiles = await getTilesCached(Array.from(allHashes));
    const evaluated = osrmRoutes.map((r, i) => scoreCandidateRoute(r, i, tiles, isNight));

    const routes = evaluated.map((e) => e.scored);
    const mergedPois = new Map<string, SafetyPoi>();
    for (const e of evaluated) {
      for (const p of e.pois) mergedPois.set(p.id, p);
    }

    let safestIdx = 0;
    let fastestIdx = 0;
    routes.forEach((r, i) => {
      if (r.safetyScore > routes[safestIdx].safetyScore) safestIdx = i;
      if (r.durationSec < routes[fastestIdx].durationSec) fastestIdx = i;
    });

    routes[fastestIdx].label = 'FASTEST';
    routes[safestIdx].label = 'SAFEST';
    routes.sort((a, b) => b.safetyScore - a.safetyScore);

    const payload = {
      isNight,
      routes,
      nearbyPlaces: Array.from(mergedPois.values()).slice(0, 20),
    };

    await store.set(cacheKey, JSON.stringify(payload), ROUTE_CACHE_TTL_SEC);
    res.json(payload);
  }
);

routingRouter.post(
  '/nearby-places',
  requireFirebaseAuth,
  async (req: AuthedRequest, res: Response) => {
    const parsed = nearbySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid coordinates' });
      return;
    }

    const { latitude, longitude } = parsed.data;
    const { pois } = await findNearestEmergencyPois(latitude, longitude, 15);
    res.json({ places: pois });
  }
);
