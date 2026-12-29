// SPDX-FileCopyrightText: 2026 Cloudy contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

import { eapi, web, weapi } from "./api.js";
import { optionalID, withCall } from "./call.js";
import { userInfo } from "./models.js";
import type { ServiceUser } from "./service-types.js";
import type { ByID, ID } from "./types.js";
import { fail, id, type Failure } from "./utils.js";

type Visibility = { canSeeFansOrFollows?: boolean };
type Person = ServiceUser & {
  mutual?: boolean;
  followMe?: boolean;
  followed?: boolean;
  time?: ID;
  followTime?: ID;
};

export function profileUser(args: ByID) {
  return withCall(
    args,
    async (call) => {
      const result = await web<Visibility & { profile: ServiceUser & Visibility }>(
        "/api/v1/user/detail/" + id(args.id),
        {},
        "GET",
        { call },
      );
      const visible =
        result.canSeeFansOrFollows !== false && result.profile.canSeeFansOrFollows !== false;
      return { ...userInfo(result.profile), canListFollows: visible, canListFollowers: visible };
    },
    false,
  );
}

type Request = {
  user: string;
  kind: "following" | "followers";
  limit: number;
  cursor: string;
};
type Reply = Visibility & {
  follow?: Person[];
  followeds?: Person[];
  more?: boolean;
  lasttime?: ID;
};

export function connections(args: Request) {
  return withCall(
    args,
    async (call, self) => {
      const { kind, cursor, limit } = args;
      const uid = id(args.user);
      const following = kind === "following";
      if (
        (!following && kind !== "followers") ||
        !Number.isSafeInteger(limit) ||
        limit < 1 ||
        limit > 100 ||
        (cursor && (!/^[1-9]\d*$/.test(cursor) || !Number.isSafeInteger(Number(cursor))))
      ) {
        throw fail("unavailable", "Invalid connection list request");
      }

      // Following uses an offset. Fans are newest first, paged by the
      // last relationship time. Reading this page should not clear notices.
      const result = await (
        following
          ? weapi<Reply>(
              "/api/user/getfollows/" + uid,
              { uid, offset: Number(cursor || 0), limit, order: true },
              [200],
              call,
            )
          : eapi<Reply>(
              "/api/user/getfolloweds/" + uid,
              {
                uid,
                lasttime: Number(cursor || 0),
                pagesize: limit,
                getcounts: false,
                clearNewCount: false,
              },
              [200],
              call,
            )
      ).catch((err: Failure) => {
        if (err.serviceCode === 403) return null;
        throw err;
      });
      if (!result || result.canSeeFansOrFollows === false)
        return { private: true, users: [], cursor: "" };
      const rows = following ? result.follow : result.followeds;
      if (!Array.isArray(rows)) throw fail("unavailable", "Missing connection list");

      const users = rows
        .filter((u) => optionalID(u?.userId))
        .map((u) => ({
          ...userInfo(u),
          // The inverse of following someone is their following us. On our
          // fans page the opposite direction is the one named "followed".
          mutual:
            uid === self &&
            (u.mutual === true || (following ? u.followMe === true : u.followed === true)),
        }));
      let next = "";
      if (rows.length && (result.more ?? rows.length === limit)) {
        if (following) next = String(Number(cursor || 0) + rows.length);
        else {
          const last = rows.at(-1);
          const time = Number(result.lasttime ?? last?.time ?? last?.followTime);
          if (Number.isSafeInteger(time) && time > 0 && (!cursor || time < Number(cursor)))
            next = String(time);
        }
      }
      return { users, cursor: next, private: false };
    },
    false,
  );
}
