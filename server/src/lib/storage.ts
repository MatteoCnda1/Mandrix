import fs from 'node:fs/promises';
import { env, mediaDir } from '../env.js';
import { fail } from './http.js';
import { alertAdmins } from './notify.js';

// Garde-fous du disque des médias (le partage du NAS) : ne jamais le laisser saturer.
// Les envois sont refusés quand il est presque plein ; le ménage d'urgence est dans cleanup.ts.

export interface DiskStatus {
  totalBytes: number;
  freeBytes: number;
  /** Taux de remplissage, en %, à une décimale. */
  usedPct: number;
}

const MB = 1024 * 1024;
let cache: { at: number; value: DiskStatus | null } | null = null;

/** Place sur le disque des médias ; null si le partage ne répond pas (NAS éteint : 3 s au plus). Cache de 30 s. */
export async function diskStatus(fresh = false): Promise<DiskStatus | null> {
  if (!fresh && cache && Date.now() - cache.at < 30_000) return cache.value;
  let value: DiskStatus | null = null;
  try {
    const s = await Promise.race([fs.statfs(mediaDir), new Promise<never>((_, reject) => setTimeout(() => reject(new Error('délai')), 3000))]);
    const total = s.blocks * s.bsize;
    const free = s.bavail * s.bsize;
    value = { totalBytes: total, freeBytes: free, usedPct: total ? Math.round(((total - free) / total) * 1000) / 10 : 0 };
  } catch {
    value = null;
  }
  cache = { at: Date.now(), value };
  return value;
}

/** Oublie la dernière mesure (après un ménage, ou dans les tests). */
export function forgetDiskStatus() {
  cache = null;
}

export const isFull = (d: DiskStatus) => d.freeBytes < env.storageMinFreeMb * MB || d.usedPct >= env.storageMaxPct;
export const isTight = (d: DiskStatus) => isFull(d) || d.freeBytes < env.storageCleanFreeMb * MB || d.usedPct >= env.storageCleanPct;

export const formatBytes = (n: number) =>
  n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(1).replace('.', ',')} Go` : `${Math.round(n / MB)} Mo`;

const lastAlert = new Map<string, number>();

/** Alerte des admins, une fois par heure au plus pour une même clé. */
export async function storageAlert(key: string, title: string, body: string) {
  const at = lastAlert.get(key) ?? 0;
  if (Date.now() - at < 3600_000) return;
  lastAlert.set(key, Date.now());
  await alertAdmins(key, title, body).catch(() => {});
}

/** Refuse un envoi quand le disque des médias est presque plein, avant d'écrire quoi que ce soit. */
export async function assertRoomForUpload() {
  const d = await diskStatus();
  // Partage injoignable : l'écriture échouera d'elle-même, avec son propre message.
  if (!d || !isFull(d)) return;
  void storageAlert('stockage-plein', 'Stockage presque plein ⛔', `Envois de photos et vidéos refusés : ${formatBytes(d.freeBytes)} libres (${d.usedPct} % utilisés).`);
  fail(507, 'Le stockage de Mandrix est presque plein : impossible d’envoyer une photo ou une vidéo pour le moment. Les admins sont prévenus.');
}
