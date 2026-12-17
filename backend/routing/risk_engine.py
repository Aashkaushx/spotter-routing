from dataclasses import dataclass
from typing import List, Dict, Any

RISK_ORDER = {
    "Low": 1,
    "Moderate": 2,
    "High": 3,
    "Severe": 4,
    "No Travel": 5,
}


def classify_wind(wind_mph: float) -> str:
    if wind_mph >= 40:
        return "No Travel"
    if wind_mph >= 35:
        return "Severe"
    if wind_mph >= 25:
        return "High"
    if wind_mph >= 15:
        return "Moderate"
    return "Low"


def classify_rain(rain_in_hr: float) -> str:
    if rain_in_hr > 0.50:
        return "No Travel"
    if rain_in_hr >= 0.25:
        return "Severe"
    if rain_in_hr >= 0.10:
        return "High"
    if rain_in_hr >= 0.03:
        return "Moderate"
    return "Low"


def classify_snow(snow_in_hr: float) -> str:
    if snow_in_hr > 1.0:
        return "No Travel"
    if snow_in_hr >= 0.75:
        return "Severe"
    if snow_in_hr >= 0.25:
        return "High"
    if snow_in_hr >= 0.05:
        return "Moderate"
    return "Low"


def evaluate_checkpoint_risk(
    wind_mph: float,
    rain_in_hr: float,
    snow_in_hr: float,
    load_weight_lb: float,
) -> Dict[str, Any]:
    w_level = classify_wind(wind_mph)
    r_level = classify_rain(rain_in_hr)
    s_level = classify_snow(snow_in_hr)

    # Base risk is the highest risk among wind, rain, and snow
    levels = [w_level, r_level, s_level]
    final_level = max(levels, key=lambda lvl: RISK_ORDER[lvl])

    # Load rules overrides
    if wind_mph >= 55:
        final_level = "No Travel"
    elif 45 <= wind_mph < 54 and load_weight_lb > 30000:
        final_level = "No Travel"
    elif 35 <= wind_mph < 44 and load_weight_lb > 40000:
        if RISK_ORDER[final_level] < RISK_ORDER["Severe"]:
            final_level = "Severe"

    return {
        "risk_level": final_level,
        "risk_score": RISK_ORDER[final_level],
        "breakdown": {
            "wind": {"value_mph": wind_mph, "level": w_level},
            "rain": {"value_in_hr": rain_in_hr, "level": r_level},
            "snow": {"value_in_hr": snow_in_hr, "level": s_level},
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

    for cp in checkpoints:
        miles = float(cp.get("segment_miles", 0.0))
        lvl = cp.get("risk_level", "Low")
        score = float(cp.get("risk_score", 1))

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
    # 1. Fewest Severe miles (treating No Travel as severe/blocked too)
    # 2. Fewest High miles
    # 3. Lowest average risk
    # 4. Shortest travel time
    ranking_key = (
        round(severe_miles + no_travel_miles, 4),
        round(high_miles, 4),
        round(avg_risk, 4),
        round(travel_time_hours, 4),
    )

    return {
        "severe_miles": round(severe_miles, 2),
        "no_travel_miles": round(no_travel_miles, 2),
        "high_miles": round(high_miles, 2),
        "average_risk": round(avg_risk, 2),
        "travel_time_hours": round(travel_time_hours, 2),
        "_ranking_key": ranking_key,
    }


def recommend_best_route(routes: List[Dict[str, Any]]) -> Dict[str, Any]:
    if not routes:
        raise ValueError("No routes provided for recommendation.")
    return min(routes, key=lambda r: r["summary"]["_ranking_key"])