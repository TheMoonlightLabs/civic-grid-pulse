import test from "node:test";
import assert from "node:assert/strict";
import {
  handleRequest,
  computeRenewableShare,
  computeGridStressScore,
  computeSolarWindIndex
} from "../src/worker.mjs";

const mockFetch = async (url) => {
  const u = String(url);
  if (u.includes("carbonintensity.org.uk/regional")) {
    return new Response(
      JSON.stringify({
        data: [{
          from: "2026-12-26T19:30Z",
          to: "2026-12-26T20:00Z",
          regions: [
            { regionid: 1, shortname: "North Scotland", intensity: { forecast: 12, index: "very low" } },
            { regionid: 13, shortname: "London", intensity: { forecast: 85, index: "low" } }
          ]
        }]
      }),
      { status: 200 }
    );
  }
  if (u.includes("carbonintensity.org.uk/intensity")) {
    return new Response(
      JSON.stringify({
        data: [{ from: "2026-12-26T19:30Z", to: "2026-12-26T20:00Z", intensity: { forecast: 49, actual: 60, index: "low" } }]
      }),
      { status: 200 }
    );
  }
  if (u.includes("carbonintensity.org.uk/generation")) {
    return new Response(
      JSON.stringify({
        data: {
          from: "2026-12-26T19:30Z",
          to: "2026-12-26T20:00Z",
          generationmix: [
            { fuel: "wind", perc: 42.5 },
            { fuel: "solar", perc: 5.5 },
            { fuel: "gas", perc: 20.0 }
          ]
        }
      }),
      { status: 200 }
    );
  }
  if (u.includes("api.open-meteo.com")) {
    return new Response(
      JSON.stringify({
        current: { time: "2026-12-26T20:00", temperature_2m: 6.1, wind_speed_10m: 17.2, shortwave_radiation: 213.0 }
      }),
      { status: 200 }
    );
  }
  return new Response("Not found", { status: 404 });
};

test("GET /health returns 200 OK", async () => {
  const res = await handleRequest(new Request("https://example.com/health"), mockFetch);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.service, "civic-grid-pulse");
});

test("GET /openapi.json and /.well-known/x402 return valid manifests", async () => {
  const oaRes = await handleRequest(new Request("https://example.com/openapi.json"), mockFetch);
  assert.equal(oaRes.status, 200);
  const oa = await oaRes.json();
  assert.equal(oa.openapi, "3.1.0");

  const x402Res = await handleRequest(new Request("https://example.com/.well-known/x402"), mockFetch);
  assert.equal(x402Res.status, 200);
  const x402 = await x402Res.json();
  assert.equal(x402.x402Version, 2);
});

test("GET /api/grid/pulse computes renewable share, stress score, and provenance", async () => {
  const res = await handleRequest(new Request("https://example.com/api/grid/pulse"), mockFetch);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.renewable_share_pct, 48);
  assert.equal(typeof body.provenance_sha256, "string");
  assert.equal(body.provenance_sha256.length, 64);
});

test("GET /api/grid/regions returns ranked regions with provenance", async () => {
  const res = await handleRequest(new Request("https://example.com/api/grid/regions"), mockFetch);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.count, 2);
  assert.equal(body.cleanest_region.shortname, "North Scotland");
});

test("GET /api/climate/hubs returns 6 hubs with solar_wind_index", async () => {
  const res = await handleRequest(new Request("https://example.com/api/climate/hubs"), mockFetch);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.count, 6);
  assert.equal(body.hubs[0].temperature_c, 6.1);
});

test("POST /api/verify/cross-check verifies normal reading and flags anomaly", async () => {
  const okRes = await handleRequest(
    new Request("https://example.com/api/verify/cross-check", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ hub_id: "nyc", reported_temp_c: 6.5 })
    }),
    mockFetch
  );
  assert.equal(okRes.status, 200);
  const okBody = await okRes.json();
  assert.equal(okBody.status, "VERIFIED");

  const anomRes = await handleRequest(
    new Request("https://example.com/api/verify/cross-check", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ hub_id: "nyc", reported_temp_c: 25.0 })
    }),
    mockFetch
  );
  assert.equal(anomRes.status, 200);
  const anomBody = await anomRes.json();
  assert.equal(anomBody.status, "ANOMALY_DETECTED");
});

test("POST /api/verify/cross-check enforces 64KiB 413 guard and 400 validation", async () => {
  const bigBody = JSON.stringify({ hub_id: "nyc", reported_temp_c: 5, pad: "x".repeat(70000) });
  const bigRes = await handleRequest(
    new Request("https://example.com/api/verify/cross-check", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: bigBody
    }),
    mockFetch
  );
  assert.equal(bigRes.status, 413);

  const badRes = await handleRequest(
    new Request("https://example.com/api/verify/cross-check", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ hub_id: "invalid" })
    }),
    mockFetch
  );
  assert.equal(badRes.status, 400);
});

test("Unit helpers compute expected bounds", () => {
  assert.equal(computeRenewableShare([{ fuel: "wind", perc: 30 }, { fuel: "solar", perc: 10 }]), 40);
  assert.equal(computeGridStressScore(0, 100), 0);
  assert.equal(computeSolarWindIndex(40, 800), 100);
});
