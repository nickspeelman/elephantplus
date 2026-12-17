# ELEPHANT+ • Interface handoff

Build a phone view for each player, a password-protected laptop console for the host, and a read-only room display. Use the companion ELEPHANT-Coding-Handoff.md as the authority for game mechanics, including the current cooldown on gains during a turn. This document specifies how people see and operate that game.

## Shared lobby

Show a large, high-contrast QR code beside the live “Who’s here” roster on the shared lobby board. Show the same join code and roster on the host console and joined players’ lobby screens so one guest can invite the next. Generate the QR locally from the session’s ordinary join URL. Print a selectable join link below it. Host credentials and seat recovery tokens must never appear in this QR.

Scanning opens the player join form for that game. Confirm the unique display name and required pronouns and then show the joined roster. A returning signed-in player resumes their own seat. A join arrives live on the host console and joined phones. The console forwards the roster to the room display. At the start of Round 1 the server freezes the roster and the room switches to the rejoin QR.

## Player phone

### Joining and opening gifts

**Optional player photo.** After joining, offer “Add your photo” with camera or photo-library selection. Explain that the photo appears beside the player’s name in this game, including on the shared screen. Let players skip, replace or remove their own photo. Use initials until a photo is ready. A failed upload leaves the joined seat intact and offers retry.

Once a gift is open, offer “Add a photo of [gift name]” to whoever currently holds it if it has no photo. Offer camera or photo library and an in-app crop. The host can call the next opener immediately. Attach the resulting thumbnail to the gift ID. Display it beside the gift name in Gifts and on its holder’s Players row. Mystery Boxes keep their color labels throughout play.

### Finding a gift or player

Lead with the player’s own gift, status and the person deciding now. Keep the gift list in a stable order and use text labels for lock state, box color and shield.

Provide two switchable, searchable views from the player phone. Preserve the selected view, search and scroll position across refreshes. Link a gift to its holder and a player to their gift.

- **Gifts:** search by gift name or box color. Each row names the gift, its holder (including Host), its current state and applicable lock odds. Mark the Round 2 shielded gift “Shielded” in both views. Display “No gift shielded” until a shield is assigned. Show the reason a target is unavailable for the current decision.
- **Players:** search by player name. Each row shows their gift and its state. In Round 2 every viewer sees every player's current number of spendable swap tokens, including zero. Update the shield and balances from the same committed game snapshot. In Round 3 distinguish trading, locked and holding a Mystery Box. Provide an “Unlocked gifts” filter listing every player still trading, including box holders.

### Initiative and lock odds

Show the full public initiative list in Rounds 1 and 2, with completed, current and upcoming turns. In Round 3 show the current scheduled player and current decision-maker. For legal targets, show the chance of a defensive lock offer and the chance of a take lock **if the swap goes through**, using the authoritative preview for the actual pending action. Mystery Boxes are labeled “Always unlocked.” Distinguish unavailable choices from zero odds.

- **Round 3 initiative:** show the viewer’s own row prominently. Summarize “12 players still trading · 7 still to be drawn this pass.” The second number counts active players whose scheduled slot is pending. A player already drawn is excluded immediately, even while their chain is underway. On each row show “Awaiting draw,” “Current scheduled turn,” “Already drawn this pass,” or “Locked.” Mark “Deciding now” independently. A response during someone else's chain updates the responder’s wait history and preserves any pending scheduled slot.
- **Draw weights are public.** Every player can see every other active player’s numeric draw weight directly in the Players roster. Give each row its own Draw weight and Pass status fields. Show rank beside the weight for everyone eligible for the next draw. Highlight the viewer’s row while keeping the full roster visible. Use descending weight with shared ranks for ties, e.g. “Your draw weight: 3.0× · tied for 2nd of 7 eligible.” Rank using full precision before rounding for display. Weight is relative to the starting weight of 1. For an active player already drawn, show their current wait-based weight plus “Eligible again next pass”; exclude them from the current draw ranking. For a locked player show “Out of the draw.” These are snapshot values as of the last check. Compute all comparisons at the same server timestamp using the coding handoff’s pause-adjusted wait formula. Keep the refresh control nearby. The draw remains random; a rank predicts no scheduled position.

### Zonk pool

In Round 3, keep the zonk pool one tap away, including after the player locks. Show available slots, the player’s own picks and when each was placed. Changing a slot tells the player that only that slot loses its priority. Show when a target has locked and freed a slot. A successful save appears immediately with server-confirmed priority. Show pending or failed saves explicitly. At close, disable edits and show the announced result. All main-game decisions are spoken to the host.

Show a **Zonk pool favorite** badge beside the most-picked player in the Round 3 Players roster while betting is open. Count one vote per current valid pick slot, including extra slots and picks by players who have locked. If several players tie for the highest positive count, mark each “Tied pool favorite.” Hide the badge when no valid picks exist and remove it when the pool closes. The server returns only the leading player IDs in the existing player refresh response. Refresh the aggregate version when edits or target locks change the leaders, even if the main game version is unchanged. Keep individual ballots, timestamps and totals private. The badge has no effect on winner selection.

### Results and optional feedback

After the public reveal, keep the player's final gift and pool result visible. Underneath, offer “How was the exchange?” with “Give feedback” and “Skip.” Use a single short form with three single-choice questions and one short text box. Leave every answer blank initially. Players may skip any question, submit a partial response, or dismiss the whole survey. Keep the survey available from the results screen without prompting again.

| Question | Response options |
|---|---|
| How happy are you with the gift you ended the exchange holding? | Very happy / Somewhat happy / Neither happy nor unhappy / Somewhat unhappy / Very unhappy |
| During your longest wait for a gift decision in Round 3, how engaged did you feel? | Very engaged / Somewhat engaged / Neither engaged nor disengaged / Somewhat disengaged / Very disengaged / I don’t remember |
| How did the zonk pool affect your interest in following the game? | Much more interested / A little more interested / No difference / A little less interested / Much less interested / I didn’t play the pool |
| What’s one moment you’d want me to repeat or change next year, and why? | Optional free text |

For the first question, insert the player's final gift name after the question so a pool winner rates the main exchange gift. Show “The host can connect your feedback to your game decisions” before submission. Save responses privately with game ID, pseudonymous seat ID, survey version, server submission time and stable question/answer codes. Include them in the host-only post-game export so the host can compare reported engagement with actual waits, or satisfaction with lock outcomes. Treat missing answers as missing. Make a repeated submission retry idempotent. Keep responses off the public board and other players’ screens.

## Host laptop

**Lobby.** Sign in, create a game, display/copy its join link, see who has joined with name and pronouns, and start when ready. From the roster, select a specific seat to issue a private recovery link. Provide an “Open room board” button. The host moves that presentation window onto the laptop’s extended projector or TV display.

**During play.** Reserve the top of the console for a large “Call on” name, pronouns and a short spoken prompt. Show the scheduled player and the next scheduled name where public. Keep legal action buttons adjacent to the prompt, with the gift/holder board and public token balances alongside. Leave a compact recent-action history visible. Keep roster management, recovery and export away from the action controls.

| Stage | Host’s main task |
|---|---|
| Round 1 | Call the next opener, select the wrapped gift, record its revealed name and confirm ownership. |
| Round 2 | Record take or pass. Show who has a spendable token, the shield and who decides after a swap. Leave the scheduled position visible throughout a chain. |
| Round 3 | Select a legal target, inspect both odds, then commit the attempted take. If a defense is offered, switch the call prompt to the holder and present “Lock” and “Allow swap.” A blocked taker gets another choice. Also support pass and lock, pass and play, and host trades. |
| Close | Freeze betting when the game ends. Give the host a reveal cue, show the result on the room display when announced, then record the pool winner’s host-gift choice or the fallback disposition. Export the game log. |

Example: Maya tries to take Lee’s lamp. On a defensive offer the host reads “Lee (they/them), lock the lamp or allow the swap?” The host records Lee’s answer. If Lee locks, the prompt returns to Maya to choose again. If Lee allows the swap, the console resolves the exchange and prompts Lee for their response if play continues. A double-click or refresh must resume the committed result.

## Shared room display

Design for reading across a room. In the resting view give the most space to **who decides now**, their pronouns and what they are deciding. Below that, show the gift and counterpart when relevant. Show the public order in Rounds 1 and 2 and make the next scheduled name easy to spot.

During play, the host can select **Open gift board** to overlay an alphabetical list of gifts, holders and current lock odds. The rejoin QR stays visible. **Close gift board** or the next committed game action restores the live view. In Round 2 the room announces shield moves on voluntary passes. A forced end keeps the current shield in place. Keep locked players readable in the directory with a muted row and a Locked label. In Round 3 the gift directories show host-table gifts as available. The host’s move picker uses the current player’s legal targets.

For a take, stage the public sequence: attempted gift and holder → defensive odds and roll outcome → holder’s decision if offered → swap or block → changed odds or lock → next decision-maker. Use large before/after values for a taken gift and a short reveal for a defensive lock, take lock or cycle lock. Show a missed roll as clearly as a successful one. For routine cooldowns and cycle increases refresh the board quietly. Announce actual cycle locks. This gives visible action-specific odds changes drama while preserving the unannounced cycle increase. At the final host cue reveal the boxes and pool outcome.

Animate committed server events once in sequence. Animations must never generate a roll, change the game, delay a host command or leave the room calling on the wrong person. Shorten or skip queued effects when a newer prompt needs attention. A reconnect loads the current call without replaying old reveals. Offer a reduced-motion presentation with the same text and outcome.

## Implementation

### Hosting, permissions and private data

Serve the player and host frontends, including the host’s presentation window, over HTTPS on GitHub Pages. Use a Cloudflare Worker on the Free plan as the sole authority for authentication, permissions, game actions, draws, pool priority and exports. Use D1 for persistent sessions, state and the timestamped game ledger in the companion handoff. Authorize every request by role and game. The host route shows a sign-in screen until authenticated. Never ship the host password, verifier, or privileged game data in the static site. Check the password server-side using a vetted password-hashing implementation, keep the verifier in Worker secrets, throttle failed attempts and support sign-out.

Proposed deployment uses sibling HTTPS custom domains for Pages and the API. Give host and player sessions distinct persistent, opaque, host-only Secure/HttpOnly cookies on the API domain. Scope privileges separately even if the host also opens a player or display tab. Use explicit credentialed requests, an exact allowed frontend origin, and CSRF protection for authenticated writes. Keep player sessions valid through the party and browser restarts. Ordinary expiry, cookie loss and device changes use the same recovery flow.

Produce role-specific projections on the server. Private picks are visible to their owner. Before the public reveal, a player sees a Mystery Box’s contents in the app only while they hold that box. Public snapshots and events omit the contents until reveal. Separate restricted game-close data from the public reveal event.

### Recovering a player’s seat

1. From the host roster choose “Issue recovery link” beside the correct name. Generate a cryptographically random, single-use token scoped to that seat and game. Store its digest and expiry. A new issuance invalidates prior unused links for that seat. Proposed expiry is 30 minutes.
2. The host privately shares the link. Carry the token in the URL fragment, remove it from the address bar immediately and redeem by POST after the player taps “Resume my seat.” Link previews and opening the landing page must never consume it. Keep tokens out of logs and exports.
3. On successful redemption atomically consume the token, revoke the old seat session and issue a fresh persistent session. Restore the same player ID, gift, tokens and picks, even after roster freeze. Expired, used or revoked links direct the player back to the host. Never allow recovery by typing a roster name alone.

### Player and gift thumbnails

Store one thumbnail per seat in D1. The phone crops and resizes photos, and the Worker validates and strips source metadata. Player profiles accept JPEG or animated GIF. Snapshots and live updates carry photo revisions and presence flags. Fetch image bytes for new revisions, and forward the thumbnails from the console to the room board locally. Keep image bytes out of transaction logs and analysis exports.

Store one JPEG thumbnail per ordinary gift. Authorize the upload against the current holder and open gift ID. A photo change updates the directory without advancing play or counting as a gift decision.

### Live updates and reconnects

Use a read-only presentation window on the same laptop and browser. The console sends only the public board snapshot and ordered public events over a game-scoped local channel (for example, BroadcastChannel). Keep all host controls, private picks and unrevealed results out of these messages. On open, reload or a sequence gap, request the current public snapshot from the console. If the console disconnects, retain the last board and show a connection indicator.

Each game uses one SQLite-backed Durable Object with WebSocket Hibernation. The Worker authenticates upgrades against the HTTPS frontend origin, cookie role and game. The object distributes only public board changes. Commands, picks and uploads still use authenticated HTTP. The player sees their server-confirmed pick in the HTTP response. Live favorite updates carry leader IDs, including ties. Individual ballots, timestamps and vote counts stay private.

A swap update moves holders, gift odds and locks, tokens and shield, initiative, the decision-maker and legal action previews together. Public changes carry their previous and new public revisions. The public revision is independent of host command and private pool revisions. D1 records it with the change. The Durable Object keeps its last broadcast state and schedules recovery before a write, so a failed notification can recover even after the final action. It sleeps between events in a quiet room. Round 3 sends measured active wait and a common server time so devices can update the display locally. The server calculates and commits the actual draw.

Phones fetch a snapshot and connect in parallel on opening or waking. The socket reports the current public revision. Apply matching updates together, ignore duplicates and fetch an authenticated snapshot on gaps. The socket heartbeat returns its latest revision through Hibernation without reading D1. An ahead revision prompts a snapshot even if the missed update was the last action. A late snapshot cannot replace a newer board. Show **Live** after synchronization. On disconnect keep the board, report the last successful sync, keep Refresh available and retry with jittered backoff. Poll every 15 seconds only while the visible client is offline. The active host gets roster changes over the socket and uses the HTTP command response to advance the console and room animations.

Use the `LIVE_ROOMS` binding and the `live-room-v1` SQLite Durable Object migration in Wrangler. Apply D1 migrations before deploying the Worker. Use the Free plan and check account-wide usage. [Durable Object WebSocket Hibernation](https://developers.cloudflare.com/durable-objects/best-practices/websockets/), [Workers limits](https://developers.cloudflare.com/workers/platform/limits/), [D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/).

## End-to-end acceptance checks

Use a host laptop, two phones and the presentation display.

1. **Lobby and recovery.** Scan the projected QR on one phone and use the join link on the other. Verify both names appear, skipping a photo shows initials, and adding or removing a photo updates the board. Reopen one phone and recover the other into its existing seat.
2. **Opening and trading.** Verify the public opening order. Upload a gift photo and follow that gift through a Round 2 swap. Compare token balances, shield and scheduled positions across devices.
3. **Live decisions.** Place a private pick during a pending host action, resolve a defensive offer and verify the board displays exactly one result. Refresh mid-chain. Check the current decision-maker, public draw weights and eligibility. Future draws stay hidden and player and presentation views offer no host controls. Verify server-side authorization for host commands.
4. **Settlement.** Close the pool, reject a late pick and reveal the outcome. Verify a player can skip the survey or submit a partial response and that the host-only export includes submitted feedback.
5. **Live delivery.** Connect 20 clients, observe a quiet interval longer than 15 seconds, and count timed snapshot requests. Commit a swap and confirm matching holders, odds and prompts without follow-up board reads. Drop or delay updates, including the final one, and verify convergence. Check private and tied favorite changes, photo revisions and zero projector API traffic.
6. **Physical wake.** Lock a phone, make two swaps, and wake it on healthy Wi-Fi. Verify the same seat and current board. Record the measured time separately from the one-second target.
