# Tiles & Tea

A slow, friendly word game for two, at https://words.djmiskey.com.

- **Cloudflare Worker + static assets.** `public/` is served as-is; the Worker (`src/index.ts`) only handles `/api/*`.
- **One Durable Object per game** (`Game`), holding the whole state and pushing each player their own view over a hibernating WebSocket.
- **No accounts.** Each player's link (`/g/<game>/<secret>`) is what lets them play. Games you open are remembered in the browser.
- **Rules** live in `shared/` and are used by both the server (which enforces them) and the page (which previews moves).
- **Word list** (`data/words.txt`): ENABLE (public domain) plus British spellings from SCOWL/ESDB. See `data/LICENSE-wordlists.txt`.

```sh
npm install
npm test          # rules and a whole game
npm run dev       # http://localhost:8787
npm run deploy    # builds and deploys
```
