from __future__ import annotations

import csv
import io
import json
import math
import os
import sqlite3
import statistics
import uuid
from contextlib import contextmanager
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Iterator

import firebase_admin
from firebase_admin import auth as firebase_auth, credentials
from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from google.auth.exceptions import DefaultCredentialsError, GoogleAuthError, TimeoutError as GoogleTimeoutError, TransportError
from google.auth.transport import requests as google_requests
from google.oauth2 import id_token as google_id_token
from pydantic import BaseModel, Field


ROOT = Path(__file__).parent


def _default_database_path() -> Path:
    if os.environ.get("VERCEL") or os.environ.get("AWS_LAMBDA_FUNCTION_NAME"):
        return Path("/tmp/medistock_live.db")
    return ROOT / "medistock_live.db"


DATABASE = Path(os.environ.get("MEDISTOCK_DATABASE_PATH") or _default_database_path())
ALLOWED_ORIGINS = [value.strip() for value in os.environ.get("MEDISTOCK_ALLOWED_ORIGINS", "http://localhost:5173,http://127.0.0.1:5173").split(",") if value.strip()]
FIREBASE_PROJECT_ID = os.environ.get("FIREBASE_PROJECT_ID", "solo-level-561a4")
bearer_scheme = HTTPBearer(auto_error=False)
app = FastAPI(title="MediStock AI", version="0.2.0", description="Live, local medicine supply decision support", redirect_slashes=False)
app.add_middleware(CORSMiddleware, allow_origins=ALLOWED_ORIGINS, allow_methods=["*"], allow_headers=["*"])
_INITIALIZED_DATABASES: set[Path] = set()
_GOOGLE_REQUEST = google_requests.Request()


def _has_admin_credentials() -> bool:
    return bool(
        os.environ.get("FIREBASE_SERVICE_ACCOUNT_JSON")
        or os.environ.get("GOOGLE_APPLICATION_CREDENTIALS_JSON")
        or os.environ.get("GOOGLE_APPLICATION_CREDENTIALS")
    )


def _firebase_app() -> firebase_admin.App:
    try:
        return firebase_admin.get_app()
    except ValueError:
        service_account_raw = os.environ.get("FIREBASE_SERVICE_ACCOUNT_JSON") or os.environ.get("GOOGLE_APPLICATION_CREDENTIALS_JSON")
        if service_account_raw:
            cert = credentials.Certificate(json.loads(service_account_raw))
            return firebase_admin.initialize_app(cert, options={"projectId": FIREBASE_PROJECT_ID})
        return firebase_admin.initialize_app(options={"projectId": FIREBASE_PROJECT_ID})


def verify_firebase_token(credentials_header: HTTPAuthorizationCredentials | None = Depends(bearer_scheme)) -> dict[str, Any]:
    if credentials_header is None:
        raise HTTPException(status_code=401, detail="Sign in is required.", headers={"WWW-Authenticate": "Bearer"})
    if not FIREBASE_PROJECT_ID:
        raise HTTPException(status_code=503, detail="Set FIREBASE_PROJECT_ID and configure Firebase Admin credentials for the API.")
    if _has_admin_credentials():
        try:
            firebase_app = _firebase_app()
            return firebase_auth.verify_id_token(credentials_header.credentials, app=firebase_app, check_revoked=True)
        except (DefaultCredentialsError, ValueError, json.JSONDecodeError) as error:
            raise HTTPException(status_code=503, detail="Firebase Admin credentials are not configured for this API.") from error
        except (firebase_auth.InvalidIdTokenError, firebase_auth.ExpiredIdTokenError, firebase_auth.RevokedIdTokenError) as error:
            raise HTTPException(status_code=401, detail="Your session is invalid or expired. Sign in again.", headers={"WWW-Authenticate": "Bearer"}) from error
    try:
        decoded = google_id_token.verify_firebase_token(credentials_header.credentials, _GOOGLE_REQUEST, audience=FIREBASE_PROJECT_ID)
    except (TransportError, GoogleTimeoutError) as error:
        raise HTTPException(status_code=503, detail="Unable to verify your session with Firebase right now.") from error
    except (ValueError, GoogleAuthError) as error:
        raise HTTPException(status_code=401, detail="Your session is invalid or expired. Sign in again.", headers={"WWW-Authenticate": "Bearer"}) from error
    decoded.setdefault("uid", decoded.get("sub", ""))
    return decoded


def require_admin(token: dict[str, Any] = Depends(verify_firebase_token)) -> dict[str, Any]:
    if token.get("admin") is not True:
        raise HTTPException(status_code=403, detail="Administrator permission is required.")
    return token


@contextmanager
def database() -> Iterator[sqlite3.Connection]:
    DATABASE.parent.mkdir(parents=True, exist_ok=True)
    connection = sqlite3.connect(DATABASE, timeout=10)
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA foreign_keys = ON")
    try:
        yield connection
        connection.commit()
    except Exception:
        connection.rollback()
        raise
    finally:
        connection.close()


def initialize_database() -> None:
    with database() as connection:
        connection.executescript("""
            CREATE TABLE IF NOT EXISTS facilities (
                id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, facility_type TEXT NOT NULL,
                region TEXT NOT NULL DEFAULT '', cold_chain_storage INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
            );
            CREATE TABLE IF NOT EXISTS medicines (
                id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, category TEXT NOT NULL DEFAULT '',
                unit TEXT NOT NULL, lead_time INTEGER NOT NULL CHECK(lead_time >= 0),
                cold_chain INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
            );
            CREATE TABLE IF NOT EXISTS inventory (
                facility_id TEXT NOT NULL REFERENCES facilities(id), medicine_id TEXT NOT NULL REFERENCES medicines(id),
                safety_stock INTEGER NOT NULL DEFAULT 0 CHECK(safety_stock >= 0),
                committed INTEGER NOT NULL DEFAULT 0 CHECK(committed >= 0),
                pending INTEGER NOT NULL DEFAULT 0 CHECK(pending >= 0),
                updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                PRIMARY KEY(facility_id, medicine_id)
            );
            CREATE TABLE IF NOT EXISTS batches (
                id TEXT PRIMARY KEY, facility_id TEXT NOT NULL REFERENCES facilities(id),
                medicine_id TEXT NOT NULL REFERENCES medicines(id), batch_number TEXT NOT NULL,
                quantity INTEGER NOT NULL CHECK(quantity >= 0), expiry_date TEXT NOT NULL,
                manufacturing_date TEXT, recalled INTEGER NOT NULL DEFAULT 0,
                compatible INTEGER NOT NULL DEFAULT 1, cold_chain INTEGER NOT NULL DEFAULT 0,
                updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                UNIQUE(facility_id, medicine_id, batch_number)
            );
            CREATE TABLE IF NOT EXISTS consumption_history (
                facility_id TEXT NOT NULL REFERENCES facilities(id), medicine_id TEXT NOT NULL REFERENCES medicines(id),
                consumed_on TEXT NOT NULL, quantity INTEGER NOT NULL CHECK(quantity >= 0),
                PRIMARY KEY(facility_id, medicine_id, consumed_on)
            );
            CREATE TABLE IF NOT EXISTS redistribution_proposals (
                id TEXT PRIMARY KEY, donor_facility_id TEXT NOT NULL REFERENCES facilities(id),
                recipient_facility_id TEXT NOT NULL REFERENCES facilities(id), medicine_id TEXT NOT NULL REFERENCES medicines(id),
                batch_id TEXT NOT NULL REFERENCES batches(id), quantity INTEGER NOT NULL CHECK(quantity > 0),
                status TEXT NOT NULL DEFAULT 'Proposed', created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
            );
            CREATE TABLE IF NOT EXISTS audit_logs (
                id INTEGER PRIMARY KEY AUTOINCREMENT, actor TEXT NOT NULL, action TEXT NOT NULL,
                details TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
            );
            CREATE TABLE IF NOT EXISTS app_state (key TEXT PRIMARY KEY, value INTEGER NOT NULL);
            INSERT OR IGNORE INTO app_state(key, value) VALUES ('revision', 0);
        """)
    _INITIALIZED_DATABASES.add(DATABASE)


def ensure_database_initialized() -> None:
    if DATABASE not in _INITIALIZED_DATABASES:
        initialize_database()


def bump_revision(connection: sqlite3.Connection) -> None:
    connection.execute("UPDATE app_state SET value = value + 1 WHERE key = 'revision'")


def read_revision() -> int:
    ensure_database_initialized()
    with database() as connection:
        row = connection.execute("SELECT value FROM app_state WHERE key = 'revision'").fetchone()
        return int(row["value"]) if row else 0


def risk_for(days_remaining: float | None, lead_time: int, variability_ratio: float = 0) -> str:
    if days_remaining is None:
        return "Unknown"
    adjusted_cover = days_remaining / (1 + min(max(variability_ratio, 0), 2))
    if adjusted_cover <= min(3, lead_time * 0.25):
        return "Critical"
    if adjusted_cover <= lead_time:
        return "High"
    if adjusted_cover <= lead_time + 7:
        return "Watch"
    return "Safe"


def forecast_stock(stock: int, daily_consumption: float | None, lead_time: int, pending: int = 0, safety_stock: int = 0, variability_ratio: float = 0) -> dict[str, Any]:
    if min(stock, pending, safety_stock, lead_time) < 0 or (daily_consumption is not None and daily_consumption < 0):
        raise ValueError("Stock, consumption, lead time, pending orders, and safety stock must be non-negative.")
    if not all(math.isfinite(value) for value in (stock, pending, safety_stock, lead_time, variability_ratio)) or (daily_consumption is not None and not math.isfinite(daily_consumption)):
        raise ValueError("Forecast inputs must be finite numbers.")
    if daily_consumption is None:
        return {"available": stock, "pending": pending, "dailyConsumption": None, "daysRemaining": None, "stockoutDate": None, "risk": "Unknown", "reorderPoint": None, "suggestedOrder": None, "forecastMethod": "Insufficient consumption history; at least 7 daily records required"}
    usable = stock + pending
    days = usable / daily_consumption if daily_consumption > 0 else None
    risk = "Safe" if daily_consumption == 0 else risk_for(days, lead_time, variability_ratio)
    stockout_date = (date.today() + timedelta(days=math.ceil(days))).isoformat() if days is not None else None
    return {
        "available": stock, "pending": pending, "dailyConsumption": round(daily_consumption, 2),
        "daysRemaining": round(days, 1) if days is not None else None, "stockoutDate": stockout_date,
        "risk": risk, "reorderPoint": math.ceil(daily_consumption * lead_time + safety_stock),
        "suggestedOrder": max(0, math.ceil(daily_consumption * (lead_time + 14) + safety_stock - usable)),
        "forecastMethod": "Recent 7-day moving average; observed consumption history",
    }


def transferable_quantity(donor_stock: int, donor_safety_stock: int, committed: int, recipient_stock: int, recipient_daily_demand: float, target_cover_days: int) -> int:
    if min(donor_stock, donor_safety_stock, committed, recipient_stock, target_cover_days) < 0 or recipient_daily_demand < 0:
        raise ValueError("Transfer inputs must be non-negative.")
    safe_surplus = max(0, donor_stock - donor_safety_stock - committed)
    recipient_need = max(0, math.ceil(recipient_daily_demand * target_cover_days - recipient_stock))
    return min(safe_surplus, recipient_need)


def assess_transfer(donor: dict[str, Any], recipient: dict[str, Any], quantity: int, transit_hours: int) -> dict[str, Any]:
    reasons: list[str] = []
    batch = donor["batch"]
    if quantity <= 0:
        reasons.append("No positive quantity is available to transfer.")
    if batch["recalled"] or batch["expired"]:
        reasons.append("The donor batch is expired or recalled.")
    if quantity > batch["quantity"]:
        reasons.append("Requested quantity exceeds the selected batch quantity.")
    if not batch["compatible"]:
        reasons.append("Medicine or batch compatibility has not been verified.")
    if batch["coldChain"] and not donor["coldChainTransport"]:
        reasons.append("Required cold-chain transport is not confirmed.")
    if batch["coldChain"] and not recipient["coldChainStorage"]:
        reasons.append("Recipient cold-chain storage has not been verified.")
    if batch["expiryDays"] <= math.ceil(transit_hours / 24) + 7:
        reasons.append("The batch does not have sufficient remaining shelf life for transit and a 7-day buffer.")
    safe_quantity = transferable_quantity(donor["stock"], donor["safetyStock"], donor["committed"], recipient["stock"], recipient["dailyDemand"], recipient["targetCoverDays"])
    if quantity > safe_quantity:
        reasons.append(f"Requested quantity exceeds the safe transferable limit of {safe_quantity} {donor['unit']}.")
    return {"safe": not reasons, "safeQuantity": safe_quantity, "reasons": reasons}


class FacilityCreate(BaseModel):
    name: str = Field(min_length=2, max_length=160)
    type: str = Field(min_length=2, max_length=80)
    region: str = Field(default="", max_length=120)
    coldChainStorage: bool = False


class MedicineCreate(BaseModel):
    name: str = Field(min_length=2, max_length=160)
    category: str = Field(default="", max_length=120)
    unit: str = Field(min_length=1, max_length=40)
    leadTime: int = Field(ge=0, le=365)
    coldChain: bool = False


class FacilityUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=2, max_length=160)
    type: str | None = Field(default=None, min_length=2, max_length=80)
    region: str | None = Field(default=None, max_length=120)
    coldChainStorage: bool | None = None


class MedicineUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=2, max_length=160)
    category: str | None = Field(default=None, max_length=120)
    unit: str | None = Field(default=None, min_length=1, max_length=40)
    leadTime: int | None = Field(default=None, ge=0, le=365)
    coldChain: bool | None = None


class InventoryCreate(BaseModel):
    facilityId: str
    medicineId: str
    batchNumber: str = Field(min_length=1, max_length=100)
    quantity: int = Field(ge=0)
    expiryDate: date
    manufacturingDate: date | None = None
    safetyStock: int = Field(default=0, ge=0)
    committed: int = Field(default=0, ge=0)
    pending: int = Field(default=0, ge=0)
    recalled: bool = False
    compatible: bool = True
    coldChain: bool | None = None


class ConsumptionCreate(BaseModel):
    facilityId: str
    medicineId: str
    consumedOn: date
    quantity: int = Field(gt=0)


class BatchUpdate(BaseModel):
    quantity: int | None = Field(default=None, ge=0)
    expiryDate: date | None = None
    recalled: bool | None = None
    compatible: bool | None = None


class TransferRequest(BaseModel):
    donorInventoryId: str
    recipientInventoryId: str
    donorBatchId: str
    quantity: int = Field(gt=0)
    transitHours: int = Field(ge=0, le=240)
    coldChainTransport: bool = False


def save_inventory_record(connection: sqlite3.Connection, request: InventoryCreate) -> str:
    medicine = connection.execute("SELECT cold_chain FROM medicines WHERE id = ?", (request.medicineId,)).fetchone()
    facility = connection.execute("SELECT id FROM facilities WHERE id = ?", (request.facilityId,)).fetchone()
    if medicine is None or facility is None:
        raise ValueError("Select an existing facility and medicine before adding stock.")
    cold_chain = request.coldChain if request.coldChain is not None else bool(medicine["cold_chain"])
    existing_batch = connection.execute("SELECT id FROM batches WHERE facility_id=? AND medicine_id=? AND batch_number=?", (request.facilityId, request.medicineId, request.batchNumber.strip())).fetchone()
    batch_id = existing_batch["id"] if existing_batch else str(uuid.uuid4())
    connection.execute("""
        INSERT INTO batches(id, facility_id, medicine_id, batch_number, quantity, expiry_date, manufacturing_date, recalled, compatible, cold_chain)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(facility_id, medicine_id, batch_number) DO UPDATE SET
            quantity=excluded.quantity, expiry_date=excluded.expiry_date, manufacturing_date=excluded.manufacturing_date,
            recalled=excluded.recalled, compatible=excluded.compatible, cold_chain=excluded.cold_chain, updated_at=CURRENT_TIMESTAMP
    """, (batch_id, request.facilityId, request.medicineId, request.batchNumber.strip(), request.quantity, request.expiryDate.isoformat(), request.manufacturingDate.isoformat() if request.manufacturingDate else None, int(request.recalled), int(request.compatible), int(cold_chain)))
    connection.execute("""
        INSERT INTO inventory(facility_id, medicine_id, safety_stock, committed, pending)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(facility_id, medicine_id) DO UPDATE SET
            safety_stock=excluded.safety_stock, committed=excluded.committed, pending=excluded.pending, updated_at=CURRENT_TIMESTAMP
    """, (request.facilityId, request.medicineId, request.safetyStock, request.committed, request.pending))
    connection.execute("INSERT INTO audit_logs(actor, action, details) VALUES ('local-api', 'inventory-upsert', ?)", (f"{request.facilityId}:{request.medicineId}:{request.batchNumber}",))
    return batch_id


def get_snapshot() -> dict[str, Any]:
    ensure_database_initialized()
    today = date.today()
    with database() as connection:
        facilities = [dict(id=row["id"], name=row["name"], type=row["facility_type"], region=row["region"], coldChainStorage=bool(row["cold_chain_storage"])) for row in connection.execute("SELECT * FROM facilities ORDER BY name")]
        medicines = [dict(id=row["id"], name=row["name"], category=row["category"], unit=row["unit"], leadTime=row["lead_time"], coldChain=bool(row["cold_chain"])) for row in connection.execute("SELECT * FROM medicines ORDER BY name")]
        inventory_config = { (row["facility_id"], row["medicine_id"]): dict(safetyStock=row["safety_stock"], committed=row["committed"], pending=row["pending"]) for row in connection.execute("SELECT * FROM inventory") }
        batch_rows = connection.execute("""
            SELECT b.*, CAST(julianday(b.expiry_date) - julianday(?) AS INTEGER) AS expiry_days
            FROM batches b ORDER BY b.expiry_date, b.batch_number
        """, (today.isoformat(),)).fetchall()
        history_rows = connection.execute("SELECT * FROM consumption_history ORDER BY consumed_on").fetchall()
        revision_row = connection.execute("SELECT value FROM app_state WHERE key='revision'").fetchone()

    facility_map = {item["id"]: item for item in facilities}
    medicine_map = {item["id"]: item for item in medicines}
    batches_by_key: dict[tuple[str, str], list[dict[str, Any]]] = {}
    keys = set(inventory_config)
    for row in batch_rows:
        key = (row["facility_id"], row["medicine_id"])
        keys.add(key)
        batches_by_key.setdefault(key, []).append({
            "id": row["id"], "batchNumber": row["batch_number"], "quantity": row["quantity"],
            "expiryDate": row["expiry_date"], "expiryDays": row["expiry_days"],
            "expired": row["expiry_date"] < today.isoformat(), "recalled": bool(row["recalled"]),
            "compatible": bool(row["compatible"]), "coldChain": bool(row["cold_chain"]),
        })
    history_by_key: dict[tuple[str, str], list[dict[str, Any]]] = {}
    history = []
    for row in history_rows:
        key = (row["facility_id"], row["medicine_id"])
        history_by_key.setdefault(key, []).append({"date": row["consumed_on"], "quantity": row["quantity"]})
        history.append({"facilityId": row["facility_id"], "medicineId": row["medicine_id"], "date": row["consumed_on"], "quantity": row["quantity"]})

    inventory = []
    alerts = []
    for facility_id, medicine_id in sorted(keys):
        facility_data = facility_map.get(facility_id)
        medicine = medicine_map.get(medicine_id)
        if facility_data is None or medicine is None:
            continue
        key = (facility_id, medicine_id)
        batches = batches_by_key.get(key, [])
        valid_batches = [batch for batch in batches if not batch["expired"] and not batch["recalled"]]
        available = sum(batch["quantity"] for batch in valid_batches)
        records = history_by_key.get(key, [])
        recent = records[-7:]
        recent_dates = [date.fromisoformat(record["date"]) for record in recent]
        consecutive_days = len(recent_dates) == 7 and all((right - left).days == 1 for left, right in zip(recent_dates, recent_dates[1:]))
        fresh_history = consecutive_days and (today - recent_dates[-1]).days <= 1
        daily = sum(record["quantity"] for record in recent) / 7 if fresh_history else None
        variability = statistics.pstdev([record["quantity"] for record in recent]) / daily if daily else 0
        config = inventory_config.get(key, {"safetyStock": 0, "committed": 0, "pending": 0})
        forecast = forecast_stock(available, daily, medicine["leadTime"], config["pending"], config["safetyStock"], variability)
        item = {
            "id": f"{facility_id}::{medicine_id}", "facilityId": facility_id, "facility": facility_data["name"],
            "medicineId": medicine_id, "medicine": medicine["name"], "category": medicine["category"], "unit": medicine["unit"],
            "stock": available, "totalOnHand": sum(batch["quantity"] for batch in batches),
            "safetyStock": config["safetyStock"], "committed": config["committed"], "pending": config["pending"],
            "dailyDemand": round(daily, 2) if daily is not None else None, "leadTime": medicine["leadTime"],
            "batches": batches, "forecast": forecast,
        }
        inventory.append(item)
        for batch in batches:
            if batch["expired"]:
                alerts.append({"id": f"EXP-{batch['id']}", "type": "Expired medicine", "severity": "Critical", "facility": item["facility"], "medicine": item["medicine"], "message": f"Batch {batch['batchNumber']} is expired.", "createdAt": "Now"})
            elif batch["expiryDays"] <= 30:
                alerts.append({"id": f"EXP-{batch['id']}", "type": "Expiry warning", "severity": "Warning", "facility": item["facility"], "medicine": item["medicine"], "message": f"Batch {batch['batchNumber']} expires in {batch['expiryDays']} days.", "createdAt": "Now"})
        if forecast["risk"] in ("Critical", "High", "Watch"):
            alerts.append({"id": f"RISK-{item['id']}", "type": "Stockout risk", "severity": forecast["risk"], "facility": item["facility"], "medicine": item["medicine"], "message": f"About {forecast['daysRemaining']} days of usable stock at recent demand.", "createdAt": "Now"})

    return {"facilities": facilities, "medicines": medicines, "inventory": inventory, "history": history, "alerts": alerts, "generatedAt": datetime.now(timezone.utc).isoformat(), "dataLabel": "Live database", "revision": int(revision_row["value"]) if revision_row else 0}


@app.middleware("http")
async def initialize_on_request(request: Request, call_next: Any) -> Any:
    ensure_database_initialized()
    return await call_next(request)


@app.on_event("startup")
def startup() -> None:
    initialize_database()


@app.get("/api/health")
def health() -> dict[str, Any]:
    return {"status": "ok", "source": "sqlite", "revision": read_revision()}


@app.get("/api/snapshot", dependencies=[Depends(verify_firebase_token)])
def snapshot() -> dict[str, Any]:
    return get_snapshot()


@app.post("/api/facilities", status_code=201)
def create_facility(request: FacilityCreate, token: dict[str, Any] = Depends(require_admin)) -> dict[str, str]:
    facility_id = str(uuid.uuid4())
    try:
        with database() as connection:
            connection.execute("INSERT INTO facilities(id, name, facility_type, region, cold_chain_storage) VALUES (?, ?, ?, ?, ?)", (facility_id, request.name.strip(), request.type.strip(), request.region.strip(), int(request.coldChainStorage)))
            connection.execute("INSERT INTO audit_logs(actor, action, details) VALUES (?, 'facility-created', ?)", (f"firebase:{token['uid']}", facility_id))
            bump_revision(connection)
    except sqlite3.IntegrityError as error:
        raise HTTPException(status_code=409, detail="A facility with that name already exists.") from error
    return {"id": facility_id, "name": request.name.strip()}


@app.patch("/api/facilities/{facility_id}")
def update_facility(facility_id: str, request: FacilityUpdate, token: dict[str, Any] = Depends(require_admin)) -> dict[str, Any]:
    fields = request.model_dump(exclude_unset=True)
    if not fields:
        raise HTTPException(status_code=422, detail="Provide at least one facility field to update.")
    columns = {"name": "name", "type": "facility_type", "region": "region", "coldChainStorage": "cold_chain_storage"}
    changes = {columns[key]: int(value) if key == "coldChainStorage" and value is not None else value.strip() if isinstance(value, str) else value for key, value in fields.items()}
    with database() as connection:
        if connection.execute("SELECT 1 FROM facilities WHERE id=?", (facility_id,)).fetchone() is None:
            raise HTTPException(status_code=404, detail="Facility not found.")
        setters = ", ".join(f"{field}=?" for field in changes)
        try:
            connection.execute(f"UPDATE facilities SET {setters} WHERE id=?", (*changes.values(), facility_id))
        except sqlite3.IntegrityError as error:
            raise HTTPException(status_code=409, detail="A facility with that name already exists.") from error
        connection.execute("INSERT INTO audit_logs(actor, action, details) VALUES (?, 'facility-updated', ?)", (f"firebase:{token['uid']}", facility_id))
        bump_revision(connection)
    return get_snapshot()


@app.post("/api/medicines", status_code=201)
def create_medicine(request: MedicineCreate, token: dict[str, Any] = Depends(require_admin)) -> dict[str, str]:
    medicine_id = str(uuid.uuid4())
    try:
        with database() as connection:
            connection.execute("INSERT INTO medicines(id, name, category, unit, lead_time, cold_chain) VALUES (?, ?, ?, ?, ?, ?)", (medicine_id, request.name.strip(), request.category.strip(), request.unit.strip(), request.leadTime, int(request.coldChain)))
            connection.execute("INSERT INTO audit_logs(actor, action, details) VALUES (?, 'medicine-created', ?)", (f"firebase:{token['uid']}", medicine_id))
            bump_revision(connection)
    except sqlite3.IntegrityError as error:
        raise HTTPException(status_code=409, detail="A medicine with that name already exists.") from error
    return {"id": medicine_id, "name": request.name.strip()}


@app.patch("/api/medicines/{medicine_id}")
def update_medicine(medicine_id: str, request: MedicineUpdate, token: dict[str, Any] = Depends(require_admin)) -> dict[str, Any]:
    fields = request.model_dump(exclude_unset=True)
    if not fields:
        raise HTTPException(status_code=422, detail="Provide at least one medicine field to update.")
    columns = {"name": "name", "category": "category", "unit": "unit", "leadTime": "lead_time", "coldChain": "cold_chain"}
    changes = {columns[key]: int(value) if key == "coldChain" and value is not None else value.strip() if isinstance(value, str) else value for key, value in fields.items()}
    with database() as connection:
        if connection.execute("SELECT 1 FROM medicines WHERE id=?", (medicine_id,)).fetchone() is None:
            raise HTTPException(status_code=404, detail="Medicine not found.")
        setters = ", ".join(f"{field}=?" for field in changes)
        try:
            connection.execute(f"UPDATE medicines SET {setters} WHERE id=?", (*changes.values(), medicine_id))
        except sqlite3.IntegrityError as error:
            raise HTTPException(status_code=409, detail="A medicine with that name already exists.") from error
        connection.execute("INSERT INTO audit_logs(actor, action, details) VALUES (?, 'medicine-updated', ?)", (f"firebase:{token['uid']}", medicine_id))
        bump_revision(connection)
    return get_snapshot()


@app.post("/api/inventory", status_code=201, dependencies=[Depends(verify_firebase_token)])
def create_inventory(request: InventoryCreate) -> dict[str, Any]:
    try:
        with database() as connection:
            batch_id = save_inventory_record(connection, request)
            bump_revision(connection)
    except ValueError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error
    except sqlite3.IntegrityError as error:
        raise HTTPException(status_code=409, detail="Inventory record conflicts with existing data.") from error
    return {"batchId": batch_id, "snapshot": get_snapshot()}


@app.patch("/api/batches/{batch_id}", dependencies=[Depends(verify_firebase_token)])
def update_batch(batch_id: str, request: BatchUpdate) -> dict[str, Any]:
    changes = {"quantity": request.quantity, "expiry_date": request.expiryDate.isoformat() if request.expiryDate else None, "recalled": int(request.recalled) if request.recalled is not None else None, "compatible": int(request.compatible) if request.compatible is not None else None}
    changes = {key: value for key, value in changes.items() if value is not None}
    if not changes:
        raise HTTPException(status_code=422, detail="Provide at least one batch field to update.")
    with database() as connection:
        if connection.execute("SELECT 1 FROM batches WHERE id=?", (batch_id,)).fetchone() is None:
            raise HTTPException(status_code=404, detail="Batch not found.")
        setters = ", ".join(f"{field}=?" for field in changes)
        connection.execute(f"UPDATE batches SET {setters}, updated_at=CURRENT_TIMESTAMP WHERE id=?", (*changes.values(), batch_id))
        connection.execute("INSERT INTO audit_logs(actor, action, details) VALUES ('local-api', 'batch-updated', ?)", (batch_id,))
        bump_revision(connection)
    return get_snapshot()


@app.post("/api/consumption", dependencies=[Depends(verify_firebase_token)])
def record_consumption(request: ConsumptionCreate) -> dict[str, Any]:
    if request.consumedOn > date.today():
        raise HTTPException(status_code=422, detail="Consumption date cannot be in the future.")
    with database() as connection:
        batches = connection.execute("""
            SELECT id, quantity FROM batches WHERE facility_id=? AND medicine_id=? AND recalled=0 AND expiry_date>=?
            ORDER BY expiry_date, batch_number
        """, (request.facilityId, request.medicineId, date.today().isoformat())).fetchall()
        available = sum(row["quantity"] for row in batches)
        if available < request.quantity:
            raise HTTPException(status_code=409, detail=f"Insufficient usable stock: {available} units available.")
        remaining = request.quantity
        for batch in batches:
            used = min(remaining, batch["quantity"])
            if used:
                connection.execute("UPDATE batches SET quantity=quantity-?, updated_at=CURRENT_TIMESTAMP WHERE id=?", (used, batch["id"]))
                remaining -= used
            if remaining == 0:
                break
        connection.execute("""
            INSERT INTO consumption_history(facility_id, medicine_id, consumed_on, quantity) VALUES (?, ?, ?, ?)
            ON CONFLICT(facility_id, medicine_id, consumed_on) DO UPDATE SET quantity=quantity+excluded.quantity
        """, (request.facilityId, request.medicineId, request.consumedOn.isoformat(), request.quantity))
        connection.execute("INSERT INTO audit_logs(actor, action, details) VALUES ('local-api', 'consumption-recorded', ?)", (f"{request.facilityId}:{request.medicineId}:{request.quantity}",))
        bump_revision(connection)
    return get_snapshot()


def import_inventory_csv(contents: str) -> dict[str, int]:
    reader = csv.DictReader(io.StringIO(contents))
    required = {"facility_name", "facility_type", "region", "medicine_name", "category", "unit", "lead_time_days", "batch_number", "quantity", "expiry_date", "safety_stock"}
    if reader.fieldnames is None or not required.issubset(set(reader.fieldnames)):
        raise HTTPException(status_code=422, detail=f"CSV headers must include: {', '.join(sorted(required))}.")
    imported = 0
    try:
        with database() as connection:
            for line, row in enumerate(reader, start=2):
                try:
                    facility_name = row["facility_name"].strip()
                    medicine_name = row["medicine_name"].strip()
                    facility = connection.execute("SELECT id FROM facilities WHERE lower(name)=lower(?)", (facility_name,)).fetchone()
                    if facility is None:
                        facility_id = str(uuid.uuid4())
                        connection.execute("INSERT INTO facilities(id,name,facility_type,region,cold_chain_storage) VALUES (?,?,?,?,?)", (facility_id, facility_name, row["facility_type"].strip(), row["region"].strip(), int(row.get("cold_chain_storage", "false").strip().lower() in ("1", "true", "yes"))))
                    else:
                        facility_id = facility["id"]
                    medicine = connection.execute("SELECT id FROM medicines WHERE lower(name)=lower(?)", (medicine_name,)).fetchone()
                    cold_chain = row.get("cold_chain", "false").strip().lower() in ("1", "true", "yes")
                    if medicine is None:
                        medicine_id = str(uuid.uuid4())
                        connection.execute("INSERT INTO medicines(id,name,category,unit,lead_time,cold_chain) VALUES(?,?,?,?,?,?)", (medicine_id, medicine_name, row["category"].strip(), row["unit"].strip(), int(row["lead_time_days"]), int(cold_chain)))
                    else:
                        medicine_id = medicine["id"]
                    record = InventoryCreate(facilityId=facility_id, medicineId=medicine_id, batchNumber=row["batch_number"], quantity=int(row["quantity"]), expiryDate=date.fromisoformat(row["expiry_date"]), manufacturingDate=date.fromisoformat(row["manufacturing_date"]) if row.get("manufacturing_date", "").strip() else None, safetyStock=int(row["safety_stock"]), committed=int(row.get("committed", "0") or 0), pending=int(row.get("pending", "0") or 0), recalled=row.get("recalled", "false").strip().lower() in ("1", "true", "yes"), coldChain=cold_chain if "cold_chain" in row and row["cold_chain"].strip() else None)
                    save_inventory_record(connection, record)
                    imported += 1
                except (ValueError, sqlite3.IntegrityError) as error:
                    raise HTTPException(status_code=422, detail=f"Invalid inventory CSV row {line}: {error}") from error
            if imported:
                bump_revision(connection)
    except HTTPException:
        raise
    return {"importedRows": imported}


@app.post("/api/import/inventory", dependencies=[Depends(require_admin)])
async def upload_inventory_csv(request: Request) -> dict[str, Any]:
    body = await request.body()
    if len(body) > 5_000_000:
        raise HTTPException(status_code=413, detail="CSV must be smaller than 5 MB.")
    try:
        contents = body.decode("utf-8-sig")
    except UnicodeDecodeError as error:
        raise HTTPException(status_code=422, detail="CSV must be UTF-8 encoded.") from error
    result = import_inventory_csv(contents)
    return {**result, "snapshot": get_snapshot()}


@app.post("/api/import/consumption", dependencies=[Depends(verify_firebase_token)])
async def upload_consumption_csv(request: Request) -> dict[str, Any]:
    body = await request.body()
    try:
        contents = body.decode("utf-8-sig")
    except UnicodeDecodeError as error:
        raise HTTPException(status_code=422, detail="CSV must be UTF-8 encoded.") from error
    reader = csv.DictReader(io.StringIO(contents))
    required = {"facility_name", "medicine_name", "consumed_on", "quantity"}
    if reader.fieldnames is None or not required.issubset(set(reader.fieldnames)):
        raise HTTPException(status_code=422, detail="CSV headers must include facility_name, medicine_name, consumed_on, quantity.")
    count = 0
    with database() as connection:
        for line, row in enumerate(reader, start=2):
            facility = connection.execute("SELECT id FROM facilities WHERE lower(name)=lower(?)", (row["facility_name"].strip(),)).fetchone()
            medicine = connection.execute("SELECT id FROM medicines WHERE lower(name)=lower(?)", (row["medicine_name"].strip(),)).fetchone()
            if facility is None or medicine is None:
                raise HTTPException(status_code=422, detail=f"Unknown facility or medicine on consumption CSV row {line}.")
            try:
                consumed_on = date.fromisoformat(row["consumed_on"])
                quantity = int(row["quantity"])
                if quantity < 0 or consumed_on > date.today():
                    raise ValueError("quantity must be non-negative and date cannot be in the future")
            except ValueError as error:
                raise HTTPException(status_code=422, detail=f"Invalid consumption CSV row {line}: {error}") from error
            connection.execute("""
                INSERT INTO consumption_history(facility_id,medicine_id,consumed_on,quantity) VALUES(?,?,?,?)
                ON CONFLICT(facility_id,medicine_id,consumed_on) DO UPDATE SET quantity=excluded.quantity
            """, (facility["id"], medicine["id"], consumed_on.isoformat(), quantity))
            count += 1
        if count:
            bump_revision(connection)
    return {"importedRows": count, "snapshot": get_snapshot()}


@app.post("/api/redistribution/assess", dependencies=[Depends(verify_firebase_token)])
def assess_redistribution(request: TransferRequest) -> dict[str, Any]:
    current = get_snapshot()
    by_id = {item["id"]: item for item in current["inventory"]}
    donor = by_id.get(request.donorInventoryId)
    recipient = by_id.get(request.recipientInventoryId)
    if donor is None or recipient is None:
        raise HTTPException(status_code=404, detail="Inventory record not found.")
    if donor["medicineId"] != recipient["medicineId"]:
        raise HTTPException(status_code=422, detail="Donor and recipient medicines must match.")
    batch = next((item for item in donor["batches"] if item["id"] == request.donorBatchId), None)
    if batch is None:
        raise HTTPException(status_code=404, detail="Donor batch not found.")
    if recipient["dailyDemand"] is None:
        raise HTTPException(status_code=409, detail="Recipient needs at least seven daily consumption records before a safe transfer quantity can be calculated.")
    donor_data = {"stock": donor["stock"], "safetyStock": donor["safetyStock"], "committed": donor["committed"], "unit": donor["unit"], "batch": batch, "coldChainTransport": request.coldChainTransport}
    facility_by_id = {item["id"]: item for item in current["facilities"]}
    recipient_data = {"stock": recipient["stock"], "dailyDemand": recipient["dailyDemand"], "targetCoverDays": max(1, recipient["leadTime"]), "coldChainStorage": facility_by_id[recipient["facilityId"]]["coldChainStorage"]}
    result = assess_transfer(donor_data, recipient_data, request.quantity, request.transitHours)
    return {**result, "donor": donor["facility"], "recipient": recipient["facility"], "medicine": donor["medicine"], "quantity": request.quantity, "approvalRequired": True, "advisoryOnly": True}