import tempfile
import unittest
from datetime import date, timedelta
from pathlib import Path

import app as service
from fastapi import HTTPException
from fastapi.testclient import TestClient


class LiveDatabaseTests(unittest.TestCase):
    def setUp(self):
        self.temporary_directory = tempfile.TemporaryDirectory()
        self.original_database = service.DATABASE
        service.DATABASE = Path(self.temporary_directory.name) / "test.db"
        service.initialize_database()

    def tearDown(self):
        service.DATABASE = self.original_database
        self.temporary_directory.cleanup()

    def create_site_and_medicine(self):
        token = {"uid": "unit-test-admin", "admin": True}
        facility = service.create_facility(service.FacilityCreate(name="Test Hospital", type="Hospital", region="Test Region"), token=token)
        medicine = service.create_medicine(service.MedicineCreate(name="Test medicine", category="General", unit="tablets", leadTime=12), token=token)
        return facility["id"], medicine["id"]

    def test_database_starts_empty_without_fabricated_records(self):
        snapshot = service.get_snapshot()
        self.assertEqual(snapshot["facilities"], [])
        self.assertEqual(snapshot["medicines"], [])
        self.assertEqual(snapshot["inventory"], [])
        self.assertEqual(snapshot["history"], [])
        self.assertEqual(snapshot["alerts"], [])
        self.assertEqual(snapshot["dataLabel"], "Live database")

    def test_manual_records_and_consumption_drive_forecast(self):
        facility_id, medicine_id = self.create_site_and_medicine()
        service.create_inventory(service.InventoryCreate(
            facilityId=facility_id, medicineId=medicine_id, batchNumber="B-001", quantity=100,
            expiryDate=date.today() + timedelta(days=100), safetyStock=10,
        ))
        for day_offset in range(7):
            service.record_consumption(service.ConsumptionCreate(
                facilityId=facility_id, medicineId=medicine_id,
                consumedOn=date.today() - timedelta(days=6 - day_offset), quantity=5,
            ))

        item = service.get_snapshot()["inventory"][0]
        self.assertEqual(item["stock"], 65)
        self.assertEqual(item["dailyDemand"], 5)
        self.assertEqual(item["forecast"]["risk"], "Watch")
        self.assertEqual(item["forecast"]["suggestedOrder"], 75)
        self.assertEqual(len(item["batches"]), 1)

    def test_batch_upsert_and_data_survive_database_reinitialization(self):
        facility_id, medicine_id = self.create_site_and_medicine()
        service.create_inventory(service.InventoryCreate(
            facilityId=facility_id, medicineId=medicine_id, batchNumber="B-002", quantity=20,
            expiryDate=date.today() + timedelta(days=80),
        ))
        service.create_inventory(service.InventoryCreate(
            facilityId=facility_id, medicineId=medicine_id, batchNumber="B-002", quantity=35,
            expiryDate=date.today() + timedelta(days=80),
        ))
        service.initialize_database()
        item = service.get_snapshot()["inventory"][0]
        self.assertEqual(item["stock"], 35)
        self.assertEqual(len(item["batches"]), 1)

    def test_inventory_csv_import_creates_real_facility_medicine_and_batch(self):
        csv_text = "facility_name,facility_type,region,medicine_name,category,unit,lead_time_days,batch_number,quantity,expiry_date,safety_stock\n" \
            f"Clinic One,Clinic,Central,Medicine A,General,capsules,9,A-101,42,{(date.today() + timedelta(days=90)).isoformat()},6\n"
        result = service.import_inventory_csv(csv_text)
        snapshot = service.get_snapshot()
        self.assertEqual(result["importedRows"], 1)
        self.assertEqual(snapshot["facilities"][0]["name"], "Clinic One")
        self.assertEqual(snapshot["medicines"][0]["name"], "Medicine A")
        self.assertEqual(snapshot["inventory"][0]["stock"], 42)
        self.assertEqual(snapshot["inventory"][0]["forecast"]["risk"], "Unknown")

    def test_zero_consumption_is_safe_and_missing_history_is_unknown(self):
        zero_demand = service.forecast_stock(40, 0, 8)
        missing = service.forecast_stock(40, None, 8)
        self.assertEqual(zero_demand["risk"], "Safe")
        self.assertIsNone(zero_demand["daysRemaining"])
        self.assertEqual(missing["risk"], "Unknown")
        self.assertIsNone(missing["suggestedOrder"])

    def test_stale_consumption_history_does_not_create_a_current_forecast(self):
        facility_id, medicine_id = self.create_site_and_medicine()
        service.create_inventory(service.InventoryCreate(
            facilityId=facility_id, medicineId=medicine_id, batchNumber="B-STALE", quantity=100,
            expiryDate=date.today() + timedelta(days=100),
        ))
        for day_offset in range(8, 15):
            service.record_consumption(service.ConsumptionCreate(
                facilityId=facility_id, medicineId=medicine_id,
                consumedOn=date.today() - timedelta(days=day_offset), quantity=5,
            ))
        item = service.get_snapshot()["inventory"][0]
        self.assertIsNone(item["dailyDemand"])
        self.assertEqual(item["forecast"]["risk"], "Unknown")

    def test_transfer_never_uses_donor_safety_stock_or_committed_units(self):
        self.assertEqual(service.transferable_quantity(100, 30, 20, 2, 4, 8), 30)

    def test_api_auth_rejects_missing_bearer_and_non_admin_claims(self):
        with self.assertRaises(HTTPException) as missing:
            service.verify_firebase_token(None)
        self.assertEqual(missing.exception.status_code, 401)
        with self.assertRaises(HTTPException) as forbidden:
            service.require_admin({"uid": "ordinary-user", "admin": False})
        self.assertEqual(forbidden.exception.status_code, 403)
        self.assertEqual(service.require_admin({"uid": "approved-admin", "admin": True})["uid"], "approved-admin")

    def test_private_api_routes_reject_missing_bearer_token(self):
        with TestClient(service.app) as client:
            self.assertEqual(client.get("/api/snapshot").status_code, 401)
            self.assertEqual(client.post("/api/facilities", json={"name": "Nope", "type": "Clinic"}).status_code, 401)

    def test_admin_facility_and_medicine_edits_persist(self):
        facility_id, medicine_id = self.create_site_and_medicine()
        token = {"uid": "unit-test-admin", "admin": True}
        service.update_facility(facility_id, service.FacilityUpdate(region="Updated Region"), token=token)
        service.update_medicine(medicine_id, service.MedicineUpdate(leadTime=18), token=token)
        snapshot = service.get_snapshot()
        self.assertEqual(snapshot["facilities"][0]["region"], "Updated Region")
        self.assertEqual(snapshot["medicines"][0]["leadTime"], 18)


if __name__ == "__main__":
    unittest.main()