# AURAK Paid Media Dashboard (live)

A public dashboard for AURAK's Meta Ads and Google Ads performance. Visitors need no login and no Windsor.ai, Claude or ad-platform access. The page reads live data from this site's own `/api/data` endpoint, which pulls from the Windsor.ai API on the server with a secret key that never reaches the browser.

```
index.html        the dashboard page
fonts.css         Poppins / Chakra Petch (embedded)
api/data.js       serverless function: Windsor.ai -> dashboard data
vercel.json       gives the function up to 60 s per request
package.json      marks the project as Node 18+ (ES modules)
.env.example      the one environment variable you need
```

## Deploy (about 5 minutes)

1. **GitHub:** create a new repository and upload every file and folder here (keep `api/` as a folder).
2. **Vercel:** Add New → Project → import that repository.
   - Framework preset: **Other**
   - Build command: leave empty
   - Output directory: leave empty (root)
3. **Environment variable:** in the project's Settings → Environment Variables add
   - `WINDSOR_API_KEY` = the API key from Windsor.ai (Windsor dashboard → Settings / API key)
   - Apply it to Production (and Preview if you use it), then **Redeploy**.
4. Open the Vercel URL and share it with the client. A custom domain can be added under Settings → Domains.

The Windsor.ai account behind the key must have the Meta account **AURAK OFFICIAL (223669678828377)** and the Google Ads account **AURAK New Account (910-087-3362)** connected — the same accounts the dashboard uses today.

## How "live" works

- Every dataset request goes to `/api/data?id=...`, which calls Windsor.ai and returns the rows.
- Vercel's CDN caches each response for **1 hour** (`s-maxage=3600`) and serves the previous copy while refreshing (`stale-while-revalidate`). So the numbers are at most about an hour old, and Windsor.ai is called at most a few dozen times an hour no matter how many people view the page.
- **CRM leads** are cached for 5 minutes only. If the CRM sheet is read while a pull is still writing it, the incomplete copy is rejected and never cached.
- To change the freshness, edit the `Cache-Control` line at the bottom of `api/data.js` (for example `s-maxage=900` for 15 minutes). Windsor.ai's own sync from Meta/Google is controlled in Windsor (by default every few hours).
- The first visit after a deploy can take 10–40 seconds while the caches fill; later visits are fast.

## Definitions used

- **Meta leads:** instant-form leads (`actions_lead`). By region, Meta reports on-Facebook leads.
- **Google conversions:** website form submissions only — the GA4 "website form submit" action up to 25 Oct 2026, then "Gads - Submit lead form" from 26 Oct 2026 (when the account switched tracking). WhatsApp clicks and the lead-form asset are excluded. Change `GA4_FORM`, `GADS_FORM` or `SWITCH_DATE` at the top of `api/data.js` if tracking changes again.
- **Reach:** unique people from Meta, pulled for each preset range (7/14/30/90 days, this month, last month); custom date ranges show "—" because unique reach can't be summed across days.
- Data starts 1 Oct 2025 (`START` in `api/data.js`). Dates are counted in UAE time.

## Troubleshooting

- A card says "Failed to load": open `/api/data?id=g_daily` (or the dataset in question) in the browser to see the error message.
  - `WINDSOR_API_KEY is not set` → add the variable and redeploy.
  - `Windsor.ai 401/403` → the key is wrong or the account lacks access to the ad accounts above.
  - `Windsor.ai is busy` → rate limit; it retries automatically on the next load.
- If a function times out, raise `maxDuration` in `vercel.json` (Pro plans allow more) or move `START` to a later date.

## Security

Only the Windsor.ai key is secret, and it stays in Vercel's environment variables. The dashboard and its data are public to anyone with the link. To restrict it later, enable Vercel Deployment Protection (password) in the project settings.
