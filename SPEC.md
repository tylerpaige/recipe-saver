# Recipe Saver — Spec

Archive recipes from Instagram Reels (and carousels, and plain recipe URLs) as plain-text Markdown, read in iA Writer (via iCloud Drive) and the kitchen website. Runs on the `typo-apps` droplet, reachable only over Tailscale; the Mac only keeps iCloud in step (Syncthing).

## Intake

- iPhone Share Sheet Shortcut: silent, one tap, "Saved ✓" notification (the server's answer).
- `POST /api/add` on the kitchen website over Tailscale, JSON `{url, tags?, note?, autoTag?}`. The server writes one file per item to its inbox, `<id>.txt`, exactly as `recipe-saver add` does; double-shares are caught at processing time by ID. Unreachable server (phone's Tailscale off) → the Shortcut shows an error and nothing is queued; there's no queue on the phone.
- Backlog: one-time `import-export` command reads the Instagram data export (saved collections JSON), filters to the recipe collection (~90 items), and writes them into the inbox.

## Trigger

- systemd: `recipe-saver-run.path` (`PathChanged` on the inbox, fast path) + `recipe-saver-run.timer` every 15 min (safety net), both starting the oneshot `recipe-saver-run.service`.
- `Nice=10`, idle I/O, `MemoryMax=700M`. No resident process; an empty inbox exits immediately.
- Idempotent: drains the inbox, skips IDs already in the Recipes folder or recorded as not-a-recipe, self-throttles to ≤ ~4 fetches/minute (skips aren't throttled).
- Ignore iCloud placeholder files (`.icloud`) until downloaded (Mac build only).

## Pipeline (tiered; stop as soon as the recipe is complete)

1. **Caption** — `yt-dlp --skip-download --dump-json` → caption + uploader. One Claude Haiku 5.5 call with a strict JSON schema. Includes an `is_recipe` check (non-recipes are skipped and logged).
2. **Recipe page** — URL in the caption (or the shared item itself is a URL) → parse schema.org `Recipe` JSON-LD. If no URL, web-search "creator + dish title". Normalize through the same LLM extraction for formatting/conversions.
3. **Media** — download video (or carousel images). Audio → whisper.cpp `base.en` on the server (~330 MB peak, ~0.75× real time on 1 vCPU; `small.en` needs ~770 MB, too much for 1 GB, for a near-identical transcript), `small.en` on the Mac. 6–10 frames via ffmpeg scene detection (or carousel slides) sent directly to Claude as images (no OCR). Delete media afterwards.
4. **Give up gracefully** — write the file anyway with `status: needs-source` and a one-line reason.

## Output

Path: `~/recipe-saver/recipes/<slug>.md` on the server, mirrored to `iCloud Drive/iA Writer/Recipes/` by Syncthing. Plain CommonMark + YAML frontmatter. No images.

```markdown
---
title: Crispy Gochujang Tofu
id: 3f9a1c0b7e42           # hash of the URL minus tracking params; used by `status` and `log`
source: https://www.instagram.com/reel/C9xYz123abc/
recipe_url: https://somecook.com/gochujang-tofu   # only if found
saved: 2026-10-26 18:42      # local time
servings: 2
prep_time: 10 min
cook_time: 20 min
tags: #korean #tofu #vegetarian #weeknight
status: complete            # complete | partial | needs-source
status_reason: ...          # only when not complete
extracted_from: [caption]   # caption | recipe-page | transcript | frames
---

# Crispy Gochujang Tofu

## Ingredients

- 400 g (14 oz) extra-firm tofu, pressed and cubed
- 2 tbsp (30 ml) gochujang
- a glug of neutral oil
- 1 can coconut milk

## Steps

1. Toss the tofu in cornstarch and salt.
2. ...

## Notes

- Creator says the sauce keeps a week in the fridge.
```

Rules:
- Fields not found are omitted, never guessed.
- Tags are space-separated iA Writer hashtags on the frontmatter `tags:` line: lowercase, words joined with `_` (`#comfort_food`). YAML reads that line as a comment; that's accepted.
- `partial` = cookable but part of the recipe is missing (quantities, a step); missing servings/times don't count. `needs-source` = not cookable.
- A post about making a dish is a recipe even when the recipe text lives elsewhere ("comment RECIPE"); only non-cooking posts are skipped.
- Notes keep creator tips (storage, substitutions, why a step matters); no restating title/tags/times, no promotional chatter.
- Quantities kept as written. Add a conversion to the other system (metric ↔ US) in parentheses only for specific standard units. Teaspoons and tablespoons are never converted. Same-dimension conversions exact; weight↔volume only for common pantry staples, marked `~`. Never convert casual amounts ("a glug", "a handful") or container units ("can", "packet").
- **The Recipes folder is the record of what's saved.** A file's `id` marks that URL as done, wherever the file is and whatever it's called. Delete the file and re-share the URL to have it processed again.
- **Recipe files are living documents.** You edit them in iA Writer, and when the format changes, existing files are updated to match (front-matter only; the body and your edits are kept). Saving never overwrites an existing file: filename collisions get `-2`, `-3`, …

## Cooking from what you have (`cook`)

- Input: a list of ingredients you have (or chosen from a list); quantities ignored. Output: saved recipes (not `needs-source`) using at least one, ranked by how many they use, then fewest other ingredients still needed, then newest.
- No AI at query time, except once for a word never seen before. Claude's two jobs, each done once:
  - **Index** (on save, or when a recipe's `## Ingredients` section changes): each line becomes `{options, staple, optional}`, reusing names already in use. Cached in `ingredients.json` by recipe `id` and a hash of the section.
  - **Rulebook** (`ingredients.yaml`, hand-editable; starts as a copy of the bundled `src/ingredients.default.yaml` and is never replaced by later versions of it): every new name is placed as an alias (courgette → zucchini, typos included), a kind (red onion → onion) and/or a member of a swap group. Claude only adds; names it has placed are recorded in `ingredients.json` so deleted rules aren't re-added. Names that already have a rule aren't sent to Claude.
- **Makes**: a rulebook section of ways to make an ingredient from others (`from` components, "x or y" options, a `how` line with amounts). Claude is asked once per name (recorded in `ingredients.json`), for recipe names as they're indexed and on demand by `ingredient swap <name>`. In `cook`, an ingredient you don't have is covered when every component of a way is something you have, a staple, or in your pantry.
- `recipe-saver pantry [list|add|remove]` edits the pantry setting (same value as `config set pantry`); an emptied pantry stays empty.
- `recipe-saver ingredient` reads the rulebook (all of it, or one name with its recipes) and edits it (alias, kind, swap and their un- forms), refusing loops. Hand edits mark the name as placed, so Claude never revisits it. No Claude calls.
- Matching: names are lowercased, aliases followed, and singular/plural folded. Having X covers a recipe's Y when one is the other or a kind of it (either direction). It's a labelled swap when they share a swap group.
- Missing = not matched, not a staple, not optional, not in your pantry (`recipe-saver pantry`; default garlic, onion, miso), and not makeable from those. Substitutes count fully.

## Operations

- **Cookies:** the server fetches Instagram logged out (public posts work from the droplet's IP; a logged-in session from a datacenter risks the account). If `state/cookies.txt` exists it's passed via `--cookies`; `recipe-saver send-cookies` on the Mac makes it from Waterfox. The Mac build reads the Waterfox profile (`~/Library/Application Support/Waterfox/Profiles/*.default-release`): copy `cookies.sqlite` + `-wal` to a temp dir, export instagram.com cookies only to a temp Netscape `cookies.txt`, pass via `--cookies`, delete after.
- **API key:** `ANTHROPIC_API_KEY` from `~/recipe-saver/.env` (systemd `EnvironmentFile`) on the server; macOS Keychain, service `recipe-saver`, on the Mac.
- **Recipes sync:** Syncthing, send-receive both ways between the server and the Mac's iCloud folder, Tailscale addresses only (no discovery, relays or NAT). Conflicts keep both files (`.sync-conflict-…`); staggered versioning, kept forever, on both sides. The Mac asleep only delays sync.
- **Backups:** hourly refresh of a dated daily tarball (recipes with versions, inbox, state; not the model, debug data, cookies or `.env`), 30 kept locally, copied to R2 `typo-apps-backups/recipe-saver/` (copy only).
- **State:** `~/recipe-saver/state/` on the server, `~/Library/Application Support/recipe-saver/` on the Mac. `state.json` holds only what the recipe files can't: IDs found not to be recipes, retry counts, the last error, the item in progress. Also debug data (raw info JSON, transcripts, extraction JSON; pruned after 30 days) and the log.
- **Failures:**
  - Per-reel incomplete → `needs-source` file.
  - Transient (network) → silent retry, up to 3 attempts.
  - Systemic (Instagram refusing, yt-dlp broken, bad API key) → leave inbox file for retry. On the Mac, a notification, max once per failure type per day; on the server, a banner on the kitchen website listing what `status` reports as errors.

## Stack

- TypeScript on Deno, `deno compile --target x86_64-unknown-linux-gnu` to `/usr/local/bin/recipe-saver` on the droplet (`deno task deploy`); systemd runs it as user `recipe`. The same code builds for the Mac (`deno task compile`); `config.ts` picks paths and binaries by OS.
- Dependencies on the server: `yt-dlp` (GitHub release), `ffmpeg` (apt), `whisper-cli` (built from whisper.cpp) + `base.en` model, Syncthing (GitHub release, also on the Mac via Homebrew).

## v1 scope

In: Instagram Reels, Instagram carousels, plain recipe-blog URLs.
Out: TikTok / YouTube Shorts testing (fetch layer is source-agnostic so they can be added), retry-from-frontmatter, servings scaling, phone push notifications.

## Build order

1. Tier-1 caption pipeline end-to-end on one real reel.
2. launchd plist.
3. Tiers 2 and 3.
4. Shortcut instructions.
