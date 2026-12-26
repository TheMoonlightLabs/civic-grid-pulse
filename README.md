# Civic Grid & Climate Pulse (`civic-grid-pulse`)

A zero-dependency Cloudflare Worker + OpenAPI 3.1 + Interactive GitHub Pages dashboard that fetches and cross-verifies real-time public climate, solar/wind, and grid carbon-intensity datasets.

## Live Endpoints
- `GET /health` — Service health & upstream dataset status
- `GET /openapi.json` — OpenAPI 3.1.0 specification
- `GET /.well-known/x402` — x402 v2 service discovery manifest
- `GET /api/grid/pulse` — Live UK National Grid Carbon Intensity & Generation Mix (`api.carbonintensity.org.uk`) with renewable share & SHA-256 provenance digest
- `GET /api/climate/hubs` — Live Open-Meteo weather, wind, and solar radiation across 6 global grid hubs (`api.open-meteo.com`)
- `POST /api/verify/cross-check` — Cross-verify submitted regional telemetry against live public datasets (64 KiB payload guard)

## Local Testing
```bash
npm test
```
