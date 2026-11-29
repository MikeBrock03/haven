export interface TravelEstimate {
  originLabel: string;
  destinationLabel: string;
  distanceMiles: number;
  driveMinutes: number;
  walkMinutes: number;
  approx: boolean;
}

const NOMINATIM_HEADERS = {
  'User-Agent': 'HavenPersonalAssistant/1.0 (https://github.com/MikeBrock03/haven)',
  Accept: 'application/json',
};

const US_STATE_ABBR: Record<string, string> = {
  Alabama: 'AL', Alaska: 'AK', Arizona: 'AZ', Arkansas: 'AR', California: 'CA',
  Colorado: 'CO', Connecticut: 'CT', Delaware: 'DE', Florida: 'FL', Georgia: 'GA',
  Hawaii: 'HI', Idaho: 'ID', Illinois: 'IL', Indiana: 'IN', Iowa: 'IA',
  Kansas: 'KS', Kentucky: 'KY', Louisiana: 'LA', Maine: 'ME', Maryland: 'MD',
  Massachusetts: 'MA', Michigan: 'MI', Minnesota: 'MN', Mississippi: 'MS', Missouri: 'MO',
  Montana: 'MT', Nebraska: 'NE', Nevada: 'NV', 'New Hampshire': 'NH', 'New Jersey': 'NJ',
  'New Mexico': 'NM', 'New York': 'NY', 'North Carolina': 'NC', 'North Dakota': 'ND', Ohio: 'OH',
  Oklahoma: 'OK', Oregon: 'OR', Pennsylvania: 'PA', 'Rhode Island': 'RI', 'South Carolina': 'SC',
  'South Dakota': 'SD', Tennessee: 'TN', Texas: 'TX', Utah: 'UT', Vermont: 'VT',
  Virginia: 'VA', Washington: 'WA', 'West Virginia': 'WV', Wisconsin: 'WI', Wyoming: 'WY',
  'District of Columbia': 'DC',
};

function formatCompactPlace(address?: Record<string, string>, displayName?: string): string {
  if (address) {
    const hood = address.neighbourhood || address.suburb || address.quarter || address.borough || '';
    const city = address.city || address.town || address.village || address.municipality || address.county || '';
    const rawState = address.state || '';
    const state = US_STATE_ABBR[rawState] || rawState;
    const pieces = [hood, city, state].filter(Boolean);
    const deduped = pieces.filter((p, idx) => idx === 0 || p.toLowerCase() !== pieces[idx - 1].toLowerCase());
    if (deduped.length) return deduped.join(', ').slice(0, 80);
  }
  if (displayName) {
    return displayName
      .split(',')
      .slice(0, 3)
      .map((s) => s.trim())
      .filter(Boolean)
      .join(', ')
      .slice(0, 80);
  }
  return 'Current location';
}

export async function reverseGeocodeLocation(lat: number, lon: number): Promise<string> {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return 'Current location';
  try {
    const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${encodeURIComponent(
      lat.toFixed(5)
    )}&lon=${encodeURIComponent(lon.toFixed(5))}&zoom=14&addressdetails=1`;
    const res = await fetch(url, {
      headers: NOMINATIM_HEADERS,
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return 'Current location';
    const data = (await res.json()) as {
      display_name?: string;
      address?: Record<string, string>;
    };
    return formatCompactPlace(data.address, data.display_name);
  } catch {
    return 'Current location';
  }
}

async function geocodePlace(
  query: string,
  bias?: { lat: number; lon: number }
): Promise<{ lat: number; lon: number; label: string } | null> {
  const clean = query.trim().slice(0, 140);
  if (!clean) return null;

  const runSearch = async (bounded: boolean) => {
    const params = new URLSearchParams({
      format: 'jsonv2',
      q: clean,
      limit: '1',
      addressdetails: '1',
    });
    if (bias) {
      // ±0.35° (~24 miles) biases ambiguous street names like "525 Guerrero" cleanly to the user's metro area
      const delta = 0.35;
      params.set(
        'viewbox',
        `${(bias.lon - delta).toFixed(4)},${(bias.lat + delta).toFixed(4)},${(bias.lon + delta).toFixed(4)},${(
          bias.lat - delta
        ).toFixed(4)}`
      );
      if (bounded) params.set('bounded', '1');
    }
    const res = await fetch(`https://nominatim.openstreetmap.org/search?${params.toString()}`, {
      headers: NOMINATIM_HEADERS,
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return null;
    const rows = (await res.json()) as Array<{
      lat?: string;
      lon?: string;
      display_name?: string;
      address?: Record<string, string>;
    }>;
    const top = rows[0];
    if (!top?.lat || !top?.lon) return null;
    const lat = Number(top.lat);
    const lon = Number(top.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
    const rawHouse = (top.address?.house_number || '').trim();
    let cleanHouse = rawHouse;
    if (rawHouse.includes(';')) {
      const nums = rawHouse.split(';').map((s) => s.trim()).filter(Boolean);
      const userNum = clean.match(/\b\d{1,6}\b/)?.[0];
      cleanHouse = (userNum && nums.find((n) => n === userNum)) || nums[0] || rawHouse;
    }
    const road = [cleanHouse, top.address?.road].filter(Boolean).join(' ');
    const cityPart = formatCompactPlace(top.address, top.display_name);
    const label = road && !cityPart.toLowerCase().startsWith(road.toLowerCase()) ? `${road}, ${cityPart}` : cityPart;
    return { lat, lon, label: label.slice(0, 100) };
  };

  try {
    if (bias) {
      const localHit = await runSearch(true);
      if (localHit) return localHit;
    }
    return await runSearch(false);
  } catch {
    return null;
  }
}

function haversineMiles(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 3958.7613;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

async function queryOsrmDuration(
  profile: 'driving' | 'foot',
  oLat: number,
  oLon: number,
  dLat: number,
  dLon: number
): Promise<{ minutes: number; miles: number } | null> {
  try {
    const url = `https://router.project-osrm.org/route/v1/${profile}/${oLon.toFixed(5)},${oLat.toFixed(
      5
    )};${dLon.toFixed(5)},${dLat.toFixed(5)}?overview=false`;
    const res = await fetch(url, {
      headers: { 'User-Agent': NOMINATIM_HEADERS['User-Agent'] },
      signal: AbortSignal.timeout(4500),
    });
    if (!res.ok) return null;
    const json = (await res.json()) as {
      routes?: Array<{ duration?: number; distance?: number }>;
    };
    const route = json.routes?.[0];
    if (!route || typeof route.duration !== 'number' || typeof route.distance !== 'number') return null;
    return {
      minutes: Math.max(1, Math.round(route.duration / 60)),
      miles: Math.round((route.distance / 1609.344) * 10) / 10,
    };
  } catch {
    return null;
  }
}

export async function estimateTravelTime(
  origin: { lat?: number; lon?: number; label?: string; addressText?: string },
  destinationQuery: string
): Promise<TravelEstimate | null> {
  let oLat = origin.lat;
  let oLon = origin.lon;
  let originLabel = (origin.label || origin.addressText || '').trim();

  if (typeof oLat !== 'number' || typeof oLon !== 'number') {
    if (!origin.addressText?.trim()) return null;
    const geocodedOrigin = await geocodePlace(origin.addressText);
    if (!geocodedOrigin) return null;
    oLat = geocodedOrigin.lat;
    oLon = geocodedOrigin.lon;
    originLabel = originLabel || geocodedOrigin.label;
  }

  const dest = await geocodePlace(destinationQuery, { lat: oLat, lon: oLon });
  if (!dest) return null;

  const straightMiles = haversineMiles(oLat, oLon, dest.lat, dest.lon);
  // Check distance BEFORE calling OSRM so distant mismatches (>150 mi) skip the routing request completely
  if (straightMiles > 150) return null;

  const drive = await queryOsrmDuration('driving', oLat, oLon, dest.lat, dest.lon);

  const roadMiles = drive?.miles ?? Math.round(straightMiles * 1.25 * 10) / 10;
  // Add realistic ~30% urban traffic cushion to OSRM free-flow driving time
  const driveMinutes = drive
    ? Math.max(3, Math.round(drive.minutes * 1.3))
    : Math.max(3, Math.round((roadMiles / 18) * 60));
  // Public OSRM demo only hosts the driving graph (returns driving times on /foot), so compute realistic 3.0 mph walking time
  // anchored to roadMiles (prevents cutting straight across bays/rivers!)
  const walkMiles = Math.round(Math.max(straightMiles * 1.15, roadMiles * 0.92) * 10) / 10;
  const walkMinutes = Math.max(2, Math.round(walkMiles * 20));

  return {
    originLabel: originLabel || 'your current location',
    destinationLabel: dest.label,
    distanceMiles: roadMiles,
    driveMinutes,
    walkMinutes,
    approx: !drive,
  };
}
