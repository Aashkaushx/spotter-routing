import { useEffect, useMemo, useRef, useState } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";

const API_BASE = import.meta.env.VITE_API_BASE || "http://127.0.0.1:8000/api";

const RISK_META = {
  Low: { color: "#16a34a", bg: "#dcfce7", text: "#166534" },
  Moderate: { color: "#ca8a04", bg: "#fef9c3", text: "#854d0e" },
  High: { color: "#ea580c", bg: "#ffedd5", text: "#9a3412" },
  Severe: { color: "#dc2626", bg: "#fee2e2", text: "#991b1b" },
  "No Travel": { color: "#7f1d1d", bg: "#fecaca", text: "#7f1d1d" },
};

const ROUTE_PALETTE = ["#2563eb", "#0891b2", "#7c3aed"];

const SAMPLE_TRIPS = [
  { label: "Chicago → Denver", origin: "Chicago, IL", destination: "Denver, CO", weight: "38000" },
  { label: "Buffalo → Minneapolis", origin: "Buffalo, NY", destination: "Minneapolis, MN", weight: "44000" },
  { label: "Seattle → Salt Lake", origin: "Seattle, WA", destination: "Salt Lake City, UT", weight: "28000" },
];

function getDefaultDepartureLocal() {
  const now = new Date();
  now.setMinutes(now.getMinutes() - now.getTimezoneOffset());
  return now.toISOString().slice(0, 16);
}

export default function App() {
  const [origin, setOrigin] = useState("Chicago, IL");
  const [destination, setDestination] = useState("Denver, CO");
  const [departureTime, setDepartureTime] = useState(getDefaultDepartureLocal);
  const [loadWeight, setLoadWeight] = useState("38000");
  const [intervalMiles, setIntervalMiles] = useState(25);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [planData, setPlanData] = useState(null);
  const [selectedRouteId, setSelectedRouteId] = useState(null);
  const [hourOffset, setHourOffset] = useState(0);
  const [showHeatmap, setShowHeatmap] = useState(true);
  const [riskFilter, setRiskFilter] = useState("ALL");

  const mapContainerRef = useRef(null);
  const mapInstanceRef = useRef(null);
  const overlaysLayerRef = useRef(null);
  const heatLayerRef = useRef(null);

  useEffect(() => {
    if (!mapContainerRef.current || mapInstanceRef.current) return;

    const map = L.map(mapContainerRef.current, { zoomControl: true }).setView([39.8283, -98.5795], 4);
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

  const frameStats = useMemo(() => {
    const pts = activeHeatFrame?.points || [];
    if (!pts.length) {
      return { maxWind: "0.0", maxRain: "0.00", maxSnow: "0.00", avgIntensity: "0.00" };
    }

    let maxWind = 0;
    let maxRain = 0;
    let maxSnow = 0;
    let sumIntensity = 0;

    for (const p of pts) {
      maxWind = Math.max(maxWind, Number(p.wind_mph || 0));
      maxRain = Math.max(maxRain, Number(p.rain_in_hr || 0));
      maxSnow = Math.max(maxSnow, Number(p.snow_in_hr || 0));
      sumIntensity += Number(p.intensity || 0);
    }

    return {
      maxWind: maxWind.toFixed(1),
      maxRain: maxRain.toFixed(2),
      maxSnow: maxSnow.toFixed(2),
      avgIntensity: (sumIntensity / pts.length).toFixed(2),
    };
  }, [activeHeatFrame]);

  const filteredCheckpoints = useMemo(() => {
    const cps = activeRoute?.checkpoints || [];
    if (riskFilter === "ALL") return cps;
    return cps.filter((cp) => cp.risk_level === riskFilter);
  }, [activeRoute, riskFilter]);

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
        ? "#16a34a"
        : ROUTE_PALETTE[idx % ROUTE_PALETTE.length];

      if (Array.isArray(route.coordinates) && route.coordinates.length > 1) {
        const polyline = L.polyline(route.coordinates, {
          color: baseColor,
          weight: isSelected ? 6 : 4,
          opacity: isSelected ? 0.96 : 0.42,
          dashArray: isSelected ? null : "7, 7",
        }).addTo(overlaysGroup);

        polyline.bindTooltip(
          `<b>${route.name}</b>${route.is_recommended ? " • Recommended" : ""}<br/>${route.distance_miles} mi • ${route.duration_hours} hrs`
        );
        polyline.on("click", () => setSelectedRouteId(route.id));

        route.coordinates.forEach((pt) => allBoundsPoints.push(pt));
      }
    });

    if (activeRoute?.checkpoints?.length) {
      activeRoute.checkpoints.forEach((cp) => {
        const meta = RISK_META[cp.risk_level] || { color: "#334155" };
        const marker = L.circleMarker([cp.lat, cp.lon], {
          radius: cp.risk_level === "Low" ? 6 : 8,
          fillColor: meta.color,
          color: "#ffffff",
          weight: 2,
          opacity: 1,
          fillOpacity: 0.95,
        }).addTo(overlaysGroup);

        const etaFormatted = new Date(cp.eta).toLocaleString();
        marker.bindPopup(
          `<div style="font-size:12.5px;line-height:1.5;min-width:190px;">
            <div style="font-weight:700;margin-bottom:4px;">Checkpoint #${cp.index} • ${cp.distance_miles} mi</div>
            <div><b>Risk:</b> <span style="color:${meta.color};font-weight:700;">${cp.risk_level}</span></div>
            <div><b>ETA:</b> ${etaFormatted}</div>
            <hr style="border:none;border-top:1px solid #e2e8f0;margin:6px 0;"/>
            <div>💨 <b>Wind:</b> ${cp.breakdown.wind.value_mph} mph (${cp.breakdown.wind.level})</div>
            <div>🌧️ <b>Rain:</b> ${cp.breakdown.rain.value_in_hr} in/hr (${cp.breakdown.rain.level})</div>
            <div>❄️ <b>Snow:</b> ${cp.breakdown.snow.value_in_hr} in/hr (${cp.breakdown.snow.level})</div>
          </div>`
        );
      });
    }

    if (allBoundsPoints.length > 0) {
      map.fitBounds(L.latLngBounds(allBoundsPoints), { padding: [36, 36] });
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
          : "#0ea5e9";

      L.circle([pt.lat, pt.lon], {
        radius: 26000 + intensity * 38000,
        color,
        weight: 1,
        fillColor: color,
        fillOpacity: Math.min(0.42, 0.12 + intensity * 0.3),
        interactive: false,
      }).addTo(heatGroup);
    });
  }, [activeHeatFrame, showHeatmap]);

  async function runRoutePlan(params) {
    setLoading(true);
    setError("");
    setRiskFilter("ALL");

    try {
      const res = await fetch(`${API_BASE}/plan-route/`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(params),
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

  function handleSubmit(e) {
    e.preventDefault();
    runRoutePlan({
      origin,
      destination,
      departure_time: departureTime,
      load_weight_lb: Number(loadWeight),
      interval_miles: Number(intervalMiles),
    });
  }

  function handlePresetSelect(preset) {
    setOrigin(preset.origin);
    setDestination(preset.destination);
    setLoadWeight(preset.weight);
    runRoutePlan({
      origin: preset.origin,
      destination: preset.destination,
      departure_time: departureTime,
      load_weight_lb: Number(preset.weight),
      interval_miles: Number(intervalMiles),
    });
  }

  const recommendedRoute = routes.find((r) => r.id === planData?.recommended_route_id);

  return (
    <div style={{ minHeight: "100vh", background: "#f1f5f9", color: "#0f172a" }}>
      {/* Top Navigation Bar */}
      <header
        style={{
          background: "linear-gradient(135deg, #0f172a 0%, #1e293b 100%)",
          color: "#fff",
          padding: "16px 24px",
          borderBottom: "1px solid #334155",
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          flexWrap: "wrap",
          gap: "12px",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
          <div
            style={{
              width: "40px",
              height: "40px",
              borderRadius: "10px",
              background: "#2563eb",
              display: "grid",
              placeItems: "center",
              fontSize: "1.25rem",
              fontWeight: 700,
            }}
          >
            🚛
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: "10px", marginBottom: "6px" }}>
            <img
              src="/logo.svg"
              alt="Journey Map logo"
              style={{ width: "36px", height: "36px", borderRadius: "10px" }}
            />
            <div>
              <h1 style={{ margin: 0, fontSize: "1.35rem", fontWeight: 700, color: "#0f172a", lineHeight: 1.1 }}>
                Journey Map
              </h1>
              <p style={{ margin: 0, fontSize: "0.75rem", color: "#64748b" }}>
                Multi-Route Weather Intelligence • Checkpoint ETAs • Load Stability Risk Engine • 0–48h Heatmap
              </p>
            </div>
          </div>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap" }}>
          {recommendedRoute && (
            <div
              style={{
                background: "rgba(22, 163, 74, 0.2)",
                border: "1px solid #22c55e",
                color: "#86efac",
                padding: "6px 14px",
                borderRadius: "999px",
                fontSize: "0.82rem",
                fontWeight: 600,
              }}
            >
              ✓ Recommended: {recommendedRoute.name} ({recommendedRoute.distance_miles} mi • {recommendedRoute.duration_hours}h)
            </div>
          )}
        </div>
      </header>

      {/* Main Dashboard Grid */}
      <div
        style={{
          maxWidth: "1480px",
          margin: "0 auto",
          display: "grid",
          gridTemplateColumns: "380px 1fr",
          gap: "18px",
          padding: "18px",
          alignItems: "start",
        }}
      >
        {/* Left Sidebar: Trip Planner & Route Cards */}
        <aside style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
          <div
            style={{
              background: "#ffffff",
              borderRadius: "14px",
              padding: "18px",
              border: "1px solid #e2e8f0",
              boxShadow: "0 1px 3px rgba(15, 23, 42, 0.06)",
            }}
          >
            <div style={{ fontSize: "0.78rem", fontWeight: 700, color: "#64748b", textTransform: "uppercase", letterSpacing: "0.05em", marginBottom: "8px" }}>
              Quick Sample Corridors
            </div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: "6px", marginBottom: "14px" }}>
              {SAMPLE_TRIPS.map((preset) => (
                <button
                  key={preset.label}
                  type="button"
                  disabled={loading}
                  onClick={() => handlePresetSelect(preset)}
                  style={{
                    fontSize: "0.75rem",
                    padding: "5px 10px",
                    borderRadius: "999px",
                    border: "1px solid #cbd5e1",
                    background: "#f8fafc",
                    color: "#334155",
                    fontWeight: 600,
                    cursor: loading ? "not-allowed" : "pointer",
                  }}
                >
                  {preset.label}
                </button>
              ))}
            </div>

            <form onSubmit={handleSubmit} style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
              <div>
                <label style={{ display: "block", fontSize: "0.82rem", fontWeight: 600, color: "#334155", marginBottom: "4px" }}>
                  Origin City / Hub
                </label>
                <input
                  type="text"
                  value={origin}
                  onChange={(e) => setOrigin(e.target.value)}
                  placeholder="e.g. Chicago, IL"
                  required
                  style={{
                    width: "100%",
                    padding: "9px 11px",
                    borderRadius: "8px",
                    border: "1px solid #cbd5e1",
                    fontSize: "0.9rem",
                  }}
                />
              </div>

              <div>
                <label style={{ display: "block", fontSize: "0.82rem", fontWeight: 600, color: "#334155", marginBottom: "4px" }}>
                  Destination City / Hub
                </label>
                <input
                  type="text"
                  value={destination}
                  onChange={(e) => setDestination(e.target.value)}
                  placeholder="e.g. Denver, CO"
                  required
                  style={{
                    width: "100%",
                    padding: "9px 11px",
                    borderRadius: "8px",
                    border: "1px solid #cbd5e1",
                    fontSize: "0.9rem",
                  }}
                />
              </div>

              <div>
                <label style={{ display: "block", fontSize: "0.82rem", fontWeight: 600, color: "#334155", marginBottom: "4px" }}>
                  Departure Date & Time
                </label>
                <input
                  type="datetime-local"
                  value={departureTime}
                  onChange={(e) => setDepartureTime(e.target.value)}
                  required
                  style={{
                    width: "100%",
                    padding: "9px 11px",
                    borderRadius: "8px",
                    border: "1px solid #cbd5e1",
                    fontSize: "0.9rem",
                  }}
                />
              </div>

              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "10px" }}>
                <div>
                  <label style={{ display: "block", fontSize: "0.82rem", fontWeight: 600, color: "#334155", marginBottom: "4px" }}>
                    Cargo Load (lb)
                  </label>
                  <input
                    type="number"
                    min="0"
                    step="500"
                    value={loadWeight}
                    onChange={(e) => setLoadWeight(e.target.value)}
                    required
                    style={{
                      width: "100%",
                      padding: "9px 11px",
                      borderRadius: "8px",
                      border: "1px solid #cbd5e1",
                      fontSize: "0.9rem",
                    }}
                  />
                </div>

                <div>
                  <label style={{ display: "block", fontSize: "0.82rem", fontWeight: 600, color: "#334155", marginBottom: "4px" }}>
                    Checkpoint Step
                  </label>
                  <select
                    value={String(intervalMiles)}
                    onChange={(e) => setIntervalMiles(Number(e.target.value))}
                    style={{
                      width: "100%",
                      padding: "9px 11px",
                      borderRadius: "8px",
                      border: "1px solid #cbd5e1",
                      backgroundColor: "#ffffff",
                      color: "#0f172a",
                      fontSize: "0.9rem",
                    }}
                  >
                    <option value="10">10 miles</option>
                    <option value="25">25 miles</option>
                    <option value="50">50 miles</option>
                  </select>
                </div>
              </div>

              <div style={{ fontSize: "0.75rem", color: "#64748b", background: "#f8fafc", padding: "8px 10px", borderRadius: "8px", border: "1px solid #e2e8f0" }}>
                Load Rules: &ge;40 mph wind = <b>No Travel</b> • &gt;30,000 lb + 35–39 mph wind = <b>No Travel</b> • &gt;40,000 lb + 25–34 mph wind = <b>Severe</b>
              </div>

              <button
                type="submit"
                disabled={loading}
                style={{
                  padding: "11px",
                  borderRadius: "10px",
                  border: "none",
                  background: loading ? "#64748b" : "linear-gradient(135deg, #2563eb 0%, #1d4ed8 100%)",
                  color: "#fff",
                  fontSize: "0.92rem",
                  fontWeight: 700,
                  cursor: loading ? "not-allowed" : "pointer",
                  boxShadow: "0 2px 6px rgba(37, 99, 235, 0.25)",
                }}
              >
                {loading ? "Evaluating Routes & Weather..." : "Analyze & Recommend Route"}
              </button>
            </form>

            {error && (
              <div
                style={{
                  marginTop: "12px",
                  background: "#fef2f2",
                  color: "#b91c1c",
                  border: "1px solid #fecaca",
                  borderRadius: "8px",
                  padding: "10px",
                  fontSize: "0.84rem",
                }}
              >
                {error}
              </div>
            )}
          </div>

          {/* Route Comparison Cards */}
          {routes.length > 0 && (
            <div
              style={{
                background: "#ffffff",
                borderRadius: "14px",
                padding: "16px",
                border: "1px solid #e2e8f0",
                boxShadow: "0 1px 3px rgba(15, 23, 42, 0.06)",
                display: "flex",
                flexDirection: "column",
                gap: "10px",
              }}
            >
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <span style={{ fontSize: "0.88rem", fontWeight: 700, color: "#0f172a" }}>
                  Route Comparison ({routes.length} Options)
                </span>
                <span style={{ fontSize: "0.74rem", color: "#64748b" }}>Click to inspect</span>
              </div>

              {routes.map((r, idx) => {
                const selected = activeRoute?.id === r.id;
                const severeTotal = Number((r.summary.severe_miles + r.summary.no_travel_miles).toFixed(1));
                const accentColor = r.is_recommended ? "#16a34a" : ROUTE_PALETTE[idx % ROUTE_PALETTE.length];

                return (
                  <div
                    key={r.id}
                    onClick={() => setSelectedRouteId(r.id)}
                    style={{
                      padding: "12px",
                      borderRadius: "10px",
                      border: selected ? `2px solid ${accentColor}` : "1px solid #e2e8f0",
                      background: selected ? "#f8fafc" : "#ffffff",
                      cursor: "pointer",
                      transition: "all 0.15s ease",
                    }}
                  >
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px" }}>
                      <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                        <span
                          style={{
                            width: "10px",
                            height: "10px",
                            borderRadius: "50%",
                            background: accentColor,
                            display: "inline-block",
                          }}
                        />
                        <strong style={{ fontSize: "0.95rem" }}>{r.name}</strong>
                      </div>
                      {r.is_recommended && (
                        <span
                          style={{
                            background: "#dcfce7",
                            color: "#166534",
                            fontSize: "0.7rem",
                            fontWeight: 800,
                            padding: "3px 8px",
                            borderRadius: "999px",
                            letterSpacing: "0.03em",
                          }}
                        >
                          BEST ROUTE
                        </span>
                      )}
                    </div>

                    <div style={{ fontSize: "0.82rem", color: "#475569", marginTop: "6px", fontWeight: 500 }}>
                      {r.distance_miles} mi • {r.duration_hours} hrs est. drive
                    </div>

                    <div
                      style={{
                        display: "grid",
                        gridTemplateColumns: "repeat(3, 1fr)",
                        gap: "6px",
                        marginTop: "8px",
                        background: "#f1f5f9",
                        padding: "7px 8px",
                        borderRadius: "8px",
                        fontSize: "0.75rem",
                      }}
                    >
                      <div>
                        <div style={{ color: "#64748b" }}>Severe/Stop</div>
                        <div style={{ fontWeight: 700, color: severeTotal > 0 ? "#dc2626" : "#0f172a" }}>
                          {severeTotal} mi
                        </div>
                      </div>
                      <div>
                        <div style={{ color: "#64748b" }}>High Risk</div>
                        <div style={{ fontWeight: 700, color: r.summary.high_miles > 0 ? "#ea580c" : "#0f172a" }}>
                          {r.summary.high_miles} mi
                        </div>
                      </div>
                      <div>
                        <div style={{ color: "#64748b" }}>Avg Risk</div>
                        <div style={{ fontWeight: 700 }}>{r.summary.average_risk}</div>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </aside>

        {/* Right Workspace: Forecast Slider, Map & Checkpoint Table */}
        <main style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
          {/* 0–48h Weather Forecast Slider + Risk Legend */}
          <div
            style={{
              background: "#ffffff",
              borderRadius: "14px",
              padding: "14px 18px",
              border: "1px solid #e2e8f0",
              boxShadow: "0 1px 3px rgba(15, 23, 42, 0.06)",
            }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "10px" }}>
              <div>
                <div style={{ fontSize: "0.95rem", fontWeight: 700 }}>
                  Corridor Weather Forecast Slider:{" "}
                  <span style={{ color: "#2563eb" }}>+{hourOffset}h</span>
                </div>
                <div style={{ fontSize: "0.78rem", color: "#64748b" }}>
                  {activeHeatFrame?.timestamp
                    ? `Forecast Window: ${new Date(activeHeatFrame.timestamp).toLocaleString()}`
                    : "Run a route analysis to scrub the 0–48 hour corridor weather heatmap."}
                </div>
              </div>

              <div style={{ display: "flex", alignItems: "center", gap: "12px", flexWrap: "wrap" }}>
                <div style={{ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }}>
                  {Object.entries(RISK_META).map(([level, meta]) => (
                    <span
                      key={level}
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: "5px",
                        fontSize: "0.72rem",
                        fontWeight: 600,
                        padding: "3px 8px",
                        borderRadius: "999px",
                        background: meta.bg,
                        color: meta.text,
                      }}
                    >
                      <span style={{ width: "7px", height: "7px", borderRadius: "50%", background: meta.color }} />
                      {level}
                    </span>
                  ))}
                </div>

                <label style={{ display: "flex", alignItems: "center", gap: "6px", fontSize: "0.82rem", fontWeight: 600, cursor: "pointer" }}>
                  <input
                    type="checkbox"
                    checked={showHeatmap}
                    onChange={(e) => setShowHeatmap(e.target.checked)}
                  />
                  Heatmap Overlay
                </label>
              </div>
            </div>

            <input
              type="range"
              min="0"
              max="48"
              value={hourOffset}
              onChange={(e) => setHourOffset(Number(e.target.value))}
              style={{ width: "100%", marginTop: "10px", accentColor: "#2563eb", cursor: "pointer" }}
            />
            <div style={{ display: "flex", justifyContent: "space-between", fontSize: "0.72rem", color: "#64748b", fontWeight: 500 }}>
              <span>0h (Departure)</span>
              <span>+12h</span>
              <span>+24h</span>
              <span>+36h</span>
              <span>+48h</span>
            </div>

            {planData && (
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(4, 1fr)",
                  gap: "8px",
                  marginTop: "12px",
                  background: "#f8fafc",
                  padding: "10px 12px",
                  borderRadius: "10px",
                  border: "1px solid #e2e8f0",
                  fontSize: "0.78rem",
                }}
              >
                <div>
                  <span style={{ color: "#64748b" }}>Max Wind (+{hourOffset}h): </span>
                  <b>{frameStats.maxWind} mph</b>
                </div>
                <div>
                  <span style={{ color: "#64748b" }}>Max Rain: </span>
                  <b>{frameStats.maxRain} in/hr</b>
                </div>
                <div>
                  <span style={{ color: "#64748b" }}>Max Snow: </span>
                  <b>{frameStats.maxSnow} in/hr</b>
                </div>
                <div>
                  <span style={{ color: "#64748b" }}>Avg Intensity: </span>
                  <b>{frameStats.avgIntensity}</b>
                </div>
              </div>
            )}
          </div>

          {/* Interactive Leaflet Map */}
          <div
            style={{
              background: "#ffffff",
              borderRadius: "14px",
              padding: "8px",
              border: "1px solid #e2e8f0",
              boxShadow: "0 1px 3px rgba(15, 23, 42, 0.06)",
            }}
          >
            <div
              ref={mapContainerRef}
              style={{
                height: "480px",
                width: "100%",
                borderRadius: "10px",
                overflow: "hidden",
                background: "#e2e8f0",
              }}
            />
          </div>

          {/* Checkpoints Breakdown Table */}
          {activeRoute?.checkpoints?.length > 0 && (
            <div
              style={{
                background: "#ffffff",
                borderRadius: "14px",
                padding: "16px 18px",
                border: "1px solid #e2e8f0",
                boxShadow: "0 1px 3px rgba(15, 23, 42, 0.06)",
              }}
            >
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "10px", marginBottom: "12px" }}>
                <div>
                  <div style={{ fontSize: "0.95rem", fontWeight: 700 }}>
                    {activeRoute.name} — Checkpoint Weather & ETA Log
                  </div>
                  <div style={{ fontSize: "0.78rem", color: "#64748b" }}>
                    Showing {filteredCheckpoints.length} of {activeRoute.checkpoints.length} checkpoints ({intervalMiles}-mile intervals)
                  </div>
                </div>

                <div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
                  {["ALL", "Low", "Moderate", "High", "Severe", "No Travel"].map((lvl) => (
                    <button
                      key={lvl}
                      type="button"
                      onClick={() => setRiskFilter(lvl)}
                      style={{
                        fontSize: "0.74rem",
                        fontWeight: 600,
                        padding: "4px 10px",
                        borderRadius: "999px",
                        border: riskFilter === lvl ? "1px solid #2563eb" : "1px solid #cbd5e1",
                        background: riskFilter === lvl ? "#eff6ff" : "#fff",
                        color: riskFilter === lvl ? "#1d4ed8" : "#475569",
                        cursor: "pointer",
                      }}
                    >
                      {lvl}
                    </button>
                  ))}
                </div>
              </div>

              <div style={{ overflowX: "auto", maxHeight: "340px" }}>
                <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "0.82rem" }}>
                  <thead>
                    <tr style={{ textAlign: "left", borderBottom: "2px solid #e2e8f0", color: "#475569", background: "#f8fafc" }}>
                      <th style={{ padding: "8px 10px" }}>#</th>
                      <th style={{ padding: "8px 10px" }}>Distance</th>
                      <th style={{ padding: "8px 10px" }}>Estimated Arrival (ETA)</th>
                      <th style={{ padding: "8px 10px" }}>Risk Status</th>
                      <th style={{ padding: "8px 10px" }}>Wind</th>
                      <th style={{ padding: "8px 10px" }}>Rain</th>
                      <th style={{ padding: "8px 10px" }}>Snow</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredCheckpoints.map((cp) => {
                      const meta = RISK_META[cp.risk_level] || { color: "#334155", bg: "#f1f5f9", text: "#334155" };
                      return (
                        <tr key={cp.index} style={{ borderBottom: "1px solid #f1f5f9" }}>
                          <td style={{ padding: "8px 10px", fontWeight: 600 }}>{cp.index}</td>
                          <td style={{ padding: "8px 10px" }}>{cp.distance_miles} mi</td>
                          <td style={{ padding: "8px 10px" }}>{new Date(cp.eta).toLocaleString()}</td>
                          <td style={{ padding: "8px 10px" }}>
                            <span
                              style={{
                                background: meta.bg,
                                color: meta.text,
                                fontWeight: 700,
                                fontSize: "0.75rem",
                                padding: "3px 9px",
                                borderRadius: "999px",
                              }}
                            >
                              {cp.risk_level}
                            </span>
                          </td>
                          <td style={{ padding: "8px 10px" }}>{cp.breakdown.wind.value_mph} mph</td>
                          <td style={{ padding: "8px 10px" }}>{cp.breakdown.rain.value_in_hr} in/hr</td>
                          <td style={{ padding: "8px 10px" }}>{cp.breakdown.snow.value_in_hr} in/hr</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </main>
      </div>
    </div>
  );
}