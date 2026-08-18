# LaMetric Visitor Clock

Shows scentencedforlife.com traffic on a LaMetric clock: rolling 24h visitor
count, top 3 pages, and top 3 visitor countries — pulled from Cloudflare
Web Analytics.

Architecture: LaMetric polls a Cloudflare Worker on a schedule → the Worker
queries Cloudflare's GraphQL Analytics API → returns a small JSON `frames`
payload LaMetric renders on the clock.

> The exact Cloudflare GraphQL field names (`sum.visits` vs `count`) were
> not verified against a live account — I couldn't test this without your
> credentials. If deploying throws a GraphQL schema error, open
> https://developers.cloudflare.com/analytics/graphql-api/ (or the GraphiQL
> explorer at https://graphql.cloudflare.com) and adjust the `QUERY` string
> in `src/index.js` to match the real field names for the
> `rumPageloadEventsAdaptiveGroups` dataset.

## 1. Cloudflare setup

1. **Enable Web Analytics** on scentencedforlife.com if not already on:
   Cloudflare dashboard → **Analytics & Logs → Web Analytics → Add a site**.
   (This works even if the domain isn't proxied through Cloudflare — it
   just needs the JS beacon snippet installed on the site.)
2. **Get the site tag**: same Web Analytics page → your site → **Manage
   Site** → the snippet shown contains
   `data-cf-beacon='{"token":"XXXXXXXX..."}'`. That token is the site tag
   (`CF_SITE_TAG`).
3. **Get your Account ID**: any domain's Overview page in the Cloudflare
   dashboard, right-hand sidebar → **Account ID** (`CF_ACCOUNT_ID`).
4. **Create an API token**: **My Profile → API Tokens → Create Token →
   Custom token**. Permissions: **Account → Account Analytics → Read**,
   scoped to the account that owns the site. Save the token value
   (`CF_API_TOKEN`) — Cloudflare only shows it once.

## 2. Deploy the Worker

```bash
cd lametric-visitor-clock
npm install
npx wrangler login

# Generate a random shared secret LaMetric will send back to us:
openssl rand -hex 24

npx wrangler secret put CF_API_TOKEN
npx wrangler secret put CF_ACCOUNT_ID
npx wrangler secret put CF_SITE_TAG
npx wrangler secret put LAMETRIC_SHARED_SECRET   # paste the openssl output

npx wrangler deploy
```

Wrangler prints the deployed URL, e.g.
`https://lametric-visitor-clock.<your-subdomain>.workers.dev`.

Sanity check it works:

```bash
curl -H "X-Access-Token: <the same secret>" \
  https://lametric-visitor-clock.<your-subdomain>.workers.dev
```

You should get back JSON like:

```json
{"frames":[{"text":"24H VISITORS: 42"},{"text":"TOP PAGES: 1) /oud-x (12)  2) /... (9)  3) /... (5)"},{"text":"TOP COUNTRIES: 1) US (20)  2) EG (10)  3) GB (4)"}]}
```

If instead you get an `ERROR: ...` frame, the message will say whether it's
an auth problem (bad token/account ID) or a GraphQL schema problem (see the
note above).

## 3. Register the app on LaMetric

*(General LaMetric Indicator-App flow from my own knowledge — I couldn't
fetch help.lametric.com from this session to confirm current UI wording, so
double-check against the actual developer portal as you go.)*

1. Sign in / sign up at **https://developer.lametric.com** with the same
   account as your physical LaMetric device.
2. **My Apps → Create → Indicator App** (private, not for App Store
   submission).
3. Set the **data source type to "Poll"**:
   - **Poll URL**: the Worker URL from step 2.
   - **Custom header**: `X-Access-Token: <your LAMETRIC_SHARED_SECRET>`
   - **Poll interval**: pick the shortest interval the portal allows for a
     private app (Cloudflare Worker's own response cache keeps repeat polls
     cheap regardless, since it's cached for 5 minutes server-side).
4. Give it a name/icon, save.
5. Use the portal's **"Test on device"** / preview option to push it to
   your LaMetric clock (requires the LaMetric mobile app signed into the
   same account, with developer/private apps enabled).
6. Once it looks right in preview, install it on the clock via the
   LaMetric mobile app.

## Notes

- "Visitors" = Cloudflare's Web Analytics `visits` metric (falls back to
  raw pageload `count` if `visits` isn't populated), summed over a rolling
  24-hour window.
- Top pages/countries are aggregated client-side in the Worker from raw
  rows, so they're robust to whatever row granularity Cloudflare's API
  returns.
- The Worker caches its own response for 5 minutes (Cloudflare Workers
  Cache API) to avoid hammering the GraphQL API on frequent polls.
