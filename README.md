# Weather-Aware Truck Routing

A full-stack **React + Django** web application designed to help truck operators and dispatchers compare driving routes using **weather forecasts**, **cargo load weight**, **checkpoint ETAs**, and **total travel time**.

Built with a **100% free tech stack**—no paid API keys, billing accounts, or credit cards required.

---

## Table of Contents

1. [Overview & Key Features](#overview--key-features)
2. [System Architecture & Data Flow](#system-architecture--data-flow)
3. [Backend Architecture (Django)](#backend-architecture-django)
4. [Frontend Architecture (React + Vite + Leaflet)](#frontend-architecture-react--vite--leaflet)
5. [API Endpoints & Payloads](#api-endpoints--payloads)
6. [Risk Thresholds, Load Rules & Route Scoring](#risk-thresholds-load-rules--route-scoring)
7. [Project Structure](#project-structure)
8. [Local Setup & Running Both Servers](#local-setup--running-both-servers)
9. [Free Hosting & Deployment Guide](#free-hosting--deployment-guide)
10. [Deliverables & Walkthrough Checklist](#deliverables--walkthrough-checklist)

---

## Overview & Key Features

- **Trip & Load Inputs:** Configure `origin`, `destination`, `departure_time`, `load_weight_lb`, and checkpoint sampling interval (`10`, `25`, or `50` miles).
- **Up to 3 Route Options:** Fetches alternative driving routes with distance (`miles`) and estimated duration (`hours`).
- **Checkpoint ETA & Weather Evaluation:** Samples points every `10`, `25`, or `50` miles along each route, computes estimated arrival time (`ETA`) at each point, and evaluates hourly wind, rain, and snow forecasts for that arrival window.
- **Load-Aware Risk Engine:** Classifies each checkpoint into `Low`, `Moderate`, `High`, `Severe`, or `No Travel`, factoring in heavy cargo load under high winds.
- **Automatic Best Route Recommendation:** Ranks routes using a strict safety-first priority order:
  1. Fewest **Severe** + **No Travel** miles
  2. Fewest **High** miles
  3. **Lowest average risk**
  4. **Shortest travel time**
- **Interactive Map & 0–48h Forecast Slider:** Visualizes routes, checkpoint markers/popups, route comparison cards, checkpoint tables, and an interactive `0` to `+48h` corridor weather heatmap slider.

---

## System Architecture & Data Flow

```text
[ React Frontend (localhost:5173) ]
        |
        |  POST /api/plan-route/
        v
[ Django REST API (127.0.0.1:8000) ]
        |
        +---> 1. Nominatim API   --> Converts origin & destination text to (lat, lon)
        +---> 2. OSRM Routing API --> Generates up to 3 driving routes (geometry, distance, duration)
        +---> 3. Checkpoint & ETA Sampling --> Samples every 10/25/50 miles + calculates ETA per point
        +---> 4. Open-Meteo API --> Batch-fetches hourly wind_speed_10m, rain, snowfall
        +---> 5. Risk Engine      --> Applies weather + load rules, scores routes, picks Best Route
        +---> 6. 0–48h Heatmap    --> Builds hourly (0..48h) weather intensity frames along corridor
        |
        v
[ JSON Response to React Frontend ]
        |
        v
[ Leaflet Map + Route Cards + Checkpoints Table + 0–48h Heatmap Slider ]
```

---

## Backend Architecture (Django)

Located inside `backend/`:

- **`config/settings.py`:** Configures Django apps (`rest_framework`, `corsheaders`, `routing`), middleware, and CORS rules so the React frontend can communicate with the Django API.
- **`config/urls.py`:** Mounts the routing app URLs under `/api/`.
- **`routing/urls.py`:** Exposes `POST /api/plan-route/` via `PlanRouteView`.
- **`routing/views.py`:** Validates incoming JSON request fields (`origin`, `destination`, `departure_time`, `load_weight_lb`, `interval_miles`), invokes `analyze_truck_routes()`, and returns structured JSON responses or clean HTTP error codes (`400` / `500`).
- **`routing/risk_engine.py`:**
  - `evaluate_checkpoint_risk(...)`: Evaluates wind, rain, and snow thresholds and applies load-weight wind rules.
  - `score_route(...)`: Aggregates checkpoint risk levels into route-level metrics (`severe_miles`, `no_travel_miles`, `high_miles`, `average_risk`, `duration_hours`).
  - `recommend_best_route(...)`: Selects the single safest/best route using the priority ranking key.
- **`routing/services.py`:**
  - `geocode_place(...)`: Resolves place names to coordinates via **Nominatim**.
  - `get_three_routes(...)`: Queries **OSRM** for alternative routes and supplements with offset midpoint waypoints if fewer than 3 distinct routes are returned.
  - `sample_checkpoints(...)`: Computes cumulative haversine distances along route coordinates and assigns checkpoints at `10`, `25`, or `50` mile intervals with interpolated `ETA` timestamps.
  - `fetch_batch_hourly_weather(...)`: Batch-fetches hourly weather (`wind_speed_10m`, `rain`, `snowfall`) from **Open-Meteo** in `mph` and `inch` units to avoid per-checkpoint request overhead and timeouts.
  - `build_heatmap_48h(...)`: Generates `49` hourly frames (`hour_offset` `0` through `48`) with corridor weather intensities.
  - `analyze_truck_routes(...)`: Orchestrates the complete pipeline and returns the unified payload.

---

## Frontend Architecture (React + Vite + Leaflet)

Located inside `frontend/`:

- **`src/App.jsx`:**
  - **Input Form Sidebar:** Controlled inputs for Origin, Destination, Departure Date/Time, Load Weight (`lb`), and Checkpoint Interval (`10`, `25`, `50` miles).
  - **Route Options List:** Displays all generated routes with distance, duration, risk mile counts, average risk, and a `BEST ROUTE` badge on the recommended route. Clicking a card or map polyline switches the active route.
  - **0–48h Corridor Weather Heatmap Slider:** Range slider (`0` to `48` hours) + toggle checkbox (`Show Heatmap Layer`) that dynamically updates intensity circles along the trip corridor.
  - **Leaflet Interactive Map:** Renders route polylines, color-coded checkpoint markers (`Low`, `Moderate`, `High`, `Severe`, `No Travel`), and popups showing checkpoint distance, ETA, risk level, and wind/rain/snow breakdown.
  - **Checkpoints Table:** Tabular view of every checkpoint on the selected route (`#`, `Distance`, `ETA`, `Risk`, `Wind`, `Rain`, `Snow`).

---

## API Endpoints & Payloads

### `POST /api/plan-route/`

#### Request Body
```json
{
  "origin": "Chicago, IL",
  "destination": "Denver, CO",
  "departure_time": "2026-12-16T08:00",
  "load_weight_lb": 35000,
  "interval_miles": 25
}
```

#### Response Structure (`200 OK`)
```json
{
  "origin": {
    "query": "Chicago, IL",
    "label": "Chicago, Cook County, Illinois, United States",
    "lat": 41.8755616,
    "lon": -87.6244212
  },
  "destination": {
    "query": "Denver, CO",
    "label": "Denver, Colorado, United States",
    "lat": 39.7392364,
    "lon": -104.984862
  },
  "departure_time": "2026-12-16T08:00:00+00:00",
  "load_weight_lb": 35000.0,
  "interval_miles": 25,
  "recommended_route_id": "route-1",
  "routes": [
    {
      "id": "route-1",
      "name": "Route 1",
      "coordinates": [[41.8755, -87.6244], "..."],
      "distance_miles": 1005.4,
      "duration_hours": 14.8,
      "is_recommended": true,
      "summary": {
        "severe_miles": 0.0,
        "no_travel_miles": 0.0,
        "high_miles": 25.0,
        "average_risk": 1.15,
        "duration_hours": 14.8
      },
      "checkpoints": [
        {
          "index": 1,
          "distance_miles": 0.0,
          "segment_miles": 25.0,
          "lat": 41.87556,
          "lon": -87.62442,
          "eta": "2026-12-16T08:00:00+00:00",
          "risk_level": "Low",
          "risk_score": 1,
          "breakdown": {
            "wind": { "value_mph": 11.4, "level": "Low" },
            "rain": { "value_in_hr": 0.0, "level": "Low" },
            "snow": { "value_in_hr": 0.0, "level": "Low" }
          }
        }
      ]
    }
  ],
  "heatmap_48h": [
    {
      "hour_offset": 0,
      "timestamp": "2026-12-16T08:00:00+00:00",
      "points": [
        {
          "lat": 41.87556,
          "lon": -87.62442,
          "wind_mph": 11.4,
          "rain_in_hr": 0.0,
          "snow_in_hr": 0.0,
          "intensity": 0.086
        }
      ]
    }
  ]
}
```

---

## Risk Thresholds, Load Rules & Route Scoring

### Base Weather Thresholds (Per Checkpoint)
| Factor | Low | Moderate | High | Severe | No Travel |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Wind Speed** | `< 25 mph` | `25–34 mph` | `35–44 mph` | `45–54 mph` | `>= 55 mph` |
| **Rain Rate** | `< 0.10 in/hr` | `0.10–0.25 in/hr` | `0.25–0.50 in/hr` | `0.50–1.00 in/hr` | `> 1.00 in/hr` |
| **Snowfall Rate** | `< 0.5 in/hr` | `0.5–1.0 in/hr` | `1.0–2.0 in/hr` | `2.0–3.0 in/hr` | `> 3.0 in/hr` |

### Load Weight Rules
- **`wind >= 55 mph`:** `No Travel` regardless of load weight.
- **`45–54 mph` wind + `load_weight_lb > 30,000`:** Upgraded to `No Travel`.
- **`35–44 mph` wind + `load_weight_lb > 40,000`:** Upgraded to at least `Severe`.

### Route Recommendation Priority
The best route is chosen by minimizing:
1. `severe_miles + no_travel_miles`
2. `high_miles`
3. `average_risk`
4. `duration_hours`

---

## Project Structure

```text
spotter-routing/
├── backend/
│   ├── config/
│   │   ├── __init__.py
│   │   ├── asgi.py
│   │   ├── settings.py
│   │   ├── urls.py
│   │   └── wsgi.py
│   ├── routing/
│   │   ├── __init__.py
│   │   ├── admin.py
│   │   ├── apps.py
│   │   ├── migrations/
│   │   ├── models.py
│   │   ├── risk_engine.py
│   │   ├── services.py
│   │   ├── tests.py
│   │   ├── urls.py
│   │   └── views.py
│   └── manage.py
├── frontend/
│   ├── index.html
│   ├── package.json
│   ├── vite.config.js
│   └── src/
│       ├── App.jsx
│       ├── index.css
│       └── main.jsx
└── README.md
```

---

## Local Setup & Running Both Servers

### 1. Backend Setup & Run
```powershell
cd D:\spotter-routing\backend
..\venv\Scripts\Activate.ps1
pip install django djangorestframework django-cors-headers requests python-dotenv
python manage.py runserver
```
Backend API runs at: `http://127.0.0.1:8000/api/plan-route/`

### 2. Frontend Setup & Run
Open a second terminal:
```powershell
cd D:\spotter-routing\frontend
npm install
npm install leaflet
npm run dev
```
Frontend web UI runs at: `http://localhost:5173/`

---

## Free Hosting & Deployment Guide

- **Backend (Render Free Tier):**
  1. Push the repository to GitHub.
  2. Create a **Web Service** on Render pointing to the `backend/` root directory.
  3. Set build command to `pip install -r requirements.txt` and start command to `gunicorn config.wsgi:application` (ensure `gunicorn` is installed and `ALLOWED_HOSTS` / `CORS_ALLOWED_ORIGINS` allow your hosted domains).
- **Frontend (Vercel / Netlify Free Tier):**
  1. Import the GitHub repository and set the root directory to `frontend/`.
  2. Update `API_BASE` in `src/App.jsx` (or via environment variable `VITE_API_BASE`) to point to the deployed Django backend `/api` URL.
  3. Deploy (`npm run build` / `dist`).

---

## Deliverables & Walkthrough Checklist

- [x] Full-stack React + Django implementation using 100% free APIs (Nominatim, OSRM, Open-Meteo)
- [x] Checkpoint ETA sampling (`10` / `25` / `50` miles), weather risk + load rules, and automatic route recommendation
- [x] Interactive Leaflet map + `0–48h` weather heatmap slider
- [ ] Push project to GitHub with `README.md`
- [ ] Deploy frontend & backend on free hosting tiers (optional/recommended)
- [ ] Record a 5–10 minute Loom video walking through:
  - Live route planning & switching between the 3 routes
  - Changing `load_weight_lb` to demonstrate load-rule impact and `BEST ROUTE` updates
  - Changing checkpoint intervals (`10` / `25` / `50` miles) and inspecting ETA/weather popups & table
  - Scrubbing the `0–48h` corridor weather heatmap slider
  - Brief walkthrough of `risk_engine.py`, `services.py`, `views.py`, and `App.jsx`