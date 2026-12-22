# 🍽️ Meal Tracker Pro - Mobile-First PWA

A modern, mobile-first Progressive Web App (PWA) for managing mess meals, daily meal counts, shared expenses, and member balance statements.

---

## ✨ Features

- 📱 **Mobile-First & Installable PWA**: Install directly onto Android or iOS home screens as a native app with offline capabilities, custom app icon, and standalone display.
- 👥 **Role-Based Access**:
  - **Admin Mode**: Manage members, set daily meals, log expenses, and view audit history.
  - **Member Mode**: Sign in using the **Name + Mobile Number** saved by the admin. Members view their personal daily meal counts, deposit history, meal rate, and due/collect balance.
- 🔗 **1-Click Credential Sharing**: Admin can share login credentials directly with members via **WhatsApp**, **SMS**, or **Copy to Clipboard**.
- ☁️ **MongoDB sync** via the Cloudflare Worker.
- ⚡ **Offline edits** are kept in the browser and sync when the connection returns.
- 📊 **Monthly Statement & Reports**:
  - Real-time KPI cards: Total Cost, Total Meals, Meal Rate.
  - One-click **WhatsApp Monthly Summary** generation.
  - Printable / PDF-ready statement receipt.

---

## Cloudflare Worker setup

1. Create an Atlas database user with read/write access to the `mealcount` database and copy its driver connection string. Configure Atlas network access for the Worker deployment.
2. `wrangler.jsonc` uses `mealcount` for the Worker and database names. Set `name` to the name of your existing Worker if it differs. Carry over any routes and custom domains configured for that Worker before deploying.
3. Configure `MONGODB_URI` with the Atlas driver connection string and `ADMIN_PASSWORD` with a new, unique MealCount admin password of at least 12 characters.

   - **First deployment from a static-only Worker.** Under **Settings → Builds**, add both names as **Secret** entries for the production build and set **Deploy command** to `npm run deploy:bootstrap`. The command uploads the Worker and installs both values as runtime secrets in the same deployment.
   - **Worker with runtime secrets enabled.** Add or update the values under **Settings → Variables and secrets**. Use `npm run deploy` for code deployments.

4. After a successful bootstrap, confirm both secrets appear under **Settings → Variables and secrets**. Set the Deploy command back to `npm run deploy` and delete the two temporary copies under **Builds**. Wrangler preserves the runtime secrets on subsequent deployments.
5. Open the deployed site, sign in as admin, and check that the sync status says **Synced**. Use the full phone number stored by the admin when signing in as a member. Spaces and punctuation are ignored.

For local development, put the two secrets in an ignored `.dev.vars` file, run `npm ci` and `npm run dev`, and open the Wrangler URL.

[Cloudflare MongoDB setup](https://developers.cloudflare.com/workers/tutorials/connect-to-mongodb-atlas/) · [Uploading secrets with Worker code](https://developers.cloudflare.com/workers/configuration/secrets/#upload-secrets-alongside-code) · [MongoDB Atlas connection setup](https://www.mongodb.com/docs/atlas/driver-connection/)

## Optional Google Drive import

1. Download `meal_tracker_db.json` from Google Drive. Keep a private copy because it contains member records and may contain an old password.
2. In the deployed app, sign in as admin and open **Admin → Import Google Drive backup** before making the first change in MongoDB.
3. Choose the downloaded JSON file. To include locally saved monthly backups and meal-off notices, open the site on the same browser and origin where those records were saved and select the checkbox.
4. Import and verify that the expected members, meals, expenses, and reports appear. After confirming the cutover, deactivate the old Apps Script deployment in Google. Retain the export as a backup.

The import accepts the old data fields and uses the Cloudflare admin password. An existing MongoDB database snapshot is protected from a second import. To start fresh, skip the import and add your first member.

When two devices save from different revisions, the server keeps the newer version. The app retains the rejected edits as a local draft. Use **Download draft** before using **Reload server data**.

---

## 📲 How to Install on Mobile

### Android (Chrome / Brave / Edge)
1. Open the app link in Google Chrome.
2. Tap the **"Install"** button on the top banner, or tap the three dots menu $\rightarrow$ **"Install app"** or **"Add to Home Screen"**.
3. The app will install with its icon on your phone's home screen.

### iPhone / iPad (Safari)
1. Open the app link in Safari.
2. Tap the **Share** button (the square with an arrow pointing up at the bottom).
3. Scroll down and tap **"Add to Home Screen"**.
4. Tap **"Add"** in the top right corner.
