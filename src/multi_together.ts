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
  chatRoomId?: unknown;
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

interface WireMultiPage {
  more?: unknown;
  cursor?: unknown;
}

interface WireMultiWaitSongInfo {
  resourceId?: unknown;
  songId?: unknown;
  bizId?: unknown;
  songBizId?: unknown;
}

interface WireMultiWaitItem {
  songInfo?: WireMultiWaitSongInfo;
  rcmdUid?: unknown;
  nickname?: unknown;
  rcmdType?: unknown;
  alg?: unknown;
  selfRcmd?: unknown;
  playing?: unknown;
}

interface WireMultiFriendItem {
  userInfo?: WireMultiUser;
  customNickname?: unknown;
  snsNickname?: unknown;
  uid?: unknown;
  userId?: unknown;
  nickname?: string;
  avatar?: string;
  avatarUrl?: string;
}

interface WireMultiMemberItem extends WireMultiUser {
  userInfo?: WireMultiUser;
  leave?: unknown;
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
  records?: unknown;
  songLists?: unknown;
  mutualFollowLists?: unknown;
  multiLtRoomUserDTOList?: unknown;
  onlineUserInfos?: unknown;
  userList?: unknown;
  users?: unknown;
  list?: unknown;
  page?: WireMultiPage;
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

// A request identifies one entry in the queue, even if the same track
// appears twice. The service can also supply a string such as "b-300".
function songBizID(value: unknown) {
  if (typeof value !== "string") return optionalID(value);
  const key = value.trim();
  return key === "0" ? "" : key;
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
    bizId: songBizID(s.songBizId ?? s.bizId),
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
  chatId?: string;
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
    fillMultiRcmd(play, toMultiUser(agg.playingSongRcmd), songBizID(agg.currentSongBizId));
    if (next.length > 0) {
      fillMultiRcmd(
        next[0],
        toMultiUser(agg.nextSongRcmd),
        songBizID(agg.nextSongBizId ?? agg.nextSongBizid),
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

// The IM chatroom has its own numeric address. The listening room ID alone
// is enough to read history, never enough to send a message.
function chatAddress(info: WireMultiRoomInfo) {
  const chatId = optionalID(info.chatRoomId);
  return chatId ? { chatId } : {};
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
      ...chatAddress(info),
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

interface MultiMessage {
  uid: string;
  name?: string;
  imageUrl?: string;
  time: number;
  type: number;
  text: string;
}

interface WireMultiRecord {
  id?: unknown;
  roomId?: unknown;
  sendUid?: unknown;
  sendTime?: unknown;
  msgType?: unknown;
  interactType?: unknown;
  nickname?: unknown;
  avatarUrl?: unknown;
  onlyCanSeeUserIds?: unknown;
  imChatRoomMsgBody?: unknown;
  emoji?: unknown;
  resourceInfo?: unknown;
}

// The chat body arrives as an object or as the JSON text of one.
function parseMultiBody(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value))
    return value as Record<string, unknown>;
  if (typeof value === "string" && value.length <= 65536) {
    try {
      const parsed: unknown = JSON.parse(value);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed))
        return parsed as Record<string, unknown>;
    } catch {
      // A body that is not JSON carries no text to show.
    }
  }
  return {};
}

function multiMainStateApplies(body: Record<string, unknown>, viewer: string): boolean {
  const target = body.mainStateUids;
  if (target == null) return true;
  return Array.isArray(target) && target.some((uid) => multiSenderID(uid) === viewer);
}

// A body keeps its text in the first place the server happened to fill.
// mainStateText is targeted at mainStateUids (e.g. "赞了你推荐的…") when scoped.
function multiBodyText(body: Record<string, unknown>, viewer: string): string {
  const candidates = [
    body.text,
    body.msg,
    ...(multiMainStateApplies(body, viewer) ? [body.mainStateText] : []),
  ];
  for (const value of candidates) {
    if (typeof value === "string" && value.trim()) return value;
  }
  const rich = body.msgRichText;
  if (rich && typeof rich === "object") {
    const list = (rich as Record<string, unknown>).contentTextList;
    if (Array.isArray(list)) {
      const parts = list
        .map((item) => {
          const text = (item as { text?: unknown } | null)?.text;
          return typeof text === "string" ? text : "";
        })
        .filter((text) => text !== "");
      if (parts.length) return parts.join("");
    }
  }
  return "";
}

function multiEmojiName(body: Record<string, unknown>): string {
  const inner = body.msg;
  const sources = [
    body,
    inner && typeof inner === "object" && !Array.isArray(inner)
      ? (inner as Record<string, unknown>)
      : {},
  ];
  for (const source of sources) {
    const emoji = source.emoji;
    if (!emoji || typeof emoji !== "object") continue;
    const name = (emoji as { emojiName?: unknown }).emojiName;
    if (typeof name === "string" && name.trim()) return name.trim();
  }
  return "";
}

function multiSongLabel(body: Record<string, unknown>): string {
  const inner = body.msg;
  const msg =
    inner && typeof inner === "object" && !Array.isArray(inner)
      ? (inner as Record<string, unknown>)
      : {};
  const info = body.resourceInfo ?? msg.resourceInfo;
  if (!info || typeof info !== "object") return "";
  const raw = info as { title?: unknown; artistName?: unknown };
  const title = typeof raw.title === "string" ? raw.title.trim() : "";
  if (!title) return "";
  const names = raw.artistName;
  const artists = (Array.isArray(names) ? names : typeof names === "string" ? [names] : [])
    .filter((name): name is string => typeof name === "string" && name.trim() !== "")
    .map((name) => name.trim());
  const artist = artists.join("/");
  return artist ? `${title} - ${artist}` : title;
}

// A song recommendation names the song and its artists, when it knows them.
function multiSongText(body: Record<string, unknown>): string {
  const song = multiSongLabel(body);
  return song ? `推荐了歌曲 ${song}` : "推荐了一首歌";
}

function multiInteractType(value: unknown): number {
  const number =
    typeof value === "number"
      ? value
      : typeof value === "string" && value.trim()
        ? Number(value)
        : Number.NaN;
  return Number.isSafeInteger(number) ? number : -1;
}

function multiInteractText(body: Record<string, unknown>, interactType: number): string {
  const song = multiSongLabel(body);
  switch (interactType) {
    case 0:
      return song ? `带着歌曲 ${song} 加入了房间` : "加入了房间";
    case 1:
      return song ? `推荐了歌曲 ${song}` : "推荐了一首歌";
    case 2:
      return song ? `顶了歌曲 ${song}` : "顶了一首歌";
    case 3:
      return song ? `赞了歌曲 ${song}` : "赞了这首歌";
    case 4:
      return song ? `切换了歌曲 ${song}` : "切换了歌曲";
    case 5:
      return song ? `红心了歌曲 ${song}` : "红心了这首歌";
    default:
      return "房间互动";
  }
}

function multiMessageText(
  body: Record<string, unknown>,
  type: number,
  interactType: number,
  viewer: string,
): string {
  const plain = multiBodyText(body, viewer) || multiBodyText(parseMultiBody(body.msg), viewer);
  if (plain) return plain;
  const emoji = multiEmojiName(body);
  if (emoji) return `[${emoji}]`;
  if (type === 2) return multiSongText(body);
  if (type === 1) return multiInteractText(body, interactType);
  if (type === 3) return "房间通知";
  return "收到一条消息";
}

function clipMultiText(text: string): string {
  return [...text.trim().slice(0, 1000)].slice(0, 500).join("");
}

function multiSenderID(value: unknown): string {
  if (typeof value === "number") return Number.isSafeInteger(value) ? String(value) : "";
  if (typeof value === "string" && /^\d+$/.test(value)) return value;
  return "";
}

function multiMsgType(value: unknown): number {
  const number =
    typeof value === "number"
      ? value
      : typeof value === "string" && value.trim()
        ? Number(value)
        : Number.NaN;
  return Number.isSafeInteger(number) ? number : 0;
}

function compareMultiIds(a: unknown, b: unknown): number {
  const left = Number(a);
  const right = Number(b);
  if (Number.isFinite(left) && Number.isFinite(right)) return left - right;
  const x = String(a ?? "");
  const y = String(b ?? "");
  return x < y ? -1 : x > y ? 1 : 0;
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
        ...chatAddress(info),
        ...(data?.roomPlaySongInfo ? { playback: toMultiPlayback(data.roomPlaySongInfo) } : {}),
      };
    });
  },
  waitList(args: { room: string }) {
    return withCall(args, async (call, self) => {
      const room = roomID(args.room);
      const seenCursors = new Set<string>([""]);
      const seenBiz = new Set<string>();
      const songs: MultiSong[] = [];
      let cursor = "";
      for (let pageIndex = 0; pageIndex < 20; pageIndex++) {
        const data = await multiCall(call, "multi/match/wait/song/list", {
          roomId: room,
          page: JSON.stringify({ size: 50, cursor }),
        });
        const list = data?.songLists;
        if (!Array.isArray(list)) {
          if (pageIndex === 0) throw fail("unavailable", "Invalid NetEase multi wait list");
          break;
        }
        for (const raw of list) {
          if (!raw || typeof raw !== "object") continue;
          const item = raw as WireMultiWaitItem;
          if (item.playing === true) continue;
          const info = item.songInfo;
          const song = optionalID(info?.resourceId ?? info?.songId);
          if (!song) continue;
          const bizId = songBizID(info?.bizId ?? info?.songBizId);
          if (bizId) {
            if (seenBiz.has(bizId)) continue;
            seenBiz.add(bizId);
          }
          const rcmdType = Number.isSafeInteger(item.rcmdType) ? Number(item.rcmdType) : 0;
          const rcmdUid = optionalID(item.rcmdUid) || (item.selfRcmd === true ? self : "");
          const rcmdName = typeof item.nickname === "string" ? item.nickname.trim() : "";
          const system =
            rcmdType === 3 ||
            (typeof item.alg === "string" &&
              item.alg.length > 0 &&
              rcmdType !== 1 &&
              rcmdType !== 2) ||
            (!rcmdUid && !rcmdName && item.selfRcmd !== true);
          songs.push({
            song,
            bizId,
            ...(!system && rcmdUid ? { rcmdUid } : {}),
            ...(!system && rcmdName ? { rcmdName } : {}),
            ...(system ? { system: true } : {}),
          });
        }
        const page = data?.page;
        const nextCursor = typeof page?.cursor === "string" ? page.cursor : "";
        if (page?.more !== true || !nextCursor || seenCursors.has(nextCursor)) break;
        seenCursors.add(nextCursor);
        cursor = nextCursor;
      }
      return songs;
    });
  },
  friends(args?: { room?: string }) {
    return withCall(args, async (call, self) => {
      const room = args?.room ? roomID(args.room) : "";
      const data = await multiCall(call, "mutual/follows/get/v2", room ? { roomId: room } : {});
      const rawList = data?.mutualFollowLists;
      if (!Array.isArray(rawList)) return [];
      const seen = new Set<string>();
      const users: MultiUser[] = [];
      for (const entry of rawList) {
        if (!entry || typeof entry !== "object") continue;
        const item = entry as WireMultiFriendItem;
        const info = item.userInfo && typeof item.userInfo === "object" ? item.userInfo : item;
        const user = toMultiUser(info);
        if (!user || user.id === self || Number(user.id) < 10000 || seen.has(user.id)) continue;
        const custom =
          typeof item.customNickname === "string" && item.customNickname.trim()
            ? item.customNickname.trim()
            : typeof item.snsNickname === "string" && item.snsNickname.trim()
              ? item.snsNickname.trim()
              : "";
        if (custom) user.name = custom;
        if (!user.name) continue;
        seen.add(user.id);
        users.push(user);
      }
      return users;
    });
  },
  members(args: { room: string }) {
    return withCall(args, async (call) => {
      const room = roomID(args.room);
      const seenCursors = new Set<string>([""]);
      const seen = new Set<string>();
      const users: MultiUser[] = [];
      let cursor = "";
      for (let pageIndex = 0; pageIndex < 10; pageIndex++) {
        const data = await multiCall(call, "multi/match/room/user/list", {
          roomId: room,
          page: JSON.stringify({ size: 100, cursor }),
        });
        const rawList =
          data?.multiLtRoomUserDTOList ??
          data?.onlineUserInfos ??
          data?.userList ??
          data?.users ??
          data?.list;
        if (!Array.isArray(rawList)) {
          if (pageIndex === 0) throw fail("unavailable", "Invalid NetEase multi room members");
          break;
        }
        for (const entry of rawList) {
          if (!entry || typeof entry !== "object") continue;
          const item = entry as WireMultiMemberItem;
          if (item.leave === true) continue;
          const info = item.userInfo && typeof item.userInfo === "object" ? item.userInfo : item;
          const user = toMultiUser({
            ...item,
            ...info,
            nickname: info.nickname || item.nickname,
            avatarUrl: info.avatarUrl || info.avatar || item.avatarUrl || item.avatar,
          });
          if (!user || seen.has(user.id)) continue;
          seen.add(user.id);
          users.push(user);
        }
        const page = data?.page;
        const nextCursor = typeof page?.cursor === "string" ? page.cursor : "";
        if (page?.more !== true || !nextCursor || seenCursors.has(nextCursor)) break;
        seenCursors.add(nextCursor);
        cursor = nextCursor;
      }
      return users;
    });
  },
  msgSend(args: { room: string; chatId: string; text: string; viewer: string }) {
    return withCall(args, async (call, self) => {
      if (self !== args.viewer) throw fail("signIn", "NetEase account changed");
      const room = roomID(args.room);
      const chatroomId = id(args.chatId);
      const text = typeof args.text === "string" ? args.text.trim() : "";
      if (!text || Array.from(text).length > 100)
        throw fail("sendRejected", "Invalid NetEase chat message");

      const result = await eapi<{ data?: WireMultiData | boolean }>(
        "/api/middle/im/chatroom/send",
        {
          chatroomId,
          msgType: 0,
          clientExt: JSON.stringify({
            bizType: "listenTogether",
            ltType: "MULTI_MATCH_SONG",
            roomId: room,
          }),
          msgBody: JSON.stringify({ msg: text, msgType: 0 }),
        },
        [200, 488],
        call,
      );
      if (result.code === 488) throw fail("roomEnded", "NetEase multi room ended");
      if (result.data === false || (typeof result.data === "object" && multiRejected(result.data)))
        throw fail("sendRejected", "NetEase rejected the chat message");
      return null;
    });
  },
  msgHistory(args: { room: string; cursor?: string; viewer: string }) {
    return withCall(args, async (call) => {
      const room = roomID(args.room);
      const viewer = id(args.viewer);
      const cursor = typeof args.cursor === "string" ? args.cursor : "";
      const data = await multiCall(call, "multi/match/msg/history", {
        roomId: room,
        direction: 0,
        page: JSON.stringify({ size: 50, cursor }),
      });
      const records = data?.records;
      if (!Array.isArray(records)) throw fail("unavailable", "Invalid NetEase multi room messages");
      const seen = new Set<string>();
      const collected: (MultiMessage & { id: unknown })[] = [];
      for (const entry of records) {
        if (!entry || typeof entry !== "object") continue;
        const record = entry as WireMultiRecord;
        // A message of another room, or one the viewer may not read, is not theirs.
        const recordRoom = record.roomId == null ? "" : String(record.roomId);
        if (recordRoom && recordRoom !== room) continue;
        const only = record.onlyCanSeeUserIds;
        if (
          only != null &&
          (!Array.isArray(only) ||
            (only.length && !only.some((uid) => multiSenderID(uid) === viewer)))
        )
          continue;
        const type = multiMsgType(record.msgType);
        const uid = record.sendUid == null && type === 3 ? "0" : multiSenderID(record.sendUid);
        if (!uid) continue;
        const time = record.sendTime;
        if (typeof time !== "number" || !Number.isSafeInteger(time) || time < 0) continue;
        const key = uid + ":" + time;
        if (seen.has(key)) continue;
        seen.add(key);
        const body = { ...parseMultiBody(record.imChatRoomMsgBody) };
        body.emoji ??= record.emoji;
        body.resourceInfo ??= record.resourceInfo;
        const name = typeof record.nickname === "string" ? record.nickname.trim() : "";
        const imageUrl =
          typeof record.avatarUrl === "string"
            ? record.avatarUrl.trim().replace(/^http:\/\//, "https://")
            : "";
        collected.push({
          uid,
          ...(name ? { name } : {}),
          ...(imageUrl ? { imageUrl } : {}),
          time,
          type,
          text: clipMultiText(
            multiMessageText(body, type, multiInteractType(record.interactType), viewer),
          ),
          id: record.id,
        });
      }
      collected.sort((a, b) => a.time - b.time || compareMultiIds(a.id, b.id));
      const page = data?.page;
      return {
        messages: collected.map(({ uid, name, imageUrl, time, type, text }) => ({
          uid,
          ...(name ? { name } : {}),
          ...(imageUrl ? { imageUrl } : {}),
          time,
          type,
          text,
        })),
        more: page?.more === true,
        cursor: typeof page?.cursor === "string" ? page.cursor : "",
      };
    });
  },
  operate(args: {
    room: string;
    op?: { type?: string; song?: string; bizId?: string; vote?: boolean };
  }) {
    return withCall(args, async (call) => {
      const op = args.op ?? {};
      const code = op.type ? multiOps[op.type] : undefined;
      if (!code) throw fail("unavailable", "Invalid multi song operation");
      const remove = op.type === "REMOVE";
      const heart = op.type === "REDHEART";
      const named = remove || heart;
      // The regular room counts a listener's SWITCH on the playing request.
      // Only the room decides whether that vote advances the queue.
      const vote = op.type === "SWITCH" && op.vote === true;
      const bizId = songBizID(op.bizId);
      if ((named && !bizId) || (vote && (!bizId || bizId === "-1")))
        throw fail("unavailable", "Missing multi song request ID");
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
      const confirmed = songBizID(data?.operateSongBizId ?? data?.bizId);
      // A vote can be acknowledged without playback. Preserve a wait or
      // refusal message even when it comes with the song's business ID.
      const acknowledged = Boolean(confirmed || playback) || (vote && data?.failedCode === 0);
      const ok = named
        ? !multiRejected(data) && (data?.failedCode === 0 || (remove && data?.result === true))
        : multiSucceeded(data, acknowledged);
      return {
        ok,
        message: data?.failedMsg || data?.failedMessage || data?.message || "",
        bizId: confirmed,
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
