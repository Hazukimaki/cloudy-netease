// SPDX-FileCopyrightText: 2026 Cloudy contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

import assert from "node:assert/strict";
import test from "node:test";
import { harness } from "./harness.ts";

test("profile counts respect list visibility and reading a profile does not fetch either list", async () => {
  const h = await harness(({ path }) => {
    assert.equal(path, "/api/v1/user/detail/72");
    return {
      code: 200,
      profile: {
        userId: 72,
        nickname: "Listener",
        follows: 27,
        followeds: 18,
        canSeeFansOrFollows: false,
      },
    };
  });
  const u = await h.plugin.cloudy.social.user({ id: "72" });
  assert.equal(u.follows, 27);
  assert.equal(u.followers, 18);
  assert.equal(u.canListFollows, false);
  assert.equal(u.canListFollowers, false);
  assert.equal(h.calls.length, 1);
});

test("following uses offsets and marks only people who also follow the signed-in owner", async () => {
  let offset = 0;
  const h = await harness(
    ({ path, params }) => {
      assert.equal(path, "/api/user/getfollows/7");
      assert.equal(String(params.uid), "7");
      assert.equal(Number(params.offset), offset);
      assert.equal(Number(params.limit), 3);
      if (offset) return { code: 200, follow: [], more: true };
      return {
        code: 200,
        follow: [
          { userId: 10, nickname: "A", followed: true },
          { userId: 11, nickname: "B", mutual: true },
          { userId: "9007199254740993", nickname: "C", followMe: true, signature: "hello" },
        ],
        more: true,
      };
    },
    { signedIn: true },
  );
  const args = { user: "7", kind: "following", limit: 3, cursor: "" } as const;
  const page = await h.plugin.cloudy.social.connections(args);
  assert.deepEqual(
    page.users.map((u) => [u.id, !!u.mutual]),
    [
      ["10", false],
      ["11", true],
      ["9007199254740993", true],
    ],
  );
  assert.equal(page.users[2].signature, "hello");
  assert.equal(page.cursor, "3");
  offset = 3;
  const last = await h.plugin.cloudy.social.connections({ ...args, cursor: page.cursor });
  assert.equal(last.cursor, "");
});

test("followers use the last fan's time and never mark mutuals on somebody else's profile", async () => {
  const h = await harness(
    ({ path, params }) => {
      const user = String(params.uid);
      assert.equal(path, "/api/user/getfolloweds/" + user);
      assert.equal(Number(params.pagesize), 2);
      assert.equal(String(params.clearNewCount), "false");
      if (Number(params.lasttime) !== 0) {
        assert.equal(String(params.lasttime), "1778889990000");
        return {
          code: 200,
          followeds: [{ userId: 12, nickname: "C", time: 1778889990000 }],
          more: true,
        };
      }
      return {
        code: 200,
        followeds: [
          { userId: 10, nickname: "A", followMe: true, time: 1778889990001 },
          { userId: 11, nickname: "B", followed: true, time: 1778889990000 },
        ],
        more: true,
      };
    },
    { signedIn: true },
  );
  const args = { user: "7", kind: "followers", limit: 2, cursor: "" } as const;
  const page = await h.plugin.cloudy.social.connections(args);
  assert.deepEqual(
    page.users.map((u) => !!u.mutual),
    [false, true],
  );
  assert.equal(page.cursor, "1778889990000");
  const last = await h.plugin.cloudy.social.connections({ ...args, cursor: page.cursor });
  assert.equal(last.cursor, "");
  const other = await h.plugin.cloudy.social.connections({ ...args, user: "8" });
  assert.ok(other.users.every((u) => !u.mutual));
});

test("a hidden list returns no profiles even if the response contains rows", async () => {
  const h = await harness(({ path }) =>
    path.includes("getfolloweds")
      ? { code: 403 }
      : { code: 200, canSeeFansOrFollows: false, follow: [{ userId: 9, nickname: "hidden" }] },
  );
  for (const kind of ["following", "followers"] as const) {
    const page = await h.plugin.cloudy.social.connections({
      user: "8",
      kind,
      limit: 30,
      cursor: "",
    });
    assert.equal(page.private, true);
    assert.equal(page.users.length, 0);
    assert.equal(page.cursor, "");
  }
});

test("login and temporary errors are distinct from an empty list", async () => {
  const args = { user: "7", kind: "following", limit: 30, cursor: "" } as const;
  let code = 301;
  const h = await harness(() => ({ code }));
  await assert.rejects(h.plugin.cloudy.social.connections(args), { code: "signIn" });
  code = 503;
  await assert.rejects(h.plugin.cloudy.social.connections(args), { transient: true });
  code = 200;
  await assert.rejects(h.plugin.cloudy.social.connections(args));
});

test("a signed-out viewer can read public lists, with no mutual badges", async () => {
  const h = await harness(({ path }) => {
    if (path === "/api/v1/user/detail/8")
      return { code: 200, profile: { userId: 8, nickname: "B" } };
    if (path === "/api/user/getfollows/8")
      return { code: 200, follow: [{ userId: 7, nickname: "A", mutual: true }], more: false };
    throw Error("unexpected request: " + path);
  });
  const user = await h.plugin.cloudy.social.user({ id: "8" });
  assert.ok(user.canListFollows && user.canListFollowers);
  const page = await h.plugin.cloudy.social.connections({
    user: "8",
    kind: "following",
    limit: 30,
    cursor: "",
  });
  assert.equal(page.users[0].name, "A");
  assert.equal(page.users[0].mutual, false);
  assert.equal(page.cursor, "");
});

test("logout drops a list requested for the previous account", async () => {
  let release!: () => void, started!: () => void;
  const ready = new Promise<void>((resolve) => {
    started = resolve;
  });
  const h = await harness(
    async ({ path }) => {
      if (path === "/api/logout") return {};
      assert.equal(path, "/api/user/getfollows/7");
      started();
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return { code: 200, follow: [{ userId: 9, nickname: "A", followMe: true }] };
    },
    { signedIn: true },
  );
  const pending = h.plugin.cloudy.social.connections({
    user: "7",
    kind: "following",
    limit: 30,
    cursor: "",
  });
  const rejected = assert.rejects(pending, { code: "signIn" });
  await ready;
  await h.plugin.signOut();
  release();
  await rejected;
});

test("invalid kinds and cursors do not reach the service", async () => {
  const h = await harness(() => ({ code: 200, follow: [] }));
  const args = { user: "7", kind: "following", limit: 30, cursor: "" } as const;
  for (const invalid of [
    { cursor: "-1" },
    { cursor: "9007199254740993" },
    { limit: 0 },
    { kind: "missing" as "following" },
  ]) {
    await assert.rejects(h.plugin.cloudy.social.connections({ ...args, ...invalid }));
  }
  assert.equal(h.calls.length, 0);
});
