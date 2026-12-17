# ELEPHANT+ 1.0

ELEPHANT+ is a host-led White Elephant game for an in-person room. The host records spoken decisions on a laptop, players use phones for the roster and zonk pool, and a second browser window drives the projector without contacting the game API.

The static React client is deployable to GitHub Pages. A Cloudflare Worker is the sole game authority, and D1 stores the private state, sessions, pool slots, photos, feedback, and ordered event ledger. A SQLite-backed Durable Object per game distributes public updates using WebSocket Hibernation. The rules engine uses injected randomness and time in tests.

## Fresh checkout to first rehearsal

Requirements: Node.js 22.12 or newer.

```powershell
npm ci
Copy-Item .dev.vars.example .dev.vars
npm run host:verifier
```

Paste the generated `HOST_PASSWORD_VERIFIER=…` line into `.dev.vars` and set `EXPORT_PSEUDONYM_KEY` to the output of this command:

```powershell
node -p "require('node:crypto').randomBytes(32).toString('hex')"
```

Then initialize and run:

```powershell
npm run db:migrate:local
npm run dev
```

Open `http://127.0.0.1:5173/?view=host`, sign in, create a game, and open the room board from the console. The console supplies the ordinary player join link and QR. Local rehearsal uses only local Wrangler/D1 state and needs no production credentials.

To rehearse with physical phones, connect them to the same trusted Wi-Fi as the laptop. Substitute the laptop’s Wi-Fi IPv4 address for `192.168.1.42`. Start these in separate terminals, then open the **Wi-Fi address** on the host laptop too, so the QR and board use the same origin as the phones:

```powershell
npm run dev:api -- --var ALLOWED_ORIGIN:http://192.168.1.42:5173 --var PUBLIC_APP_URL:http://192.168.1.42:5173
npm run dev:web -- --host 0.0.0.0
```

Open `http://192.168.1.42:5173/?view=host`. This mode uses HTTP and a local rehearsal password. Some phone browsers require HTTPS for camera capture, and guest Wi-Fi may block device-to-device connections.

If the two dev processes are easier to manage separately:

```powershell
npm run dev:api
npm run dev:web
```

## Checks and production build

```powershell
npm test
npm run typecheck
npm run build
```

With the local Worker running, `npm run test:api:live` plays and settles a throwaway game in local D1. It assumes the local password `rehearsal` unless `ELEPHANT_SMOKE_PASSWORD` is set.

With both local services running, `npm run test:browser` rehearses a game in Chrome with a laptop, 390 px phone viewports, and a separate room window. It uses the same password override. To use Playwright’s bundled Chromium, run `npx playwright install chromium` and set `$env:ELEPHANT_BROWSER='bundled'` before running the test.

Run `node scripts/run-live-rehearsal.mjs` for the 20-client live-delivery checks. The runner starts Vite and a local Worker with a temporary migrated D1 database and Durable Object namespace. Stop any services using ports 5173 and 8787 first or set `ELEPHANT_REHEARSAL_WEB_PORT` and `ELEPHANT_REHEARSAL_API_PORT`.

To verify a downloaded game history offline, run `npm run replay -- path/to/elephant-plus-export.json`. The verifier reconstructs the exchange from the ledger and compares it with the exported result.

The GitHub Pages artifact is written to `dist/`. The room view is intentionally absent from the Worker routes: it receives sanitized snapshots and public events from the host tab over `BroadcastChannel` and makes zero API requests.

## Database migrations

Local:

```powershell
npm run db:migrate:local
```

Production uses the separate `env.production` block in `wrangler.jsonc`. Create D1, put its real ID in that block, then apply the remote migration:

```powershell
npx wrangler login
npx wrangler d1 create elephant-plus
npm run db:migrate:remote
```

Migrations are append-only files under `migrations/`. Never point a rehearsal command at `--remote`.

The D1 `0006_live_delivery.sql` migration adds the public revision and favorite cache. Apply it ahead of the Worker that uses it. Wrangler declares `LIVE_ROOMS` in both environments and creates the SQLite class through the `live-room-v1` migration. The local Worker starts the class automatically. The production Worker deployment applies the Durable Object migration.

## Configure the host password

For production, generate a random 256-bit host password and its keyed verifier:

```powershell
npm run host:verifier -- --generate
```

Save the printed password privately and paste only the verifier value when Wrangler prompts. The deployed Worker verifies this random password with native Web Crypto HMAC-SHA-256. For a local rehearsal, omit `--generate` to enter a custom password through the hidden prompt and generate a PBKDF2-SHA-256 verifier.

```powershell
npx wrangler secret put HOST_PASSWORD_VERIFIER --env production
npx wrangler secret put EXPORT_PSEUDONYM_KEY --env production
```

Do not put either value in `wrangler.jsonc`, a Vite variable, GitHub Pages configuration, or source control.

## Deploy the API

1. Create the D1 database, replace `env.production.d1_databases[0].database_id` in `wrangler.jsonc`, and apply the remote migration.
2. In the production block, set `ALLOWED_ORIGIN` to the exact HTTPS frontend origin. Set `PUBLIC_APP_URL` to the deployed frontend URL, including its path if applicable.
3. Keep `COOKIE_SECURE=true` in the production block and install the two Worker secrets above.
4. Deploy:

```powershell
npm run deploy:api
```

Use sibling custom domains for the Pages frontend and Worker API, such as `elephant.example.org` and `api.elephant.example.org`. Add the frontend domain in the repository’s GitHub Pages settings and add the API domain as a Cloudflare Worker Custom Domain. A `github.io` frontend paired with `workers.dev` is cross-site and browsers may block the persistent HttpOnly cookies the game relies on.

## Deploy the frontend to GitHub Pages

The workflow in `.github/workflows/pages.yml` is manual so this repository never publishes on its own.

1. In the GitHub repository, enable Pages with **GitHub Actions** as the source.
2. Add the repository variable `VITE_API_BASE_URL` with the Worker’s HTTPS origin, without a trailing slash.
3. Run **Build ELEPHANT+ for GitHub Pages** from the Actions tab.

For a local production build against a specific API:

```powershell
$env:VITE_API_BASE_URL='https://api.elephant.example.org'
npm run build
```

## Host rehearsal path

1. Sign in and create the lobby. Click **Open private box setup**, choose the Red or Blue box for the zonk, and click **Save box assignment**. The other box holds the good prize. Pack or label the physical boxes to match, then click **Hide box setup**. The assignment can be changed until you start Round 1.
2. Open the room board and move it to the extended display.
3. Join test seats from phone-sized windows; names and pronouns are required.
4. Start Round 1. Read the name under **Call on**, select the wrapped gift the player chose, and enter its revealed name. **Save opening** calls up the next name.
5. When all gifts are opened, all three screens show **Round 2**. Click **Begin Round 2**, then record **Swap** or **Pass** through every chain.
6. When Round 2 ends, click **Begin Round 3** on its divider to open the pool and start the draw clock. Use **Draw next**, **Take**, **Pass and lock**, **Pass and play**, **Lock**, and **Allow swap**. Player phones manage their own pool slots, photos, and feedback.
7. Reveal the boxes, record the host-prize choice or fallback, finish, and download the host-only JSON export.

The console always keeps scheduled player, current decision-maker, and next eligible draw separate. Reopening it reloads the stored prompt; committed rolls are never generated in the browser or rerolled on refresh.

The room board shows the full order in Rounds 1 and 2, including token balances and the current shield in Round 2. In Round 3 it shows the players awaiting a draw and their weights. When initiative resets, the room sees a pass announcement. Click **Begin pass** when ready to draw again. **Browse gifts and players** opens the board directory. It returns to the live view when the host records the next action. The host, player and room gift directories can show available gifts, unavailable gifts or both. In Round 3 the player directories can show who is still trading, who has locked or both.

The defensive lock roll reveals its result after two seconds and waits. If it hits, record **Lock** or **Allow swap**. After a successful take, click **Show lock odds change** to spin through possible increases for two seconds and show the actual change. Click **Show new odds** to reveal the resulting percentage.

Every ordinary gift starts Round 3 at 40% lock odds or less. A gift that nobody actively took in Round 2 starts 10 percentage points above the lowest odds calculated by the regular formula, up to the same 40% ceiling. **Take Lock** is the chance a successful swap locks the gift immediately. A 0% **Take Lock** chance can still come with a nonzero **Defensive Lock** chance and an odds increase.

In Round 3, choose an eligible gift under **Host table**, then click **Trade with host**. The player’s gift takes that spot on the table and the turn ends. A player holding a Mystery Box can trade with another player or pass and play. Trading ends when every player has a locked gift or holds a Mystery Box.

A host trade skips the defensive roll. An ordinary gift taken from the table gains lock odds and locks with its new holder if it reaches 100%. Unlocked gifts keep the turn’s full gains when a host trade ends the turn. At the end of a full pass through initiative, all unlocked ordinary gifts gain base lock odds, including gifts on the host table. A host-table gift at 100% stays available and locks when a player takes it.

Use **Undo last action** to correct the most recent recorded opening, swap, take, pass, or defensive decision. The room returns to the prior decision, and the export keeps the original action and the correction. After you reveal the Mystery Boxes, their results stay public. Players can submit the optional survey from their original room link after you close a game they started, using the browser they joined with.

If a player closes the tab, have them scan the room QR again. It opens their seat if the browser still has its session. Otherwise, use **Rejoin codes** on the host console, pick their name, and either send the short link or read the three four-letter words to them. On their phone, they can enter the words on the rejoin screen. The words and link are two ways to use the same single-use credential.

A player holding an opened ordinary gift without a photo can tap the gift on their phone to add one. The photo stays with the gift through later swaps.

For a profile photo, players can choose a still image or a GIF in the lobby or under **More → Profile**. Both use the circular crop. Animated profiles keep up to six seconds of motion. The app resizes the GIF to fit the upload limit and shows initials for animated profiles on devices with reduced motion enabled.

Use **Rename a player** in the lobby or the host’s Players tab, and **Rename a gift** in the Gifts tab after that gift is opened. Use **Remove player** in the host toolbar if someone leaves. Their held gift moves to the host for Round 3 trades. The Zonk pool winner chooses from the original two host slots.

Use **Close and open new game** and type `New Game` to start another lobby. The host can export the closed game’s history from the new lobby. The room board follows the new lobby, and guests use its new join code.

## Privacy and operational notes

- Host and player cookies are separate, opaque, HttpOnly sessions; authenticated writes also require CSRF tokens.
- Rejoin links carry the credential in a URL fragment, which the app removes before redemption. A rejoin credential expires after 30 minutes and restores the existing seat once.
- Before the public reveal, the current Mystery Box holder can see whether it contains the zonk or the good prize in their own player view. During setup, only the host can explicitly open the assignment. The room board and other players never receive the private result.
- Other players’ pool ballots, timestamps, totals, feedback, credentials, and photo bytes are excluded from public responses and exports.
- The ledger uses a per-game sequence in addition to millisecond UTC timestamps. A pool edit has its own revision, so it does not invalidate an outstanding host action.

## Cloudflare Free budget

Healthy sockets replace timed board polling. A 20-phone party falls back to at most about 9,600 timed snapshots over two hours if the phones stay visible and disconnected throughout. The normal path uses a snapshot at startup or wake, authenticated writes, and one game-scoped broadcast per committed public change. The room window adds zero backend requests. Check deployed request counts, Durable Object duration, and D1 reads and writes against the account’s Free tier limits. [Durable Object pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/), [Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/), [D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/).

Implementation defaults and their rationale are recorded in [docs/DECISIONS.md](docs/DECISIONS.md). The three handoff files in the repository remain the rules and interface authority.
