# ELEPHANT+ 1.0 implementation decisions

These notes document choices made in the build and changes requested after the original handoffs.

- **Enrollment:** the console enables play when at least two people have joined. The intended room size is 15–20, and the automated local rehearsal exercises 20 seats.
- **Names:** preserve trimmed display text, but reject duplicates after Unicode NFKC normalization and full case folding. Pronouns are required free text.
- Host sessions last one day and player sessions last 14 days. A rejoin code uses three four-letter words and shares a single use and a 30-minute expiry with its link. A newer credential revokes an older unused one for that seat.
- The rejoin word list uses 256 familiar words screened for homophones in North American English and for some common pronunciation mergers. The app ships only the selected word list. [CMU Pronouncing Dictionary](https://github.com/cmusphinx/cmudict)
- The current holder can add the first photo of an opened ordinary gift. The server checks the holding and photo absence in the same write. Gift photos remain attached to the gift after a swap.
- **Wrapped gifts:** label the ordinary wrapped slots `Gift 1` through `Gift N` until the host records their revealed names.
- The host starts Rounds 2 and 3 from their divider screens. The zonk pool opens when the host starts Round 3. In Round 3 the host explicitly clicks **Draw next** whenever no turn is unresolved.
- **Display precision:** store JavaScript double precision values and round only in projections: lock odds to one decimal percentage point and draw weights to two decimals. Rank weights before rounding.
- **Random boundary:** a defensive roll hits when `sample * 100 < currentOdds`. Uniform increase samples map `[0, 1)` onto `[0.5, 1.5)`.
- Round 3 caps every ordinary gift’s starting odds at 40%. For each gift with zero deliberate Round 2 takes, use the minimum calculated starting odds across all ordinary gifts plus 10 percentage points, capped at 40%. This includes zero legal opportunities and the case where everyone passed. The transaction records the initialization rule so earlier exports reproduce their original odds.
- Manual Mystery Box setup supersedes the coding handoff’s random assignment. The host privately chooses which color contains the zonk before freezing the roster. The other box holds the good prize. Previously saved games retain their assignment. The event history records the choice and any corrections. Before the public reveal, the current holder of each box can see its own contents on their phone. Public snapshots and the room channel omit the concealed assignment.
- **Pool no-op:** saving the same target already present in a slot preserves its original timestamp and priority. Clearing or changing only that slot discards its priority.
- The first accepted survey response is retained. A retry with the same command ID returns it. Signed-in players can answer after the host closes a game that reached Round 1.
- **Export identity:** exports use stable seat and gift pseudonyms and omit display names, pronouns, credentials, session tokens, IP-derived throttle keys, and photo bytes.
- The host can correct a player name or a revealed ordinary gift name. The seat or gift keeps its original ID, and the event history records the correction.
- Undo corrects one most recent opening, swap, take, pass, or defensive decision. It appends a linked correction, preserves later pool edits, and restores the original priority of any untouched pick cleared by that action. The host records a fresh decision from the restored prompt. Mystery Box reveal and prize settlement follow their original sequence.
- During Round 1, the gift availability filter treats unopened gifts as available. Later it follows the public availability labels. During Round 3, players who have already been drawn this pass remain under **Still trading** while their gifts are unlocked.
- An unpaused host can remove a seat up to the reveal. Its held gift joins the host’s inventory for Round 3 trades. If the seat has yet to open a gift after the roster freezes, the highest-numbered wrapped slot is set aside. During opening and Round 2 at least one player must remain. The original two host slots remain the Zonk pool prize choices.
- An ordinary gift taken from the host table gets the normal take increase and can take lock with its new holder. A host trade skips the defensive roll and preserves the full odds gained by unlocked gifts in that turn. Full initiative passes boost base odds on the host table as well. A gift can stay available on the table at 100% or higher and locks when a player takes it. The ledger distinguishes ordinary host takes from player takes and replays earlier recorded outcomes.
- **Host prizes:** the host records a short fallback when there is no winner. After a direct winner chooses a gift, the unchosen gift stays with the host for their discretion.

“Locked players stay in the pool” means they may continue editing their own picks. Locked players cease to be valid targets, and picks naming them are cleared.
