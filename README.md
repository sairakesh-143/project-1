# MediStock AI

MediStock AI is a local medicine-supply decision-support application. It starts with an empty SQLite database and does not seed sample facilities, medicines, inventory, alerts, or consumption. Use manual entry or import records from your facility source. The application does not connect to a hospital system automatically; configure an approved source integration before operational deployment.

## Run locally

Requirements: Node.js 20+ and Python 3.11+.

1. Install frontend packages: `npm install`
2. Create the Python environment and install the API dependencies:

   ```powershell
   py -3.11 -m venv .venv
   .\.venv\Scripts\python -m pip install -r backend\requirements.txt
   ```

3. Start the API:

   ```powershell
   .\.venv\Scripts\python -m uvicorn app:app --app-dir backend --reload
   ```

4. In a second terminal, start the frontend: `npm run dev`
5. Open the Vite URL, normally `http://localhost:5173`.

The API creates an empty `backend/medistock_live.db`. It persists records across restarts. The dashboard refreshes its authenticated database view every five seconds. Firebase web configuration is kept in ignored `.env.local`; `.env.example` documents the variables without embedding the web key. Restart Vite after changing Firebase web configuration.

## Firebase setup

1. In Firebase Console for `solo-level-561a4`, enable **Authentication → Sign-in method → Email/Password** and create a **Firestore Database**.
2. Deploy the included rules: `firebase deploy --only firestore:rules` (after installing/configuring the Firebase CLI for this project).
3. Configure Google Application Default Credentials or set `GOOGLE_APPLICATION_CREDENTIALS` to a Firebase service-account JSON file in the API shell. Keep service-account files outside this repository. The backend verifies ID tokens with Firebase Admin; protected API routes fail closed without credentials.
4. Create an account on the login screen. Its profile (`uid`, email, name, organization, job title, role, timestamps) is saved at `users/{uid}` in Firestore. Users can edit their own profile; they cannot change their role.
5. Grant the first administrator from a trusted machine with Firebase Admin credentials:

   ```powershell
   .\.venv\Scripts\python backend\grant_admin.py admin@example.org
   ```

   The script sets the Firebase Auth custom claim `admin: true` and profile role. The user must sign out and back in. Never grant this claim from the client.

The `/admin` route and Administration navigation are hidden from standard users. Facility and medicine creation/edits require a verified Firebase ID token with the admin claim on both the client and FastAPI server. Authentication profiles live in Firestore; facilities, medicines, inventory, and audit records remain in SQLite.

## First use

1. In **Administration**, add the actual facility records and medicine catalog, or import an inventory CSV that creates these records from its facility and medicine columns.
2. In **Medicine inventory**, add batches manually or have an administrator import inventory CSV. Batch number, quantity, expiry, safety stock, committed stock, and pending deliveries are stored in SQLite.
3. Record consumption daily or import dated consumption history. Manual consumption uses FEFO and deducts the entered quantity from usable batches.
4. Predictions become available only when a facility/medicine pair has seven consecutive daily history records and the newest record is no more than one day old. Until then the forecast is marked **Unknown**; stale or gapped history is not treated as current demand.
5. Use **Redistribution** to assess a possible movement. Assessment is advisory and does not create or execute a transfer.

## CSV formats

Download the current templates from **Medicine inventory**. Inventory files require these headers:

```text
facility_name,facility_type,region,medicine_name,category,unit,lead_time_days,batch_number,quantity,expiry_date,safety_stock
```

Optional inventory columns: `manufacturing_date`, `committed`, `pending`, `cold_chain`, `recalled`, and `cold_chain_storage`. Dates use `YYYY-MM-DD`; quantities and lead times must be non-negative integers. Inventory rows upsert by facility, medicine, and batch number. Use the same batch number only for the same facility and medicine.

Consumption history files require:

```text
facility_name,medicine_name,consumed_on,quantity
```

Consumption import replaces the quantity for a matching facility, medicine, and date, making repeated imports idempotent. Imported history does not alter current stock. Use **Record consumption** when usage should both reduce stock and add a dated history record.

## Calculation and safety notes

- Stock cover uses usable, non-expired, non-recalled stock divided by the mean of the last seven consecutive, fresh daily consumption quantities.
- Risk is a rule-based category compared with supplier lead time and observed demand variability. It is not a calibrated probability or validated ML output.
- Reorder point is lead-time demand plus safety stock. Suggested order is demand for lead time plus 14 days plus safety stock, less usable stock and pending incoming units, clamped to zero.
- Transfer ceiling is limited by donor stock after safety and commitments, selected batch quantity and recipient need through lead time. Expired/recalled batches, incompatible stock, insufficient shelf life, and unconfirmed cold-chain transport/storage are rejected.
- Zero recorded usage is treated as zero demand. Missing/insufficient history is **Unknown**, not **Safe**.

Recommendations are advisory. Human authorization, transport/regulatory confirmation, and production-grade authentication are still required. Do not enter patient data or use this prototype for treatment decisions.

## API and verification

- `GET /api/health`, authenticated `GET /api/snapshot` (dashboard refreshes every five seconds)
- Admin-only `POST/PATCH /api/facilities` and `POST/PATCH /api/medicines`
- Authenticated `POST /api/inventory`, `PATCH /api/batches/{batch_id}`, `POST /api/consumption`
- `PATCH /api/batches/{batch_id}`, `POST /api/consumption`
- `POST /api/import/inventory`, `POST /api/import/consumption`
- `POST /api/redistribution/assess`
- Interactive API docs: `http://127.0.0.1:8000/docs`

Run checks:

```powershell
.\.venv\Scripts\python -m unittest discover -s backend -p test_app.py
npm run lint
npm run build
```

## Current boundary

The configured inventory source of truth is the local SQLite database; Firebase Auth and Firestore store login identity and profiles. No external facility API, PostgreSQL service, production hosting integration, or transfer approval workflow is configured. The assistant and scenario simulator were removed from the navigation. The UI contains no seeded records; all operational values must be entered or imported from a source you trust.