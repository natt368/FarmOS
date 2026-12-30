# Farm Pro

Farm income, expenses and crop inputs for farm managers. It is designed for computers and runs in the browser,
works offline, and backs up to (and syncs through) a Google Drive folder.

**This repository is public.** Never commit farm records, spreadsheets or backup files.

## Set it up

### 1. Put it online (GitHub Pages)

In this repository: **Settings → Pages → Build and deployment → Deploy from a branch**, pick the branch
and the `/ (root)` folder, then **Save**. After a minute the app is at `https://<owner>.github.io/<repository>/`,
or at your own domain if you set one on that screen. With your own domain, also tick **Enforce HTTPS** there
(it can take a while to become available). Open the app only at its `https://` address: Google sign-in and
offline use need it. There is nothing to build.

### 2. Get a Google Client ID (once)

1. At [console.cloud.google.com](https://console.cloud.google.com) create a project.
2. **APIs & Services → Library:** turn on the **Google Drive API**.
3. **OAuth consent screen:** if the managers are all on one Google Workspace domain, choose **Internal**.
   Otherwise choose **External** and add each manager's Google address as a **test user**. While an External
   app is in testing, Google asks people to approve access again every 7 days.
4. **Credentials → Create credentials → OAuth client ID → Web application.** Under
   **Authorized JavaScript origins** add the app's address without a path: `https://<owner>.github.io`,
   or `https://` and your own domain.
5. Put the Client ID in `js/config.js` (it is not a secret) or paste it into Settings on each computer.

### 3. First computer

1. Open the app, go to **Settings**, press **Upload Excel spreadsheet** and pick the yearly workbooks (you can pick several at once).
2. **Settings → Connect**, then **Choose folder…**. Create a folder such as "Farm Pro backups".
3. In Google Drive, share that folder with each manager and give them **Editor** access.

### 4. Each manager

Open the app, go to **Settings**, press **Load from Google Drive**, sign in, and it finds the shared folder. On a phone, use the
browser's **Add to Home Screen**. In Settings, enter your name so your entries are marked.

## Using it

| Screen | What it is for |
|---|---|
| Overview | What is left over, this year against last, where the money came from and went, and month by month; a bell at the top lists entries that need a look, and a button prints the year-end report |
| Income | Grain sales, seed rebates, screenings, straw and custom work, and **price history** across the years |
| Expenses | Every input and expense, with search, filters and totals. **Price history** shows what was paid per unit, by type, product and date |
| Yields | Harvested, used and net for each crop or variety |
| Settings (under Yields) | Print the year-end report or save it as a PDF, export CSV files, upload the Excel spreadsheets, download or upload a JSON backup, farm name, acres for each year, Google Drive |

The badge in the top bar answers "is my data safe?". Changes go to Drive one minute after the last edit,
with a dated copy for each day (14 by default).

An expense paid in the fall for next year's crop can be marked with its **crop year**. Expenses count in the year
they were paid, unless Settings is changed to count them in their crop year.

## Spreadsheets and backup files

**Settings → Upload Excel spreadsheet** reads the yearly "grain expense / grain sales"
workbooks, `.xls` or `.xlsx`. It reads the pages INFORMATION.SHEET, EXPENSE, GRAIN SALES, SEED REBATE, SCREENING
SALES and PRO. SHEET, and before adding anything it shows how its totals compare with the REPORT page. The file
is read on your computer; only the records go on to your Google Drive backup.

Uploading the same workbook again adds nothing. A row whose amount or quantity was changed in the spreadsheet
comes in as a second entry, so delete the old one. Categories are guessed from product names; look them over.

**Settings → Erase** only works if the button is held down for 60 seconds, then confirmed.

Google Drive is the everyday backup. **Settings → Download backup (JSON)** saves a copy to the computer, and
**Upload backup (JSON)** brings one back, either adding to what is there or replacing it.

## Working on it

Plain HTML, CSS and JavaScript with no build step.

```bash
node --test tests/core.test.js
node tests/e2e.js
```

The second command needs Playwright and uses a stand-in for Google Drive.

The sync follows the SwineOS hand-off, with two differences: a backup found in Drive is always merged rather
than copied over what is here (so two computers saving in the same second lose nothing), and each setting
keeps its own newest value. The claude.ai Artifact mode from the hand-off is not included.

Fonts are Barlow, under the licence in `fonts/OFL.txt`.
