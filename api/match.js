import { getJson, mapEvents, mapStats } from "./scores.js";

export default async function handler(req, res) {
  const url = new URL(req.url || "", "http://localhost");
  const id = url.searchParams.get("id") || "";
  const parts = id.split("__");
  if (parts.length !== 3 || !/^\d+$/.test(parts[2])) {
    res.status(400).json({ error: "Bad match" });
    return;
  }
  res.setHeader("Cache-Control", "s-maxage=20, stale-while-revalidate=40");
  try {
    const pack = await loadMatch(parts[0], parts[1], parts[2]);
    if (!pack) {
      res.status(404).json({ error: "Match not found" });
      return;
    }
    res.status(200).json(pack);
  } catch {
    res.status(500).json({ error: "Match unavailable" });
  }
}

export async function loadMatch(pathSport, league, eventId) {
  const json = await getJson(
    `https://site.api.espn.com/apis/site/v2/sports/${pathSport}/${league}/summary?event=${eventId}`,
  );
  if (!json) return null;
  const rosters = json.rosters || [];
  const homeRoster = rosters.find((row) => row.homeAway === "home");
  const awayRoster = rosters.find((row) => row.homeAway === "away");
  const box = json.boxscore?.teams || [];
  const homeBox = box.find((row) => row.homeAway === "home") || box[0];
  const awayBox = box.find((row) => row.homeAway === "away") || box[1];
  const homeId = String(homeRoster?.team?.id || homeBox?.team?.id || "");
  const awayId = String(awayRoster?.team?.id || awayBox?.team?.id || "");
  return {
    events: mapEvents(json.keyEvents, homeId, awayId),
    stats: mapStats(homeBox?.statistics, awayBox?.statistics),
    homeXi: mapXi(homeRoster),
    awayXi: mapXi(awayRoster),
    h2h: mapH2H(json.seasonseries),
    table: mapTable(json.standings),
  };
}

function mapXi(roster) {
  const rows = [...(roster?.roster || [])].sort((a, b) => Number(b.starter) - Number(a.starter));
  return {
    team: roster?.team?.displayName || "",
    formation: roster?.formation || "",
    players: rows.slice(0, 18).map((row) => ({
      name: row.athlete?.displayName || "Player",
      number: row.jersey || "",
      position: positionOf(row),
    })),
  };
}

function positionOf(row) {
  if (typeof row.position === "string" && row.position) return row.position;
  if (row.position?.abbreviation) return row.position.abbreviation;
  return row.starter ? "XI" : "SUB";
}

function mapH2H(series) {
  const rows = [];
  for (const block of series || []) {
    for (const event of block.events || []) {
      const home = event.competitors?.find((side) => side.homeAway === "home");
      const away = event.competitors?.find((side) => side.homeAway === "away");
      if (!home?.team || !away?.team) continue;
      const kick = event.date ? new Date(event.date) : null;
      rows.push({
        date: kick && !Number.isNaN(kick.getTime())
          ? new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", day: "2-digit", month: "short", year: "2-digit" }).format(kick)
          : "",
        home: home.team.displayName || home.team.abbreviation || "Home",
        away: away.team.displayName || away.team.abbreviation || "Away",
        homeScore: num(home.score),
        awayScore: num(away.score),
      });
    }
  }
  return rows.slice(0, 6);
}

function mapTable(standings) {
  const entries = (standings?.groups || []).flatMap((group) => group.standings?.entries || []);
  return entries.slice(0, 20).map((entry) => {
    const stats = entry.stats || [];
    const read = (...names) => {
      for (const name of names) {
        const hit = stats.find((stat) => stat.name === name || stat.abbreviation === name);
        if (!hit) continue;
        const n = Number.parseFloat(String(hit.value ?? hit.displayValue).replace(/[^\d.-]/g, ""));
        if (Number.isFinite(n)) return n;
      }
      return 0;
    };
    return {
      team: typeof entry.team === "string" ? entry.team : entry.team?.displayName || "Team",
      played: read("gamesPlayed", "GP"),
      won: read("wins", "W"),
      drawn: read("ties", "draws", "D"),
      lost: read("losses", "L"),
      gd: read("pointDifferential", "GD"),
      points: read("points", "P"),
    };
  });
}

function num(value) {
  const n = Number.parseInt(String(value ?? ""), 10);
  return Number.isFinite(n) ? n : 0;
}