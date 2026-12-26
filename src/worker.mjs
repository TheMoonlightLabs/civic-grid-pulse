const VERSION = "1.1.0";
const MAX_BODY_BYTES = 65536; // 64 KiB

export const GRID_HUBS = [
  { id: "nyc", name: "New York (NYISO)", lat: 40.71, lon: -74.01 },
  { id: "austin", name: "Austin (ERCOT)", lat: 30.27, lon: -97.74 },
  { id: "sf", name: "San Francisco (CAISO)", lat: 37.77, lon: -122.42 },
  { id: "chicago", name: "Chicago (PJM)", lat: 41.88, lon: -87.63 },
  { id: "london", name: "London (UK Grid)", lat: 51.51, lon: -0.13 },
  { id: "tokyo", name: "Tokyo (TEPCO)", lat: 35.68, lon: 139.69 }
];

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, X-Payment, Authorization",
  "Cache-Control": "no-store"
};

function jsonResponse(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...CORS_HEADERS,
      ...extraHeaders
    }
  });
}

async function sha256Hex(text) {
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export function computeRenewableShare(generationmix = []) {
  const renewables = new Set(["wind", "solar", "hydro", "biomass"]);
  let total = 0;
  for (const item of generationmix) {
    if (item && renewables.has(item.fuel) && typeof item.perc === "number") {
      total += item.perc;
    }
  }
  return Math.round(total * 10) / 10;
}

export function computeGridStressScore(intensityActual, renewableShare) {
  const carbon = typeof intensityActual === "number" ? intensityActual : 150;
  const carbonComponent = Math.min(60, Math.max(0, (carbon / 400) * 60));
  const nonRenewableComponent = Math.min(40, Math.max(0, ((100 - renewableShare) / 100) * 40));
  return Math.round(carbonComponent + nonRenewableComponent);
}

export function computeSolarWindIndex(windKmh, radiationWm2) {
  const windScore = Math.min(50, Math.max(0, (Number(windKmh || 0) / 40) * 50));
  const solarScore = Math.min(50, Math.max(0, (Number(radiationWm2 || 0) / 800) * 50));
  return Math.round((windScore + solarScore) * 10) / 10;
}

async function fetchJson(url, fetchImpl = fetch) {
  const res = await fetchImpl(url, {
    headers: { "Accept": "application/json", "User-Agent": "civic-grid-pulse/1.0.0" }
  });
  if (!res.ok) {
    throw new Error(`Upstream ${url} returned HTTP ${res.status}`);
  }
  return res.json();
}

export function buildOpenApiSpec(origin) {
  return {
    openapi: "3.1.0",
    info: {
      title: "Civic Grid & Climate Pulse API",
      version: VERSION,
      description: "Cross-verifies real-time public climate, solar/wind, and grid carbon-intensity datasets."
    },
    servers: [{ url: origin }],
    paths: {
      "/health": {
        get: { summary: "Service health check", responses: { "200": { description: "OK" } } }
      },
      "/api/grid/pulse": {
        get: {
          summary: "Live UK National Grid Carbon Intensity & Generation Mix with SHA-256 provenance",
          responses: { "200": { description: "Grid pulse snapshot" } }
        }
      },
      "/api/grid/regions": {
        get: {
          summary: "Live UK National Grid regional carbon intensity ranked cleanest-first",
          responses: { "200": { description: "Regional carbon intensity snapshot" } }
        }
      },
      "/api/climate/hubs": {
        get: {
          summary: "Live Open-Meteo climate & solar/wind potential across 6 global grid hubs",
          responses: { "200": { description: "Climate hubs snapshot" } }
        }
      },
      "/api/verify/cross-check": {
        post: {
          summary: "Cross-verify submitted regional climate telemetry against live Open-Meteo data",
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["hub_id", "reported_temp_c"],
                  properties: {
                    hub_id: { type: "string", enum: GRID_HUBS.map((h) => h.id) },
                    reported_temp_c: { type: "number" },
                    reported_wind_kmh: { type: "number" }
                  }
                }
              }
            }
          },
          responses: {
            "200": { description: "Cross-verification result" },
            "400": { description: "Invalid input" },
            "413": { description: "Payload too large (>64KiB)" }
          }
        }
      }
    }
  };
}

export async function handleRequest(request, fetchImpl = fetch) {
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }

  const url = new URL(request.url);
  const path = url.pathname;

  if (request.method === "GET" && path === "/health") {
    return jsonResponse({
      ok: true,
      service: "civic-grid-pulse",
      version: VERSION,
      sources: ["api.carbonintensity.org.uk", "api.open-meteo.com"],
      timestamp: new Date().toISOString()
    });
  }

  if (request.method === "GET" && path === "/openapi.json") {
    return jsonResponse(buildOpenApiSpec(url.origin));
  }

  if (request.method === "GET" && path === "/.well-known/x402") {
    return jsonResponse({
      x402Version: 2,
      service: "civic-grid-pulse",
      version: VERSION,
      pricing: "free",
      endpoints: [
        { method: "GET", path: "/api/grid/pulse", price: "0" },
        { method: "GET", path: "/api/climate/hubs", price: "0" },
        { method: "POST", path: "/api/verify/cross-check", price: "0" }
      ]
    });
  }

  if (request.method === "GET" && path === "/api/grid/pulse") {
    try {
      const [intensityData, genData] = await Promise.all([
        fetchJson("https://api.carbonintensity.org.uk/intensity", fetchImpl),
        fetchJson("https://api.carbonintensity.org.uk/generation", fetchImpl)
      ]);
      const entry = intensityData?.data?.[0] || {};
      const genEntry = genData?.data || {};
      const mix = Array.isArray(genEntry.generationmix) ? genEntry.generationmix : [];
      const renewableShare = computeRenewableShare(mix);
      const actual = entry.intensity?.actual ?? entry.intensity?.forecast ?? null;
      const stressScore = computeGridStressScore(actual, renewableShare);

      const payload = {
        ok: true,
        source: "UK National Grid Carbon Intensity API",
        from: entry.from || genEntry.from || null,
        to: entry.to || genEntry.to || null,
        intensity_gco2_kwh: {
          actual: entry.intensity?.actual ?? null,
          forecast: entry.intensity?.forecast ?? null,
          index: entry.intensity?.index ?? "unknown"
        },
        renewable_share_pct: renewableShare,
        grid_stress_score: stressScore,
        generation_mix: mix
      };
      payload.provenance_sha256 = await sha256Hex(JSON.stringify(payload));
      return jsonResponse(payload);
    } catch (err) {
      return jsonResponse({ ok: false, error: err.message }, 502);
    }
  }

  if (request.method === "GET" && path === "/api/grid/regions") {
    try {
      const regData = await fetchJson("https://api.carbonintensity.org.uk/regional", fetchImpl);
      const entry = regData?.data?.[0] || {};
      const regions = Array.isArray(entry.regions)
        ? entry.regions
            .map((r) => ({
              regionid: r.regionid,
              shortname: r.shortname,
              forecast: r.intensity?.forecast ?? null,
              index: r.intensity?.index ?? "unknown"
            }))
            .sort((a, b) => (a.forecast ?? 9999) - (b.forecast ?? 9999))
        : [];
      const payload = {
        ok: true,
        source: "UK National Grid Regional Carbon Intensity API",
        from: entry.from || null,
        to: entry.to || null,
        count: regions.length,
        cleanest_region: regions[0] || null,
        regions
      };
      payload.provenance_sha256 = await sha256Hex(JSON.stringify(payload));
      return jsonResponse(payload);
    } catch (err) {
      return jsonResponse({ ok: false, error: err.message }, 502);
    }
  }

  if (request.method === "GET" && path === "/api/climate/hubs") {
    try {
      const results = await Promise.all(
        GRID_HUBS.map(async (hub) => {
          const apiUrl = `https://api.open-meteo.com/v1/forecast?latitude=${hub.lat}&longitude=${hub.lon}&current=temperature_2m,wind_speed_10m,shortwave_radiation`;
          const data = await fetchJson(apiUrl, fetchImpl);
          const cur = data.current || {};
          return {
            id: hub.id,
            name: hub.name,
            lat: hub.lat,
            lon: hub.lon,
            time: cur.time || null,
            temperature_c: cur.temperature_2m ?? null,
            wind_speed_kmh: cur.wind_speed_10m ?? null,
            shortwave_radiation_wm2: cur.shortwave_radiation ?? null,
            solar_wind_index: computeSolarWindIndex(cur.wind_speed_10m, cur.shortwave_radiation)
          };
        })
      );
      const payload = {
        ok: true,
        source: "Open-Meteo Public Forecast API",
        count: results.length,
        hubs: results
      };
      payload.provenance_sha256 = await sha256Hex(JSON.stringify(payload));
      return jsonResponse(payload);
    } catch (err) {
      return jsonResponse({ ok: false, error: err.message }, 502);
    }
  }

  if (request.method === "POST" && path === "/api/verify/cross-check") {
    const contentLength = Number(request.headers.get("content-length") || "0");
    if (contentLength > MAX_BODY_BYTES) {
      return jsonResponse({ ok: false, error: "Payload exceeds 64KiB limit" }, 413);
    }
    const rawBody = await request.text();
    if (new TextEncoder().encode(rawBody).length > MAX_BODY_BYTES) {
      return jsonResponse({ ok: false, error: "Payload exceeds 64KiB limit" }, 413);
    }

    let body;
    try {
      body = JSON.parse(rawBody);
    } catch {
      return jsonResponse({ ok: false, error: "Invalid JSON body" }, 400);
    }

    const hub = GRID_HUBS.find((h) => h.id === body?.hub_id);
    if (!hub || typeof body?.reported_temp_c !== "number" || Number.isNaN(body.reported_temp_c)) {
      return jsonResponse(
        { ok: false, error: "Required: hub_id (valid hub) and reported_temp_c (number)" },
        400
      );
    }

    try {
      const apiUrl = `https://api.open-meteo.com/v1/forecast?latitude=${hub.lat}&longitude=${hub.lon}&current=temperature_2m,wind_speed_10m`;
      const data = await fetchJson(apiUrl, fetchImpl);
      const liveTemp = data.current?.temperature_2m;
      const liveWind = data.current?.wind_speed_10m;
      const tempDelta = typeof liveTemp === "number" ? Math.round((body.reported_temp_c - liveTemp) * 100) / 100 : null;
      const windDelta =
        typeof body.reported_wind_kmh === "number" && typeof liveWind === "number"
          ? Math.round((body.reported_wind_kmh - liveWind) * 100) / 100
          : null;

      const anomaly = tempDelta !== null && Math.abs(tempDelta) > 5.0;
      return jsonResponse({
        ok: true,
        hub_id: hub.id,
        hub_name: hub.name,
        live_reference: { temperature_c: liveTemp, wind_speed_kmh: liveWind },
        reported: {
          temperature_c: body.reported_temp_c,
          wind_speed_kmh: body.reported_wind_kmh ?? null
        },
        delta: { temperature_c: tempDelta, wind_speed_kmh: windDelta },
        status: anomaly ? "ANOMALY_DETECTED" : "VERIFIED"
      });
    } catch (err) {
      return jsonResponse({ ok: false, error: err.message }, 502);
    }
  }

  return jsonResponse({ ok: false, error: "Not found" }, 404);
}

export default {
  async fetch(request) {
    return handleRequest(request, fetch);
  }
};
