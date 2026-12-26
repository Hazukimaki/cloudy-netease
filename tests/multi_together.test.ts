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
