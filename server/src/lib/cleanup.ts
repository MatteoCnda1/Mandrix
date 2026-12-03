import { sql } from 'drizzle-orm';
import { db } from '../db/index.js';
import { deleteMediaFile, mediaReferenced, variantPath } from './media.js';
import { diskStatus, forgetDiskStatus, formatBytes, isFull, isTight, storageAlert, type DiskStatus } from './storage.js';

// Ménage des fichiers devenus inutiles. Ne supprime JAMAIS un contenu encore visible (post, photo de la
// Pellicule, story en cours, message, avatar…) : seulement les médias que plus rien n'utilise (mediaReferenced).

/** Supprime les médias orphelins créés il y a plus de `graceHours` h (le délai laisse finir un post en cours d'écriture). */
export async function cleanOrphanMedia({ graceHours, limit }: { graceHours: number; limit: number }) {
  const orphans = await db.execute<{ id: string; path: string; posterPath: string | null; sourcePath: string | null; variants: number[] | null; size: number }>(sql`
    select m.id, m.path, m.poster_path as "posterPath", m.source_path as "sourcePath", m.variants, m.size from media m
    where m.created_at < now() - make_interval(hours => ${graceHours}) and not ${mediaReferenced(sql`m.id`)}
    limit ${limit}`);
  let bytes = 0;
  for (const o of orphans) {
    await db.execute(sql`delete from media where id = ${o.id}`);
    for (const rel of [o.path, o.posterPath, o.sourcePath, ...(o.variants ?? []).map((w) => variantPath(o.path, w))]) {
      if (rel) await deleteMediaFile(rel).catch(() => {});
    }
    bytes += o.size ?? 0;
  }
  return { count: orphans.length, bytes };
}

let running = false;
let lastRun = 0;

/**
 * Garde-fou du disque des médias, toutes les 5 minutes : sous STORAGE_CLEAN_FREE_MB (10 Go libres), ce qui n'est plus
 * affiché part tout de suite (stories expirées depuis plus d'une heure, médias orphelins de plus d'une heure)
 * au lieu d'attendre le ménage de la nuit. Les admins sont prévenus du résultat.
 */
export async function storageGuard(opts: { force?: boolean } = {}): Promise<{ before: DiskStatus; after: DiskStatus | null; removed: number; bytes: number } | null> {
  if (running) return null;
  const before = await diskStatus(true);
  if (!before) return null; // NAS éteint ou figé : rien à faire ici
  if (!opts.force && (!isTight(before) || Date.now() - lastRun < 10 * 60_000)) return null;
  running = true;
  lastRun = Date.now();
  try {
    await db.execute(sql`delete from stories where expires_at < now() - interval '1 hour'`);
    let removed = 0;
    let bytes = 0;
    // Par lots, pour ne pas bloquer le serveur sur des milliers de fichiers d'un coup.
    for (let i = 0; i < 10; i++) {
      const r = await cleanOrphanMedia({ graceHours: 1, limit: 500 });
      removed += r.count;
      bytes += r.bytes;
      if (r.count < 500) break;
    }
    forgetDiskStatus();
    const after = await diskStatus(true);
    const now = after ?? before;
    const freed = removed ? `${removed} fichier(s) inutilisé(s) supprimé(s) (${formatBytes(bytes)}).` : 'Aucun fichier inutilisé à supprimer.';
    if (isFull(now)) {
      await storageAlert('stockage-critique', 'Stockage plein ⛔', `${freed} Il reste ${formatBytes(now.freeBytes)} (${now.usedPct} %) : envois refusés, libère de la place sur le NAS.`);
    } else {
      await storageAlert('stockage-menage', 'Stockage presque plein ⚠️', `${freed} Disque des médias : ${before.usedPct} % → ${now.usedPct} %.`);
    }
    return { before, after, removed, bytes };
  } finally {
    running = false;
  }
}
