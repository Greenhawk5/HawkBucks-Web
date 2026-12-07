import localization from './localization.json';
import { QUOTE_POOL } from './quote-pool.js';
import {
  handlePushSubscribe,
  handlePushUnsubscribe,
  handlePushPublicKey,
  handlePushTest,
  handlePushTestMission,
  handlePushStatus,
  handlePushDiagnostics,
  runPushFanout,
  verifyVapidKeyPair,
} from './push.js';

const TOKEN_URL =
  'https://account-public-service-prod.ol.epicgames.com/account/api/oauth/token';

const WORLD_INFO_URL =
  'https://fortnite-public-service-prod11.ol.epicgames.com/fortnite/api/game/v2/world/info';

const DEFAULT_LANGUAGE = 'en';
const KV_MISSIONS_KEY = 'current_missions';
const KV_HISTORY_PREFIX = 'history:daily:';
const KV_HISTORY_SEED_KEY = 'history:seed:v1';

function describeApiFailure(label, response, payload) {
  const message =
    payload?.errorMessage ||
    payload?.message ||
    payload?.error_description ||
    payload?.error ||
    `HTTP ${response?.status ?? 'unknown'}`;

  console.error(
    `${label}: ${response?.status ?? 'Network error'} - ${message}`
  );
}

// Difficulty → Power Level resolution
// ---------------------------------------------------------------------------
// Authoritative source: Epic World Info. Every mission carries
// `missionDifficultyInfo: { dataTable, rowName }` pointing at
// /SaveTheWorld/Balance/DataTables/GameDifficultyGrowthBounds — the same
// identifier the game client resolves. Row names are global (a row means the
// same difficulty in every theater), so resolution is region-independent and
// no mission-specific or location-specific values may be added here.
//
// Values verified 2026-09-03 against current live data:
//   - Storm Shield Defense quest power bands per theater (Fortnite Wiki):
//     Stonewood 1/3/5/9/15, Plankerton 19/23/28/34/40, Canny 46/52/58/64/70,
//     Twine 76/82/88/94/100/108/116/124/132/140/160.
//   - Live alert PLs (stw-planner.com), e.g. Canny Valley
//     "Retrieve the Data - Thunder Route 99 (Bunker)" → PL 52
//     (rowName Theater_Hard_Zone2).
//
// History: Canny Valley previously had six zones with legacy rows
// Theater_Hard_Zone1..Zone6 → 40/46/52/58/64/70. Epic removed the shared
// PL-40 transition zone; Canny now starts at 46 and `Theater_Hard_Zone6`
// no longer exists in live data. The other theaters were NOT shifted.
//
// 4x group missions use separate `*_Group_*` rows that resolve to the same
// band as the matching regular zone row (verified live: Canny group alerts
// display 46/52/58/64/70; Twine 160+ weekly alerts use
// Theater_Endgame_Group_Zone6 → 160).
//
// Rows NOT listed below (Outpost, Phoenix/venture, Starlight/Dungeons,
// Tutorial, *_Dudebro, and any future Epic row) intentionally resolve to
// null: an unknown difficulty must never be silently shown as a plausible
// but incorrect number. They do not carry V-Bucks alerts in live data; if
// that ever changes, add the verified value here (with evidence) or let the
// UI show the unknown state.
const DIFFICULTY_POWER_MAP = {
  // Stonewood (PL 1 - 19; the PL-19 edge tiles use Theater_Normal_Zone1)
  'Theater_Start_Zone1': 1,
  'Theater_Start_Zone2': 3,
  'Theater_Start_Zone3': 5,
  'Theater_Start_Zone4': 9,
  'Theater_Start_Zone5': 15,

  // Plankerton (PL 19 - 46; the PL-46 edge tiles use Theater_Hard_Zone1)
  'Theater_Normal_Zone1': 19,
  'Theater_Normal_Zone2': 23,
  'Theater_Normal_Zone3': 28,
  'Theater_Normal_Zone4': 34,
  'Theater_Normal_Zone5': 40,

  // Canny Valley (PL 46 - 70, five zones since Epic's rebalance)
  'Theater_Hard_Zone1': 46,
  'Theater_Hard_Zone2': 52,
  'Theater_Hard_Zone3': 58,
  'Theater_Hard_Zone4': 64,
  'Theater_Hard_Zone5': 70,

  // Twine Peaks (PL 76 - 160)
  'Theater_Nightmare_Zone1': 76,
  'Theater_Nightmare_Zone2': 82,
  'Theater_Nightmare_Zone3': 88,
  'Theater_Nightmare_Zone4': 94,
  'Theater_Nightmare_Zone5': 100,

  'Theater_Endgame_Zone1': 108,
  'Theater_Endgame_Zone2': 116,
  'Theater_Endgame_Zone3': 124,
  'Theater_Endgame_Zone4': 132,
  'Theater_Endgame_Zone5': 140,

  // 4x group missions (same band as the matching regular zone row)
  'Theater_Start_Group_Zone3': 5,
  'Theater_Start_Group_Zone4': 9,
  'Theater_Start_Group_Zone5': 15,
  'Theater_Normal_Group_Zone1': 19,
  'Theater_Normal_Group_Zone2': 23,
  'Theater_Normal_Group_Zone3': 28,
  'Theater_Normal_Group_Zone4': 34,
  'Theater_Normal_Group_Zone5': 40,
  'Theater_Hard_Group_Zone1': 46,
  'Theater_Hard_Group_Zone2': 52,
  'Theater_Hard_Group_Zone3': 58,
  'Theater_Hard_Group_Zone4': 64,
  'Theater_Hard_Group_Zone5': 70,
  'Theater_Nightmare_Group_Zone1': 76,
  'Theater_Nightmare_Group_Zone2': 82,
  'Theater_Nightmare_Group_Zone3': 88,
  'Theater_Nightmare_Group_Zone4': 94,
  'Theater_Nightmare_Group_Zone5': 100,
  'Theater_Endgame_Group_Zone1': 108,
  'Theater_Endgame_Group_Zone2': 116,
  'Theater_Endgame_Group_Zone3': 124,
  'Theater_Endgame_Group_Zone4': 132,
  'Theater_Endgame_Group_Zone5': 140,
  'Theater_Endgame_Group_Zone6': 160
};

// Resolves the Power Level of a mission from its Epic difficulty handle.
// Accepts either the `{ dataTable, rowName }` object from World Info or a
// bare row name string. Returns a number, or null when the difficulty
// cannot be confidently resolved (missing/malformed input, or a row that is
// not in the verified map). Never guesses.
function get_power_level(missionDifficultyInfo) {
  const rowName =
    typeof missionDifficultyInfo === 'string'
      ? missionDifficultyInfo.trim()
      : typeof missionDifficultyInfo?.rowName === 'string'
        ? missionDifficultyInfo.rowName.trim()
        : null;

  if (!rowName || rowName === 'None') {
    return null;
  }

  return DIFFICULTY_POWER_MAP[rowName] ?? null;
}

const ZONE_MAP = {
  'ZT_GhostTown': 'Ghost Town',
  'ZT_TheCity': 'The City',
  'ZT_TheSuburbs': 'The Suburbs',
  'ZT_Route99': 'Thunder Route 99',
  'ZT_IndustrialPark': 'Industrial Park',
  'ZT_TheWarehouse': 'The Warehouse',
  'ZT_AlpineStation': 'Alpine Station',
  'ZT_CraterGorge': 'Crater Gorge',
  'ZT_TheBusStop': 'The Bus Stop',
  'ZT_SeeingRed': 'Seeing Red',
  'ZT_StumpPatch': 'Stump Patch',
  'ZT_Fastlane': 'Fast Lane',
  'ZT_BlastedBadlands': 'Blasted Badlands',
  'ZT_Oakhaven': 'Oakhaven',
  'ZT_FlintlockFalls': 'Flintlock Falls',
  "ZT_Farmer'sMarket": "Farmer's Market",
  'ZT_GoodNeighbor': 'Good Neighbor',
  'ZT_Roadkill': 'Roadkill',
  'ZT_RoamingTitan': 'Roaming Titan',
  'ZT_ShardRockInn': 'Shard Rock Inn',
  'ZT_TradingPost': 'Trading Post',
  'ZT_ValleyRidge': 'Valley Ridge',
  'ZT_WreckedExpedition': 'Wrecked Expedition',
  'ZT_Canyoncrest': 'Canyoncrest',
  'ZT_HollowCreek': 'Hollow Creek',
  'ZT_HorizonHollow': 'Horizon Hollow',
  'ZT_NobleBeach': 'Noble Beach',
  'ZT_PhotonMonorail': 'Photon Monorail',
  'ZT_RiverRun': 'River Run',
  'ZT_Steepfall': 'Steepfall',
  'ZT_SteamRoller': 'Steam Roller',
  'ZT_TurkeyTruck': 'Turkey Truck',
  'ZT_WindingRivers': 'Winding Rivers',
  'ZT_Arid': 'Desert',
  'ZT_FinalFrontier': 'Final Frontier',

  'ZT_TheGrasslands': 'Grasslands',
  'ZT_Grasslands': 'Grasslands',
  'ZT_Forest': 'Forest',
  'ZT_TheForest': 'Forest',
  'ZT_HauntedForest': 'Haunted Forest',
  'ZT_Lakeside': 'Lakeside',
  'ZT_Tropical': 'Scurvy Shoals (Tropical)',

  'ZT_AutumnCity': 'Autumn City',
  'ZT_AutumnSuburbs': 'Autumn Suburbs',
  'ZT_AutumnIndustrialPark': 'Autumn Industrial Park',
  'ZT_AutumnFoothills': 'Autumn Foothills',

  'ZT_Hexsylvania': 'Hexsylvania',
  'ZT_ThePortal': 'The Portal',
  
  'ZT_TP': 'Tropical'
};

const ZONE_THEME_ALIASES = {
  'ZT_TheIndustrialPark': 'ZT_IndustrialPark',
  'BP_ZT_AD_TheIndustrialPark': 'ZT_IndustrialPark',
  'BP_ZT_IndustrialPark': 'ZT_IndustrialPark'
};

// Campaign-variant zone themes (e.g. event/quest respins) use Blueprint class
// assets like BP_ZT_AD_Lakeside or BP_ZT_AD2_Hexsylvania instead of the plain
// ZT_<Name> directory token. Normalize them to their base ZT_<Name> identifier
// so they resolve through the existing zone map. Only strips a campaign
// segment when the normalized base is a known zone/alias — genuinely unknown
// themes still fall through to the Unknown Zone handling.
const ZONE_CAMPAIGN_SEGMENTS = ['AD2', 'AD', 'TRV'];

function normalize_zone_theme_identifier(identifier) {
  if (!identifier) return identifier;

  if (ZONE_MAP[identifier] || ZONE_THEME_ALIASES[identifier]) {
    return identifier;
  }

  const stripped = identifier.replace(/^BP_/, '');

  if (!stripped.startsWith('ZT_')) {
    return identifier;
  }

  for (const segment of ZONE_CAMPAIGN_SEGMENTS) {
    const campaignPrefix = `ZT_${segment}_`;

    if (stripped.startsWith(campaignPrefix)) {
      const candidate = `ZT_${stripped.slice(campaignPrefix.length)}`;

      if (ZONE_MAP[candidate] || ZONE_THEME_ALIASES[candidate]) {
        return candidate;
      }
    }
  }

  return identifier;
}

function resolve_zone_theme_token(token) {
  if (ZONE_THEME_ALIASES[token]) {
    return ZONE_THEME_ALIASES[token];
  }

  if (token.startsWith('ZT_')) {
    return token;
  }

  if (token.startsWith('BP_ZT_')) {
    return normalize_zone_theme_identifier(token);
  }

  return null;
}

function extract_zone_theme_identifier(zoneTheme) {
  if (typeof zoneTheme !== 'string') return null;

  const parts = zoneTheme.split('/').filter(Boolean);
  const zoneThemesIndex = parts.indexOf('ZoneThemes');

  if (zoneThemesIndex === -1) return null;

  const themeParts = parts.slice(zoneThemesIndex + 1);

  if (!themeParts.length) return null;

  const firstPart = themeParts[0].split('.')[0];
  const fromFirstPart = resolve_zone_theme_token(firstPart);

  if (fromFirstPart) return fromFirstPart;

  for (const part of themeParts) {
    const assetName = part.split('.')[0];
    const resolved = resolve_zone_theme_token(assetName);

    if (resolved) {
      return resolved;
    }
  }

  return null;
}

const MISSION_MAP = {
  '_1Gate_': '029003B949368614A8DABBA356C1C2BB',
  '_Cat1FtS_': '029003B949368614A8DABBA356C1C2BB',
  '_2Gates_': '6D79CF67497338EB3C220A98DE3B6188',
  '_3Gates_': 'CAFB5B6E4D10DE114B3A4A8180DFD2DC',
  '_4Gates_': 'EFFBDC1A4D6701DD500C0BADCFA4AB97',
  '_DtB_': '35C0CEF64FFC9CE340D0579D68B53E0F',
  '_EtShelter_': 'F553B25F4E64D39E17709EB887016B1E',
  '_RtD_': '136A7B9041D6CF2AADA4CE9D7EB942FB',
  '_RetrieveTheData_': '136A7B9041D6CF2AADA4CE9D7EB942FB',
  '_LtB_': '96F9DB85441C355E089DB28B382ADECA',
  '_RideTheLightning_': '96F9DB85441C355E089DB28B382ADECA',
  '_LaunchTheBalloon_': '96F9DB85441C355E089DB28B382ADECA',
  '_RtL_': '96F9DB85441C355E089DB28B382ADECA',
  '_RtS_': 'FCDA9A38436EB6427D5B248DC98AF055'
};

function get_mission_name(missionGenerator, lang) {
  const generatorString = missionGenerator ? String(missionGenerator) : '';

  for (const [key, missionId] of Object.entries(MISSION_MAP)) {
    if (generatorString.includes(key)) {
      const missionData = localization.missions?.[missionId];

      if (missionData) {
        return missionData[lang] || missionData.en || missionId;
      }

      return missionId;
    }
  }

  return 'Unknown Mission';
}

function get_zone_name(zoneTheme) {
  const identifier = extract_zone_theme_identifier(zoneTheme);

  if (!identifier) {
    return 'Unknown Zone';
  }

  return ZONE_MAP[identifier] || `Unknown Zone (${identifier})`;
}

function get_theater_name(theaterInfo, fallbackIndex, lang) {
  if (!theaterInfo) {
    return (
      localization.theaters?.[fallbackIndex]?.[lang] ||
      localization.theaters?.[fallbackIndex]?.en ||
      'Unknown Area'
    );
  }

  if (typeof theaterInfo.displayName === 'object') {
    return (
      theaterInfo.displayName[lang] ||
      theaterInfo.displayName.en ||
      'Unknown Area'
    );
  }

  if (typeof theaterInfo.displayName === 'string') {
    return theaterInfo.displayName;
  }

  return (
    localization.theaters?.[fallbackIndex]?.[lang] ||
    localization.theaters?.[fallbackIndex]?.en ||
    'Unknown Area'
  );
}

// NOTE (Phase 5): No CORS layer. The Worker is internal-only (workers_dev =
// false) and is invoked exclusively through the HAWKBUCKS_API Service Binding
// from the frontend Worker. Service Binding requests are server-to-server and
// are not subject to browser CORS, so no Access-Control-* headers or
// OPTIONS/preflight handling are needed. If this Worker is ever made public
// again, a strict origin allowlist (never "*") must be reintroduced.

const defaultResponseHeaders = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store'
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: defaultResponseHeaders
  });
}

async function refreshToken(env) {
  if (
    !env.EPIC_ACCOUNT_ID ||
    !env.EPIC_DEVICE_ID ||
    !env.EPIC_DEVICE_SECRET
  ) {
    throw new Error(
      'Missing Epic credentials: EPIC_ACCOUNT_ID, EPIC_DEVICE_ID, or EPIC_DEVICE_SECRET'
    );
  }

  if (!env.EPIC_TOKEN_AUTH) {
    throw new Error('Missing EPIC_TOKEN_AUTH secret');
  }

  const body = new URLSearchParams({
    grant_type: 'device_auth',
    account_id: env.EPIC_ACCOUNT_ID,
    device_id: env.EPIC_DEVICE_ID,
    secret: env.EPIC_DEVICE_SECRET
  });

  const response = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: {
      Authorization: env.EPIC_TOKEN_AUTH,
      'Content-Type': 'application/x-www-form-urlencoded',
      'User-Agent': 'HawkBucks/1.0'
    },
    body
  });

  const payload = await response.json().catch(() => null);

  if (!response.ok) {
    describeApiFailure('Token request failed', response, payload);

    throw new Error(
      `Epic token request failed with HTTP ${response.status}`
    );
  }

  if (!payload?.access_token) {
    throw new Error('Epic token response did not contain access_token');
  }

  return payload.access_token;
}

async function fetchMissionData(env) {
  const lang = env.HAWKBUCKS_LANGUAGE || DEFAULT_LANGUAGE;

  const token = await refreshToken(env);

  const response = await fetch(WORLD_INFO_URL, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
      'User-Agent': 'HawkBucks/1.0'
    }
  });

  const worldData = await response.json().catch(() => null);

  if (!response.ok) {
    describeApiFailure(
      'World info request failed',
      response,
      worldData
    );

    throw new Error(
      `Epic world info request failed with HTTP ${response.status}`
    );
  }

  return parseWorldInfo(worldData, lang, { nowMs: Date.now() });
}

function isMissionAlertActiveAt(alert, nowMs) {
  if (!alert || !Number.isFinite(nowMs)) return true;
  const startRaw = alert.availableFrom ?? alert.validFrom;
  if (typeof startRaw === 'string' && startRaw.trim()) {
    const startMs = Date.parse(startRaw);
    if (!Number.isNaN(startMs) && nowMs < startMs) return false;
  }
  const endRaw = alert.availableUntil ?? alert.validUntil;
  if (typeof endRaw === 'string' && endRaw.trim()) {
    const endMs = Date.parse(endRaw);
    if (!Number.isNaN(endMs) && nowMs >= endMs) return false;
  }
  return true;
}

// Parses Epic World Info into the mission object consumed by the API and the
// frontend. Pure: no network access and no env, so tests can exercise the
// exact production parsing path against representative world-info structures.
function parseWorldInfo(worldData, lang = DEFAULT_LANGUAGE, options = {}) {
  const results = [];
  const resultKeys = new Set();
  const nowMs = Number.isFinite(options.nowMs) ? options.nowMs : Date.now();
  const enforceWindow = options.ignoreExpiration !== true;

  const theatersById = new Map(
    (Array.isArray(worldData?.theaters) ? worldData.theaters : [])
      .filter((theater) => theater?.uniqueId)
      .map((theater) => [theater.uniqueId, theater])
  );

  const missionsById = new Map(
    (Array.isArray(worldData?.missions) ? worldData.missions : [])
      .filter((missions) => missions?.theaterId)
      .map((missions) => [missions.theaterId, missions])
  );

  const missionAlerts = Array.isArray(worldData?.missionAlerts)
    ? worldData.missionAlerts
    : [];

  for (let i = 0; i < missionAlerts.length; i += 1) {
    const missionAlert = missionAlerts[i];

    if (
      !missionAlert ||
      !Array.isArray(missionAlert.availableMissionAlerts)
    ) {
      continue;
    }

    for (const availableAlert of missionAlert.availableMissionAlerts) {
      if (
        !availableAlert ||
        typeof availableAlert.tileIndex !== 'number'
      ) {
        continue;
      }
      if (enforceWindow && !isMissionAlertActiveAt(availableAlert, nowMs)) {
        continue;
      }

      const rewards =
        availableAlert.missionAlertRewards?.items || [];

      const vbucksReward = rewards.find(
        (reward) =>
          reward?.itemType ===
          'AccountResource:currency_mtxswap'
      );

      if (!vbucksReward) {
        continue;
      }

      const tileIndex = availableAlert.tileIndex;
      const quantity = Number(vbucksReward.quantity);

      if (!Number.isFinite(quantity) || quantity <= 0) {
        continue;
      }

      const theaterInfo =
        theatersById.get(missionAlert.theaterId) ||
        worldData.theaters?.[i];

      const theaterTile = theaterInfo?.tiles?.[tileIndex];

      const area = get_theater_name(
        theaterInfo,
        i,
        lang
      );

      const zone = get_zone_name(
        theaterTile?.zoneTheme
      );

      const missions =
        missionsById.get(missionAlert.theaterId) ||
        worldData.missions?.[i];

      const matchingMissions =
        Array.isArray(missions?.availableMissions)
          ? missions.availableMissions.filter(
              (mission) =>
                mission?.tileIndex === tileIndex
            )
          : [];

      if (matchingMissions.length === 0) {
        const resultKey =
          `${missionAlert.theaterId || i}:` +
          `${tileIndex}:${quantity}`;

        if (!resultKeys.has(resultKey)) {
          results.push({
            id: resultKey,
            ...(typeof availableAlert.missionAlertGuid === 'string' && availableAlert.missionAlertGuid
              ? { alertGuid: availableAlert.missionAlertGuid }
              : {}),
            ...(typeof availableAlert.availableUntil === 'string' && availableAlert.availableUntil
              ? { availableUntil: availableAlert.availableUntil }
              : {}),
            reward: quantity,
            area,
            mission: 'Unknown Mission',
            zone,
            powerLevel: null
          });

          resultKeys.add(resultKey);
        }

        continue;
      }

      for (const availableMission of matchingMissions) {
        const missionGenerator =
          availableMission.missionGenerator;

        const missionName =
          get_mission_name(
            missionGenerator,
            lang
          );

        const power =
          get_power_level(
            availableMission.missionDifficultyInfo
          );

        const resultKey =
          `${missionAlert.theaterId || i}:` +
          `${tileIndex}:${quantity}:` +
          `${missionGenerator || 'unknown'}`;

        if (resultKeys.has(resultKey)) {
          continue;
        }

        results.push({
          id: resultKey,
          ...(typeof availableAlert.missionAlertGuid === 'string' && availableAlert.missionAlertGuid
            ? { alertGuid: availableAlert.missionAlertGuid }
            : {}),
          ...(typeof availableAlert.availableUntil === 'string' && availableAlert.availableUntil
            ? { availableUntil: availableAlert.availableUntil }
            : {}),
          reward: quantity,
          area,
          mission: missionName,
          zone,
          powerLevel: power
        });

        resultKeys.add(resultKey);
      }
    }
  }

  const totalVbucks = results.reduce(
    (sum, mission) =>
      sum + Number(mission.reward || 0),
    0
  );

  return {
    success: true,
    status:
      results.length > 0
        ? 'available'
        : 'empty',
    lastUpdated:
      new Date().toISOString(),
    totalVbucks,
    missions: results
  };
}

async function saveMissionData(env, data) {
  await env.HAWKBUCKS_CACHE.put(
    KV_MISSIONS_KEY,
    JSON.stringify(data)
  );
}

async function getCachedMissionData(env) {
  const cached = await env.HAWKBUCKS_CACHE.get(
    KV_MISSIONS_KEY,
    'json'
  );

  return cached;
}

function utcDateString(date = new Date()) {
  return date.toISOString().slice(0, 10);
}

function shiftUtcDate(dateString, days) {
  const date = new Date(`${dateString}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return utcDateString(date);
}

function historyKey(dateString) {
  return `${KV_HISTORY_PREFIX}${dateString}`;
}

function missionSnapshot(data, dateString, timestamp = new Date().toISOString()) {
  return {
    utcDate: dateString,
    totalVbucks: Number(data.totalVbucks || 0),
    missionCount: Array.isArray(data.missions) ? data.missions.length : 0,
    missions: Array.isArray(data.missions) ? data.missions : [],
    createdAt: timestamp,
    updatedAt: timestamp
  };
}

async function saveDailyMissionSnapshot(env, data, dateString = utcDateString()) {
  if (!env.DB) return false;
  const snapshot = missionSnapshot(data, dateString);
  await env.DB.prepare(`
    INSERT INTO mission_history
      (date_utc, total_vbucks, mission_count, missions_json, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(date_utc) DO UPDATE SET
      total_vbucks = excluded.total_vbucks,
      mission_count = excluded.mission_count,
      missions_json = excluded.missions_json,
      updated_at = excluded.updated_at
  `).bind(dateString, snapshot.totalVbucks, snapshot.missionCount, JSON.stringify(snapshot.missions), snapshot.createdAt, snapshot.updatedAt).run();
  return true;
}

function seededHistoryRecord(dateString, totalVbucks) {
  const timestamp = new Date().toISOString();
  return {
    utcDate: dateString,
    totalVbucks,
    missionCount: 0,
    missions: [],
    source: 'reference-seed',
    createdAt: timestamp,
    updatedAt: timestamp
  };
}

async function seedReferenceHistory(env, dateString = utcDateString()) {
  if (!env.DB) return false;

  // Phase 6: the reference bootstrap only needs to complete once per UTC
  // date; later cron ticks of the same day skip the redundant D1 batch.
  // The marker is only consulted when KV is available (tests may exercise
  // the function with a DB mock only). Delete the marker key to re-seed.
  if (env.HAWKBUCKS_CACHE) {
    const alreadySeeded = await env.HAWKBUCKS_CACHE.get(
      `history:reference-seed:${dateString}`
    );
    if (alreadySeeded) return false;
  }

  // Reference rows are daily records, so every aggregate remains D1-derived.
  // INSERT OR IGNORE keeps this bootstrap idempotent and never overwrites a real snapshot.
  const seedRows = new Map();
  const add = (date, totalVbucks, missionCount) => {
    if (date > dateString) return;
    seedRows.set(date, { totalVbucks, missionCount });
  };
  const today = new Date(`${dateString}T00:00:00.000Z`);
  const year = today.getUTCFullYear();
  const month = today.getUTCMonth();
  const daysSinceMonday = (today.getUTCDay() + 6) % 7;
  const weekStart = shiftUtcDate(dateString, -daysSinceMonday);
  const previousWeekStart = shiftUtcDate(weekStart, -7);
  const monthStart = utcDateString(new Date(Date.UTC(year, month, 1)));
  add(dateString, 0, 0);
  add(shiftUtcDate(dateString, -1), 50, 1);
  add(weekStart, 50, 1);
  add(shiftUtcDate(weekStart, 1), 50, 1);
  add(previousWeekStart, 50, 1);
  add(shiftUtcDate(previousWeekStart, 1), 50, 1);
  add(monthStart, 350, 7);
  add(`${year}-${String(month).padStart(2, '0')}-01`, 700, 14);
  add(`${year}-01-01`, 4650, 93);
  add(`${year - 1}-01-01`, 12480, 0);

  const timestamp = new Date().toISOString();
  await env.DB.batch([...seedRows.entries()].map(([date, row]) =>
    env.DB.prepare(`
      INSERT OR IGNORE INTO mission_history
        (date_utc, total_vbucks, mission_count, missions_json, created_at, updated_at)
      VALUES (?, ?, ?, '[]', ?, ?)
    `).bind(date, row.totalVbucks, row.missionCount, timestamp, timestamp)
  ));

  // Mark the date complete only after the batch has succeeded, so a failed
  // bootstrap is retried on the next cron tick of the same day.
  if (env.HAWKBUCKS_CACHE) {
    await env.HAWKBUCKS_CACHE.put(
      `history:reference-seed:${dateString}`,
      new Date().toISOString()
    );
  }
  return true;
}

// Phase 6: one-time completion marker for the legacy KV → D1 history
// migration below. Without it, every cron tick (every 30 minutes) would
// re-read up to 366 legacy KV keys and re-run D1 batches forever, even
// after the migration has fully completed. Delete this key from KV to
// re-run the migration.
const KV_LEGACY_MIGRATION_DONE_KEY = 'history:legacy-migration-done:v1';

async function migrateLegacyKvRecords(env, dateString = utcDateString()) {
  if (!env.DB || !env.HAWKBUCKS_CACHE) return;

  const migrationDone = await env.HAWKBUCKS_CACHE.get(
    KV_LEGACY_MIGRATION_DONE_KEY
  );
  if (migrationDone) return;

  const dates = dateRange(dateString, 366);
  const statements = [];
  let migratedCount = 0;
  for (let index = 0; index < dates.length; index += 100) {
    const batchDates = dates.slice(index, index + 100);
    const values = await env.HAWKBUCKS_CACHE.get(batchDates.map(historyKey), 'json');
    for (const date of batchDates) {
      const record = values.get(historyKey(date));
      if (!record) continue;
      statements.push(env.DB.prepare(`
        INSERT OR IGNORE INTO mission_history
          (date_utc, total_vbucks, mission_count, missions_json, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `).bind(
        date,
        Number(record.totalVbucks || 0),
        Number(record.missionCount || 0),
        JSON.stringify(Array.isArray(record.missions) ? record.missions : []),
        record.createdAt || new Date().toISOString(),
        record.updatedAt || new Date().toISOString()
      ));
      migratedCount += 1;
    }
  }
  for (let index = 0; index < statements.length; index += 100) {
    await env.DB.batch(statements.slice(index, index + 100));
  }

  console.log(`[history] legacy KV migration: ${migratedCount} records`);

  // Mark complete only after a full pass has finished successfully, so a
  // failed pass is retried on the next cron tick.
  await env.HAWKBUCKS_CACHE.put(
    KV_LEGACY_MIGRATION_DONE_KEY,
    new Date().toISOString()
  );
}

function emptyPeriod() {
  return {
    totalVbucks: null,
    missionCount: null,
    daysWithData: 0,
    comparison: null
  };
}

function dateRange(endDate, length) {
  return Array.from({ length }, (_, index) =>
    shiftUtcDate(endDate, -(length - 1 - index))
  );
}

function calendarHistoryBounds(dateString) {
  const date = new Date(`${dateString}T00:00:00.000Z`);
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth();
  const daysSinceMonday = (date.getUTCDay() + 6) % 7;
  const currentWeekStart = shiftUtcDate(dateString, -daysSinceMonday);
  const currentMonthStart = utcDateString(new Date(Date.UTC(year, month, 1)));

  return {
    todayStart: dateString,
    tomorrowStart: shiftUtcDate(dateString, 1),
    yesterdayStart: shiftUtcDate(dateString, -1),
    dayBeforeYesterdayStart: shiftUtcDate(dateString, -2),
    currentWeekStart,
    nextWeekStart: shiftUtcDate(currentWeekStart, 7),
    previousWeekStart: shiftUtcDate(currentWeekStart, -7),
    currentMonthStart,
    nextMonthStart: utcDateString(new Date(Date.UTC(year, month + 1, 1))),
    previousMonthStart: utcDateString(new Date(Date.UTC(year, month - 1, 1))),
    currentYearStart: `${year}-01-01`,
    nextYearStart: `${year + 1}-01-01`,
    previousYearStart: `${year - 1}-01-01`
  };
}

async function getCalendarHistory(env, dateString = utcDateString()) {
  const bounds = calendarHistoryBounds(dateString);
  const query = (start, end) => env.DB.prepare(`
    SELECT COALESCE(SUM(total_vbucks), 0) AS total_vbucks,
           COALESCE(SUM(mission_count), 0) AS mission_count,
           COUNT(*) AS days_with_data
    FROM mission_history WHERE date_utc >= ? AND date_utc < ?
  `).bind(start, end).first();
  const [today, yesterday, dayBeforeYesterday, week, previousWeek, monthRow, previousMonth, thisYear, previousYear] = await Promise.all([
    query(bounds.todayStart, bounds.tomorrowStart),
    query(bounds.yesterdayStart, bounds.todayStart),
    query(bounds.dayBeforeYesterdayStart, bounds.yesterdayStart),
    query(bounds.currentWeekStart, bounds.nextWeekStart),
    query(bounds.previousWeekStart, bounds.currentWeekStart),
    query(bounds.currentMonthStart, bounds.nextMonthStart),
    query(bounds.previousMonthStart, bounds.currentMonthStart),
    query(bounds.currentYearStart, bounds.nextYearStart),
    query(bounds.previousYearStart, bounds.currentYearStart)
  ]);
  const period = (row, comparisonRow = null) => {
    if (!row || Number(row.days_with_data) === 0) return emptyPeriod();
    let comparison = null;
    if (comparisonRow && Number(comparisonRow.days_with_data) > 0 && Number(comparisonRow.total_vbucks) !== 0) {
      comparison = {
        percent: Number(((Number(row.total_vbucks) - Number(comparisonRow.total_vbucks)) / Number(comparisonRow.total_vbucks) * 100).toFixed(1)),
        baselineTotalVbucks: Number(comparisonRow.total_vbucks)
      };
    }
    return {
      totalVbucks: Number(row.total_vbucks),
      missionCount: Number(row.mission_count),
      daysWithData: Number(row.days_with_data),
      comparison
    };
  };

  return {
    success: true,
    date: dateString,
    today: period(today, yesterday),
    yesterday: period(yesterday, dayBeforeYesterday),
    last7Days: period(week, previousWeek),
    last30Days: period(monthRow, previousMonth),
    thisYear: period(thisYear, previousYear)
  };
}

/* legacy validator removed: static quote pool content is trusted */
function cleanGeneratedQuote(value) {
  return String(value || '')
    .trim()
    .replace(/^['"“”]+|['"“”]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function quoteIndexForDate(dateString) {
  const epoch = Date.UTC(2025, 0, 1);
  const current = Date.parse(`${dateString}T00:00:00.000Z`);
  const elapsedDays = Math.floor((current - epoch) / 86400000);
  return ((elapsedDays % QUOTE_POOL.length) + QUOTE_POOL.length) % QUOTE_POOL.length;
}

async function ensureDailyQuote(env, dateString = utcDateString()) {
  console.log(`[quote] checking date ${dateString}`);
  if (!env.DB) return null;

  const existing = await env.DB.prepare(
    'SELECT date_utc AS utcDate, quote, created_at AS createdAt, updated_at AS updatedAt FROM daily_quotes WHERE date_utc = ?'
  ).bind(dateString).first();

  console.log(`[quote] existing row: ${existing?.quote ? 'true' : 'false'}`);
  if (existing?.quote) return existing;

  const index = quoteIndexForDate(dateString);
  const quote = QUOTE_POOL[index];
  console.log(`[quote] selected quote index ${index}`);
  const timestamp = new Date().toISOString();
  await env.DB.prepare(`
    INSERT INTO daily_quotes (date_utc, quote, created_at, updated_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(date_utc) DO NOTHING
  `).bind(dateString, quote, timestamp, timestamp).run();
  console.log('[quote] daily quote inserted');
  return { utcDate: dateString, quote, createdAt: timestamp, updatedAt: timestamp };
}

async function getDailyQuote(env, dateString = utcDateString()) {
  if (!env.DB) return null;
  return env.DB.prepare(
    'SELECT date_utc AS utcDate, quote, created_at AS createdAt, updated_at AS updatedAt FROM daily_quotes WHERE date_utc = ?'
  ).bind(dateString).first();
}

// Bounded in-isolate caches for history and quote endpoints.
// Reduces D1 reads from repeated visits within the worker lifecycle.
const historyCache = new Map();
const quoteCache = new Map();
const WORKER_CACHE_TTL_MS = 5 * 60 * 1000;
const WORKER_CACHE_MAX_ENTRIES = 10;

function getCachedWorkerValue(cache, key, ttlMs = WORKER_CACHE_TTL_MS) {
  const entry = cache.get(key);
  if (!entry) return null;
  if (Date.now() - entry.cachedAt >= ttlMs) {
    cache.delete(key);
    return null;
  }
  return entry.value;
}

function setCachedWorkerValue(cache, key, value, maxEntries = WORKER_CACHE_MAX_ENTRIES) {
  if (cache.size >= maxEntries) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey !== undefined) cache.delete(oldestKey);
  }
  cache.set(key, { value, cachedAt: Date.now() });
}

async function handleHistory(env) {
  try {
    if (!env.DB) {
      return json({ success: false, status: 'unavailable', message: 'History is unavailable.' }, 503);
    }

    const dateString = utcDateString();
    const cacheKey = `history:${dateString}`;
    const cached = getCachedWorkerValue(historyCache, cacheKey);
    if (cached) {
      return json(cached, 200);
    }

    const data = await getCalendarHistory(env, dateString);
    if (data && data.success) {
      setCachedWorkerValue(historyCache, cacheKey, data);
    }
    return json(data, 200);
  } catch (error) {
    console.error('History request failed:', error instanceof Error ? error.message : 'unknown error');
    return json({ success: false, status: 'unavailable', message: 'History is unavailable.' }, 503);
  }
}

async function handleQuote(env) {
  try {
    const dateString = utcDateString();
    const cacheKey = `quote:${dateString}`;
    const cached = getCachedWorkerValue(quoteCache, cacheKey);
    if (cached) {
      return json(cached, 200);
    }

    const quote = await ensureDailyQuote(env, dateString);

    if (!quote) {
      return json({ success: false, status: 'unavailable', quote: null }, 503);
    }

    const payload = { success: true, date: quote.utcDate, quote: quote.quote };
    setCachedWorkerValue(quoteCache, cacheKey, payload);
    return json(payload, 200);
  } catch (error) {
    console.error('Quote request failed:', error instanceof Error ? error.message : 'unknown error');
    return json({ success: false, status: 'unavailable', quote: null }, 503);
  }
}

// Phase 23 — failure isolation.
//
// `getCachedMissionData` dereferences `env.HAWKBUCKS_CACHE` unguarded. If the
// KV binding is missing from the Worker config, that throws a TypeError; a KV
// outage throws too. Both used to escape as an UNHANDLED rejection from
// `fetch`, which Workers reports as a generic 1101/500 — not the documented
// `503 {status:'unavailable'}` contract the frontend parses. Sibling handlers
// (`handleHistory`, `handleQuote`) already guard their bindings and wrap in
// try/catch; /api/missions is the one the whole site depends on and the one
// with no such guard. Same shape, same reason.
async function handleMissions(env) {
  const unavailable = () =>
    json(
      {
        success: false,
        status: 'unavailable',
        message: 'Mission data is not available yet.',
        lastUpdated: null,
        totalVbucks: 0,
        missions: []
      },
      503
    );

  if (!env.HAWKBUCKS_CACHE) {
    console.error('Mission request failed: HAWKBUCKS_CACHE binding is missing');
    return unavailable();
  }

  try {
    const cached = await getCachedMissionData(env);

    if (!cached) {
      return unavailable();
    }

    return json(cached, 200);
  } catch (error) {
    console.error(
      'Mission request failed:',
      error instanceof Error ? error.message : 'unknown error'
    );
    return unavailable();
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    // NOTE (Phase 5): No OPTIONS/preflight handling. Service Binding requests
    // from the frontend Worker are not browser CORS requests and never send
    // an Origin header, so there is nothing to preflight.

    if (
      request.method === 'GET' &&
      url.pathname === '/api/missions'
    ) {
      return handleMissions(env);
    }

    if (
      request.method === 'GET' &&
      url.pathname === '/api/history'
    ) {
      return handleHistory(env);
    }

    if (
      request.method === 'GET' &&
      url.pathname === '/api/quote'
    ) {
      return handleQuote(env);
    }

    if (
      request.method === 'GET' &&
      url.pathname === '/api/push/public-key'
    ) {
      const result = await handlePushPublicKey(env);
      return json(result.data, result.status);
    }

    if (
      request.method === 'POST' &&
      url.pathname === '/api/push/subscribe'
    ) {
      const result = await handlePushSubscribe(request, env);
      return json(result.data, result.status);
    }

    if (
      request.method === 'POST' &&
      url.pathname === '/api/push/unsubscribe'
    ) {
      const result = await handlePushUnsubscribe(request, env);
      return json(result.data, result.status);
    }

    if (
      request.method === 'POST' &&
      url.pathname === '/api/push/status'
    ) {
      const result = await handlePushStatus(request, env);
      return json(result.data, result.status);
    }

    // Admin-only push diagnostics summary (internal-only via Service Binding,
    // gated behind CMS admin session in frontend admin loader).
    if (
      request.method === 'GET' &&
      url.pathname === '/api/push/diagnostics'
    ) {
      const result = await handlePushDiagnostics(env);
      return json(result.data, result.status);
    }

    // Admin-only diagnostic test push. This Worker is internal-only
    // (workers_dev = false), so the route is reachable exclusively
    // through the HAWKBUCKS_API Service Binding — and the frontend
    // server function that calls it is gated behind the CMS admin
    // session (requireCapability "cms.admin"). It is NOT a public
    // push endpoint.
    if (
      request.method === 'POST' &&
      url.pathname === '/api/push/test'
    ) {
      const result = await handlePushTest(request, env);
      return json(result.data, result.status);
    }

    if (
      request.method === 'POST' &&
      url.pathname === '/api/push/test-mission'
    ) {
      const result = await handlePushTestMission(request, env);
      return json(result.data, result.status);
    }

    if (
      request.method === 'GET' &&
      url.pathname === '/api/health'
    ) {
      // Phase 23 — the health endpoint is the ONLY readiness signal the repo
      // can expose for a deployment smoke test (the Worker is internal-only,
      // so it is reached through the Service Binding, never from a browser).
      const vapidCheck = await verifyVapidKeyPair(env);
      const checks = {
        kv: Boolean(env.HAWKBUCKS_CACHE),
        db: Boolean(env.DB),
        push: Boolean(env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_JWK && vapidCheck.valid),
        vapidKeyMatch: vapidCheck.valid
      };
      const healthy = checks.kv;

      return json(
        {
          status: healthy ? 'ok' : 'degraded',
          service: 'HawkBucks Worker',
          timestamp: new Date().toISOString(),
          checks
        },
        200
      );
    }

    return json(
      {
        success: false,
        message: 'HawkBucks API'
      },
      404
    );
  },

  async scheduled(controller, env, ctx) {
    // When running in the first 15s of the 00:00 UTC daily reset, wait briefly inside
    // waitUntil so Epic's world/info CDN finishes rotating yesterday's expired alerts.
    const now = new Date();
    const isUtcMidnightBoundary =
      now.getUTCHours() === 0 && now.getUTCMinutes() === 0 && now.getUTCSeconds() < 15;
    const rolloverDelay =
      isUtcMidnightBoundary && env.SKIP_ROLLOVER_WAIT !== '1'
        ? (typeof scheduler !== 'undefined' && typeof scheduler.wait === 'function'
            ? scheduler.wait(15000)
            : new Promise((resolve) => setTimeout(resolve, 15000)))
        : Promise.resolve();

    const dateStringAtStart = utcDateString(now);

    // Initialization and quote generation must not depend on Epic's mission
    // request succeeding. A transient upstream failure must not leave D1 empty.
    ctx.waitUntil((async () => {
      try {
        await rolloverDelay;
        const dateString = utcDateString();
        await migrateLegacyKvRecords(env, dateString);
        await seedReferenceHistory(env, dateString);
        console.log(`D1 history initialization checked for ${dateString}`);
      } catch (error) {
        console.error('D1 history initialization failed:', error instanceof Error ? error.message : 'unknown error');
      }
    })());

    ctx.waitUntil((async () => {
      try {
        await rolloverDelay;
        const dateString = utcDateString();
        const quote = await ensureDailyQuote(env, dateString);
        if (quote?.quote) {
          setCachedWorkerValue(quoteCache, `quote:${dateString}`, {
            success: true,
            date: quote.utcDate,
            quote: quote.quote
          });
        }
        console.log(`D1 daily quote check completed for ${dateString}: ${quote ? 'available' : 'unavailable'}`);
      } catch (error) {
        console.error('Daily quote job failed:', error instanceof Error ? error.message : 'unknown error');
      }
    })());

    // Sequential refresh-then-fanout after rollover stabilization so fanout never uses
    // yesterday's expiring alerts or stale KV cache.
    ctx.waitUntil((async () => {
      await rolloverDelay;
      const dateString = utcDateString() || dateStringAtStart;
      let refreshed = null;
      try {
        const data = await fetchMissionData(env);
        await saveMissionData(env, data);
        const saved = await saveDailyMissionSnapshot(env, data, dateString);
        if (saved) {
          historyCache.delete(`history:${dateString}`);
          console.log(`Daily mission snapshot saved for ${dateString}`);
        }
        console.log(`Scheduled mission check completed: ${data.missions.length} V-Bucks mission(s), ${data.totalVbucks} V-Bucks`);
        refreshed = data;
      } catch (error) {
        console.error('Scheduled mission check failed:', error instanceof Error ? error.message : 'unknown error');
      }
      try {
        const summary = refreshed
          ? await runPushFanout(env, async () => refreshed, dateString, { missions: refreshed })
          : await runPushFanout(env, () => getCachedMissionData(env), dateString);
        console.log(`Push fanout for ${dateString}: ${summary.sent} sent, ${summary.skipped} skipped, ${summary.deactivated} deactivated, ${summary.transientFailures} transient failure(s)`);
      } catch (error) {
        console.error('Push fanout failed:', error instanceof Error ? error.message : 'unknown error');
      }
    })());
  }
};
