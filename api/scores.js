const FEEDS = [
  ["football", "soccer", "eng.1", "Premier League", "England", 1],
  ["football", "soccer", "uefa.champions", "Champions League", "Europe", 0],
  ["football", "soccer", "uefa.europa", "Europa League", "Europe", 2],
  ["football", "soccer", "uefa.europa.conf", "Conference League", "Europe", 3],
  ["football", "soccer", "esp.1", "La Liga", "Spain", 4],
  ["football", "soccer", "ger.1", "Bundesliga", "Germany", 5],
  ["football", "soccer", "ita.1", "Serie A", "Italy", 6],
  ["football", "soccer", "fra.1", "Ligue 1", "France", 7],
  ["football", "soccer", "eng.2", "Championship", "England", 8],
  ["football", "soccer", "ned.1", "Eredivisie", "Netherlands", 9],
  ["football", "soccer", "por.1", "Liga Portugal", "Portugal", 10],
  ["football", "soccer", "bel.1", "Belgian Pro League", "Belgium", 11],
  ["football", "soccer", "tur.1", "Super Lig", "Turkey", 12],
  ["football", "soccer", "sco.1", "Scottish Premiership", "Scotland", 13],
  ["football", "soccer", "ksa.1", "Saudi Pro League", "Saudi Arabia", 14],
  ["football", "soccer", "usa.1", "MLS", "USA", 15],
  ["football", "soccer", "mex.1", "Liga MX", "Mexico", 16],
  ["football", "soccer", "aus.1", "A-League", "Australia", 17],
  ["football", "soccer", "bra.1", "Brasileirao", "Brazil", 18],
  ["football", "soccer", "arg.1", "Liga Profesional", "Argentina", 19],
  ["football", "soccer", "ind.1", "Indian Super League", "India", 20],
  ["football", "soccer", "jpn.1", "J.League", "Japan", 21],
  ["basketball", "basketball", "nba", "NBA", "USA", 22],
  ["basketball", "basketball", "nbl", "NBL", "Australia", 23],
  ["basketball", "basketball", "mens-college-basketball", "NCAA Basketball", "USA", 24],
  ["basketball", "basketball", "womens-college-basketball", "NCAA Women", "USA", 25],
  ["basketball", "basketball", "euroleague", "EuroLeague", "Europe", 26],
  ["ice-hockey", "hockey", "nhl", "NHL", "USA", 27],
  ["american-football", "football", "nfl", "NFL", "USA", 28],
  ["baseball", "baseball", "mlb", "MLB", "USA", 29],
  ["tennis", "tennis", "atp", "ATP", "World", 30],
  ["tennis", "tennis", "wta", "WTA", "World", 31],
];

let cache = null;

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "s-maxage=15, stale-while-revalidate=30");
  try {
    const board = await loadBoard();
    res.status(200).json(board);
  } catch (error) {
    if (cache) {
      res.status(200).json(cache.board);
      return;
    }
    res.status(500).json({ error: "Scoreboard unavailable" });
  }
}

export async function loadBoard() {
  if (cache && Date.now() - cache.at < 20000) return cache.board;
  const dates = espnDates();
  const jobs = [];
  for (const feed of FEEDS) {
    const base = `https://site.api.espn.com/apis/site/v2/sports/${feed[1]}/${feed[2]}/scoreboard?limit=80`;
    jobs.push([feed, base]);
    for (const date of dates) jobs.push([feed, `${base}&dates=${date}`]);
  }
  const payloads = [];
  await pool(jobs, 10, async (job) => {
    payloads.push([job[0], await getJson(job[1])]);
  });

  const seen = new Set();
  const matches = [];
  let ok = false;
  for (const [feed, json] of payloads) {
    if (!json?.events) continue;
    ok = true;
    for (const event of json.events) {
      const match = mapEvent(feed, event);
      if (!match || seen.has(match.id)) continue;
      if (!inWindow(event.date) && match.status !== "live") continue;
      seen.add(match.id);
      matches.push(match);
    }
  }
  if (!ok) {
    if (cache) return cache.board;
    throw new Error("no feeds");
  }
  matches.sort((a, b) => rank(a) - rank(b) || a.priority - b.priority || a.kickoff.localeCompare(b.kickoff));
  const board = {
    source: "live",
    updatedAt: new Date().toISOString(),
    liveCount: matches.filter((match) => match.status === "live").length,
    matches,
  };
  cache = { at: Date.now(), board };
  return board;
}

function mapEvent(feed, event) {
  const comp = event.competitions?.[0];
  const sides = comp?.competitors ?? [];
  const home = sides.find((side) => side.homeAway === "home") ?? sides[0];
  const away = sides.find((side) => side.homeAway === "away") ?? sides[1];
  if (!event.id || !home?.team?.id || !away?.team?.id || !event.date) return null;
  const state = event.status?.type?.state ?? "pre";
  const status = state === "in" ? "live" : state === "post" ? "finished" : "upcoming";
  const kick = new Date(event.date);
  const short = event.status?.type?.shortDetail ?? "";
  const display = event.status?.displayClock ?? "";
  const name = event.status?.type?.name ?? "";
  const clock = clockLabel(status, kick, name, short, display);
  return {
    id: `${feed[1]}__${feed[2]}__${event.id}`,
    sport: feed[0],
    league: feed[3],
    country: feed[4],
    priority: feed[5],
    status,
    day: status === "live" ? "today" : dayKey(kick),
    clock,
    kickoff: timeLabel(kick),
    iso: event.date,
    home: home.team.displayName || home.team.shortDisplayName || "Home",
    away: away.team.displayName || away.team.shortDisplayName || "Away",
    homeLogo: home.team.logo || "",
    awayLogo: away.team.logo || "",
    homeScore: status === "upcoming" ? null : num(home.score),
    awayScore: status === "upcoming" ? null : num(away.score),
    venue: comp?.venue?.fullName || "",
  };
}

function clockLabel(status, kick, typeName, short, display) {
  if (status === "upcoming") return timeLabel(kick);
  if (/HALFTIME/i.test(typeName) || short === "HT") return "HT";
  if (status === "finished") {
    const compact = short.replace(/\s+/g, " ").trim();
    return compact && compact.length <= 18 ? compact : "FT";
  }
  if (display.includes("'") && display !== "0'") return display;
  return short && short.length <= 22 ? short : "Live";
}

function rank(match) {
  return match.status === "live" ? 0 : match.status === "upcoming" ? 1 : 2;
}

function num(value) {
  const n = Number.parseInt(String(value ?? ""), 10);
  return Number.isFinite(n) ? n : 0;
}

function inWindow(iso) {
  const kick = new Date(iso).getTime();
  if (Number.isNaN(kick)) return false;
  const now = new Date();
  const start = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 1);
  const end = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 2);
  return kick >= start && kick < end;
}

function dayKey(kick) {
  const key = (date) => date.toISOString().slice(0, 10);
  const now = new Date();
  const yesterday = new Date(now);
  yesterday.setUTCDate(yesterday.getUTCDate() - 1);
  const stamp = key(kick);
  if (stamp === key(now)) return "today";
  if (stamp <= key(yesterday)) return "yesterday";
  return "tomorrow";
}

function timeLabel(kick) {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "UTC",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(kick);
}

function espnDates() {
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  return [-1, 0, 1].map((offset) => fmt.format(new Date(Date.now() + offset * 86400000)).replaceAll("-", ""));
}

async function getJson(url) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 8000);
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      headers: { accept: "application/json", "user-agent": "Mozilla/5.0 (compatible; Livescore-go/1.0)" },
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function pool(items, size, fn) {
  let index = 0;
  async function worker() {
    while (index < items.length) {
      const current = items[index];
      index += 1;
      await fn(current);
    }
  }
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, () => worker()));
}