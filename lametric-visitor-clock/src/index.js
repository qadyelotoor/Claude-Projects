// LaMetric "Poll" backend: Cloudflare Worker that summarizes
// scentencedforlife.com Web Analytics for display on a LaMetric clock.
//
// LaMetric polls this endpoint on a GET request with a shared-secret
// header, and expects back { "frames": [ { "text": "..." }, ... ] }.

const CACHE_TTL_SECONDS = 300; // 5 minutes
const WINDOW_HOURS = 24;
const GRAPHQL_ENDPOINT = "https://api.cloudflare.com/client/v4/graphql";

// NOTE: field names for rumPageloadEventsAdaptiveGroups (sum.visits vs count)
// were not verified against a live Cloudflare account. If this errors with a
// GraphQL schema complaint, check the field names in the GraphiQL explorer at
// https://developers.cloudflare.com/analytics/graphql-api/ and adjust QUERY below.
const QUERY = `
  query VisitorStats($accountTag: String!, $siteTag: String!, $since: Time!, $until: Time!) {
    viewer {
      accounts(filter: { accountTag: $accountTag }) {
        overall: rumPageloadEventsAdaptiveGroups(
          limit: 1000
          filter: { siteTag: $siteTag, datetime_geq: $since, datetime_leq: $until }
        ) {
          count
          sum { visits }
        }
        byPage: rumPageloadEventsAdaptiveGroups(
          limit: 1000
          filter: { siteTag: $siteTag, datetime_geq: $since, datetime_leq: $until }
        ) {
          count
          sum { visits }
          dimensions { requestPath }
        }
        byCountry: rumPageloadEventsAdaptiveGroups(
          limit: 1000
          filter: { siteTag: $siteTag, datetime_geq: $since, datetime_leq: $until }
        ) {
          count
          sum { visits }
          dimensions { countryName }
        }
      }
    }
  }
`;

function rowValue(row) {
  const visits = row.sum && typeof row.sum.visits === "number" ? row.sum.visits : 0;
  return visits > 0 ? visits : row.count || 0;
}

function sumRows(rows) {
  return rows.reduce((total, row) => total + rowValue(row), 0);
}

function topN(rows, dimensionKey, n) {
  const totals = new Map();
  for (const row of rows) {
    const key = row.dimensions && row.dimensions[dimensionKey];
    if (!key) continue;
    totals.set(key, (totals.get(key) || 0) + rowValue(row));
  }
  return [...totals.entries()].sort((a, b) => b[1] - a[1]).slice(0, n);
}

function buildFrames({ totalVisitors, topPages, topCountries }) {
  const frames = [{ text: `24H VISITORS: ${totalVisitors}` }];

  frames.push({
    text: topPages.length
      ? `TOP PAGES: ${topPages.map(([p, c], i) => `${i + 1}) ${p} (${c})`).join("  ")}`
      : "TOP PAGES: no data",
  });

  frames.push({
    text: topCountries.length
      ? `TOP COUNTRIES: ${topCountries.map(([c, n], i) => `${i + 1}) ${c} (${n})`).join("  ")}`
      : "TOP COUNTRIES: no data",
  });

  return { frames };
}

async function fetchStats(env) {
  const until = new Date();
  const since = new Date(until.getTime() - WINDOW_HOURS * 60 * 60 * 1000);

  const response = await fetch(GRAPHQL_ENDPOINT, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${env.CF_API_TOKEN}`,
    },
    body: JSON.stringify({
      query: QUERY,
      variables: {
        accountTag: env.CF_ACCOUNT_ID,
        siteTag: env.CF_SITE_TAG,
        since: since.toISOString(),
        until: until.toISOString(),
      },
    }),
  });

  if (!response.ok) {
    throw new Error(`Cloudflare GraphQL API returned ${response.status}`);
  }

  const payload = await response.json();
  if (payload.errors && payload.errors.length) {
    throw new Error(`Cloudflare GraphQL errors: ${JSON.stringify(payload.errors)}`);
  }

  const account = payload.data && payload.data.viewer && payload.data.viewer.accounts && payload.data.viewer.accounts[0];
  if (!account) {
    throw new Error("No account data returned - check CF_ACCOUNT_ID and token permissions");
  }

  return {
    totalVisitors: sumRows(account.overall || []),
    topPages: topN(account.byPage || [], "requestPath", 3),
    topCountries: topN(account.byCountry || [], "countryName", 3),
  };
}

export default {
  async fetch(request, env, ctx) {
    if (request.method !== "GET") {
      return new Response("Method not allowed", { status: 405 });
    }

    const token = request.headers.get("X-Access-Token");
    if (!env.LAMETRIC_SHARED_SECRET || token !== env.LAMETRIC_SHARED_SECRET) {
      return new Response("Unauthorized", { status: 401 });
    }

    const cache = caches.default;
    const cacheKey = new Request(new URL("/cache-key", request.url).toString());
    const cached = await cache.match(cacheKey);
    if (cached) {
      return cached;
    }

    try {
      const stats = await fetchStats(env);
      const response = new Response(JSON.stringify(buildFrames(stats)), {
        headers: {
          "Content-Type": "application/json",
          "Cache-Control": `public, max-age=${CACHE_TTL_SECONDS}`,
        },
      });
      ctx.waitUntil(cache.put(cacheKey, response.clone()));
      return response;
    } catch (err) {
      // Return 200 with an error frame so the clock shows something
      // legible instead of a blank/broken app on transient failures.
      return new Response(JSON.stringify({ frames: [{ text: `ERROR: ${err.message}` }] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
  },
};
