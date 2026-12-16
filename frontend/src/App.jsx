import { useEffect, useMemo, useRef, useState } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";

const API_BASE = "http://127.0.0.1:8000/api";

const RISK_COLORS = {
  Low: "#16a34a",
  Moderate: "#ca8a04",
  High: "#ea580c",
  Severe: "#dc2626",
  "No Travel": "#7f1d1d",
};

const ROUTE_PALETTE = ["#2563eb", "#0d9488", "#9333ea"];

function getDefaultDepartureLocal() {
  const now = new Date();
  now.setMinutes(now.getMinutes() - now.getTimezoneOffset());
  return now.toISOString().slice(0, 16);
}

export default function App() {
  const [origin, setOrigin] = useState("Chicago, IL");
  const [destination, setDestination] = useState("Denver, CO");
  const [departureTime, setDepartureTime] = useState(getDefaultDepartureLocal);
  const [loadWeight, setLoadWeight] = useState("35000");
  const [intervalMiles, setIntervalMiles] = useState(25);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [planData, setPlanData] = useState(null);
  const [selectedRouteId, setSelectedRouteId] = useState(null);
  const [hourOffset, setHourOffset] = useState(0);
  const [showHeatmap, setShowHeatmap] = useState(true);

  const mapContainerRef = useRef(null);
  const mapInstanceRef = useRef(null);
  const overlaysLayerRef = useRef(null);
  const heatLayerRef = useRef(null);

  useEffect(() => {
    if (!mapContainerRef.current || mapInstanceRef.current) return;

    const map = L.map(mapContainerRef.current).setView([39.8283, -98.5795], 4);
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: "&copy; OpenStreetMap contributors",
      maxZoom: 18,
    }).addTo(map);

    overlaysLayerRef.current = L.layerGroup().addTo(map);
    heatLayerRef.current = L.layerGroup().addTo(map);
    mapInstanceRef.current = map;

    return () => {
      map.remove();
      mapInstanceRef.current = null;
    };
  }, []);

  const routes = planData?.routes || [];
  const activeRoute = useMemo(() => {
    if (!routes.length) return null;
    return routes.find((r) => r.id === selectedRouteId) || routes[0];
  }, [routes, selectedRouteId]);

  const activeHeatFrame = useMemo(() => {
    const frames = planData?.heatmap_48h || [];
    return frames[hourOffset] || frames[0] || null;
  }, [planData, hourOffset]);

  useEffect(() => {
    const map = mapInstanceRef.current;
    const overlaysGroup = overlaysLayerRef.current;
    if (!map || !overlaysGroup) return;

    overlaysGroup.clearLayers();

    if (!planData || !routes.length) return;

    const allBoundsPoints = [];

    routes.forEach((route, idx) => {
      const isSelected = activeRoute?.id === route.id;
      const baseColor = route.is_recommended
        ? "#15803d"
        : ROUTE_PALETTE[idx % ROUTE_PALETTE.length];

      if (Array.isArray(route.coordinates) && route.coordinates.length > 1) {
        const polyline = L.polyline(route.coordinates, {
          color: baseColor,
          weight: isSelected ? 6 : 4,
          opacity: isSelected ? 0.95 : 0.45,
          dashArray: route.is_recommended ? null : isSelected ? null : "6, 6",
        }).addTo(overlaysGroup);

        polyline.bindTooltip(
          `${route.name}${route.is_recommended ? " (Recommended)" : ""} — ${route.distance_miles} mi, ${route.duration_hours} hrs`
        );
        polyline.on("click", () => setSelectedRouteId(route.id));

        route.coordinates.forEach((pt) => allBoundsPoints.push(pt));
      }
    });

    if (activeRoute?.checkpoints?.length) {
      activeRoute.checkpoints.forEach((cp) => {
        const color = RISK_COLORS[cp.risk_level] || "#334155";
        const marker = L.circleMarker([cp.lat, cp.lon], {
          radius: 7,
          fillColor: color,
          color: "#ffffff",
          weight: 2,
          opacity: 1,
          fillOpacity: 0.92,
        }).addTo(overlaysGroup);

        const etaFormatted = new Date(cp.eta).toLocaleString();
        marker.bindPopup(
          `<div style="font-size:12px;line-height:1.45;">
            <strong>Checkpoint #${cp.index} (${cp.distance_miles} mi)</strong><br/>
            <b>Risk:</b> <span style="color:${color};font-weight:700;">${cp.risk_level}</span><br/>
            <b>ETA:</b> ${etaFormatted}<br/>
            <b>Wind:</b> ${cp.breakdown.wind.value_mph} mph (${cp.breakdown.wind.level})<br/>
            <b>Rain:</b> ${cp.breakdown.rain.value_in_hr} in/hr (${cp.breakdown.rain.level})<br/>
            <b>Snow:</b> ${cp.breakdown.snow.value_in_hr} in/hr (${cp.breakdown.snow.level})
          </div>`
        );
      });
    }

    if (allBoundsPoints.length > 0) {
      map.fitBounds(L.latLngBounds(allBoundsPoints), { padding: [30, 30] });
    }
  }, [planData, routes, activeRoute]);

  useEffect(() => {
    const heatGroup = heatLayerRef.current;
    if (!heatGroup) return;

    heatGroup.clearLayers();

    if (!showHeatmap || !activeHeatFrame?.points?.length) return;

    activeHeatFrame.points.forEach((pt) => {
      const intensity = Number(pt.intensity || 0);
      const color =
        intensity >= 0.75
          ? "#dc2626"
          : intensity >= 0.5
          ? "#ea580c"
          : intensity >= 0.25
          ? "#eab308"
          : "#38bdf8";

      const circle = L.circle([pt.lat, pt.lon], {
        radius: 26000 + intensity * 38000,
        color: color,
        weight: 1,
        fillColor: color,
        fillOpacity: Math.min(0.45, 0.12 + intensity * 0.33),
        interactive: false,
      });
      circle.addTo(heatGroup);
    });
  }, [activeHeatFrame, showHeatmap]);

  async function handleSubmit(e) {
    e.preventDefault();
    setLoading(true);
    setError("");

    try {
      const res = await fetch(`${API_BASE}/plan-route/`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          origin,
          destination,
          departure_time: departureTime,
          load_weight_lb: Number(loadWeight),
          interval_miles: Number(intervalMiles),
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Unable to compute routes.");
      }

      setPlanData(data);
      setSelectedRouteId(data.recommended_route_id || data.routes?.[0]?.id || null);
      setHourOffset(0);
    } catch (err) {
      setError(err.message || "Something went wrong.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div style={{ fontFamily: "system-ui, sans-serif", minHeight: "100vh", background: "#f8fafc", color: "#0f172a" }}>
      <header style={{ background: "#0f172a", color: "#fff", padding: "14px 24px", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <div>
          <h1 style={{ margin: 0, fontSize: "1.2rem" }}>Weather-Aware Truck Routing</h1>
          <div style={{ fontSize: "0.8rem", color: "#cbd5e1" }}>
            3 Routes • Checkpoint Weather & ETA • Load Risk Rules • 0–48h Corridor Heatmap
          </div>
        </div>
        {planData?.recommended_route_id && (
          <span style={{ background: "#15803d", padding: "6px 12px", borderRadius: "999px", fontSize: "0.8rem", fontWeight: 600 }}>
            Recommended: {routes.find((r) => r.id === planData.recommended_route_id)?.name}
          </span>
        )}
      </header>

      <div style={{ display: "grid", gridTemplateColumns: "360px 1fr", gap: "16px", padding: "16px", alignItems: "start" }}>
        <aside style={{ background: "#fff", border: "1px solid #e2e8f0", borderRadius: "10px", padding: "16px", display: "flex", flexDirection: "column", gap: "12px" }}>
          <form onSubmit={handleSubmit} style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
            <label style={{ fontSize: "0.85rem", fontWeight: 600 }}>
              Origin
              <input
                type="text"
                value={origin}
                onChange={(e) => setOrigin(e.target.value)}
                required
                style={{ width: "100%", marginTop: "4px", padding: "8px", borderRadius: "6px", border: "1px solid #cbd5e1", boxSizing: "border-box" }}
              />
            </label>

            <label style={{ fontSize: "0.85rem", fontWeight: 600 }}>
              Destination
              <input
                type="text"
                value={destination}
                onChange={(e) => setDestination(e.target.value)}
                required
                style={{ width: "100%", marginTop: "4px", padding: "8px", borderRadius: "6px", border: "1px solid #cbd5e1", boxSizing: "border-box" }}
              />
            </label>

            <label style={{ fontSize: "0.85rem", fontWeight: 600 }}>
              Departure Date/Time
              <input
                type="datetime-local"
                value={departureTime}
                onChange={(e) => setDepartureTime(e.target.value)}
                required
                style={{ width: "100%", marginTop: "4px", padding: "8px", borderRadius: "6px", border: "1px solid #cbd5e1", boxSizing: "border-box" }}
              />
            </label>

            <label style={{ fontSize: "0.85rem", fontWeight: 600 }}>
              Load Weight (lb)
              <input
                type="number"
                min="0"
                step="500"
                value={loadWeight}
                onChange={(e) => setLoadWeight(e.target.value)}
                required
                style={{ width: "100%", marginTop: "4px", padding: "8px", borderRadius: "6px", border: "1px solid #cbd5e1", boxSizing: "border-box" }}
              />
            </label>

            <label style={{ fontSize: "0.85rem", fontWeight: 600 }}>
              Checkpoint Interval (miles)
              <select
                value={intervalMiles}
                onChange={(e) => setIntervalMiles(Number(e.target.value))}
                style={{ width: "100%", marginTop: "4px", padding: "8px", borderRadius: "6px", border: "1px solid #cbd5e1", background: "#fff", boxSizing: "border-box" }}
              >
                <option value={10}>Every 10 miles</option>
                <option value={25}>Every 25 miles</option>
                <option value={50}>Every 50 miles</option>
              </select>
            </label>

            <button
              type="submit"
              disabled={loading}
              style={{
                marginTop: "4px",
                padding: "10px",
                borderRadius: "8px",
                border: "none",
                background: loading ? "#64748b" : "#1d4ed8",
                color: "#fff",
                fontWeight: 600,
                cursor: loading ? "not-allowed" : "pointer",
              }}
            >
              {loading ? "Analyzing Routes & Weather..." : "Plan Safe Route"}
            </button>
          </form>

          {error && (
            <div style={{ background: "#fef2f2", color: "#b91c1c", border: "1px solid #fecaca", borderRadius: "8px", padding: "10px", fontSize: "0.85rem" }}>
              {error}
            </div>
          )}

          {routes.length > 0 && (
            <div style={{ display: "flex", flexDirection: "column", gap: "8px", marginTop: "6px" }}>
              <div style={{ fontSize: "0.85rem", fontWeight: 700, color: "#334155" }}>Route Options</div>
              {routes.map((r) => {
                const selected = activeRoute?.id === r.id;
                return (
                  <div
                    key={r.id}
                    onClick={() => setSelectedRouteId(r.id)}
                    style={{
                      padding: "10px",
                      borderRadius: "8px",
                      border: selected ? "2px solid #1d4ed8" : "1px solid #e2e8f0",
                      background: selected ? "#eff6ff" : "#fff",
                      cursor: "pointer",
                    }}
                  >
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                      <strong>{r.name}</strong>
                      {r.is_recommended && (
                        <span style={{ background: "#dcfce7", color: "#166534", fontSize: "0.72rem", fontWeight: 700, padding: "2px 8px", borderRadius: "999px" }}>
                          BEST ROUTE
                        </span>
                      )}
                    </div>
                    <div style={{ fontSize: "0.8rem", color: "#475569", marginTop: "4px" }}>
                      {r.distance_miles} mi • {r.duration_hours} hrs
                    </div>
                    <div style={{ fontSize: "0.78rem", color: "#334155", marginTop: "4px" }}>
                      Severe+NoTravel: <b>{r.summary.severe_miles + r.summary.no_travel_miles} mi</b> • High: <b>{r.summary.high_miles} mi</b> • Avg Risk: <b>{r.summary.average_risk}</b>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </aside>

        <main style={{ display: "flex", flexDirection: "column", gap: "14px" }}>
          <div style={{ background: "#fff", border: "1px solid #e2e8f0", borderRadius: "10px", padding: "12px 16px" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "12px", flexWrap: "wrap" }}>
              <div>
                <div style={{ fontSize: "0.9rem", fontWeight: 700 }}>
                  Corridor Weather Forecast Slider: +{hourOffset}h
                </div>
                <div style={{ fontSize: "0.78rem", color: "#64748b" }}>
                  {activeHeatFrame?.timestamp
                    ? `Forecast Time (UTC): ${new Date(activeHeatFrame.timestamp).toLocaleString()}`
                    : "Plan a route to inspect the 0–48 hour corridor weather heatmap."}
                </div>
              </div>
              <label style={{ display: "flex", alignItems: "center", gap: "6px", fontSize: "0.82rem", fontWeight: 600 }}>
                <input
                  type="checkbox"
                  checked={showHeatmap}
                  onChange={(e) => setShowHeatmap(e.target.checked)}
                />
                Show Heatmap Layer
              </label>
            </div>

            <input
              type="range"
              min="0"
              max="48"
              value={hourOffset}
              onChange={(e) => setHourOffset(Number(e.target.value))}
              style={{ width: "100%", marginTop: "8px" }}
            />
            <div style={{ display: "flex", justifyContent: "space-between", fontSize: "0.72rem", color: "#64748b" }}>
              <span>0h (Departure)</span>
              <span>+12h</span>
              <span>+24h</span>
              <span>+36h</span>
              <span>+48h</span>
            </div>
          </div>

          <div
            ref={mapContainerRef}
            style={{
              height: "460px",
              width: "100%",
              borderRadius: "10px",
              overflow: "hidden",
              border: "1px solid #cbd5e1",
              background: "#e2e8f0",
            }}
          />

          {activeRoute?.checkpoints?.length > 0 && (
            <div style={{ background: "#fff", border: "1px solid #e2e8f0", borderRadius: "10px", padding: "14px 16px", overflowX: "auto" }}>
              <div style={{ fontSize: "0.9rem", fontWeight: 700, marginBottom: "8px" }}>
                {activeRoute.name} Checkpoints ({intervalMiles}-mile sampling)
              </div>
              <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "0.8rem" }}>
                <thead>
                  <tr style={{ textAlign: "left", borderBottom: "1px solid #e2e8f0", color: "#475569" }}>
                    <th style={{ padding: "6px" }}>#</th>
                    <th style={{ padding: "6px" }}>Distance</th>
                    <th style={{ padding: "6px" }}>ETA</th>
                    <th style={{ padding: "6px" }}>Risk</th>
                    <th style={{ padding: "6px" }}>Wind</th>
                    <th style={{ padding: "6px" }}>Rain</th>
                    <th style={{ padding: "6px" }}>Snow</th>
                  </tr>
                </thead>
                <tbody>
                  {activeRoute.checkpoints.map((cp) => {
                    const color = RISK_COLORS[cp.risk_level] || "#334155";
                    return (
                      <tr key={cp.index} style={{ borderBottom: "1px solid #f1f5f9" }}>
                        <td style={{ padding: "6px" }}>{cp.index}</td>
                        <td style={{ padding: "6px" }}>{cp.distance_miles} mi</td>
                        <td style={{ padding: "6px" }}>{new Date(cp.eta).toLocaleString()}</td>
                        <td style={{ padding: "6px", fontWeight: 700, color }}>{cp.risk_level}</td>
                        <td style={{ padding: "6px" }}>{cp.breakdown.wind.value_mph} mph</td>
                        <td style={{ padding: "6px" }}>{cp.breakdown.rain.value_in_hr} in/hr</td>
                        <td style={{ padding: "6px" }}>{cp.breakdown.snow.value_in_hr} in/hr</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </main>
      </div>
    </div>
  );
}