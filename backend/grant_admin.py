from __future__ import annotations

import argparse
import os

import firebase_admin
from firebase_admin import auth, firestore


def main() -> None:
    parser = argparse.ArgumentParser(description="Grant the Firebase admin custom claim to an existing account.")
    parser.add_argument("email", help="Email address of the already-registered Firebase user")
    args = parser.parse_args()
    project_id = os.environ.get("FIREBASE_PROJECT_ID", "solo-level-561a4")
    try:
        firebase_admin.get_app()
    except ValueError:
        firebase_admin.initialize_app(options={"projectId": project_id})

    user = auth.get_user_by_email(args.email)
    claims = dict(user.custom_claims or {})
    claims["admin"] = True
    auth.set_custom_user_claims(user.uid, claims)
    firestore.client().collection("users").document(user.uid).set({"role": "admin"}, merge=True)
    print(f"Granted admin access to {args.email} ({user.uid}). The user must sign out and back in to refresh the ID token.")


if __name__ == "__main__":
    main()