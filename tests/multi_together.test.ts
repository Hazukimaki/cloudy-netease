// SPDX-FileCopyrightText: 2026 Cloudy contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

import assert from "node:assert/strict";
import test from "node:test";
import { harness } from "./harness.ts";

test("two-person status ignores multi-person and follow-listen rooms", async () => {
  for (const roomType of ["MULTI_MATCH_SONG", "MULTI_PEOPLE", "FOLLOW_LISTEN"]) {
    const h = await harness(
      () => ({
        code: 200,
        data: {
          inRoom: true,
          status: "CONNECTED",
          roomInfo: { roomId: "mr-1", roomType, roomUsers: [{ userId: 7, nickname: "Listener" }] },
        },
      }),
      { signedIn: true },
    );
    const st = await h.plugin.cloudy.together.status();
    assert.equal(st.room, undefined);
    assert.equal(st.status, "");
  }

  const h = await harness(
    () => ({
      code: 200,
      data: {
        inRoom: true,
        status: "CONNECTED",
        roomInfo: {
          roomId: "r-friend",
          roomType: "FRIEND",
          roomUsers: [{ userId: 7, nickname: "Listener" }],
        },
      },
    }),
    { signedIn: true },
  );
  const st = await h.plugin.cloudy.together.status();
  assert.equal(st.room?.id, "r-friend");
});

test("multi-room links resolve redirected multishare/index.html and reject follow-listen", async () => {
  const h = await harness(({ url }) => {
    if (url.hostname === "163cn.tv") {
      return new Response(null, {
        status: 302,
        headers: {
          location:
            "https://st.music.163.com/listen-together/multishare/index.html?roomId=abc-1&inviterUid=2",
        },
      });
    }
    return undefined;
  });

  const inv = await h.plugin.cloudy.multiTogether.parse({ text: "https://163cn.tv/short" });
  assert.deepEqual(inv, { room: "abc-1", inviter: "2", follow: false });

  await assert.rejects(
    () => h.plugin.cloudy.together.parse({ text: "https://163cn.tv/short" }),
    (err: { code?: string }) => err.code === "multiRoom",
  );
  await assert.rejects(
    () =>
      h.plugin.cloudy.multiTogether.parse({
        text: "https://st.music.163.com/listen-together/multishare/?roomId=flt-1&isFLT=true",
      }),
    (err: { code?: string }) => err.code === "followRoom",
  );
});

test("multi status parses permissions, departed requesters, and system recommendations", async () => {
  const h = await harness(
    () => ({
      code: 200,
      data: {
        status: "OK",
        multiRoomPermission: { addSong: true },
        multiLtRoomSnapshot: {
          roomId: "room-rcmd",
          multiRoomInfoDTO: { creatorId: 100, roomStatus: 1 },
          multiLtRoomUserAgg: {
            onlineNums: 1,
            onlineUserInfos: [{ uid: 100, nickname: "房主" }],
            currentSongBizId: 11,
            playingSongRcmd: { uid: 100, nickname: "房主" },
            nextSongBizId: 22,
            nextSongRcmd: { uid: 200, nickname: "离开的好友" },
          },
          roomPlaySongInfo: {
            playSong: { songId: 1, songBizId: 11, rcmdType: 1, songRcmdUid: 100, alg: "" },
            nextSongs: [
              { songId: 2, songBizId: 22, rcmdType: 2, songRcmdUid: 200, alg: "" },
              {
                songId: 3,
                songBizId: 33,
                rcmdType: 3,
                songRcmdUid: 100,
                alg: "alg-music-rec-SMU-common_red_sim",
              },
            ],
            playedTime: 1000,
            songDuration: 180000,
            version: 1,
          },
        },
      },
    }),
    { signedIn: true },
  );

  const st = await h.plugin.cloudy.multiTogether.status();
  assert.equal(st.room?.id, "room-rcmd");
  assert.deepEqual(st.room?.permission, {
    addSong: true,
    switchSong: false,
    topSong: false,
    specialOperate: false,
  });
  assert.equal(st.room?.users.length, 1);
  assert.equal(st.room?.requesters?.length, 1);
  assert.equal(st.room?.requesters?.[0].name, "离开的好友");
  assert.deepEqual(st.playback?.play, { song: "1", bizId: "11", rcmdUid: "100", rcmdName: "房主" });
  assert.deepEqual(st.playback?.next, [
    { song: "2", bizId: "22", rcmdUid: "200", rcmdName: "离开的好友" },
    { song: "3", bizId: "33", system: true },
  ]);
});

test("multi invite and operate require explicit server acknowledgement", async () => {
  for (const data of [
    null,
    {},
    { result: true, success: false },
    { success: true, failedCode: 3 },
  ]) {
    const h = await harness(() => ({ code: 200, data }), { signedIn: true });
    await assert.rejects(
      () => h.plugin.cloudy.multiTogether.invite({ room: "r-1", users: ["3"] }),
      (err: { code?: string }) => err.code === "sendRejected",
    );
  }

  const h = await harness(
    ({ url }) => {
      if (url.hostname === "ac.dun.163yun.com") return new Response('null([200,"x","token"]);');
      return { code: 200, data: null };
    },
    { signedIn: true },
  );
  const res = await h.plugin.cloudy.multiTogether.operate({
    room: "r-1",
    op: { type: "ADD", song: "300" },
  });
  assert.equal(res.ok, false);
});

test("room votes keep separate requests of the same song distinct", async () => {
  const votes: unknown[] = [];
  const h = await harness(
    ({ url, params }) => {
      if (url.hostname === "ac.dun.163yun.com") return new Response('null([200,"x","token"]);');
      if (url.pathname.endsWith("/status/get"))
        return {
          code: 200,
          data: {
            multiLtRoomSnapshot: {
              roomId: "r-1",
              multiLtRoomUserAgg: {
                currentSongBizId: "b-previous",
                playingSongRcmd: { uid: 42, nickname: "上一位点歌人" },
              },
              roomPlaySongInfo: {
                playSong: { songId: 300, songBizId: "b-first" },
                nextSongs: [{ songId: 300, bizId: "b-second" }],
              },
            },
          },
        };
      assert.ok(url.pathname.endsWith("/multi/match/song/operate"));
      assert.equal(params.operate, 3);
      assert.equal(params.songId, 300);
      votes.push(params.bizId);
      return { code: 200, data: { operateSongBizId: params.bizId } };
    },
    { signedIn: true },
  );

  const multi = h.plugin.cloudy.multiTogether;
  const { playback } = await multi.status();
  assert.deepEqual(playback?.play, { song: "300", bizId: "b-first" });
  assert.deepEqual(playback?.next, [{ song: "300", bizId: "b-second" }]);
  for (const entry of [playback.play, playback.next[0]]) {
    const reply = await multi.operate({ room: "r-1", op: { type: "LIKE", ...entry } });
    assert.equal(reply.ok, true);
    assert.equal(reply.bizId, entry.bizId);
  }
  assert.deepEqual(votes, ["b-first", "b-second"]);
});

test("a listener's skip vote names the playing request and leaves the decision to the room", async () => {
  const op = { type: "SWITCH", vote: true, song: "300", bizId: "9007199254740993123" };
  let answer: Record<string, unknown> = { failedCode: 0 };
  const calls: Record<string, unknown>[] = [];
  const h = await harness(
    ({ url, params }) => {
      if (url.hostname === "ac.dun.163yun.com") return new Response('null([200,"x","token"]);');
      assert.equal(url.pathname, "/eapi/listen/together/multi/match/song/operate");
      calls.push(params);
      return { code: 200, data: answer };
    },
    { signedIn: true },
  );
  const vote = () => h.plugin.cloudy.multiTogether.operate({ room: "r-1", op });
  const accepted = await vote();
  assert.equal(accepted.ok, true);
  assert.equal(accepted.playback, undefined);
  assert.equal(calls[0].operate, 4);
  assert.equal(calls[0].songId, 300);
  assert.equal(calls[0].bizId, op.bizId);
  assert.equal(calls[0].roomId, "r-1");
  assert.equal(calls[0].vote, undefined);
  assert.equal(calls[0].checkToken, "token");

  // A direct switch without a playback change still needs its usual evidence.
  const direct = await h.plugin.cloudy.multiTogether.operate({
    room: "r-1",
    op: { type: "SWITCH", song: op.song, bizId: op.bizId },
  });
  assert.equal(direct.ok, false);

  answer = { failedCode: 10005, failedMsg: "还需其他人同意", operateSongBizId: op.bizId };
  const waiting = await vote();
  assert.equal(waiting.ok, false);
  assert.equal(waiting.message, "还需其他人同意");
  answer = { failedCode: 0, success: false };
  assert.equal((await vote()).ok, false);
  answer = {};
  assert.equal((await vote()).ok, false);
  answer = { failedCode: 0, roomSongInfo: { playSong: { songId: 300, songBizId: "next" } } };
  assert.deepEqual((await vote()).playback?.play, { song: "300", bizId: "next" });
});

test("skip votes without an entry ID never send a song operation or fetch a token", async () => {
  let sent = 0;
  const h = await harness(
    () => {
      sent++;
      return { code: 200 };
    },
    { signedIn: true },
  );
  for (const bizId of [undefined, " ", "0", "-1"]) {
    const op = { type: "SWITCH", vote: true, song: "300", bizId };
    await assert.rejects(h.plugin.cloudy.multiTogether.operate({ room: "r-1", op }));
  }
  assert.equal(sent, 0);
});

test("multi remove sends operate 7 and needs the song's biz id", async () => {
  const calls: { path: string; params: Record<string, unknown> }[] = [];
  const h = await harness(
    ({ url, params }) => {
      if (url.hostname === "ac.dun.163yun.com") return new Response('null([200,"x","token"]);');
      calls.push({ path: url.pathname, params });
      return { code: 200, data: { failedCode: 0 } };
    },
    { signedIn: true },
  );

  const res = await h.plugin.cloudy.multiTogether.operate({
    room: "r-1",
    op: { type: "REMOVE", song: "300", bizId: "b-300" },
  });
  assert.equal(res.ok, true);

  const call = calls.find((c) => c.path.includes("/multi/match/song/operate"));
  assert.ok(call, "no operate call reached the server");
  assert.equal(call.params.operate, 7);
  assert.equal(call.params.roomId, "r-1");
  assert.equal(call.params.bizId, "b-300");
  assert.equal(call.params.songId, 300);
  assert.equal(call.params.checkToken, "token");

  // A removal without the biz id is not asked of the server at all.
  await assert.rejects(
    () =>
      h.plugin.cloudy.multiTogether.operate({
        room: "r-1",
        op: { type: "REMOVE", song: "300" },
      }),
    (err: { code?: string }) => err.code === "unavailable",
  );
  assert.equal(
    calls.filter((c) => c.path.includes("/multi/match/song/operate")).length,
    1,
    "the removal without a biz id reached the server",
  );
});

test("multi remove accepts a bare acknowledgement but not a conflicting refusal", async () => {
  for (const [data, ok] of [
    [{ failedCode: 0 }, true],
    [{ result: true }, true],
    [{ failedCode: 0, result: false }, false],
    [{ failedCode: 3, result: true }, false],
    [{}, false],
  ] as const) {
    const h = await harness(
      ({ url }) => {
        if (url.hostname === "ac.dun.163yun.com") return new Response('null([200,"x","token"]);');
        return { code: 200, data };
      },
      { signedIn: true },
    );
    const res = await h.plugin.cloudy.multiTogether.operate({
      room: "r-1",
      op: { type: "REMOVE", song: "300", bizId: "b-300" },
    });
    assert.equal(res.ok, ok, JSON.stringify(data));
    assert.equal(res.playback, undefined);
  }
});

test("multi red heart sends operate 5 and needs the song's biz id", async () => {
  const calls: { path: string; params: Record<string, unknown> }[] = [];
  const h = await harness(
    ({ url, params }) => {
      if (url.hostname === "ac.dun.163yun.com") return new Response('null([200,"x","token"]);');
      calls.push({ path: url.pathname, params });
      return { code: 200, data: { failedCode: 0 } };
    },
    { signedIn: true },
  );

  const res = await h.plugin.cloudy.multiTogether.operate({
    room: "r-1",
    op: { type: "REDHEART", song: "300", bizId: "b-300" },
  });
  assert.equal(res.ok, true);

  const call = calls.find((c) => c.path.includes("/multi/match/song/operate"));
  assert.ok(call, "no operate call reached the server");
  assert.equal(call.params.operate, 5);
  assert.equal(call.params.roomId, "r-1");
  assert.equal(call.params.bizId, "b-300");
  assert.equal(call.params.songId, 300);
  assert.equal(call.params.checkToken, "token");

  // A heart without the biz id is not asked of the server at all.
  await assert.rejects(
    () =>
      h.plugin.cloudy.multiTogether.operate({
        room: "r-1",
        op: { type: "REDHEART", song: "300" },
      }),
    (err: { code?: string }) => err.code === "unavailable",
  );
  assert.equal(
    calls.filter((c) => c.path.includes("/multi/match/song/operate")).length,
    1,
    "the heart without a biz id reached the server",
  );
});

interface HistoryRecord {
  roomId: string;
  msgId: string;
  id: string;
  sendUid: string | number;
  sendTime: number;
  msgType: number;
  onlyCanSeeUserIds?: string[];
  imChatRoomMsgBody?: unknown;
}

test("multi chat uses the IM address, keeping the listening room in the message metadata", async () => {
  const chatId = "9007199254740993";
  const text = '  好听！🎶 "encore"  ';
  const calls: { path: string; params: Record<string, unknown> }[] = [];
  const h = await harness(
    ({ url, params }) => {
      const path = url.pathname;
      if (path.endsWith("/status/get"))
        return {
          code: 200,
          data: {
            multiLtRoomSnapshot: { roomId: "r-1", multiRoomInfoDTO: { chatRoomId: chatId } },
          },
        };
      if (path.endsWith("/heartbeat"))
        return { code: 200, data: { roomInfoDTO: { chatRoomId: 321 } } };
      calls.push({ path, params });
      return { code: 200 };
    },
    { signedIn: true },
  );
  const multi = h.plugin.cloudy.multiTogether;
  const state = await multi.status();
  assert.equal(state.room?.chatId, chatId);
  assert.equal((await multi.heartbeat({ room: "r-1" })).chatId, "321");
  const args = { room: "r-1", chatId, viewer: "7", text };
  await multi.msgSend(args);
  assert.equal(calls.length, 1);
  const { path, params } = calls[0];
  assert.equal(path, "/eapi/middle/im/chatroom/send");
  assert.equal(params.chatroomId, chatId);
  assert.equal(params.msgType, 0);
  assert.deepEqual(JSON.parse(String(params.clientExt)), {
    bizType: "listenTogether",
    ltType: "MULTI_MATCH_SONG",
    roomId: "r-1",
  });
  assert.deepEqual(JSON.parse(String(params.msgBody)), { msg: text.trim(), msgType: 0 });
  await multi.msgSend({ ...args, text: "🎶".repeat(100) });
  assert.equal(calls.length, 2);
});

test("multi chat never sends a bad draft, an absent address or a different account's message", async () => {
  let calls = 0;
  const h = await harness(
    () => {
      calls++;
      return { code: 200 };
    },
    { signedIn: true },
  );
  const args = { room: "r-1", chatId: "888", viewer: "7", text: "Hi" };
  for (const edit of [
    { text: "  \n " },
    { text: "🎶".repeat(101) },
    { chatId: "r-1" },
    { chatId: "0" },
    { room: "" },
    { viewer: "9" },
  ])
    await assert.rejects(() => h.plugin.cloudy.multiTogether.msgSend({ ...args, ...edit }));
  assert.equal(calls, 0);
});

test("multi chat surfaces refusals and never retries a possibly delivered message", async () => {
  for (const [reply, code] of [
    [{ code: 250 }, "sendRejected"],
    [{ code: 301 }, "signIn"],
    [{ code: 429 }, "rateLimited"],
    [{ code: 488 }, "roomEnded"],
    [{ code: 200, data: { success: false } }, "sendRejected"],
    [{ code: 200, data: false }, "sendRejected"],
  ] as const) {
    let calls = 0;
    const h = await harness(
      () => {
        calls++;
        return reply;
      },
      { signedIn: true },
    );
    await assert.rejects(
      () =>
        h.plugin.cloudy.multiTogether.msgSend({ room: "r", chatId: "88", viewer: "7", text: "Hi" }),
      (err: { code?: string }) => err.code === code,
    );
    assert.equal(calls, 1);
  }
});

function historyRecord(
  over: Partial<HistoryRecord> & Pick<HistoryRecord, "sendUid" | "sendTime">,
): HistoryRecord {
  return {
    roomId: "r-1",
    msgId: "m-1",
    id: "m-1",
    msgType: 0,
    imChatRoomMsgBody: { msg: "hello" },
    ...over,
  };
}

async function historyHarness(data: unknown) {
  const calls: { path: string; params: Record<string, unknown> }[] = [];
  const h = await harness(
    ({ url, params }) => {
      if (url.hostname === "ac.dun.163yun.com") return new Response('null([200,"x","token"]);');
      calls.push({ path: url.pathname, params });
      return { code: 200, data };
    },
    { signedIn: true },
  );
  return { history: h.plugin.cloudy.multiTogether.msgHistory, calls };
}

function historyCall(calls: { path: string; params: Record<string, unknown> }[]) {
  const call = calls.find((c) => c.path.endsWith("multi/match/msg/history"));
  assert.ok(call, "no message history call reached the server");
  return call;
}

test("multi message history asks for the room page and shows only what the viewer may see", async () => {
  const records = [
    historyRecord({
      msgId: "m-3",
      id: "m-3",
      sendUid: 30,
      sendTime: 1700000003000,
      imChatRoomMsgBody: { msg: "third" },
    }),
    historyRecord({
      roomId: "r-2",
      msgId: "m-x",
      id: "m-x",
      sendUid: 99,
      sendTime: 1700000002500,
      imChatRoomMsgBody: { msg: "other room" },
    }),
    historyRecord({
      msgId: "m-1",
      id: "m-1",
      sendUid: 10,
      sendTime: 1700000001000,
      imChatRoomMsgBody: { msg: "first" },
    }),
    // The same person at the same moment is one message, whatever the server called it.
    historyRecord({
      msgId: "m-1-again",
      id: "m-1-again",
      sendUid: 10,
      sendTime: 1700000001000,
      imChatRoomMsgBody: { msg: "first" },
    }),
    historyRecord({
      msgId: "m-2",
      id: "m-2",
      sendUid: 20,
      sendTime: 1700000002000,
      imChatRoomMsgBody: { msg: "second" },
    }),
    historyRecord({
      msgId: "m-4",
      id: "m-4",
      sendUid: 80,
      sendTime: 1700000002000,
      imChatRoomMsgBody: { msg: "second b" },
    }),
    historyRecord({
      msgId: "m-5",
      id: "m-5",
      sendUid: 90,
      sendTime: 1700000002000,
      imChatRoomMsgBody: { msg: "second c" },
    }),
    historyRecord({
      msgId: "m-bad-uid",
      id: "m-bad-uid",
      sendUid: "abc",
      sendTime: 1700000000500,
      imChatRoomMsgBody: { msg: "bad uid" },
    }),
    historyRecord({
      msgId: "m-bad-uid-float",
      id: "m-bad-uid-float",
      sendUid: 1.5,
      sendTime: 1700000000400,
      imChatRoomMsgBody: { msg: "bad uid float" },
    }),
    historyRecord({
      msgId: "m-bad-time",
      id: "m-bad-time",
      sendUid: 40,
      sendTime: -5,
      imChatRoomMsgBody: { msg: "bad time" },
    }),
    historyRecord({
      msgId: "m-bad-time-float",
      id: "m-bad-time-float",
      sendUid: 41,
      sendTime: 1.5,
      imChatRoomMsgBody: { msg: "bad time float" },
    }),
    historyRecord({
      msgId: "m-bad-time-huge",
      id: "m-bad-time-huge",
      sendUid: 42,
      sendTime: 1e21,
      imChatRoomMsgBody: { msg: "bad time huge" },
    }),
    // A user id may also arrive as a string of digits.
    historyRecord({
      msgId: "m-6",
      id: "m-6",
      sendUid: "95",
      sendTime: 1700000000500,
      imChatRoomMsgBody: { msg: "sixth" },
    }),
    historyRecord({
      msgId: "m-hidden",
      id: "m-hidden",
      sendUid: 50,
      sendTime: 1700000000000,
      onlyCanSeeUserIds: ["7"],
      imChatRoomMsgBody: { msg: "hidden" },
    }),
    historyRecord({
      msgId: "m-seen",
      id: "m-seen",
      sendUid: 60,
      sendTime: 1700000000100,
      onlyCanSeeUserIds: ["42"],
      imChatRoomMsgBody: { msg: "seen" },
    }),
    historyRecord({
      msgId: "m-open",
      id: "m-open",
      sendUid: 70,
      sendTime: 1700000000200,
      onlyCanSeeUserIds: [],
      imChatRoomMsgBody: { msg: "open" },
    }),
  ];
  const { history, calls } = await historyHarness({
    records,
    page: { more: true, cursor: "c2", nextCursor: "c2" },
  });

  const res = await history({ room: "r-1", cursor: "old", viewer: "42" });

  const call = historyCall(calls);
  assert.equal(call.params.roomId, "r-1");
  assert.equal(Number(call.params.direction), 0);
  const page = JSON.parse(String(call.params.page)) as { size?: number; cursor?: string };
  assert.equal(Number(page.size), 50);
  assert.equal(page.cursor, "old");

  assert.deepEqual(
    res.messages.map((m) => m.uid),
    ["60", "70", "95", "10", "20", "80", "90", "30"],
  );
  assert.deepEqual(
    res.messages.map((m) => m.time),
    [
      1700000000100, 1700000000200, 1700000000500, 1700000001000, 1700000002000, 1700000002000,
      1700000002000, 1700000003000,
    ],
  );
  for (const message of res.messages) {
    assert.equal(typeof message.uid, "string");
    assert.equal(typeof message.time, "number");
    assert.equal(typeof message.type, "number");
    assert.equal(typeof message.text, "string");
  }
  const texts = res.messages.map((m) => m.text);
  assert.ok(texts[0].includes("seen"), texts[0]);
  assert.ok(texts[1].includes("open"), texts[1]);
  assert.ok(texts[2].includes("sixth"), texts[2]);
  assert.ok(texts[3].includes("first"), texts[3]);
  assert.ok(texts[4].includes("second"), texts[4]);
  assert.ok(texts[5].includes("second b"), texts[5]);
  assert.ok(texts[6].includes("second c"), texts[6]);
  assert.ok(texts[7].includes("third"), texts[7]);
  for (const hidden of ["hidden", "bad uid", "bad time", "other room"])
    assert.ok(
      !texts.some((text) => text.includes(hidden)),
      `a message the viewer may not see was shown: ${hidden}`,
    );

  assert.equal(res.more, true);
  assert.equal(typeof res.cursor, "string");
  assert.equal(res.cursor, "c2");
});

test("multi message history bounds plain text and handles record-level metadata", async () => {
  const { history } = await historyHarness({
    records: [
      { sendUid: 1, sendTime: 1, imChatRoomMsgBody: { text: "云".repeat(800) } },
      { sendUid: 2, sendTime: 2, imChatRoomMsgBody: "{", emoji: { emojiName: "微笑" } },
      {
        sendUid: 2,
        sendTime: 3,
        msgType: 2,
        resourceInfo: { title: "夜航", artistName: ["星河"] },
      },
      { sendUid: 2, sendTime: 4, onlyCanSeeUserIds: "42" },
    ],
  });
  const page = await history({ room: "r-1", viewer: "42" });
  assert.deepEqual(
    page.messages.map((m) => m.text),
    ["云".repeat(500), "[微笑]", "推荐了歌曲 夜航 - 星河"],
  );
});

test("multi message history reports more messages only when the server says so", async () => {
  for (const [page, more] of [
    [{ more: true }, true],
    [{ more: "true" }, false],
    [{ more: 1 }, false],
    [{}, false],
    [undefined, false],
  ] as const) {
    const { history } = await historyHarness({ records: [], page });
    const res = await history({ room: "r-1", viewer: "42" });
    assert.equal(res.more, more, JSON.stringify(page));
    assert.deepEqual(res.messages, []);
    assert.equal(typeof res.cursor, "string");
  }
});

test("multi message history fails when the server does not return records", async () => {
  for (const data of [{}, { records: null }, { records: {} }, { records: "none" }]) {
    const { history } = await historyHarness(data);
    await assert.rejects(() => history({ room: "r-1", viewer: "42" }));
  }
});

test("multi message history reads the text of every kind of room message", async () => {
  const records = [
    historyRecord({
      msgId: "b-1",
      id: "b-1",
      sendUid: 10,
      sendTime: 1000,
      imChatRoomMsgBody: { msg: { text: "A", msg: "B" } },
    }),
    historyRecord({
      msgId: "b-2",
      id: "b-2",
      sendUid: 10,
      sendTime: 2000,
      imChatRoomMsgBody: { msg: { msg: "C", mainStateText: "D" } },
    }),
    historyRecord({
      msgId: "b-3",
      id: "b-3",
      sendUid: 10,
      sendTime: 3000,
      imChatRoomMsgBody: { msg: { mainStateText: "E" } },
    }),
    historyRecord({
      msgId: "b-4",
      id: "b-4",
      sendUid: 10,
      sendTime: 4000,
      imChatRoomMsgBody: {
        msg: { msgRichText: { contentTextList: [{ text: "你好" }, { text: "世界" }] } },
      },
    }),
    historyRecord({
      msgId: "b-5",
      id: "b-5",
      sendUid: 10,
      sendTime: 5000,
      imChatRoomMsgBody: JSON.stringify({ msg: { text: "字符串消息" } }),
    }),
    historyRecord({
      msgId: "b-6",
      id: "b-6",
      sendUid: 10,
      sendTime: 6000,
      imChatRoomMsgBody: { emoji: { emojiName: "开心" } },
    }),
    historyRecord({
      msgId: "b-7",
      id: "b-7",
      sendUid: 10,
      sendTime: 7000,
      msgType: 2,
      imChatRoomMsgBody: { resourceInfo: { title: "晴天", artistName: ["周杰伦"] } },
    }),
    historyRecord({
      msgId: "b-8",
      id: "b-8",
      sendUid: 10,
      sendTime: 8000,
      msgType: 1,
      imChatRoomMsgBody: { msg: { text: "房间互动消息" } },
    }),
    historyRecord({
      msgId: "b-9",
      id: "b-9",
      sendUid: 10,
      sendTime: 9000,
      msgType: 3,
      imChatRoomMsgBody: { msg: { text: "房间通知已更新" } },
    }),
  ];
  const { history } = await historyHarness({ records, page: { more: false } });

  const res = await history({ room: "r-1", viewer: "42" });
  assert.equal(res.messages.length, records.length);
  const texts = res.messages.map((m) => m.text);
  const types = res.messages.map((m) => m.type);

  assert.ok(texts[0].includes("A"), texts[0]);
  assert.ok(!texts[0].includes("B"), texts[0]);
  assert.ok(texts[1].includes("C"), texts[1]);
  assert.ok(!texts[1].includes("D"), texts[1]);
  assert.ok(texts[2].includes("E"), texts[2]);
  assert.ok(texts[3].includes("你好") && texts[3].includes("世界"), texts[3]);
  assert.ok(texts[3].indexOf("你好") < texts[3].indexOf("世界"), texts[3]);
  assert.ok(texts[4].includes("字符串消息"), texts[4]);
  assert.ok(texts[5].includes("[开心]"), texts[5]);
  assert.ok(texts[6].includes("晴天"), texts[6]);
  assert.ok(texts[6].includes("周杰伦"), texts[6]);
  assert.ok(texts[6].includes("推荐"), texts[6]);
  assert.equal(types[6], 2);
  assert.ok(texts[7].includes("互动"), texts[7]);
  assert.equal(types[7], 1);
  assert.ok(texts[8].includes("通知"), texts[8]);
  assert.equal(types[8], 3);
  assert.equal(types[0], 0);
  assert.equal(types[5], 0);
});

test("multi red heart needs a plain zero code, not a queue", async () => {
  for (const [data, ok] of [
    [{ failedCode: 0 }, true],
    [{ failedCode: 0, result: true }, true],
    [{ failedCode: 0, result: false }, false],
    [{ failedCode: 400 }, false],
    [{ result: true }, false],
    [{}, false],
    [null, false],
    [{ failedCode: "0" }, false],
  ] as const) {
    const h = await harness(
      ({ url }) => {
        if (url.hostname === "ac.dun.163yun.com") return new Response('null([200,"x","token"]);');
        return { code: 200, data };
      },
      { signedIn: true },
    );
    const res = await h.plugin.cloudy.multiTogether.operate({
      room: "r-1",
      op: { type: "REDHEART", song: "300", bizId: "b-300" },
    });
    assert.equal(res.ok, ok, JSON.stringify(data));
    assert.equal(res.playback, undefined);
  }
});

test("multi message history formats interactType, scopes mainStateText, keeps sender info, and accepts notices without sendUid", async () => {
  const { history } = await historyHarness({
    records: [
      {
        sendUid: 11,
        sendTime: 1000,
        msgType: 1,
        interactType: 5,
        nickname: "小云",
        avatarUrl: "http://p1.music.126.net/avatar.jpg",
        resourceInfo: { title: "晴天", artistName: ["周杰伦"] },
        imChatRoomMsgBody: { mainStateText: "红心了你推荐的歌曲", mainStateUids: [99] },
      },
      {
        sendUid: 12,
        sendTime: 2000,
        msgType: 1,
        interactType: 3,
        resourceInfo: { title: "夜航" },
        imChatRoomMsgBody: { mainStateText: "赞了你推荐的歌曲", mainStateUids: [42] },
      },
      {
        sendUid: 13,
        sendTime: 3000,
        msgType: 1,
        interactType: 2,
        resourceInfo: { title: "七里香", artistName: ["周杰伦"] },
      },
      {
        sendTime: 4000,
        msgType: 3,
        imChatRoomMsgBody: { text: "房间公告" },
      },
    ],
    page: { more: false },
  });

  const page = await history({ room: "r-1", viewer: "42" });
  assert.deepEqual(page.messages, [
    {
      uid: "11",
      name: "小云",
      imageUrl: "https://p1.music.126.net/avatar.jpg",
      time: 1000,
      type: 1,
      text: "红心了歌曲 晴天 - 周杰伦",
    },
    {
      uid: "12",
      time: 2000,
      type: 1,
      text: "赞了你推荐的歌曲",
    },
    {
      uid: "13",
      time: 3000,
      type: 1,
      text: "顶了歌曲 七里香 - 周杰伦",
    },
    {
      uid: "0",
      time: 4000,
      type: 3,
      text: "房间公告",
    },
  ]);
});

test("multi waitList paginates all upcoming requests, skipping playing and deduplicating bizId", async () => {
  const calls: { path: string; page: { size: number; cursor: string } }[] = [];
  const h = await harness(
    ({ url, params }) => {
      const page = JSON.parse(String(params.page)) as { size: number; cursor: string };
      calls.push({ path: url.pathname, page });
      if (page.cursor === "") {
        return {
          code: 200,
          data: {
            songLists: [
              {
                playing: true,
                rcmdUid: "11",
                nickname: "房主",
                songInfo: { resourceId: "100", bizId: "b-play" },
              },
              {
                rcmdUid: "11",
                nickname: "房主",
                songInfo: { resourceId: "101", bizId: "b-1" },
              },
              {
                rcmdUid: "12",
                nickname: "听众A",
                songInfo: { resourceId: "101", bizId: "b-2" },
              },
            ],
            page: { more: true, cursor: "c-2" },
          },
        };
      }
      return {
        code: 200,
        data: {
          songLists: [
            // Overlapping bizId from previous page is ignored.
            {
              rcmdUid: "12",
              nickname: "听众A",
              songInfo: { resourceId: "101", bizId: "b-2" },
            },
            {
              selfRcmd: true,
              nickname: "我自己",
              songInfo: { resourceId: "105", bizId: "b-5" },
            },
            {
              songInfo: { resourceId: "106", bizId: "b-6" },
            },
          ],
          page: { more: true, cursor: "c-2" }, // repeated cursor stops pagination
        },
      };
    },
    { signedIn: true },
  );

  const list = await h.plugin.cloudy.multiTogether.waitList({ room: "r-1" });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].path, "/eapi/listen/together/multi/match/wait/song/list");
  assert.deepEqual(calls[0].page, { size: 50, cursor: "" });
  assert.deepEqual(calls[1].page, { size: 50, cursor: "c-2" });
  assert.deepEqual(list, [
    { song: "101", bizId: "b-1", rcmdUid: "11", rcmdName: "房主" },
    { song: "101", bizId: "b-2", rcmdUid: "12", rcmdName: "听众A" },
    { song: "105", bizId: "b-5", rcmdUid: "7", rcmdName: "我自己" },
    { song: "106", bizId: "b-6", system: true },
  ]);
});

test("multi waitList rejects invalid responses and invalid rooms", async () => {
  const h = await harness(() => ({ code: 200, data: {} }), { signedIn: true });
  await assert.rejects(
    () => h.plugin.cloudy.multiTogether.waitList({ room: "r-1" }),
    (err: { code?: string }) => err.code === "unavailable",
  );
  await assert.rejects(
    () => h.plugin.cloudy.multiTogether.waitList({ room: "bad/room" }),
    (err: { code?: string }) => err.code === "unavailable",
  );
});

test("multi friends loads mutual follows, filters self/system and preserves custom nicknames", async () => {
  const calls: { path: string; params: Record<string, unknown> }[] = [];
  const h = await harness(
    ({ url, params }) => {
      calls.push({ path: url.pathname, params });
      return {
        code: 200,
        data: {
          mutualFollowLists: [
            { userInfo: { userId: 7, nickname: "我自己", avatarUrl: "http://img/me.jpg" } },
            { userInfo: { userId: 9003, nickname: "系统通知", avatarUrl: "http://img/sys.jpg" } },
            {
              customNickname: "阿梨备注",
              userInfo: { userId: 10001, nickname: "阿梨", avatarUrl: "http://img/1.jpg" },
            },
            {
              userInfo: { userId: 10002, nickname: "小云", avatarUrl: "https://img/2.jpg" },
            },
            {
              userInfo: { userId: 10002, nickname: "重复", avatarUrl: "https://img/2.jpg" },
            },
          ],
        },
      };
    },
    { signedIn: true },
  );

  const users = await h.plugin.cloudy.multiTogether.friends();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].path, "/eapi/listen/together/mutual/follows/get/v2");
  assert.deepEqual(users, [
    { id: "10001", name: "阿梨备注", imageUrl: "https://img/1.jpg" },
    { id: "10002", name: "小云", imageUrl: "https://img/2.jpg" },
  ]);
});

test("multi members paginates room user list and excludes departed members", async () => {
  const calls: { path: string; page: { size: number; cursor: string } }[] = [];
  const h = await harness(
    ({ url, params }) => {
      const page = JSON.parse(String(params.page)) as { size: number; cursor: string };
      calls.push({ path: url.pathname, page });
      if (page.cursor === "") {
        return {
          code: 200,
          data: {
            multiLtRoomUserDTOList: [
              { userId: 10001, nickname: "房主", avatarUrl: "http://img/1.jpg", leave: false },
              { userId: 10002, nickname: "已离开", avatarUrl: "http://img/2.jpg", leave: true },
            ],
            page: { more: true, cursor: "p2" },
          },
        };
      }
      return {
        code: 200,
        data: {
          multiLtRoomUserDTOList: [
            { userId: 10001, nickname: "房主", avatarUrl: "http://img/1.jpg" },
            { userInfo: { userId: 10003, nickname: "听众B", avatarUrl: "https://img/3.jpg" } },
          ],
          page: { more: false, cursor: "" },
        },
      };
    },
    { signedIn: true },
  );

  const users = await h.plugin.cloudy.multiTogether.members({ room: "r-1" });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].path, "/eapi/listen/together/multi/match/room/user/list");
  assert.deepEqual(users, [
    { id: "10001", name: "房主", imageUrl: "https://img/1.jpg" },
    { id: "10003", name: "听众B", imageUrl: "https://img/3.jpg" },
  ]);
});
