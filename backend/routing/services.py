import math
import time
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Tuple
import requests

from .risk_engine import evaluate_checkpoint_risk, recommend_best_route, score_route

METERS_TO_MILES = 0.000621371
NOMINATIM_URL = "https://nominatim.openstreetmap.org/search"
OSRM_ROUTE_URL = "https://router.project-osrm.org/route/v1/driving"
OPEN_METEO_URL = "https://api.open-meteo.com/v1/forecast"
MET_NO_URL = "https://api.met.no/weatherapi/locationforecast/2.0/compact"
HEADERS = {"User-Agent": "SpotterWeatherAwareTruckRouting/1.0 (free-tier-assessment)"}
MET_NO_HEADERS = {
    "User-Agent": "SpotterWeatherAwareTruckRouting/1.0 github.com/Aashkaushx/spotter-routing"
}

_WEATHER_CACHE: Dict[Tuple[float, float], Tuple[float, Dict[str, Dict[str, float]]]] = {}
_CACHE_TTL_SECONDS = 900.0


def haversine_miles(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    r_miles = 3958.8
    phi1, phi2 = math.radians(lat1), math.radians(lat2)
    dphi = math.radians(lat2 - lat1)
    dlambda = math.radians(lon2 - lon1)
    a = (
        math.sin(dphi / 2) ** 2
        + math.cos(phi1) * math.cos(phi2) * math.sin(dlambda / 2) ** 2
    )
    return 2 * r_miles * math.atan2(math.sqrt(a), math.sqrt(1 - a))


def geocode_place(place_name: str) -> Tuple[float, float, str]:
    cleaned = (place_name or "").strip()
    if not cleaned:
        raise ValueError("Please enter a valid location name.")

    resp = requests.get(
        NOMINATIM_URL,
        params={"q": cleaned, "format": "json", "limit": 1},
        headers=HEADERS,
        timeout=12,
    )
    resp.raise_for_status()
    data = resp.json()
    if not data:
        raise ValueError(f"Location not found: {cleaned}")
    item = data[0]
    return float(item["lat"]), float(item["lon"]), item.get("display_name", cleaned)

def _fetch_osrm_route(coords_str: str, alternatives: bool = True) -> List[Dict[str, Any]]:
    params = {
        "overview": "full",
        "geometries": "geojson",
        "alternatives": "true" if alternatives else "false",
    }
    try:
        resp = requests.get(f"{OSRM_ROUTE_URL}/{coords_str}", params=params, timeout=15)
        if resp.status_code == 400:
            return []
        resp.raise_for_status()
        payload = resp.json()
    except requests.HTTPError:
        return []

    if payload.get("code") != "Ok" or not payload.get("routes"):
        return []
    return payload["routes"]


def get_three_routes(
    origin_coords: Tuple[float, float],
    dest_coords: Tuple[float, float],
) -> List[Dict[str, Any]]:
    o_lat, o_lon = origin_coords
    d_lat, d_lon = dest_coords
    base_str = f"{o_lon},{o_lat};{d_lon},{d_lat}"

    raw_routes = _fetch_osrm_route(base_str, alternatives=True)

    # Ensure up to 3 distinct route options using slight midpoint offsets if needed
    offsets = [
        (0.18, -0.18),
        (-0.22, 0.22),
        (0.35, 0.15),
    ]
    mid_lat = (o_lat + d_lat) / 2.0
    mid_lon = (o_lon + d_lon) / 2.0

    for d_lat_off, d_lon_off in offsets:
        if len(raw_routes) >= 3:
            break
        wp_str = f"{o_lon},{o_lat};{mid_lon + d_lon_off},{mid_lat + d_lat_off};{d_lon},{d_lat}"
        extra = _fetch_osrm_route(wp_str, alternatives=False)
        for r in extra:
            geom = r["geometry"]["coordinates"]
            if all(existing["geometry"]["coordinates"] != geom for existing in raw_routes):
                raw_routes.append(r)
                if len(raw_routes) >= 3:
                    break

    routes = []
    for idx, r in enumerate(raw_routes[:3], start=1):
        # GeoJSON coordinates are [lon, lat]; convert to [lat, lon] for map/UI
        coords_latlon = [[pt[1], pt[0]] for pt in r["geometry"]["coordinates"]]
        distance_miles = float(r["distance"]) * METERS_TO_MILES
        duration_hours = float(r["duration"]) / 3600.0
        routes.append(
            {
                "id": f"route-{idx}",
                "name": f"Route {idx}",
                "coordinates": coords_latlon,
                "distance_miles": round(distance_miles, 2),
                "duration_hours": round(duration_hours, 2),
            }
        )

    if not routes:
        raise ValueError(
            "Could not find a valid driving route between the selected locations. Please check the city names."
        )
    return routes


def sample_checkpoints(
    coordinates: List[List[float]],
    total_miles: float,
    total_hours: float,
    departure_dt: datetime,
    interval_miles: int,
) -> List[Dict[str, Any]]:
    if interval_miles not in (10, 25, 50):
        raise ValueError("Checkpoint interval must be 10, 25, or 50 miles.")

    if not coordinates:
        return []

    # Build cumulative distance along polyline
    cum_miles = [0.0]
    for i in range(1, len(coordinates)):
        lat1, lon1 = coordinates[i - 1]
        lat2, lon2 = coordinates[i]
        cum_miles.append(cum_miles[-1] + haversine_miles(lat1, lon1, lat2, lon2))

    path_len = cum_miles[-1] if cum_miles[-1] > 0 else total_miles
    sample_distances = [0.0]
    curr = float(interval_miles)
    while curr < path_len:
        sample_distances.append(round(curr, 2))
        curr += float(interval_miles)
    if path_len > 0 and (not sample_distances or path_len - sample_distances[-1] > 0.5):
        sample_distances.append(round(path_len, 2))

    checkpoints = []
    coord_idx = 0
    for idx, dist_m in enumerate(sample_distances):
        while coord_idx < len(cum_miles) - 1 and cum_miles[coord_idx] < dist_m:
            coord_idx += 1
        lat, lon = coordinates[min(coord_idx, len(coordinates) - 1)]
        fraction = min(1.0, dist_m / path_len) if path_len > 0 else 0.0
        eta = departure_dt + timedelta(hours=fraction * total_hours)

        if idx == 0:
            seg_miles = min(float(interval_miles), dist_m) if dist_m > 0 else float(interval_miles)
        else:
            seg_miles = max(0.1, round(dist_m - sample_distances[idx - 1], 2))

        checkpoints.append(
            {
                "index": idx + 1,
                "distance_miles": round(dist_m, 2),
                "segment_miles": seg_miles,
                "lat": round(lat, 5),
                "lon": round(lon, 5),
                "eta": eta.isoformat(),
                "_eta_dt": eta,
            }
        )
    return checkpoints


def _fetch_met_no_hour_lookup(lat: float, lon: float) -> Dict[str, Dict[str, float]]:
    try:
        resp = requests.get(
            MET_NO_URL,
            params={"lat": round(lat, 4), "lon": round(lon, 4)},
            headers=MET_NO_HEADERS,
            timeout=4,
        )
        resp.raise_for_status()
        timeseries = resp.json().get("properties", {}).get("timeseries", [])
        lookup: Dict[str, Dict[str, float]] = {}
        for entry in timeseries:
            t_str = entry.get("time", "")
            if len(t_str) >= 16:
                hour_key = t_str[:13] + ":00"
                instant = entry.get("data", {}).get("instant", {}).get("details", {})
                next_1h = entry.get("data", {}).get("next_1_hours", {}).get("details", {})
                wind_mph = float(instant.get("wind_speed") or 0.0) * 2.23694
                precip_in = float(next_1h.get("precipitation_amount") or 0.0) * 0.0393701
                temp_c = float(instant.get("air_temperature") or 5.0)
                is_snow = temp_c <= 1.0
                lookup[hour_key] = {
                    "wind_mph": wind_mph,
                    "rain_in_hr": 0.0 if is_snow else precip_in,
                    "snow_in_hr": precip_in if is_snow else 0.0,
                }
        return lookup
    except Exception:
        return {}


def fetch_batch_hourly_weather(
    coords: List[Tuple[float, float]],
) -> List[Dict[str, Dict[str, float]]]:
    if not coords:
        return []

    now_ts = time.time()
    results: List[Dict[str, Dict[str, float]]] = [{} for _ in coords]
    missing_indices: List[int] = []

    for idx, (lat, lon) in enumerate(coords):
        key = (round(lat, 3), round(lon, 3))
        cached = _WEATHER_CACHE.get(key)
        if cached and (now_ts - cached[0]) < _CACHE_TTL_SECONDS:
            results[idx] = cached[1]
        else:
            missing_indices.append(idx)

    if not missing_indices:
        return results

    CHUNK_SIZE = 20
    hit_429 = False

    for start in range(0, len(missing_indices), CHUNK_SIZE):
        if hit_429:
            break
        if start > 0:
            time.sleep(0.15)

        batch_idxs = missing_indices[start : start + CHUNK_SIZE]
        lats = ",".join(str(round(coords[i][0], 4)) for i in batch_idxs)
        lons = ",".join(str(round(coords[i][1], 4)) for i in batch_idxs)

        payload = None
        for attempt in range(2):
            try:
                resp = requests.get(
                    OPEN_METEO_URL,
                    params={
                        "latitude": lats,
                        "longitude": lons,
                        "hourly": "wind_speed_10m,rain,snowfall",
                        "wind_speed_unit": "mph",
                        "precipitation_unit": "inch",
                        "forecast_days": 3,
                        "timezone": "UTC",
                    },
                    headers=HEADERS,
                    timeout=7,
                )
                if resp.status_code == 429:
                    hit_429 = True
                    break
                resp.raise_for_status()
                payload = resp.json()
                hit_429 = False
                break
            except Exception as exc:
                if attempt == 1:
                    print(f"[Open-Meteo Error] chunk {start}: {exc}")

        if payload is None:
            continue

        items = payload if isinstance(payload, list) else [payload]
        for pos, orig_idx in enumerate(batch_idxs):
            item = items[pos] if pos < len(items) and isinstance(items[pos], dict) else {}
            hourly = item.get("hourly", {})
            times = hourly.get("time", [])
            winds = hourly.get("wind_speed_10m", [])
            rains = hourly.get("rain", [])
            snows = hourly.get("snowfall", [])

            lookup: Dict[str, Dict[str, float]] = {}
            for h_idx, t_str in enumerate(times):
                lookup[t_str] = {
                    "wind_mph": float(winds[h_idx] or 0.0) if h_idx < len(winds) else 0.0,
                    "rain_in_hr": float(rains[h_idx] or 0.0) if h_idx < len(rains) else 0.0,
                    "snow_in_hr": float(snows[h_idx] or 0.0) if h_idx < len(snows) else 0.0,
                }
            results[orig_idx] = lookup
            cache_key = (round(coords[orig_idx][0], 3), round(coords[orig_idx][1], 3))
            _WEATHER_CACHE[cache_key] = (time.time(), lookup)

    # Fallback to MET Norway; any remaining checkpoints reuse the nearest fetched grid
    unique_fallback_keys: Dict[Tuple[float, float], Dict[str, Dict[str, float]]] = {}
    fallback_count = 0
    fallback_start_ts = time.time()
    MAX_FALLBACK_SECONDS = 30.0
    MAX_FALLBACK_CALLS = 100
    unfilled_indices: List[int] = []

    for idx in missing_indices:
        if results[idx]:
            continue
        grid_key = (round(coords[idx][0], 1), round(coords[idx][1], 1))
        if grid_key not in unique_fallback_keys:
            if (
                (time.time() - fallback_start_ts) >= MAX_FALLBACK_SECONDS
                or fallback_count >= MAX_FALLBACK_CALLS
            ):
                unfilled_indices.append(idx)
                continue
            unique_fallback_keys[grid_key] = _fetch_met_no_hour_lookup(
                coords[idx][0], coords[idx][1]
            )
            fallback_count += 1

        if unique_fallback_keys[grid_key]:
            results[idx] = unique_fallback_keys[grid_key]
            cache_key = (round(coords[idx][0], 3), round(coords[idx][1], 3))
            _WEATHER_CACHE[cache_key] = (time.time(), unique_fallback_keys[grid_key])
        else:
            unfilled_indices.append(idx)

    fetched_grids = [
        (gk, glookup) for gk, glookup in unique_fallback_keys.items() if glookup
    ]
    if unfilled_indices and fetched_grids:
        for idx in unfilled_indices:
            clat, clon = coords[idx]
            _, best_lookup = min(
                fetched_grids,
                key=lambda item: haversine_miles(clat, clon, item[0][0], item[0][1]),
            )
            results[idx] = best_lookup
            cache_key = (round(clat, 3), round(clon, 3))
            _WEATHER_CACHE[cache_key] = (time.time(), best_lookup)

    return results

def _nearest_hour_weather(lookup: Dict[str, Dict[str, float]], target_dt: datetime) -> Dict[str, float]:
    if not lookup:
        return {"wind_mph": 0.0, "rain_in_hr": 0.0, "snow_in_hr": 0.0}
    if target_dt.tzinfo is None:
        target_dt = target_dt.replace(tzinfo=timezone.utc)
    else:
        target_dt = target_dt.astimezone(timezone.utc)

    rounded = target_dt.replace(minute=0, second=0, microsecond=0)
    key = rounded.strftime("%Y-%m-%dT%H:00")
    if key in lookup:
        return lookup[key]

    # Fallback: closest timestamp
    best_key = min(
        lookup.keys(),
        key=lambda k: abs(
            (datetime.fromisoformat(k).replace(tzinfo=timezone.utc) - target_dt).total_seconds()
        ),
    )
    return lookup[best_key]


def build_heatmap_48h(
    sampled_points: List[Tuple[float, float]],
    departure_dt: datetime,
    precomputed_lookups: List[Dict[str, Dict[str, float]]] | None = None,
) -> List[Dict[str, Any]]:
    if departure_dt.tzinfo is None:
        base_dt = departure_dt.replace(tzinfo=timezone.utc)
    else:
        base_dt = departure_dt.astimezone(timezone.utc)

    if not sampled_points:
        return []

    weather_maps = (
        precomputed_lookups
        if precomputed_lookups is not None and len(precomputed_lookups) == len(sampled_points)
        else fetch_batch_hourly_weather(sampled_points)
    )
    frames = []

    for hour_offset in range(0, 49):
        target_time = base_dt + timedelta(hours=hour_offset)
        points = []
        for idx, (lat, lon) in enumerate(sampled_points):
            w = _nearest_hour_weather(weather_maps[idx], target_time)
            intensity = min(
                1.0,
                round(
                    (w["wind_mph"] / 60.0) * 0.45
                    + (w["rain_in_hr"] / 1.1) * 0.35
                    + (w["snow_in_hr"] / 3.2) * 0.20,
                    3,
                ),
            )
            points.append(
                {
                    "lat": lat,
                    "lon": lon,
                    "wind_mph": round(w["wind_mph"], 1),
                    "rain_in_hr": round(w["rain_in_hr"], 2),
                    "snow_in_hr": round(w["snow_in_hr"], 2),
                    "intensity": intensity,
                }
            )
        frames.append(
            {
                "hour_offset": hour_offset,
                "timestamp": target_time.isoformat(),
                "points": points,
            }
        )
    return frames


def analyze_truck_routes(
    origin: str,
    destination: str,
    departure_iso: str,
    load_weight_lb: float,
    interval_miles: int = 25,
) -> Dict[str, Any]:
    departure_dt = datetime.fromisoformat(departure_iso)
    if departure_dt.tzinfo is None:
        departure_dt = departure_dt.replace(tzinfo=timezone.utc)

    o_lat, o_lon, o_label = geocode_place(origin)
    d_lat, d_lon, d_label = geocode_place(destination)

    raw_routes = get_three_routes((o_lat, o_lon), (d_lat, d_lon))

    evaluated_routes = []
    corridor_samples: List[Tuple[float, float]] = []
    route_checkpoint_groups = []

    for r in raw_routes:
        cps = sample_checkpoints(
            coordinates=r["coordinates"],
            total_miles=r["distance_miles"],
            total_hours=r["duration_hours"],
            departure_dt=departure_dt,
            interval_miles=interval_miles,
        )
        route_checkpoint_groups.append((r, cps))

        step = max(1, len(cps) // 8)
        for cp in cps[::step]:
            pt = (cp["lat"], cp["lon"])
            if pt not in corridor_samples:
                corridor_samples.append(pt)

    # Batch-fetch weather for all checkpoints across all routes
    all_cp_coords = [
        (cp["lat"], cp["lon"])
        for _, cps in route_checkpoint_groups
        for cp in cps
    ]
    all_weather_lookups = fetch_batch_hourly_weather(all_cp_coords)

    lookup_cursor = 0
    for r, cps in route_checkpoint_groups:
        evaluated_cps = []
        for cp in cps:
            w_lookup = all_weather_lookups[lookup_cursor]
            lookup_cursor += 1
            w_vals = _nearest_hour_weather(w_lookup, cp["_eta_dt"])
            risk = evaluate_checkpoint_risk(
                wind_mph=w_vals["wind_mph"],
                rain_in_hr=w_vals["rain_in_hr"],
                snow_in_hr=w_vals["snow_in_hr"],
                load_weight_lb=load_weight_lb,
            )
            evaluated_cps.append(
                {
                    "index": cp["index"],
                    "distance_miles": cp["distance_miles"],
                    "segment_miles": cp["segment_miles"],
                    "lat": cp["lat"],
                    "lon": cp["lon"],
                    "eta": cp["eta"],
                    "risk_level": risk["risk_level"],
                    "risk_score": risk["risk_score"],
                    "breakdown": risk["breakdown"],
                }
            )

        summary = score_route(evaluated_cps, r["duration_hours"])
        evaluated_routes.append(
            {
                "id": r["id"],
                "name": r["name"],
                "coordinates": r["coordinates"],
                "distance_miles": r["distance_miles"],
                "duration_hours": r["duration_hours"],
                "checkpoints": evaluated_cps,
                "summary": summary,
            }
        )

    best_route = recommend_best_route(evaluated_routes)
    for r in evaluated_routes:
        r["is_recommended"] = r["id"] == best_route["id"]
        r["summary"].pop("_ranking_key", None)

    sample_pts = corridor_samples[:12]
    sample_weather_maps: List[Dict[str, Dict[str, float]]] = []
    for slat, slon in sample_pts:
        best_idx = 0
        best_dist = float("inf")
        for c_idx, (clat, clon) in enumerate(all_cp_coords):
            d = haversine_miles(slat, slon, clat, clon)
            if d < best_dist:
                best_dist = d
                best_idx = c_idx
        sample_weather_maps.append(
            all_weather_lookups[best_idx] if all_weather_lookups else {}
        )

    heatmap_48h = build_heatmap_48h(
        sample_pts,
        departure_dt,
        precomputed_lookups=sample_weather_maps,
    )

    return {
        "origin": {"query": origin, "label": o_label, "lat": o_lat, "lon": o_lon},
        "destination": {"query": destination, "label": d_label, "lat": d_lat, "lon": d_lon},
        "departure_time": departure_dt.isoformat(),
        "load_weight_lb": load_weight_lb,
        "interval_miles": interval_miles,
        "recommended_route_id": best_route["id"],
        "routes": evaluated_routes,
        "heatmap_48h": heatmap_48h,
    }