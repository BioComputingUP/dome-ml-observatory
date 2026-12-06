# Analytics

What is counted, the one switch on each side, and how to turn API tracking on. The privacy page on
the site states the same thing to visitors and reads the same constant.

Page views are counted by the lab's self-hosted Matomo (`matomo.biocomputingup.it`): cookieless,
IP-anonymised and hosted in the EU, so there is no consent banner and no Google Analytics. Browser
tracking is on. Its one switch is `MATOMO_SITE_ID` in
[`observatory-ui/src/app/core/analytics.config.ts`](../observatory-ui/src/app/core/analytics.config.ts),
and the privacy page reads the same constant, so what it says cannot drift from what the site does.
The `disableCookies` call must stay: without it the site would need a consent banner, versioned
consent state and a withdrawal path.

API usage tracking (`observatory-ws/src/analytics/matomo.interceptor.ts`) is built and switched
off. To turn it on, generate a Matomo auth token with tracking scope, set `MATOMO_SITE_ID` and
`MATOMO_TOKEN` in `observatory-ws`'s deployment environment (never a tracked file), restart, then
`curl` an endpoint and confirm the hit reaches Matomo's real-time log with the caller's IP. The
token is not optional: without it Matomo attributes every call to the server's own IP. Switch
either half off by unsetting `MATOMO_TOKEN` and restarting, or setting `MATOMO_SITE_ID` to `null`
and redeploying. The privacy page's wording follows the browser switch only, so turning the API
half on means revising that page in the same change.
