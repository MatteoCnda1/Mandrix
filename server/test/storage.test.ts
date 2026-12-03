import fs from 'node:fs';
import path from 'node:path';
import type { AppNotification, MediaRef } from '@mandrix/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { sql } from '../src/db/index.js';
import { env, mediaDir } from '../src/env.js';
import { storageGuard } from '../src/lib/cleanup.js';
import { forgetDiskStatus } from '../src/lib/storage.js';
import { call, jpeg, makeUser, upload, useApp } from './helpers.js';

useApp();

const defaults = {
  storageMinFreeMb: env.storageMinFreeMb,
  storageCleanFreeMb: env.storageCleanFreeMb,
  storageMaxPct: env.storageMaxPct,
  storageCleanPct: env.storageCleanPct,
};
afterEach(() => {
  Object.assign(env, defaults);
  forgetDiskStatus();
});

const mediaCount = async () => (await sql<{ n: number }[]>`select count(*)::int as n from media`)[0].n;
const mediaRow = async (id: string) => (await sql<{ path: string }[]>`select path from media where id = ${id}`)[0];

describe('garde-fous du stockage', () => {
  it('refuse les envois quand le disque des médias est presque plein et prévient les admins', async () => {
    const admin = await makeUser('admin'); // premier compte : administrateur
    const u = await makeUser('posteur');
    const before = await mediaCount();

    env.storageMinFreeMb = 1024 ** 3; // 1 Po libre exigé : le disque est « plein »
    forgetDiskStatus();
    const refused = await upload<{ error: string }>(u, '/api/media', await jpeg());
    expect(refused.status).toBe(507);
    expect(refused.body.error).toMatch(/presque plein/);
    expect((await upload(u, '/api/me/avatar', await jpeg('#cc3366'))).status).toBe(507);
    expect(await mediaCount()).toBe(before);

    // L'alerte part en arrière-plan.
    await new Promise((r) => setTimeout(r, 200));
    const notifs = (await call<AppNotification[]>(admin, 'GET', '/api/notifications')).body;
    expect(notifs.some((n) => n.type === 'alert' && JSON.stringify(n).includes('Stockage presque plein'))).toBe(true);

    // De la place revient : les envois repartent.
    Object.assign(env, defaults);
    forgetDiskStatus();
    expect((await upload(u, '/api/media', await jpeg())).status).toBe(200);
  });

  it('fait le ménage d’urgence sans toucher à ce qui est encore affiché', async () => {
    const u = await makeUser('menage');
    // Photo de profil : encore utilisée, à garder même ancienne.
    await upload(u, '/api/me/avatar', await jpeg('#118844'));
    const avatarId = (await sql<{ id: string }[]>`select avatar_media_id as id from users where id = ${u.id}`)[0].id;
    // Média orphelin ancien (envoi abandonné il y a 2 h) : à supprimer.
    const oldOrphan = (await upload<MediaRef>(u, '/api/media', await jpeg('#884411'))).body;
    // Média orphelin récent (post en cours d'écriture) : à garder.
    const freshOrphan = (await upload<MediaRef>(u, '/api/media', await jpeg('#448811'))).body;
    // Story expirée depuis 2 h : sa photo part tout de suite (au lieu d'attendre 2 jours).
    const storyMedia = (await upload<MediaRef>(u, '/api/media', await jpeg('#114488'))).body;
    const story = (await call<{ id: string }>(u, 'POST', '/api/stories', { mediaId: storyMedia.id })).body;

    await sql`update media set created_at = now() - interval '2 hours' where id in ${sql([oldOrphan.id, avatarId])}`;
    await sql`update media set created_at = now() - interval '30 hours' where id = ${storyMedia.id}`;
    await sql`update stories set expires_at = now() - interval '2 hours' where id = ${story.id}`;
    const oldFile = path.join(mediaDir, (await mediaRow(oldOrphan.id)).path);
    expect(fs.existsSync(oldFile)).toBe(true);

    const r = await storageGuard({ force: true });
    expect(r?.removed).toBe(2);
    expect(await mediaRow(oldOrphan.id)).toBeUndefined();
    expect(await mediaRow(storyMedia.id)).toBeUndefined();
    expect((await sql`select 1 from stories where id = ${story.id}`).length).toBe(0);
    expect(fs.existsSync(oldFile)).toBe(false);
    expect(await mediaRow(avatarId)).toBeDefined();
    expect(await mediaRow(freshOrphan.id)).toBeDefined();
  });

  it('ne fait rien tant que le disque a de la place', async () => {
    env.storageMinFreeMb = 0;
    env.storageCleanFreeMb = 0;
    expect(await storageGuard()).toBeNull();
  });

  it('juge le disque à sa place libre, pas à son pourcentage (NAS partagé de plusieurs To)', async () => {
    const { isFull, isTight } = await import('../src/lib/storage.js');
    const GB = 1024 ** 3;
    // NAS de 5,4 To rempli à 96 % : 264 Go libres, rien à faire.
    const bigNas = { totalBytes: 5400 * GB, freeBytes: 264 * GB, usedPct: 96 };
    expect(isTight(bigNas)).toBe(false);
    expect(isFull(bigNas)).toBe(false);
    expect(isTight({ ...bigNas, freeBytes: 8 * GB })).toBe(true);
    expect(isFull({ ...bigNas, freeBytes: 1.5 * GB })).toBe(true);
  });
});
