# Setting up Life Track

About 15 minutes, once. A computer makes steps 2 and 3 easier, but a phone works.

## 1. Put the app online (once, by the owner)
The app is a folder of plain files. It's hosted for free on **GitHub Pages**:
1. Create a free account at github.com.
2. In claude.ai, open **Settings → Connectors** and connect GitHub, then ask Claude to publish
   the app. You'll get a permanent link like `https://YOURNAME.github.io/goals/`.

(Or upload the folder yourself: create a repository, upload all files, then
**Settings → Pages → Deploy from branch → main / root**.)

## 2. Make your Google Sheet and connect its script (everyone does this for themselves)
1. Go to **sheets.new** and name the sheet something like **Goal Tracker**.
2. Click **Extensions → Apps Script**.
3. Delete what's in the editor, paste in everything from `apps-script/Code.gs`, and click **Save** (💾).
4. In the toolbar's function menu pick **authorize**, then click **Run**.
   - Pick your Google account.
   - Google says *"Google hasn't verified this app"*. That's expected, because it's your own script.
     Click **Advanced → Go to (project name) (unsafe) → Allow**.
5. Click **Deploy → New deployment**. Click the gear icon ⚙ and choose **Web app**.
   - **Execute as:** Me
   - **Who has access:** Anyone
   - Click **Deploy**, then **copy the Web app URL** (it ends in `/exec`).

"Anyone" only means the URL can be reached. The first phone that connects gets paired
with a secret, and every other caller is refused.

## 3. Install the app on your iPhone
1. Open the app link in **Safari**.
2. Tap **Share → Add to Home Screen → Add**.
3. Open **Life Track** from your Home Screen. Always use this icon, not Safari: the Home Screen
   app keeps its own data.
4. Tap the **gear icon → paste the Web app URL → Connect**.

On the first sync, the app creates its tabs in your sheet and a **Goals** calendar in your
Google Calendar.

## 4. (Optional) The app-open reminder
In **Shortcuts → Automation → + → App**, choose every app (except Shortcuts), set **Is Opened**,
**Run Immediately**, turn off **Notify When Run**, then add **Show Notification**
"Log your goals?". (A Shortcut can't open a Home Screen web app directly, so tap the icon yourself.
Putting it in your dock helps.)

## Friends
Each person does steps 2–3 with **their own** Google account. Send them:
- the app link, and
- `apps-script/Code.gs` (or make a blank template sheet with the script in it and send its
  "make a copy" link: replace `/edit…` at the end of the sheet URL with `/copy`). **Never share
  your own sheet.**

Everyone's data stays on their own phone and in their own sheet.

## New phone or reinstall
1. In your sheet: **Extensions → Apps Script**, pick **resetPairing** → **Run**.
2. On the new phone, install the app (step 3), connect, then **Settings → Restore from sheet**.

## Updating the script later
If you're given a new `Code.gs`: paste it in, Save, then **Deploy → Manage deployments → ✎ →
Version: New version → Deploy**. The URL stays the same.

## Troubleshooting
| Problem | Fix |
|---|---|
| "Couldn't reach that URL" | Make sure you copied the **Web app** URL (ends in `/exec`) and access is **Anyone**. |
| "already connected to another phone" | Run **resetPairing** in Apps Script, then connect again. |
| "Sheet disconnected" | Same: run **resetPairing**, then reconnect in Settings. |
| Pill says **Offline** | Changes are saved on the phone and sync when you're back online. |
| Calendar event didn't update | Open the app while online. Syncing only happens while it's open. |
