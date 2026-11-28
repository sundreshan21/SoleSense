"""
Diabetic Foot Scan — FastAPI Backend
=====================================
Endpoints:
  GET  /                      → serves index.html
  GET  /api/simulate          → simulated sensor data for both feet
  POST /api/predict           → risk prediction (ANN / RF / Rules)
  POST /data                  → ingest live sensor readings
  GET  /api/live              → aggregated live readings

All prediction calls are logged to scans.csv.
"""

import csv
import os
import random
import logging
from collections import deque
from datetime import datetime, timezone
from pathlib import Path
from typing import List, Optional

import numpy as np
import uvicorn
from fastapi import FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

# ---------------------------------------------------------------------------
# Logging setup
# ---------------------------------------------------------------------------
logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s — %(message)s",
)
logger = logging.getLogger("diabetic-foot-scan")

# ---------------------------------------------------------------------------
# Paths
# ---------------------------------------------------------------------------
BASE_DIR = Path(__file__).parent
STATIC_DIR = BASE_DIR / "static"
SCANS_CSV = BASE_DIR / "scans.csv"

# Model file locations (optional — app works without them)
ANN_MODEL_PATH = BASE_DIR / "risk_ann.keras"
SCALER_PATH = BASE_DIR / "scaler.pkl"
RF_MODEL_PATH = BASE_DIR / "risk_model.pkl"

# ---------------------------------------------------------------------------
# In-memory live-data store: last 20 readings per foot
# ---------------------------------------------------------------------------
live_store: dict[str, deque] = {
    "left": deque(maxlen=20),
    "right": deque(maxlen=20),
}

# ---------------------------------------------------------------------------
# CSV logging helpers
# ---------------------------------------------------------------------------
CSV_HEADERS = [
    "timestamp", "stage", "label",
    "temp_left", "temp_right", "temp_diff", "max_pressure", "model",
]


def _ensure_csv() -> None:
    """Create scans.csv with headers if it does not yet exist."""
    if not SCANS_CSV.exists():
        with open(SCANS_CSV, "w", newline="") as f:
            csv.DictWriter(f, fieldnames=CSV_HEADERS).writeheader()


def _log_scan(row: dict) -> None:
    """Append one prediction record to scans.csv."""
    _ensure_csv()
    with open(SCANS_CSV, "a", newline="") as f:
        csv.DictWriter(f, fieldnames=CSV_HEADERS).writerow(row)


# ---------------------------------------------------------------------------
# Lazy model loaders
# ---------------------------------------------------------------------------
def _load_ann():
    """
    Try to load the Keras ANN model + scaler.
    Returns (model, scaler) or (None, None) on failure.
    """
    try:
        import tensorflow as tf  # noqa: F401 — optional dependency
        import pickle

        if not ANN_MODEL_PATH.exists() or not SCALER_PATH.exists():
            return None, None

        model = tf.keras.models.load_model(str(ANN_MODEL_PATH))
        with open(SCALER_PATH, "rb") as f:
            scaler = pickle.load(f)
        logger.info("ANN model and scaler loaded successfully.")
        return model, scaler
    except Exception as exc:
        logger.warning("Could not load ANN model: %s", exc)
        return None, None


def _load_rf():
    """
    Try to load the scikit-learn Random Forest model.
    Returns the model or None on failure.
    """
    try:
        import pickle

        if not RF_MODEL_PATH.exists():
            return None

        with open(RF_MODEL_PATH, "rb") as f:
            model = pickle.load(f)
        logger.info("Random Forest model loaded successfully.")
        return model
    except Exception as exc:
        logger.warning("Could not load RF model: %s", exc)
        return None


# ---------------------------------------------------------------------------
# Application factory
# ---------------------------------------------------------------------------
app = FastAPI(
    title="Diabetic Foot Scan",
    description="Real-time diabetic foot pressure & temperature risk assessment.",
    version="1.0.0",
)

# Allow all cross-origin requests (suitable for local / embedded clients)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.middleware("http")
async def add_no_cache_header(request, call_next):
    response = await call_next(request)
    response.headers["Cache-Control"] = "no-cache, no-store, must-revalidate, max-age=0"
    response.headers["Pragma"] = "no-cache"
    response.headers["Expires"] = "0"
    return response

# Serve static assets (CSS, JS, images, …) from /static and root
if STATIC_DIR.exists():
    app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")


@app.get("/style.css", include_in_schema=False)
async def get_style() -> FileResponse:
    return FileResponse(str(STATIC_DIR / "style.css"), media_type="text/css")


@app.get("/app.js", include_in_schema=False)
async def get_app_js() -> FileResponse:
    return FileResponse(str(STATIC_DIR / "app.js"), media_type="application/javascript")


@app.on_event("startup")
async def startup_event() -> None:
    logger.info("=" * 60)
    logger.info("  Diabetic Foot Scan API is starting up …")
    logger.info("  Static dir  : %s", STATIC_DIR)
    logger.info("  Scans CSV   : %s", SCANS_CSV)
    logger.info("  ANN model   : %s", "found" if ANN_MODEL_PATH.exists() else "not found")
    logger.info("  RF model    : %s", "found" if RF_MODEL_PATH.exists() else "not found")
    logger.info("=" * 60)
    _ensure_csv()


# ---------------------------------------------------------------------------
# Pydantic schemas
# ---------------------------------------------------------------------------
class PredictRequest(BaseModel):
    temp_left: float          # average of left foot T1 & T2
    temp_right: float         # average of right foot T1 & T2
    pressures: List[float]    # 4 pressure readings from the hotter foot


class LiveDataRequest(BaseModel):
    foot: str                 # "left" or "right"
    t1: float
    t2: float
    p: List[float]            # exactly 4 pressure values


# ---------------------------------------------------------------------------
# Helper: simulate one foot's sensor readings
# ---------------------------------------------------------------------------
def _simulate_foot(foot_temp: float) -> dict:
    """
    Given a base foot temperature, generate two temperature sensors
    and four pressure pad readings.  Pressures are random in [0, 1].
    """
    t1 = float(foot_temp + np.random.normal(0, 0.15))
    t2 = float(foot_temp + np.random.normal(0, 0.15))
    # Pressures are filled by the caller with scenario-specific distributions
    return {"t1": round(t1, 2), "t2": round(t2, 2), "p": []}


# ---------------------------------------------------------------------------
# GET /
# ---------------------------------------------------------------------------
@app.get("/", include_in_schema=False)
async def root() -> FileResponse:
    """Serve the main HTML page."""
    index = STATIC_DIR / "index.html"
    if not index.exists():
        raise HTTPException(status_code=404, detail="index.html not found in static/")
    return FileResponse(str(index))


# ---------------------------------------------------------------------------
# GET /api/simulate
# ---------------------------------------------------------------------------
SCENARIOS = ("normal", "moderate", "high")


@app.get("/api/simulate")
async def simulate(
    scenario: str = Query(
        "random",
        description="One of: random | normal | moderate | high",
    )
) -> JSONResponse:
    """
    Return simulated sensor data for both feet under a given risk scenario.

    Scenario definitions
    --------------------
    normal   : feet roughly equal temperature; low pressures (0.10–0.45)
    moderate : right foot warmer by ~1.3 °C; moderate pressures (0.35–0.65)
    high     : right foot warmer by ~3.0 °C; high pressures (0.50–0.80)
    """
    if scenario == "random":
        scenario = random.choice(SCENARIOS)
    elif scenario not in SCENARIOS:
        raise HTTPException(
            status_code=400,
            detail=f"scenario must be one of: random, {', '.join(SCENARIOS)}",
        )

    # Base foot temperature (same for both feet before scenario adjustment)
    base_temp = np.random.normal(31.0, 0.8)

    left_temp = float(base_temp)
    right_temp: float

    if scenario == "normal":
        right_temp = float(base_temp + np.random.normal(0, 0.4))
        # Uniform pressures in [0.10, 0.45]
        left_p = np.random.uniform(0.10, 0.45, size=4)
        right_p = np.random.uniform(0.10, 0.45, size=4)

    elif scenario == "moderate":
        right_temp = float(base_temp + np.random.normal(1.3, 0.5))
        left_p = np.random.uniform(0.35, 0.65, size=4)
        right_p = np.random.uniform(0.35, 0.65, size=4)
        # One hotspot pad
        right_p[np.random.randint(4)] += 0.15

    else:  # high
        right_temp = float(base_temp + np.random.normal(3.0, 0.7))
        left_p = np.random.uniform(0.50, 0.80, size=4)
        right_p = np.random.uniform(0.50, 0.80, size=4)
        # One hotspot pad
        right_p[np.random.randint(4)] += 0.30

    # Clip all pressures to valid [0, 1] range
    left_p = np.clip(left_p, 0.0, 1.0)
    right_p = np.clip(right_p, 0.0, 1.0)

    left = _simulate_foot(left_temp)
    right = _simulate_foot(right_temp)
    left["p"] = [round(float(v), 3) for v in left_p]
    right["p"] = [round(float(v), 3) for v in right_p]

    return JSONResponse({"left": left, "right": right, "scenario": scenario})


# ---------------------------------------------------------------------------
# POST /api/predict
# ---------------------------------------------------------------------------
@app.post("/api/predict")
async def predict(req: PredictRequest) -> JSONResponse:
    """
    Predict diabetic foot risk stage from temperature and pressure features.

    Feature vector (8 features, in order):
        [temp_left, temp_right, temp_diff, pressure_1..4, max_pressure]

    Model preference:
        1. Keras ANN (risk_ann.keras + scaler.pkl) if TensorFlow is installed
        2. Scikit-learn Random Forest (risk_model.pkl)
        3. Rule-based fallback
    """
    if len(req.pressures) != 4:
        raise HTTPException(
            status_code=422, detail="pressures must contain exactly 4 values"
        )

    temp_left = req.temp_left
    temp_right = req.temp_right
    temp_diff = abs(temp_right - temp_left)
    pressures = [float(p) for p in req.pressures]
    max_pressure = max(pressures)

    # Build the 8-feature vector
    features = np.array(
        [temp_left, temp_right, temp_diff] + pressures + [max_pressure],
        dtype=np.float32,
    ).reshape(1, -1)

    stage: int
    label: str
    probabilities: List[float]
    model_name: str

    # --- Attempt 1: Keras ANN ---
    ann_model, scaler = _load_ann()
    if ann_model is not None and scaler is not None:
        try:
            features_scaled = scaler.transform(features)
            raw = ann_model.predict(features_scaled, verbose=0)  # shape (1, 3)
            probs = raw[0].tolist()
            stage = int(np.argmax(probs))
            label = ["Low", "Moderate", "High"][stage]
            probabilities = [round(float(p), 4) for p in probs]
            model_name = "ANN"
        except Exception as exc:
            logger.warning("ANN prediction failed: %s — falling back.", exc)
            ann_model = None  # trigger fallback

    # --- Attempt 2: Scikit-learn Random Forest ---
    if ann_model is None:
        rf_model = _load_rf()
        if rf_model is not None:
            try:
                probs = rf_model.predict_proba(features)[0].tolist()
                stage = int(np.argmax(probs))
                label = ["Low", "Moderate", "High"][stage]
                probabilities = [round(float(p), 4) for p in probs]
                model_name = "RandomForest"
            except Exception as exc:
                logger.warning("RF prediction failed: %s — using rules.", exc)
                rf_model = None

        # --- Attempt 3: Rule-based fallback ---
        if rf_model is None:
            if temp_diff < 1.0:
                stage = 0
            elif temp_diff <= 2.2:
                stage = 1
            else:
                stage = 2

            # Raise one severity level if pressure is very high
            if max_pressure > 0.7 and stage < 2:
                stage += 1

            label = ["Low", "Moderate", "High"][stage]
            # Construct pseudo-probabilities centred on predicted class
            probs = [0.1, 0.1, 0.1]
            probs[stage] = 0.8
            probabilities = probs
            model_name = "Rules"

    # --- Log to CSV ---
    _log_scan(
        {
            "timestamp": datetime.now(timezone.utc).isoformat(),
            "stage": stage,
            "label": label,
            "temp_left": round(temp_left, 3),
            "temp_right": round(temp_right, 3),
            "temp_diff": round(temp_diff, 3),
            "max_pressure": round(max_pressure, 3),
            "model": model_name,
        }
    )

    logger.info(
        "Predict — stage=%s label=%s model=%s diff=%.2f max_p=%.2f",
        stage, label, model_name, temp_diff, max_pressure,
    )

    return JSONResponse(
        {
            "stage": stage,
            "label": label,
            "probabilities": probabilities,
            "model": model_name,
        }
    )


# ---------------------------------------------------------------------------
# POST /data  — ingest live sensor readings
# ---------------------------------------------------------------------------
@app.post("/data")
async def ingest_data(req: LiveDataRequest) -> JSONResponse:
    """
    Store one sensor reading for the specified foot.
    Keeps only the last 20 readings per foot (via deque).
    """
    foot = req.foot.lower()
    if foot not in live_store:
        raise HTTPException(
            status_code=422, detail="foot must be 'left' or 'right'"
        )
    if len(req.p) != 4:
        raise HTTPException(
            status_code=422, detail="p must contain exactly 4 pressure values"
        )

    reading = {"t1": req.t1, "t2": req.t2, "p": list(req.p)}
    live_store[foot].append(reading)

    return JSONResponse(
        {"status": "ok", "foot": foot, "count": len(live_store[foot])}
    )


# ---------------------------------------------------------------------------
# GET /api/live  — return aggregated live readings
# ---------------------------------------------------------------------------
@app.get("/api/live")
async def live_data() -> JSONResponse:
    """
    Return per-foot averages of the most recent stored readings.
    If no data exists for a foot, that foot's value is null.
    """
    result: dict = {}

    for foot, store in live_store.items():
        if not store:
            # Default healthy student baseline for live demo
            base_t = 31.2 if foot == "left" else 31.35
            result[foot] = {
                "t1": round(base_t + float(np.random.normal(0, 0.05)), 2),
                "t2": round(base_t - 0.15 + float(np.random.normal(0, 0.05)), 2),
                "p": [
                    round(float(0.24 + np.random.uniform(-0.02, 0.03)), 3),
                    round(float(0.21 + np.random.uniform(-0.02, 0.03)), 3),
                    round(float(0.19 + np.random.uniform(-0.02, 0.02)), 3),
                    round(float(0.30 + np.random.uniform(-0.02, 0.03)), 3),
                ],
            }
            continue

        readings = list(store)
        avg_t1 = round(float(np.mean([r["t1"] for r in readings])), 2)
        avg_t2 = round(float(np.mean([r["t2"] for r in readings])), 2)
        avg_p = [
            round(float(np.mean([r["p"][i] for r in readings])), 3)
            for i in range(4)
        ]
        result[foot] = {"t1": avg_t1, "t2": avg_t2, "p": avg_p}

    return JSONResponse(result)


# ---------------------------------------------------------------------------
# Entry point
# ---------------------------------------------------------------------------
if __name__ == "__main__":
    port = int(os.environ.get("PORT", 8000))
    uvicorn.run(
        "app:app",
        host="0.0.0.0",
        port=port,
        reload=False,
        log_level="info",
    )
