# ELEPHANT+ 1.0 implementation decisions

These defaults fill gaps without changing a legal move, probability, privacy rule, or prize outcome. They are deliberately easy to revise.

- **Enrollment:** the console enables play when at least two people have joined. The intended room size is 15–20, and the automated local rehearsal exercises 20 seats.
- **Names:** preserve trimmed display text, but reject duplicates after Unicode NFKC normalization and full case folding. Pronouns are required free text.
- **Sessions:** host sessions last one day and player sessions last 14 days. Player recovery links expire after 30 minutes, and a newer link revokes an older unused link for that seat.
- **Wrapped gifts:** label the ordinary wrapped slots `Gift 1` through `Gift N` until the host records their revealed names.
- **Phase control:** the host explicitly starts Round 2 after the final opening confirmation. The final Round 2 chain transitions immediately into Round 3 and opens the zonk pool. In Round 3 the host explicitly clicks **Draw next** whenever no turn is unresolved.
- **Display precision:** store JavaScript double precision values and round only in projections: lock odds to one decimal percentage point and draw weights to two decimals. Rank weights before rounding.
- **Random boundary:** a defensive roll hits when `sample * 100 < currentOdds`. Uniform increase samples map `[0, 1)` onto `[0.5, 1.5)`.
- **Physical box inspection:** the host deliberately opens a private setup view to pack or label the physical boxes. Before the public reveal, a recipient inspects their physical box. Normal snapshots and the room channel omit the concealed assignment.
- **Pool no-op:** saving the same target already present in a slot preserves its original timestamp and priority. Clearing or changing only that slot discards its priority.
- **Survey:** the first accepted response is retained; a retry with the same command ID returns it. A later v1 edit is not supported.
- **Export identity:** exports use stable seat and gift pseudonyms and omit display names, pronouns, credentials, session tokens, IP-derived throttle keys, and photo bytes.
- **Operator errors:** committed play is append-only. Version 1.0 records an annotation that references an earlier event rather than rewriting history.
- **Host prizes:** the host records a short fallback when there is no winner. After a direct winner chooses a gift, the unchosen gift stays with the host for their discretion.

No conflict was found between the three handoffs that required a rules decision. “Locked players stay in the pool” means they may continue editing their own picks; locked players cease to be valid targets, and picks naming them are cleared.
