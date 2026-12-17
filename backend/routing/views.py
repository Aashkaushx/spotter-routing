from rest_framework.views import APIView
from rest_framework.response import Response
from rest_framework import status

from .services import analyze_truck_routes


class PlanRouteView(APIView):
    def post(self, request):
        origin = request.data.get("origin")
        destination = request.data.get("destination")
        departure_time = request.data.get("departure_time")
        load_weight_lb = request.data.get("load_weight_lb")
        interval_miles = request.data.get("interval_miles", 25)

        if not origin or not destination or not departure_time or load_weight_lb is None:
            return Response(
                {
                    "error": "Required fields: origin, destination, departure_time, load_weight_lb"
                },
                status=status.HTTP_400_BAD_REQUEST,
            )

        try:
            load_weight_val = float(load_weight_lb)
            interval_val = int(interval_miles)
            result = analyze_truck_routes(
                origin=str(origin),
                destination=str(destination),
                departure_iso=str(departure_time),
                load_weight_lb=load_weight_val,
                interval_miles=interval_val,
            )
            return Response(result, status=status.HTTP_200_OK)
        except ValueError as exc:
            return Response({"error": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        except Exception:
            return Response(
                {"error": "Unable to plan route right now. Please check the locations and try again."},
                status=status.HTTP_500_INTERNAL_SERVER_ERROR,
            )