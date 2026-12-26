// SPDX-FileCopyrightText: 2026 Cloudy contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

import { eapi, parseResponse, request } from "./api.js";
import { milliseconds, optionalID, withCall } from "./call.js";
import type { CallContext } from "./call.js";
import type { Params } from "./types.js";
import { fail, id, offsetOf } from "./utils.js";

const shareHost = "st.music.163.com";
// LIKE votes in the room; REDHEART reports a personal save of the playing song.
const multiOps: Record<string, number> = {
  ADD: 1,
  TOP: 2,
  LIKE: 3,
  SWITCH: 4,
  REDHEART: 5,
  REMOVE: 7,
};

interface WireMultiUser {
  uid?: unknown;
  userId?: unknown;
  nickname?: string;
  avatar?: string;
  avatarUrl?: string;
  owner?: unknown;
}

interface WireMultiSong {
  songId?: unknown;
  songBizId?: unknown;
  bizId?: unknown;
  songRcmdUid?: unknown;
  rcmdType?: unknown;
  alg?: unknown;
}

interface WireMultiPlayback {
  playSong?: WireMultiSong;
  nextSongs?: WireMultiSong[];
  playedTime?: unknown;
  songDuration?: unknown;
  startTime?: unknown;
  version?: unknown;
  forceSync?: unknown;
  waitSongCount?: unknown;
  playingSongZanCnt?: unknown;
}

interface WireMultiUserAgg {
  onlineNums?: unknown;
  onlineUserInfos?: WireMultiUser[];
  text?: string;
  playingSongRcmd?: WireMultiUser;
  nextSongRcmd?: WireMultiUser;
  currentSongBizId?: unknown;
  nextSongBizId?: unknown;
  nextSongBizid?: unknown;
}

interface WireMultiRoomInfo {
  creatorId?: unknown;
  firstUserId?: unknown;
  roomType?: string;
  roomClosed?: unknown;
  roomStatus?: unknown;
}

interface WireMultiSnapshot {
  roomId?: string;
  multiRoomInfoDTO?: WireMultiRoomInfo;
  roomInfo?: WireMultiRoomInfo;
  multiLtRoomUserAgg?: WireMultiUserAgg;
  roomUserList?: WireMultiUserAgg | WireMultiUser[];
  roomPlaySongInfo?: WireMultiPlayback;
}

interface WireMultiPermission {
  addSong?: unknown;
  switchSong?: unknown;
  topSong?: unknown;
  specialOperate?: unknown;
}

interface WireMultiData {
  status?: string;
  success?: unknown;
  result?: unknown;
  failedCode?: unknown;
  failedType?: string;
  failedMessage?: string;
  failedMsg?: string;
  message?: string;
  nextAddSongDuration?: unknown;
  realOnlineTime?: unknown;
  heartBeatDuration?: unknown;
  multiLtRoomSnapshot?: WireMultiSnapshot;
  multiLtRoomInfo?: WireMultiSnapshot;
  multiRoomInfo?: WireMultiSnapshot;
  multiRoomPermission?: WireMultiPermission;
  roomInfoDTO?: WireMultiRoomInfo;
  roomInfo?: WireMultiRoomInfo;
  roomPlaySongInfo?: WireMultiPlayback;
  roomSongInfo?: WireMultiPlayback;
  invitedUserIds?: unknown[];
  inviteUids?: unknown[];
  operateSongBizId?: unknown;
  bizId?: unknown;
}

interface MultiUser {
  id: string;
  name: string;
  imageUrl: string;
}

interface MultiSong {
  song: string;
  bizId: string;
  rcmdUid?: string;
  rcmdName?: string;
  system?: boolean;
}

function roomID(room: string) {
  if (typeof room !== "string" || !/^[\w-]+$/.test(room))
    throw fail("unavailable", "Invalid NetEase multi room");
  return room;
}

// multiAllowed reads a permission the server sent: what it did not say is not
// a permission, and neither is a zero or a "false".
function multiAllowed(value: unknown) {
  return value === true || value === 1 || value === "1" || value === "true";
}

// An explicit rejection overrides any state bundled with the reply.
function multiRejected(data?: WireMultiData) {
  return (
    Number(data?.failedCode ?? 0) !== 0 ||
    [data?.result, data?.success].some((flag) => flag != null && !multiAllowed(flag))
  );
}

function multiSucceeded(data: WireMultiData | undefined, evidence: boolean) {
  return (
    !multiRejected(data) && (multiAllowed(data?.result) || multiAllowed(data?.success) || evidence)
  );
}

function tokenFrom(raw: string) {
  const payload = raw.length <= 16384 && /^null\((.*)\);?$/s.exec(raw.trim());
  if (payload) {
    const result: unknown = parseResponse(payload[1]);
    if (Array.isArray(result) && result[0] === 200 && typeof result[2] === "string" && result[2])
      return result[2];
  }
  throw fail("", "NetEase checkToken verification failed");
}

async function multiCheckToken(call: CallContext) {
  return request<string>(
    "https://ac.dun.163yun.com/v3/b?pn=YD00000558929251",
    { credentials: "omit" },
    undefined,
    undefined,
    call,
    tokenFrom,
  );
}

async function multiCall(
  call: CallContext,
  path: string,
  params: Params = {},
  numericKeys: string[] = [],
) {
  const result = await eapi<{ data?: WireMultiData }>(
    "/api/listen/together/" + path,
    params,
    [200, 301, 488],
    call,
    numericKeys,
  );
  if (result.code === 301) throw fail("roomSignIn", "NetEase session expired. Sign in again.");
  if (result.code === 488) throw fail("roomEnded", "NetEase multi room ended");
  return result.data;
}

function toMultiUser(u?: WireMultiUser | null): MultiUser | null {
  if (!u || typeof u !== "object") return null;
  const uid = optionalID(u.uid ?? u.userId);
  if (!uid) return null;
  const img = u.avatar ?? u.avatarUrl ?? "";
  return {
    id: uid,
    name: u.nickname || "",
    imageUrl: typeof img === "string" ? img.replace(/^http:\/\//, "https://") : "",
  };
}

function toMultiSong(
  s?: WireMultiSong | null,
  knownUsers?: Map<string, MultiUser>,
): MultiSong | undefined {
  if (!s || typeof s !== "object") return undefined;
  const song = optionalID(s.songId);
  if (!song) return undefined;
  const rcmdType = Number.isSafeInteger(s.rcmdType) ? Number(s.rcmdType) : 0;
  // rcmdType 3 (with an alg recommendation tag) is system-recommended; rcmdType 1/2 are user-added.
  const system =
    rcmdType === 3 ||
    (typeof s.alg === "string" && s.alg.length > 0 && rcmdType !== 1 && rcmdType !== 2);
  const rcmdUid = system ? "" : optionalID(s.songRcmdUid);
  const rcmdName = rcmdUid ? knownUsers?.get(rcmdUid)?.name || "" : "";
  return {
    song,
    bizId: optionalID(s.songBizId ?? s.bizId),
    ...(rcmdUid ? { rcmdUid } : {}),
    ...(rcmdName ? { rcmdName } : {}),
    ...(system ? { system: true } : {}),
  };
}

function fillMultiRcmd(
  entry: MultiSong | undefined,
  rcmdUser: MultiUser | null,
  expectedBizId: string,
) {
  if (!entry || entry.system || !rcmdUser) return;
  if (expectedBizId && entry.bizId && expectedBizId !== entry.bizId) return;
  if (!entry.rcmdUid) entry.rcmdUid = rcmdUser.id;
  if (!entry.rcmdName && entry.rcmdUid === rcmdUser.id && rcmdUser.name) {
    entry.rcmdName = rcmdUser.name;
  }
}

interface MultiPlayback {
  play?: MultiSong;
  next: MultiSong[];
  playedMs: number;
  durationMs: number;
  startTime: number;
  version: number;
  forceSync: boolean;
  waitCount: number;
  likes: number;
}

interface MultiRoom {
  id: string;
  creator: string;
  type: string;
  closed: boolean;
  onlineCount: number;
  users: MultiUser[];
  requesters?: MultiUser[];
  statusText: string;
  permission: {
    addSong: boolean;
    switchSong: boolean;
    topSong: boolean;
    specialOperate: boolean;
  };
}

interface MultiState {
  status: string;
  nextAddMs?: number;
  onlineSeconds?: number;
  room?: MultiRoom;
  playback?: MultiPlayback;
}

function toMultiPlayback(
  p?: WireMultiPlayback | null,
  knownUsers?: Map<string, MultiUser>,
  agg?: WireMultiUserAgg,
): MultiPlayback | undefined {
  if (!p || typeof p !== "object") return undefined;
  const play = toMultiSong(p.playSong, knownUsers);
  const next = (p.nextSongs ?? [])
    .map((item) => toMultiSong(item, knownUsers))
    .filter((item): item is MultiSong => item !== undefined);
  if (agg && typeof agg === "object") {
    fillMultiRcmd(play, toMultiUser(agg.playingSongRcmd), optionalID(agg.currentSongBizId));
    if (next.length > 0) {
      fillMultiRcmd(
        next[0],
        toMultiUser(agg.nextSongRcmd),
        optionalID(agg.nextSongBizId ?? agg.nextSongBizid),
      );
    }
  }
  return {
    ...(play ? { play } : {}),
    next,
    playedMs: milliseconds(p.playedTime),
    durationMs: milliseconds(p.songDuration),
    startTime: milliseconds(p.startTime),
    version: milliseconds(p.version),
    forceSync: p.forceSync === true,
    waitCount: milliseconds(p.waitSongCount),
    likes: milliseconds(p.playingSongZanCnt),
  };
}

function toMultiState(data?: WireMultiData): MultiState {
  const snap = data?.multiLtRoomSnapshot ?? data?.multiLtRoomInfo ?? data?.multiRoomInfo;
  if (!snap?.roomId) return { status: data?.status ?? "" };
  const info = snap.multiRoomInfoDTO ?? snap.roomInfo ?? {};
  const agg: WireMultiUserAgg =
    snap.multiLtRoomUserAgg ??
    (snap.roomUserList && !Array.isArray(snap.roomUserList) ? snap.roomUserList : {});
  const perm = data?.multiRoomPermission ?? {};
  // The members come as a list of the room's own, or as the aggregate's.
  const entries = Array.isArray(agg.onlineUserInfos)
    ? agg.onlineUserInfos
    : Array.isArray(snap.roomUserList)
      ? snap.roomUserList
      : [];
  const users = entries.map(toMultiUser).filter((u): u is MultiUser => u !== null);
  const knownUsers = new Map<string, MultiUser>();
  for (const u of users) knownUsers.set(u.id, u);
  const requesters: MultiUser[] = [];
  for (const raw of [agg.playingSongRcmd, agg.nextSongRcmd]) {
    const u = toMultiUser(raw);
    if (!u) continue;
    const prev = knownUsers.get(u.id);
    if (!prev) {
      knownUsers.set(u.id, u);
      requesters.push(u);
    } else if (!prev.name && u.name) {
      knownUsers.set(u.id, u);
      requesters.push(u);
    }
  }
  const owner = entries.find((u) => multiAllowed(u?.owner));
  const roomStatus = Number(info.roomStatus ?? 1);
  return {
    status: data?.status ?? "",
    nextAddMs: milliseconds(data?.nextAddSongDuration),
    onlineSeconds: milliseconds(data?.realOnlineTime),
    room: {
      id: roomID(snap.roomId),
      creator:
        optionalID(info.creatorId) ||
        optionalID(owner?.uid ?? owner?.userId) ||
        optionalID(info.firstUserId),
      type: info.roomType ?? "",
      closed: info.roomClosed === true || roomStatus === 2 || roomStatus === 3,
      onlineCount: Math.max(Number(agg.onlineNums ?? 0), users.length),
      users,
      ...(requesters.length ? { requesters } : {}),
      statusText: agg.text ?? "",
      permission: {
        // A permission the server did not give is not one: it has the last word.
        addSong: multiAllowed(perm.addSong),
        switchSong: multiAllowed(perm.switchSong),
        topSong: multiAllowed(perm.topSong),
        specialOperate: multiAllowed(perm.specialOperate),
      },
    },
    ...(snap.roomPlaySongInfo
      ? { playback: toMultiPlayback(snap.roomPlaySongInfo, knownUsers, agg) }
      : {}),
  };
}

async function parseMultiLink(text: string, call: CallContext) {
  const invalid = () => fail("unavailable", "Invalid NetEase multi invitation");
  const candidate = text.match(/https?:\/\/[^\s"'<>]+/)?.[0];
  if (!candidate) throw invalid();
  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    throw invalid();
  }
  const controller = new AbortController();
  const abort = () => controller.abort();
  const timer = setTimeout(abort, 10000);
  call.signal.addEventListener("abort", abort);
  try {
    for (let hops = 0; ; hops++) {
      if (url.protocol !== "https:" || url.username || url.password || url.port) throw invalid();
      if (url.hostname === shareHost) break;
      if (url.hostname !== "163cn.tv" || !/^\/[\w-]+\/?$/.test(url.pathname) || hops >= 3)
        throw invalid();
      const response = await fetch(url.href, {
        credentials: "omit",
        redirect: "manual",
        signal: controller.signal,
      });
      const next = response.headers.get("location");
      if (![301, 302, 303, 307, 308].includes(response.status) || !next) throw invalid();
      url = new URL(next, url);
    }
    if (!/^\/listen-together\/multishare(\/index\.html)?\/?$/.test(url.pathname)) throw invalid();
    const follow = url.searchParams.get("isFLT") === "true";
    if (follow) throw fail("followRoom", "NetEase follow-listen room");
    return {
      room: roomID(url.searchParams.get("roomId") ?? ""),
      inviter: optionalID(
        url.searchParams.get("inviterUid") ?? url.searchParams.get("inviterId") ?? "",
      ),
      follow: false,
    };
  } finally {
    clearTimeout(timer);
    call.signal.removeEventListener("abort", abort);
  }
}

export const multiTogether = {
  status(args?: object) {
    return withCall(args, async (call) =>
      toMultiState(await multiCall(call, "multi/match/status/get")),
    );
  },
  create(args: { song: string; nextSongs?: string[]; playedMs?: number; invite?: string[] }) {
    return withCall(args, async (call, self) => {
      const song = id(args.song);
      const nextIds = (args.nextSongs ?? []).map(id).slice(0, 50);
      const invite = (args.invite ?? []).map(id);
      const checkToken = await multiCheckToken(call);
      const data = await multiCall(
        call,
        "multi/room/create",
        {
          type: 1,
          songId: song,
          groupIds: "[]",
          inviteUids: "[" + invite.join(",") + "]",
          from: "CREATE",
          playedTime: offsetOf(args.playedMs),
          nextSongIds: "[" + nextIds.join(",") + "]",
          checkToken,
        },
        ["songId"],
      );
      if (data?.success === false) {
        if (
          data.failedType === "MULTI_SONG_NOT_SATISFIED" ||
          data.failedType === "MULTI_MATCH_SONG_VALID"
        )
          throw fail("refused", data.failedMessage || "这首歌暂不支持多人一起听，换一首试试");
        throw fail("refused", data.failedMessage || data.message || "没能建好多人房间，稍后再试");
      }
      const st = toMultiState(data);
      if (!st.room?.id) throw fail("unavailable", "Invalid NetEase multi room");
      if (!st.room.creator && self) st.room.creator = self;
      return st;
    });
  },
  parse(args: { text: string }) {
    return withCall(args, (call) => parseMultiLink(args.text, call), false);
  },
  link(args: { room: string; inviter: string }) {
    return withCall(
      args,
      () => {
        const q = new URLSearchParams({
          roomId: roomID(args.room),
          inviterUid: id(args.inviter),
          isFLT: "false",
        });
        return `https://${shareHost}/listen-together/multishare/?${q}`;
      },
      false,
    );
  },
  join(args: { room: string; inviter?: string }) {
    return withCall(args, async (call) => {
      const checkToken = await multiCheckToken(call);
      const inviter = optionalID(args.inviter);
      const data = await multiCall(call, "multi/match/ack", {
        roomId: roomID(args.room),
        checkToken,
        agree: true,
        ...(inviter ? { inviterUid: inviter } : {}),
      });
      if (data?.success === false)
        throw fail("refused", data.failedMessage || data.message || "加入多人房间失败");
      const st = toMultiState(data);
      if (!st.room?.id) throw fail("unavailable", "Invalid NetEase multi room");
      return st;
    });
  },
  invite(args: { room: string; users?: string[] }) {
    return withCall(args, async (call) => {
      const users = (args.users ?? []).map(id);
      if (users.length === 0) return null;
      const data = await multiCall(call, "multi/invite", {
        roomId: roomID(args.room),
        groupIds: "[]",
        inviteUids: "[" + users.join(",") + "]",
      });
      const invited = data?.invitedUserIds ?? data?.inviteUids;
      if (
        !multiSucceeded(
          data,
          Array.isArray(invited) && users.every((uid) => invited.map(String).includes(uid)),
        )
      )
        throw fail("sendRejected", data?.failedMessage || data?.message || "邀请没发出去");
      return null;
    });
  },
  heartbeat(args: { room: string }) {
    return withCall(args, async (call) => {
      const data = await multiCall(call, "multi/match/heartbeat", {
        roomId: roomID(args.room),
      });
      const info = data?.roomInfoDTO ?? data?.roomInfo ?? {};
      const roomStatus = Number(info.roomStatus ?? 1);
      return {
        nextMs: milliseconds(Math.trunc((Number(data?.heartBeatDuration ?? 0) || 0) * 1000)),
        onlineSeconds: milliseconds(data?.realOnlineTime),
        nextAddMs: milliseconds(data?.nextAddSongDuration),
        closed: info.roomClosed === true || roomStatus === 2 || roomStatus === 3,
        ...(data?.roomPlaySongInfo ? { playback: toMultiPlayback(data.roomPlaySongInfo) } : {}),
      };
    });
  },
  operate(args: { room: string; op?: { type?: string; song?: string; bizId?: string } }) {
    return withCall(args, async (call) => {
      const op = args.op ?? {};
      const code = op.type ? multiOps[op.type] : undefined;
      if (!code) throw fail("unavailable", "Invalid multi song operation");
      const remove = op.type === "REMOVE";
      const heart = op.type === "REDHEART";
      // A song can occur more than once. Identify the exact request.
      const named = remove || heart;
      const bizId = named && typeof op.bizId === "string" ? op.bizId.trim() : optionalID(op.bizId);
      if (named && !bizId) throw fail("unavailable", "Missing multi song request ID");
      const songId = id(op.song);
      const checkToken = await multiCheckToken(call);
      const data = await multiCall(
        call,
        "multi/match/song/operate",
        {
          roomId: roomID(args.room),
          songId,
          operate: code,
          checkToken,
          ...(bizId ? { bizId } : {}),
        },
        ["songId"],
      );
      const playback = toMultiPlayback(data?.roomPlaySongInfo ?? data?.roomSongInfo);
      // Neither needs a snapshot. Only REMOVE accepts result alone.
      const ok = named
        ? !multiRejected(data) && (data?.failedCode === 0 || (remove && data?.result === true))
        : multiSucceeded(
            data,
            Boolean(optionalID(data?.operateSongBizId ?? data?.bizId) || playback),
          );
      return {
        ok,
        message: data?.failedMsg || data?.failedMessage || data?.message || "",
        bizId: optionalID(data?.operateSongBizId ?? data?.bizId),
        nextAddMs: milliseconds(data?.nextAddSongDuration),
        ...(playback ? { playback } : {}),
      };
    });
  },
  leave(args: { room: string }) {
    return withCall(args, async (call) => {
      try {
        await multiCall(call, "multi/match/exit", {
          roomId: roomID(args.room),
          exitType: "NORMAL_END",
        });
      } catch (err) {
        if ((err as { code?: string })?.code === "roomEnded") return null;
        throw err;
      }
      return null;
    });
  },
};
