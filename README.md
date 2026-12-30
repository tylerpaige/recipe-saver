# Recipe Saver

Share an Instagram reel (or a recipe page) from your iPhone and a plain-text recipe appears in `iCloud Drive/iA Writer/Recipes/` and in the kitchen website. It runs on the `typo-apps` droplet, not the Mac. See [SPEC.md](SPEC.md) for the design.

## How it works

```
iPhone                              typo-apps (droplet, tailnet only)                    Mac
──────                              ─────────────────────────────────                    ───
Share → "Save Recipe"
  POST /api/add  ──Tailscale──▶  inbox/<id>.txt ──▶ recipe-saver-run.service
                                   │  fetch the post, extract the recipe
                                   ▼
Kitchen website  ◀──────────── recipes/<slug>.md  ◀──Syncthing──▶  iCloud Drive › iA Writer › Recipes
(home-screen app)                                                       (iA Writer, everywhere)
```

1. **Queue.** The Shortcut sends the shared URL to the kitchen website's `POST /api/add`, which writes a one-line text file into the server's inbox, the same file `recipe-saver add` writes (plus `tags: a, b` and `auto-tag: false` lines, and a note after a blank line, when given). The Shortcut shows "Saved ✓" once the server has it, or an error if it can't reach the server (is Tailscale on?).
2. **Wake up.** systemd starts `recipe-saver run` as soon as a file lands (`recipe-saver-run.path`), and every 15 minutes as a safety net (`recipe-saver-run.timer`). There's no process running in between.
3. **Process**, oldest first, one at a time, 15 seconds between fetches so Instagram isn't hammered. Anything already in the Recipes folder (matched by `id`), or already found not to be a recipe, is skipped without fetching. A lock file stops two runs overlapping. Each item goes through up to three tiers, stopping as soon as the recipe is complete:
   1. **Caption.** `yt-dlp` fetches the post's caption and creator. The server isn't logged into Instagram: public posts work without it (see [Instagram cookies](#instagram-cookies) if that changes). Claude Haiku turns the caption into a structured recipe and decides whether the post is a recipe at all; if not, it's skipped.
   2. **Recipe page.** If the caption is missing quantities or steps, it follows a link in the caption, or has Claude search the web for the creator's own write-up (blog, Substack), and reads the recipe from that page. A recipe URL shared directly from Safari starts here. (Some sites, NYT Cooking among them, refuse any script, so those come out `needs-source`.)
   3. **Video.** Still incomplete: it downloads the video, transcribes the audio with whisper.cpp (`base.en` on the server; slow, ~35 s for a minute of audio, but it fits in 1 GB), and sends ~10 frames to Claude to read on-screen text (for carousels, the slide images). The media is deleted afterwards.

   Whatever's found is written even if it's incomplete, marked `partial` (cookable, but something's missing) or `needs-source` (not cookable).
4. **Write.** The recipe becomes a Markdown file in the server's Recipes folder, named after the title. Existing files are never overwritten; a clash gets a `-2` suffix. The inbox file is deleted. The file's `id` is the record that it's done: there's no separate list of saved recipes. (Use `recipe-saver status <url>` to look one up by link.)
5. **Sync.** Syncthing copies it to the Mac's `iCloud Drive › iA Writer › Recipes` the next time the Mac is awake, and copies your iA Writer edits back. See [Syncthing](#syncthing).
### Recipe files

```markdown
---
title: Brothy Chickpeas & Rice
id: a9fbcf7b89a5
source: https://www.instagram.com/reel/De7QgD3Iy9z/
recipe_url: https://madeleinesmeals.substack.com/p/brothy-chickpeas-and-rice
saved: 2026-10-26 15:54
servings: "2"
tags: #vegetarian #comfort_food #chickpea
status: complete
extracted_from: [caption, recipe-page]
---

# Brothy Chickpeas & Rice

## Ingredients
…
## Steps
…
## Notes
…
```

- **`id`** is a short hash of the shared URL, after dropping tracking junk (`utm_…`, `igsh`, …) so the same post shared twice gets the same ID. The commands below (`status`, `log`, `open`) take it, and it's how the saver recognises a recipe even after you rename the file.
- **`tags`** are iA Writer hashtags, so they show up in iA Writer's Hashtags list. Multi-word tags use `_` (`#comfort_food`). This line isn't valid YAML; that's deliberate. `list` reads hashtags from anywhere in the file, so tags you add by hand count too.
- **`status`** is `complete`, `partial` or `needs-source`; anything but `complete` also gets a `status_reason`.
- **`extracted_from`** says which tiers contributed.

- **`saved`** is local date and time; `list` sorts by it.

Edit recipes freely in iA Writer: rename them, add tags. (Keep them at the top of the Recipes folder: the saver doesn't look in subfolders.) Keep the `id` line, or the saver will treat a re-share of that post as new. When the format changes, existing files are updated to match (front-matter only; your edits are kept).

### Failures

- **One post can't be fetched** (deleted, private, a site that refuses scripts): a `needs-source` file is written with the link, so you can finish it by hand.
- **Network blips**: retried on later runs, up to 3 attempts, then reported as a problem.
- **Problems only you can fix** (Instagram refusing the server, `yt-dlp` broken, bad API key): the run stops and everything stays queued. The server can't send notifications: the kitchen website shows a **"Recipe Saver needs a look"** banner with the same lines `recipe-saver status` reports as errors, until the next recipe saves successfully.

### Where things live

On the droplet `typo-apps`, user `recipe`, everything is under `/home/recipe/recipe-saver/`:

| What | Where |
|---|---|
| Recipes (the main copy) | `recipes/`, kept in step with the Mac's iCloud Drive › iA Writer › Recipes by Syncthing. Old and deleted versions in `recipes/.stversions/` |
| Queue | `inbox/` |
| Log, `state.json` (not-a-recipe IDs, retry counts, last error), debug data | `state/` (and `journalctl -u recipe-saver -u recipe-saver-run` for the services' output) |
| `cook`'s rulebook (starts from `src/ingredients.default.yaml`) | `state/ingredients.yaml` |
| Other settings (`pantry`), `cook`'s cache of each recipe's ingredients | `state/settings.json`, `state/ingredients.json` |
| whisper model (`ggml-base.en.bin`, ~150 MB) | `state/models/` |
| Instagram cookies, only if you ever need them | `state/cookies.txt` |
| API key | `.env` (`ANTHROPIC_API_KEY=…`, mode 600; systemd loads it) |
| Daily backup tarballs (30 kept here, all kept in R2) | `backups/recipe-saver-YYYY-MM-DD.tar.gz` |
| Program | `/usr/local/bin/recipe-saver`, built from `src/` by `deno task deploy` |
| Services | `/etc/systemd/system/`: `recipe-saver` (website), `recipe-saver-run.{service,path,timer}`, `recipe-saver-backup.{service,timer}`, `syncthing-recipe`; copies in [`deploy/`](deploy/) |
| Syncthing's config and keys | `/home/recipe/.config/syncthing/` |

On the Mac: the iCloud Recipes folder, Syncthing (`brew services`, config in `~/Library/Application Support/Syncthing/`), and versions of files the server changed in `~/Library/Application Support/recipe-saver/syncthing-versions/`. `~/Library/Application Support/recipe-saver/` still holds the Mac's old state from before the move; the server's copy is the live one.

Debug data (raw post info, transcripts, Claude's extractions) is kept per ID for 30 days.

## iPhone Shortcut

In the Shortcuts app, create a new shortcut named **Save Recipe** (or edit the old one: delete everything after step 4 and continue from step 5):

1. Tap the **ⓘ** (details) button → turn on **Show in Share Sheet**. Under *Share Sheet Types*, leave only **URLs** and **Text** selected.
2. Set *Receive …* to: **If there's no input: Stop and Respond**.
3. Add **Get URLs from Input** (input: *Shortcut Input*).
4. Add **Get Item from List** → *First Item* of *URLs*.
5. Add **Get Contents of URL**: URL `https://typo-apps.tailce29d7.ts.net/api/add`. Tap *Show More*: *Method* **POST**, *Request Body* **JSON**, add a **Text** field with key `url` and value *Item from List*.
6. Add **Get Dictionary Value**: *Value* for key `message` in *Contents of URL*.
7. Add **Show Notification**: *Dictionary Value* (it says `Saved ✓`, or `Already saved: <title>`).

Optional extra fields in step 5, the same as `recipe-saver add`'s options: `tags` (text, `dinner, comfort food`), `note` (text), `autoTag` (text `false`, to use only your tags).

Tailscale must be on for the phone to reach the server. In the Tailscale app's settings, turn on **VPN On Demand** so it connects by itself. If it isn't connected, the Shortcut stops with an error and nothing is queued: share it again once it's on.

To use it in Instagram, tap **Share → Share to…** on a reel (or **Copy link**, then share the link from Safari/Notes), then choose **Save Recipe**. For a recipe blog, share the page from Safari. Sharing the same post twice is fine: the second one is skipped.

## The server

Recipe Saver runs on the DigitalOcean droplet `typo-apps` (Ubuntu 24.04, 1 vCPU / 1 GB + 1 GB swap, nyc3), next to Exercise Writer, set up the same way. It's reachable only over Tailscale (`ssh root@typo-apps`); the cloud firewall allows no inbound traffic. The kitchen website listens on `127.0.0.1:8787` and `tailscale serve --bg --https 443 http://127.0.0.1:8787` puts it at **https://typo-apps.tailce29d7.ts.net** (Exercise Writer has `:8443`).

### Deploying a change

```sh
deno task deploy   # type-check, cross-compile for Linux, scp to /usr/local/bin, restart the website, check it answers
```

The run service picks up the new binary on its next run. Phones get the new website the next time they open it. Changed a unit file in `deploy/`? `scp deploy/<unit> root@typo-apps:/etc/systemd/system/ && ssh root@typo-apps systemctl daemon-reload`.

### Setting it up from scratch

On the droplet, as root (tailscale, ffmpeg, yt-dlp, rclone are already there):

```sh
useradd --create-home --shell /bin/bash recipe && chmod 750 /home/recipe
sudo -u recipe mkdir -p /home/recipe/recipe-saver/{recipes,inbox,state/models,backups}

# whisper.cpp, built statically into /usr/local/bin/whisper-cli
apt-get install -y build-essential cmake git
git clone --depth 1 https://github.com/ggml-org/whisper.cpp && cd whisper.cpp
cmake -B build -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF && cmake --build build -j1 --target whisper-cli
install -m 755 build/bin/whisper-cli /usr/local/bin/whisper-cli
sudo -u recipe curl -L -o /home/recipe/recipe-saver/state/models/ggml-base.en.bin \
  https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.en.bin

# Syncthing: the release binary (match the Mac's version: syncthing --version)
# from https://github.com/syncthing/syncthing/releases, checked against sha256sum.txt.asc, into /usr/local/bin/syncthing
```

From the Mac:

```sh
# the API key, straight from Keychain into the server's .env (never printed)
security find-generic-password -s recipe-saver -w | ssh root@typo-apps \
  'umask 077; { printf "ANTHROPIC_API_KEY="; cat; } > /home/recipe/recipe-saver/.env && chown recipe:recipe /home/recipe/recipe-saver/.env'

scp deploy/recipe-saver*.service deploy/recipe-saver*.path deploy/recipe-saver*.timer deploy/syncthing-recipe.service root@typo-apps:/etc/systemd/system/
deno task deploy
ssh root@typo-apps 'systemctl daemon-reload && systemctl enable --now recipe-saver recipe-saver-run.path recipe-saver-run.timer recipe-saver-backup.timer syncthing-recipe &&
  tailscale serve --bg --https 443 http://127.0.0.1:8787'
```

Then set up [Syncthing](#syncthing), and add the R2 line to the [backups](#backups).

### Syncthing

Syncthing keeps the server's `recipes/` and the Mac's `iCloud Drive › iA Writer › Recipes` the same, both ways: new recipes and website edits (notes, ★) go to the Mac, iA Writer edits come back. iCloud then carries them to iA Writer on your phone and iPad. Nothing is lost in either direction:

- If the same file changed on both sides before they spoke, both are kept: the other one as `<name>.sync-conflict-<date>-<time>-<device>.md`. It shows up in the website and iA Writer as a second copy of the recipe; keep the version you want and delete the other.
- Every file replaced or deleted by the other side is kept: on the server in `recipes/.stversions/` (so in the backups too), on the Mac in `~/Library/Application Support/recipe-saver/syncthing-versions/`. Staggered versioning, kept forever.
- The Mac being asleep only delays things. iA Writer edits reach the website, and new recipes reach iA Writer, the next time the Mac is awake and online. The website itself never waits for the Mac.

In Finder, right-click **iCloud Drive › iA Writer › Recipes** and choose **Keep Downloaded**, so iCloud never swaps the files for placeholders Syncthing can't read (the same thing stalled the old inbox for two weeks in December 2026).

The two talk only over Tailscale: each listens on its tailnet address only (`tcp://100.94.88.5:22000` on the server, `tcp://100.97.239.63:22000` on the Mac) and dials the other there; global discovery, relays, NAT traversal, LAN announcements and usage reporting are all off. Both ignore `.DS_Store`, `._*` and `*.icloud` (`.stignore` in the folder). The Mac's Syncthing runs with `brew services start syncthing`; its web UI is http://127.0.0.1:8384. The server's UI is on its localhost: `ssh -L 8385:127.0.0.1:8384 root@typo-apps`, then http://127.0.0.1:8385.

Setting it up again: both devices add each other by device ID (`syncthing device-id`; on the server `sudo -u recipe syncthing device-id --home=/home/recipe/.config/syncthing`), then share a send-and-receive folder with ID `recipes`, *Ignore Permissions* on, and staggered versioning. Copy the files to the server first (`tar` over ssh) so the first sync finds them identical.

### Backups

`recipe-saver-backup.timer` refreshes today's tarball, `backups/recipe-saver-YYYY-MM-DD.tar.gz`, every hour at :20: `recipes/` (with `.stversions`), `inbox/` and `state/`, without the whisper model, debug data, cookies or `.env`. 30 days are kept on the server. The shared `typo-apps-backup.timer` copies `backups/` to R2 at :30 with `rclone copy` (copy only, so R2 keeps every day): the line `ExecStart=/usr/bin/rclone copy /home/recipe/recipe-saver/backups r2:typo-apps-backups/recipe-saver` in `/etc/systemd/system/typo-apps-backup.service` (a copy is in `deploy/`).

### Restoring from R2

On the droplet, as root:

```sh
set -a; . /etc/typo-apps/r2.env; set +a; export RCLONE_CONFIG=/dev/null
rclone lsf r2:typo-apps-backups/recipe-saver/                    # pick a day
rclone copy r2:typo-apps-backups/recipe-saver/recipe-saver-2026-12-30.tar.gz /tmp/restore/
systemctl stop recipe-saver recipe-saver-run.path recipe-saver-run.timer syncthing-recipe
mkdir -p /tmp/restore/x && tar -xzf /tmp/restore/recipe-saver-*.tar.gz -C /tmp/restore/x   # look before replacing
sudo -u recipe cp -a /tmp/restore/x/. /home/recipe/recipe-saver/                           # recipes/, inbox/, state/
systemctl start recipe-saver recipe-saver-run.path recipe-saver-run.timer syncthing-recipe
```

Restoring older recipes over newer ones will look, to Syncthing, like an edit on the server: the Mac's newer copies go to its `syncthing-versions/`, so they can still be fetched back. The whisper model comes from Hugging Face (above), and `.env` from Keychain.

### Instagram cookies

The server fetches Instagram logged out, which works for public posts (tested on reels and video posts from the droplet in December 2026). Sending your own login from a datacenter is the likeliest way to get your Instagram account flagged, so it isn't done by default. If Instagram starts refusing the server (the banner says so), log into Instagram in Waterfox and send your cookies up; the server uses `state/cookies.txt` when it exists:

```sh
deno task dev send-cookies   # on the Mac: Waterfox's instagram.com cookies → the server's state/cookies.txt (never printed)
```

To go back to logged out: `ssh root@typo-apps rm /home/recipe/recipe-saver/state/cookies.txt`.

How long they'd last from a datacenter is unknown; refresh them whenever the banner comes back. If that's often, the fallback is to run the ingestion (`run`) on the Mac again and keep the website on the server.
## Commands

The same program runs the server and the CLI. On the droplet, everything works as `sudo -u recipe recipe-saver …` (run from `/home/recipe`). On the Mac, `~/bin/recipe-saver` (`deno task compile`) is the old Mac build: `list` and `open` still work on the synced Recipes folder, and `send-cookies` is Mac-only; `add`, `cook`, `ingredient` and `pantry` would use the Mac's old copy of the state, and `add` writes to the iCloud inbox nothing reads any more, so use the website (or the server) for those.

```sh
deno task dev preview <url>   # run the full pipeline, print Markdown, save nothing
~/bin/recipe-saver add <url>  # queue a URL (same as the Shortcut)
~/bin/recipe-saver add <url> --tag "dinner, comfort food"   # your tags, plus Claude's
~/bin/recipe-saver add <url> --tag dinner --auto-tag=false  # only your tags
~/bin/recipe-saver add <url> -m "Sam's favourite"           # a note of your own, quoted under the title
~/bin/recipe-saver queue      # show what's queued, oldest first
~/bin/recipe-saver list       # pick a saved recipe (gum filter, newest first); Enter opens it in iA Writer
~/bin/recipe-saver list mushroom weeknight  # only recipes tagged with all of these
~/bin/recipe-saver list "comfort food"      # quote a multi-word tag (matches #comfort_food)
~/bin/recipe-saver list --plain             # print instead, 10 per page (--page 2 for more); the default when piped
~/bin/recipe-saver cook kabocha, kale, chickpeas  # pick a recipe that uses what you have, most of it first
~/bin/recipe-saver cook "butternut squash" feta --plain  # print instead; without commas, each argument is one ingredient
~/bin/recipe-saver cook                     # choose your ingredients from a list (Tab each one, Enter when done)
~/bin/recipe-saver ingredient               # the rulebook cook matches by: aliases, kinds, swaps
~/bin/recipe-saver ingredient red onion     # one ingredient: its rules, and the recipes using it (directly or as a swap)
~/bin/recipe-saver ingredient alias courgette, zucchini   # courgette is another name for zucchini (commas separate names)
~/bin/recipe-saver ingredient kind red onion, onion       # red onion is a kind of onion
~/bin/recipe-saver ingredient swap ketchup  # what you can use instead: swaps, and how to make it from other things
~/bin/recipe-saver ingredient swap kale, chard, cavolo nero  # these stand in for each other
~/bin/recipe-saver ingredient unalias|unkind|unswap <name>  # remove one of its rules
~/bin/recipe-saver open <id>                # open a saved recipe in iA Writer (a shared URL works too)
~/bin/recipe-saver status     # idle_no_queue | waiting_to_start | processing | error
~/bin/recipe-saver status <id>              # one recipe: waiting_to_start | processing | error | saved | not_recipe | not_found
~/bin/recipe-saver log --tail 50            # last 50 log lines (bare --tail: 20)
~/bin/recipe-saver log <id>                 # everything logged about one recipe
~/bin/recipe-saver clean                    # clear the logs
~/bin/recipe-saver config                   # show settings (secrets masked)
~/bin/recipe-saver config list              # the settings you can change, and what each is for
~/bin/recipe-saver config get anthropic-api-key --reveal  # print one setting (secrets masked without --reveal)
~/bin/recipe-saver config unset anthropic-api-key        # remove it from Keychain
~/bin/recipe-saver config set anthropic-api-key  # replace the API key: asks for it, checks it with Anthropic, saves to Keychain
~/bin/recipe-saver pantry                   # what cook assumes you always have (garlic, onion, miso to start)
~/bin/recipe-saver pantry add soy sauce, ginger   # and pantry remove …
~/bin/recipe-saver run        # drain the inbox now (systemd does this automatically)
~/bin/recipe-saver serve      # the kitchen website on http://localhost:8787 (--port N for another); systemd keeps it running
```

After changing code: `deno task deploy` (systemd runs `/usr/local/bin/recipe-saver` on the droplet).

### What can I cook?

`recipe-saver cook <ingredients>` ranks saved recipes by how many of your ingredients they use, then by how little else they need. Each row shows what it uses and what's missing: `2/3  Spiced Honeynut Squash Dal  kabocha for honeynut squash, onion · needs ginger, red lentils`. Quantities are ignored, and `needs-source` recipes are left out.

- **Spelling and names.** `zuchini` finds zucchini and `aubergine` finds eggplant. Having a kind of something counts both ways: your onion covers a recipe's red onion, and your kabocha covers its "winter squash".
- **Swaps count.** Ingredients in the same swap group count, labelled so you can judge them: kabocha for butternut squash, butter beans for cannellini, kale for cavolo nero.
- **Make it yourself.** A recipe needing ketchup counts it as covered when you have what makes it (tomato paste and vinegar; sugar is a staple), shown as "tomato paste + vinegar to make ketchup". `ingredient swap ketchup` shows the amounts.
- **Pantry.** Salt, pepper, oils, sugar, flour and dried spices are never counted as missing, and neither is anything in `recipe-saver pantry` (garlic, onion, miso until you change it). Optional, garnish and to-serve ingredients don't count either. A staple you name yourself still counts as a match.

How it works: all matching comes from the **rulebook**, `state/ingredients.yaml` on the server (see [Where things live](#where-things-live)). It has four sections: `aliases` (courgette → zucchini), `kinds` (red onion → onion), `swaps` (groups like `[butternut squash, honeynut squash, kabocha]`) and `makes` (ketchup from tomato paste, vinegar and sugar or honey, with amounts). Fix a match you disagree with using `recipe-saver ingredient` (above), or edit the file directly. Comments you add are kept. Your rulebook starts as a copy of [`src/ingredients.default.yaml`](src/ingredients.default.yaml), a starter set of general rules built into the program. After that, the copy is yours: a newer starter never replaces it. Rules worth sharing belong in the starter. Claude only ever adds names it hasn't seen before, and new members of swap groups. It never changes or re-adds what you've edited or deleted.

Claude is involved in two places, each once:
- When a recipe is saved (or edited), Claude reads its Ingredients section into plain names, reusing names already in use. Those names are cached in `ingredients.json`, and any new ones are added to the rulebook.
- Claude also notes, once per name, whether the ingredient can be made from others (sauces, spice blends, dairy, baking), and adds the ways to `makes`.
- When you type a word the rulebook doesn't know, or ask `ingredient swap` about something it has never checked, Claude adds it and prints what it decided (`kabocha: a kind of winter squash; swaps with butternut squash, honeynut squash`).

Otherwise `cook` is a plain lookup: instant, no API calls, and the same answer every time. The first `cook` after an upgrade builds everything for your whole library, which takes a few minutes.

## Kitchen website

Your recipes on the iPhone and iPad, as a home-screen app, at **https://typo-apps.tailce29d7.ts.net**: search (type `#tag` to filter by a tag), a reader with big type where you tap ingredients and steps to cross them off and the screen stays on, **Cook** (the same as `recipe-saver cook`) and **Swaps** (the same as `ingredient swap`). On a recipe you can also add a personal **note** and toggle **★ Favorite**; that's the only editing it does, and everything else is done in iA Writer. The note goes in the recipe file as a `> ` quote under the title (where `add -m` puts it), and the favorite as `#favorite` on the `tags:` line. If the server can't be reached, the phone keeps the edit and shows it, says it's waiting for the server, and sends it the next time it can reach it. If you edit the same note in iA Writer in the meantime, the phone's version wins.

In a recipe, the bar at the bottom jumps to **Ingredients** or **Steps**; **Return** takes you back to where you were (tap it again to flip back). **Split** opens a second frame on the same page, stacked when the screen is tall and side by side when it's wide. Drag the seam between them to resize. Each frame scrolls and navigates on its own. The nav sits on top of whichever frame you last touched; the other frame goes grey, and tapping it (or the bar along its top) switches to it. Close a frame with its ×. ← and → next to it go back and forward through that frame's own pages (a home-screen app has no browser buttons). Each frame picks one of four colour pairs when it opens and again each time it moves to another page, never the same as the other frame's. A home-screen app has no reload button, so every page ends with **Refresh**; it also picks up a new version of the site.

It's served by the droplet (`recipe-saver serve` on localhost, as the `recipe-saver` service) and reached through [Tailscale](https://tailscale.com), so nothing is on the public internet. It reads the Recipes folder on every visit, so iA Writer edits show up as soon as Syncthing has brought them over. The phone keeps a copy of every recipe, so they still open when the phone is offline or Tailscale is off, with a note saying when that copy is from. Cook and Swaps need the server. As in the terminal, a word they've never seen asks Claude once. When the saver has a problem only you can fix, a banner at the top says what (see [Failures](#failures)).

On each iPhone or iPad (with Tailscale installed and signed in, and MagicDNS and HTTPS Certificates on in the admin console): open the address in Safari, then **Share → Add to Home Screen**. The app icon is `src/web/app icon.png`, flattened onto black and embedded as `icon.png.b64`.

## When something breaks

- **The website's banner says "Instagram refused the server's request"**: see [Instagram cookies](#instagram-cookies). Items stay queued and retry automatically.
- **"yt-dlp failed"**: `ssh root@typo-apps yt-dlp -U` (it's the GitHub release in `/usr/local/bin`). This is the main recurring maintenance.
- **"The Anthropic API key was rejected"**: put a new one in Keychain on the Mac (`recipe-saver config set anthropic-api-key`), copy it to the server as in [Setting it up from scratch](#setting-it-up-from-scratch), then `ssh root@typo-apps systemctl restart recipe-saver`.
- **Is it working?** On the droplet: `sudo -u recipe recipe-saver status`, then `sudo -u recipe recipe-saver log --tail` or `log <id>` (the CLI runs there too, from `/home/recipe`), and `journalctl -u recipe-saver-run -n 50`.
- **What Claude saw for one reel**: `/home/recipe/recipe-saver/state/debug/<id>/` (kept 30 days)
- **Re-process a recipe**: delete its file from the Recipes folder (either side), then share it again. For a post that was found not to be a recipe, remove its ID from `notRecipes` in `state/state.json` first.
- **A recipe edit hasn't reached the website / a new recipe isn't in iA Writer**: is the Mac awake and on Tailscale? The Mac's Syncthing UI (http://127.0.0.1:8384) shows whether it's connected to `typo-apps` and what's left to sync.
- **Two copies of a recipe** (`….sync-conflict-….md`): it was changed on both sides before they synced. Keep the one you want and delete the other.
- **Website won't load**: is Tailscale on? From the Mac, `curl https://typo-apps.tailce29d7.ts.net/`. On the droplet: `systemctl status recipe-saver`, `journalctl -u recipe-saver -n 50`, `tailscale serve status`.
- **Stop it**: `systemctl stop recipe-saver-run.path recipe-saver-run.timer` (ingestion) and `systemctl stop recipe-saver` (website).

## Running it on the Mac (before December 2026)

The Mac's launchd jobs (`launchd/local.recipe-saver.plist`, `launchd/local.recipe-saver.serve.plist`) are booted out and disabled, and its `tailscale serve` is off. To go back (or to run only the ingestion on the Mac, if the server can't reach Instagram): `launchctl enable gui/$(id -u)/local.recipe-saver`, then `launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/local.recipe-saver.plist` (it watches the iCloud inbox; point the Shortcut back at it with the old *Save File* step, and have Syncthing carry its recipes to the server). The Mac build needs `brew install yt-dlp ffmpeg whisper-cpp gum`, the `small.en` model in `~/Library/Application Support/recipe-saver/models/`, the API key in Keychain (`recipe-saver config set anthropic-api-key`) and Waterfox logged into Instagram; `deno task compile` builds it to `~/bin/recipe-saver`.
