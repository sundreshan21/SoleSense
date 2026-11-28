# 👟 Diabetic Foot Scan

A single-page clinical dashboard for a pair of smart slippers with 4 FSR pressure sensors and 2 temperature sensors per foot. Runs entirely offline on a laptop.

---

## Quick Start

```powershell
# 1. Install dependencies (one time)
pip install -r requirements.txt

# 2. Start the server
cd c:\Users\Admin\SoleSense
python -m uvicorn app:app --host 0.0.0.0 --port 8000

# 3. Open in your browser
# http://localhost:8000
```

---

## File Layout

```
SoleSense/
├── app.py               ← FastAPI backend (all endpoints)
├── requirements.txt     ← Python dependencies
├── scans.csv            ← Auto-created; logs every prediction
├── README.md
│
├── static/
│   ├── index.html       ← Single-page app (all three screens)
│   ├── app.js           ← All JS logic (no framework)
│   └── style.css        ← All styles (no CDN)
│
│   ── Optional model files (place in the same folder as app.py) ──
├── risk_ann.keras       ← Keras ANN (3-class softmax output)
├── scaler.pkl           ← sklearn StandardScaler fitted to same 8 features
└── risk_model.pkl       ← sklearn RandomForest (predict_proba, 3 classes)
```

---

## Placing Model Files

| File | What it is | Where to put it |
|------|-----------|-----------------|
| `risk_ann.keras` | Trained Keras model | Same folder as `app.py` |
| `scaler.pkl` | sklearn StandardScaler | Same folder as `app.py` |
| `risk_model.pkl` | sklearn Random Forest | Same folder as `app.py` |

The server checks for them at startup and falls back gracefully:
1. **ANN** (`risk_ann.keras` + `scaler.pkl`) — requires TensorFlow installed
2. **Random Forest** (`risk_model.pkl`) — requires scikit-learn (always installed)
3. **Rule-based fallback** — built in, always works

The 8-feature vector fed to any model is (in order):
`temp_left, temp_right, temp_diff, pressure_1, pressure_2, pressure_3, pressure_4, max_pressure`

---

## API Reference

### `GET /api/simulate?scenario=random|normal|moderate|high`
Returns a full simulated reading for both feet.

```json
{
  "left":  { "t1": 31.08, "t2": 30.98, "p": [0.30, 0.25, 0.22, 0.31] },
  "right": { "t1": 31.44, "t2": 31.20, "p": [0.28, 0.33, 0.24, 0.29] },
  "scenario": "normal"
}
```

### `POST /api/predict`
```json
// Request
{ "temp_left": 31.5, "temp_right": 34.8, "pressures": [0.6, 0.5, 0.4, 0.3] }

// Response
{ "stage": 2, "label": "High", "probabilities": [0.1, 0.1, 0.8], "model": "Rules" }
```

### `POST /data`  — ESP32 live data ingestion
```json
// Request (send every 2 s from each slipper)
{ "foot": "left", "t1": 31.2, "t2": 31.0, "p": [0.3, 0.4, 0.2, 0.5] }

// Response
{ "status": "ok", "foot": "left", "count": 1 }
```

### `GET /api/live`
Returns averaged readings from the last 20 POSTed samples per foot.
```json
{ "left": { "t1": 31.2, "t2": 31.0, "p": [0.3, 0.4, 0.2, 0.5] }, "right": null }
```

---

## ESP32 Integration

Point your ESP32 firmware at:
```
POST http://<laptop-ip>:8000/data
Content-Type: application/json
```

Send JSON every 2 seconds:
```json
{ "foot": "right", "t1": 34.5, "t2": 35.1, "p": [0.7, 0.5, 0.6, 0.8] }
```

Switch the UI to **Live** mode — connection dots will turn green when data arrives.

---

## Scan Log

Every scan is appended to `scans.csv`:

| Column | Description |
|--------|-------------|
| timestamp | ISO 8601 UTC |
| stage | 0 / 1 / 2 |
| label | Low / Moderate / High |
| temp_left | Average of left T1+T2 |
| temp_right | Average of right T1+T2 |
| temp_diff | Absolute difference |
| max_pressure | Highest pressure reading |
| model | ANN / RandomForest / Rules |

---

> ⚕️ **Screening aid, not a diagnosis.** Prototype model trained on simulated data.
