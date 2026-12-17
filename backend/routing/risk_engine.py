from dataclasses import dataclass
from typing import List, Dict, Any

RISK_ORDER = {
    "Low": 1,
    "Moderate": 2,
    "High": 3,
    "Severe": 4,
    "No Travel": 5,
}


def _to_float(val: Any, default: float = 0.0) -> float:
    if val is None or val == "":
        return default
    try:
        return float(val)
    except (TypeError, ValueError):
        return default


def classify_wind(wind_mph: float) -> str:
    w = _to_float(wind_mph, 0.0)
    if w >= 55:
        return "No Travel"
    if w >= 45:
        return "Severe"
    if w >= 35:
        return "High"
    if w >= 25:
        return "Moderate"
    return "Low"


def classify_rain(rain_in_hr: float) -> str:
    r = _to_float(rain_in_hr, 0.0)
    if r > 1.00:
        return "No Travel"
    if r >= 0.50:
        return "Severe"
    if r >= 0.25:
        return "High"
    if r >= 0.10:
        return "Moderate"
    return "Low"


def classify_snow(snow_in_hr: float) -> str:
    s = _to_float(snow_in_hr, 0.0)
    if s > 3.0:
        return "No Travel"
    if s >= 2.0:
        return "Severe"
    if s >= 1.0:
        return "High"
    if s >= 0.5:
        return "Moderate"
    return "Low"


def evaluate_checkpoint_risk(
    wind_mph: float,
    rain_in_hr: float,
    snow_in_hr: float,
    load_weight_lb: float,
) -> Dict[str, Any]:
    w_val = _to_float(wind_mph, 0.0)
    r_val = _to_float(rain_in_hr, 0.0)
    s_val = _to_float(snow_in_hr, 0.0)
    load_val = _to_float(load_weight_lb, 0.0)

    w_level = classify_wind(w_val)
    r_level = classify_rain(r_val)
    s_level = classify_snow(s_val)

    # Base risk is the highest risk among wind, rain, and snow
    levels = [w_level, r_level, s_level]
    final_level = max(levels, key=lambda lvl: RISK_ORDER.get(lvl, 1))

    # Load rules overrides (per assessment spec)
    if w_val >= 55:
        final_level = "No Travel"
    elif 45 <= w_val < 55 and load_val > 30000:
        final_level = "No Travel"
    elif 35 <= w_val < 45 and load_val > 40000:
        if RISK_ORDER.get(final_level, 1) < RISK_ORDER["Severe"]:
            final_level = "Severe"

    final_score = RISK_ORDER.get(final_level, 1)

    return {
        "risk_level": final_level,
        "risk_score": final_score,
        "breakdown": {
            "wind": {"value_mph": w_val, "level": w_level},
            "rain": {"value_in_hr": r_val, "level": r_level},
            "snow": {"value_in_hr": s_val, "level": s_level},
        },
    }


def score_route(checkpoints: List[Dict[str, Any]], travel_time_hours: float) -> Dict[str, Any]:
    """
    Each checkpoint dict should have:
- 'segment_miles': float (distance represented by this checkpoint segment)
- 'risk_level': str
- 'risk_score': int
    """
    severe_miles = 0.0
    high_miles = 0.0
    no_travel_miles = 0.0
    weighted_risk_sum = 0.0
    total_miles = 0.0
    t_hours = _to_float(travel_time_hours, 0.0)

    for cp in checkpoints or []:
        miles = _to_float(cp.get("segment_miles", 0.0), 0.0)
        lvl = cp.get("risk_level", "Low")
        score = _to_float(cp.get("risk_score", RISK_ORDER.get(lvl, 1)), 1.0)

        total_miles += miles
        weighted_risk_sum += score * miles

        if lvl == "No Travel":
            no_travel_miles += miles
        elif lvl == "Severe":
            severe_miles += miles
        elif lvl == "High":
            high_miles += miles

    avg_risk = (weighted_risk_sum / total_miles) if total_miles > 0 else 1.0

    # Recommendation priority tuple:
    # 1. Fewest Severe miles (including No Travel miles)
    # 2. Fewest High miles
    # 3. Lowest average risk
    # 4. Shortest travel time
    ranking_key = (
        round(severe_miles + no_travel_miles, 4),
        round(high_miles, 4),
        round(avg_risk, 4),
        round(t_hours, 4),
    )

    return {
        "severe_miles": round(severe_miles, 2),
        "no_travel_miles": round(no_travel_miles, 2),
        "high_miles": round(high_miles, 2),
        "average_risk": round(avg_risk, 2),
        "travel_time_hours": round(t_hours, 2),
        "_ranking_key": ranking_key,
    }


def recommend_best_route(routes: List[Dict[str, Any]]) -> Dict[str, Any]:
    if not routes:
        raise ValueError("No routes provided for recommendation.")
    return min(routes, key=lambda r: r["summary"]["_ranking_key"])