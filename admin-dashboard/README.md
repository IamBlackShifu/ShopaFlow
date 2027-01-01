# ShopaFlow Admin Dashboard

React/Vite dashboard for managing company stores, inventory, team roles, and reports against the same Firestore structure used by the POS app.

## Setup

The checked-in Firebase web configuration targets the `shopaflow` project. You can override it for another project with `admin-dashboard/.env.local`:

```bash
VITE_FIREBASE_API_KEY=...
VITE_FIREBASE_AUTH_DOMAIN=...
VITE_FIREBASE_PROJECT_ID=...
VITE_FIREBASE_STORAGE_BUCKET=...
VITE_FIREBASE_MESSAGING_SENDER_ID=...
VITE_FIREBASE_APP_ID=...
```

Then run:

```bash
npm install
npm run dev
```

Access is role based:

- `owner`, `admin`: stores, inventory, team, reports
- `manager`: inventory and reports
- `cashier`: POS app only

## Registering Companies And Employees

The dashboard sign-in screen has a **Register** mode for creating a new company. The created account is written as the company `owner`.

Owners/admins can create employees from the Team page without Cloud Functions. The dashboard creates the Auth account through an isolated secondary Firebase app, then atomically writes the company user and membership mirrors with the owner's/admin's session. The primary user stays signed in.

Role assignment is hierarchical:

- owners can create and assign `admin`, `manager`, and `cashier`
- admins can create and assign `manager` and `cashier`
- managers can manage inventory and reports but cannot manage the team
- cashiers use the POS only

Managers and administrators can record store expenses such as rent, rates, utilities, and supplies in the **Expenses** page. Expenses recorded in the POS are synced to this page, and the dashboard can export the selected month and store as CSV.

Firestore Security Rules enforce these constraints even if someone bypasses the UI. Employee creation requires Email/Password Authentication to be enabled in Firebase Console.

## Multi-store operations and tenant cleanup

A company's stores share one dashboard. Inventory rows are scoped by `store_id`; use the Inventory store filter to view or edit a location, and select a store before importing its CSV. Employee assignments update both the company user and membership records, and take effect on the employee's next sign-in.

Platform administrators can archive a selected tenant from Shop access. Archiving pauses the tenant and preserves its Firestore records and Authentication accounts; restoring leaves it paused until an administrator activates it. This is reversible cleanup, not permanent deletion. Because the POS is offline-first, an already signed-in device may continue operating from cached state until it reconnects and refreshes.

## Stock flow report

The Stock flow page reports daily opening/closing balances and recorded product increases/decreases from the company's `inventory_movements` collection. It uses the product's latest stored stock quantity as a balance anchor and rolls recorded movements forward or backward to the selected day. The page also includes a **Stock audit trail** section with the time, actor, before/after quantities, delta, and reason for dashboard stock changes.

Dashboard stock edits, restocks, opening stock, and CSV stock changes write inventory movements and append-only `inventory_audit_logs` records. Audit records are visible to inventory managers and cannot be changed or deleted through Firestore rules. Audit history starts when this feature is deployed; prior stock edits cannot be reconstructed. The mobile app's **Receive stock** action increments inventory and writes a synced `restock` movement in the same local transaction. Sales and cancelled-sale returns are also recorded, but mobile movements only appear in the dashboard after they sync. Older unrecorded history and stock edits from outside the dashboard/mobile workflows may make historical balances incomplete.

## Build and deploy

From the repository root:

```bash
npm --prefix admin-dashboard ci
npm --prefix admin-dashboard run build
firebase deploy --only firestore:rules,hosting
```

On this Windows workstation, prefer `./tool/deploy-firebase.ps1`; it performs the same build and deployment while placing npm and temporary caches under the D: workspace.

This deploys only static Hosting and Firestore rules. It does not deploy the legacy `functions/` folder and does not require the Blaze plan. The back office URL is `https://shopaflow.web.app`.

The sign-in page links to the Android APK hosted by the parent company at `https://infinitylinesofcode.com/wp-content/uploads/2026/12/app-release.apk`. Firebase Hosting on the current Spark plan rejects executable APK uploads, so the APK is served from the parent website instead.

Run the RBAC emulator suite from the repository root with:

```powershell
.\tool\test-firestore-rules.ps1
```

The script keeps the emulator download and temporary files under `.firebase/` on the D: workspace, avoiding the full C: drive.
