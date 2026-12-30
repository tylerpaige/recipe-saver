import { join } from "@std/path";

const HOME = Deno.env.get("HOME")!;
const ICLOUD = join(HOME, "Library/Mobile Documents");

// The server (the typo-apps droplet) runs the Linux build. Everything is under ~/recipe-saver there: the Recipes folder
// (kept in step with iCloud Drive › iA Writer › Recipes by Syncthing on the Mac), the inbox the website's /api/add
// writes to, and the bookkeeping. See README → The server.
export const LINUX = Deno.build.os === "linux";
const SERVER = join(HOME, "recipe-saver");

export const paths = {
  // iCloud Drive/iA Writer/Recipes — shows up in iA Writer's library on iPhone.
  recipes: Deno.env.get("RECIPE_SAVER_OUTPUT") ??
    (LINUX ? join(SERVER, "recipes") : join(ICLOUD, "27N4MQEA55~pro~writer/Documents/Recipes")),
  // iCloud Drive/Shortcuts/recipe-inbox on the Mac; on the server, where the Shortcut's POST /api/add lands.
  inbox: Deno.env.get("RECIPE_SAVER_INBOX") ??
    (LINUX ? join(SERVER, "inbox") : join(ICLOUD, "iCloud~is~workflow~my~workflows/Documents/recipe-inbox")),
  // Local bookkeeping; never synced.
  state: LINUX ? join(SERVER, "state") : join(HOME, "Library/Application Support/recipe-saver"),
  waterfoxProfiles: join(HOME, "Library/Application Support/Waterfox/Profiles"),
  // The server has no browser: Instagram is fetched logged out, unless this exported cookies.txt exists.
  cookiesFile: join(LINUX ? join(SERVER, "state") : join(HOME, "Library/Application Support/recipe-saver"), "cookies.txt"),
  // Where `config set anthropic-api-key` keeps the key on the server (systemd loads it as the environment).
  envFile: join(SERVER, ".env"),
};

// small.en needs ~770 MB while it runs: too much for the 1 GB server, where base.en is nearly as good.
export const WHISPER_MODEL = LINUX ? "ggml-base.en.bin" : "ggml-small.en.bin";

export const MODEL = "claude-haiku-5-5";
// How much Claude thinks before answering (it's billed as output). "low" is cheaper but more likely to skip a search.
export const EFFORT = "medium";
export const KEYCHAIN_SERVICE = "recipe-saver";

export const limits = {
  // ≤ ~4 fetches/minute.
  secondsBetweenItems: 15,
  maxItemsPerRun: 20,
  maxTransientAttempts: 3,
  debugRetentionDays: 30,
  recipesPerPage: 10,
};

// Homebrew binaries; launchd doesn't inherit your shell PATH. On the server: apt, or /usr/local/bin for what isn't packaged.
export const bin = LINUX ? {
  ytDlp: "/usr/local/bin/yt-dlp",
  ffmpeg: "/usr/bin/ffmpeg",
  ffprobe: "/usr/bin/ffprobe",
  whisper: "/usr/local/bin/whisper-cli",
  sqlite3: "/usr/bin/sqlite3",
  osascript: "",
  security: "",
  launchctl: "",
  systemctl: "/usr/bin/systemctl",
  gum: "/usr/bin/gum",
  open: "",
} : {
  ytDlp: "/opt/homebrew/bin/yt-dlp",
  ffmpeg: "/opt/homebrew/bin/ffmpeg",
  ffprobe: "/opt/homebrew/bin/ffprobe",
  whisper: "/opt/homebrew/bin/whisper-cli",
  sqlite3: "/usr/bin/sqlite3",
  osascript: "/usr/bin/osascript",
  security: "/usr/bin/security",
  launchctl: "/bin/launchctl",
  systemctl: "",
  gum: "/opt/homebrew/bin/gum",
  open: "/usr/bin/open",
};

export const EDITOR_APP = "iA Writer";
