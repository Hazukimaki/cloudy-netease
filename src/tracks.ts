// SPDX-FileCopyrightText: 2026 Kaede Akino
// SPDX-License-Identifier: AGPL-3.0-or-later

import { eapi } from "./api.js";
import { optionalID } from "./call.js";
import { toTrack } from "./models.js";
import type { Privilege, ServiceSong } from "./service-types.js";
import { session } from "./session.js";
import type { ID } from "./types.js";
import { id, tr } from "./utils.js";

const batchSize = 400;

async function detailBatch(batch: string[], partial: boolean, generation: number) {
  const result = await eapi<{ songs?: ServiceSong[]; privileges?: Privilege[] }>(
    "/api/v3/song/detail",
    { c: "[" + batch.map((n) => '{"id":' + n + "}").join(",") + "]" },
  ).catch((e) => {
    if (!partial || session.epoch !== generation) throw e;
    return null;
  });
  if (generation !== session.epoch) throw new Error(tr("The account changed. Reload this page."));
  const privileges = new Map((result?.privileges || []).map((p) => [String(p.id), p]));
  const songs = new Map<string, ServiceSong>();
  for (const song of result?.songs || []) {
    const key = String(song.id);
    song.privilege = privileges.get(key) ?? song.privilege;
    songs.set(key, song);
  }
  return songs;
}

export async function details(ids: ID[], partial = false) {
  const generation = session.epoch;
  const out = [];
  for (let i = 0; i < ids.length; i += batchSize) {
    const batch = ids.slice(i, i + batchSize).map(id);
    const songs = await detailBatch(batch, partial, generation);
    for (const key of batch) {
      const song = songs.get(key);
      if (song) out.push(toTrack(song));
    }
  }
  return out;
}

// Ask once per ID, then walk the playlist itself to keep repeats and order.
// Keep the playlist's metadata, filling in missing songs and account-specific
// privileges from song/detail. Convert each entry to a Track only once.
export async function playlistTracks(ids: string[], raw: ServiceSong[], generation: number) {
  const songs = new Map(raw.map((song) => [String(song.id), song]));
  const unique = Array.from(new Set(ids), optionalID).filter(Boolean);
  let next = 0;
  async function readBatch() {
    if (generation !== session.epoch) throw new Error(tr("The account changed. Reload this page."));
    const batch = unique.slice(next, next + batchSize);
    next += batchSize;
    const found = await detailBatch(batch, true, generation);
    for (const key of batch) {
      const detail = found.get(key);
      if (!detail) continue;
      const original = songs.get(key);
      if (!original) songs.set(key, detail);
      else if (detail.privilege) original.privilege = detail.privilege;
    }
  }
  // A logout during the first batch should stop there. After that, overlap
  // the network waits without sending all 25 requests at once.
  if (unique.length) await readBatch();
  async function worker() {
    while (next < unique.length) await readBatch();
  }
  if (next < unique.length) await Promise.all([worker(), worker(), worker()]);
  return ids.flatMap((key) => {
    const song = songs.get(key);
    return song ? [toTrack(song)] : [];
  });
}

export async function hydrate(songs: ServiceSong[]) {
  if (!songs?.length) return [];
  // Keep unavailable entries visible, but prefer the eapi's account-aware privileges.
  const generation = session.epoch;
  const tracks = await details(
    songs.map((t) => t.id),
    true,
  ).catch((e) => {
    if (generation !== session.epoch) throw e;
    return [];
  });
  const byID = new Map(tracks.map((t) => [t.id, t]));
  return songs.map((t) => toTrack(t, byID.get(String(t.id))?.extra?.privilege));
}
