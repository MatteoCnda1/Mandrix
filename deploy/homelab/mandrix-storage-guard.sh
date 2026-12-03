#!/bin/sh
# Garde-fou du stockage, toutes les 10 minutes sur le Proxmox (mandrix-storage-guard.timer).
# Quand un stockage approche de la saturation, libère ce qui ne sert à rien, par paliers :
#  1. pool LVM « thin » pve/data (disques de toutes les VM et conteneurs : plein, toutes les écritures échouent,
#     incident du 24/11/2026) au-delà de GUARD_POOL_PCT (80 %) : cache Docker du LXC Mandrix et fstrim de tous les
#     conteneurs (rend au pool la place déjà libérée) ; encore au-delà de GUARD_POOL_HARD_PCT (88 %) : fichiers
#     temporaires de plus de deux jours (/tmp, /var/tmp, dossiers de GUARD_EXTRA_TMP), journaux système ramenés à
#     100 Mo et cache apt dans chaque conteneur, puis nouveau fstrim ;
#  2. disque du LXC Mandrix au-delà de GUARD_CT_PCT (85 %) : cache Docker, temporaires, journaux, fstrim ;
#  3. partage NAS de Mandrix sous GUARD_NAS_MIN_FREE_GB (20 Go libres ; un pourcentage n'a pas de sens sur un NAS
#     partagé de plusieurs To) : sauvegardes de la base les plus anciennes, en gardant toujours les BACKUP_MIN_KEEP (3)
#     dernières. Rien n'est fait quand le NAS dort ou ne répond pas.
# Ne supprime JAMAIS les photos, vidéos ni la base de Mandrix : quand le NAS est plein, l'app refuse les envois.
# Alerte les admins après chaque nettoyage (une fois par heure au plus). Journal : journalctl -t mandrix-storage-guard
# Ne jamais le lancer avec `sh -x` : la configuration contient le jeton d'alerte.
set -u

CONF=/etc/mandrix-watchdog.env
[ -r "$CONF" ] && . "$CONF"
CT=${CT:-107}
APP_LAN=${APP_LAN:-http://192.168.1.116:3000}
NAS_IP=${NAS_IP:-192.168.1.78}
NAS_MOUNT=${NAS_MOUNT:-/mnt/nas/mandrix}
NAS_SLEEP_FLAG=${NAS_SLEEP_FLAG:-/var/lib/nas-power/veille}
# Dossier des sauvegardes vu depuis le LXC (bind mount de $NAS_MOUNT/backups) et propriétaire des fichiers du NAS.
CT_BACKUPS=${CT_BACKUPS:-/srv/mandrix/backups}
NAS_UID=${NAS_UID:-1000}
THIN_POOL=${THIN_POOL:-pve/data}
GUARD_POOL_PCT=${GUARD_POOL_PCT:-80}
GUARD_POOL_HARD_PCT=${GUARD_POOL_HARD_PCT:-88}
GUARD_CT_PCT=${GUARD_CT_PCT:-85}
GUARD_NAS_MIN_FREE_GB=${GUARD_NAS_MIN_FREE_GB:-20}
BACKUP_MIN_KEEP=${BACKUP_MIN_KEEP:-3}
# Dossiers temporaires en plus, « <ct>:<dossier> » séparés par des espaces (ex. transcodage Plex).
GUARD_EXTRA_TMP=${GUARD_EXTRA_TMP:-}
FSTRIM=${FSTRIM:-/usr/local/sbin/homelab-fstrim}
STATE=${GUARD_STATE:-/var/lib/mandrix-storage-guard}
mkdir -p "$STATE"

log() { logger -t mandrix-storage-guard "$*"; echo "$*"; }

alert() { # alert <clé> <titre> <message> : une fois par heure au plus pour une même clé
  now=$(date +%s)
  last=$(cat "$STATE/alert-$1" 2>/dev/null || echo 0)
  [ $(( now - last )) -lt 3600 ] && return
  echo "$now" > "$STATE/alert-$1"
  [ -n "${ALERT_TOKEN:-}" ] || { log "alerte (sans jeton) : $2 — $3"; return; }
  curl -fsS -m 10 -X POST "$APP_LAN/api/internal/alert" \
    -H "Authorization: Bearer $ALERT_TOKEN" -H 'content-type: application/json' \
    --data "{\"key\":\"$1\",\"title\":\"$2\",\"body\":\"$3\"}" >/dev/null 2>&1 || log "alerte non envoyée : $2"
}

# Remplissage du pool : le plus haut des taux de données et de métadonnées (les deux le saturent), en %.
pool_pct() {
  lvs --noheadings -o data_percent,metadata_percent "$THIN_POOL" 2>/dev/null |
    awk '{d=int($1); m=int($2); print (d > m ? d : m)}'
}
running_cts() { pct list 2>/dev/null | awk 'NR>1 && $2 == "running" {print $1}'; }
ct_pct() { pct exec "$1" -- df -P / 2>/dev/null | awk 'NR==2 {gsub("%","",$5); print $5}'; }
is_running() { pct status "$1" 2>/dev/null | grep -q running; }

docker_clean() { # cache de construction, images inutilisées et conteneurs arrêtés du LXC Mandrix
  is_running "$CT" || return 0
  pct exec "$CT" -- sh -c 'command -v docker >/dev/null || exit 0
    docker builder prune -af >/dev/null 2>&1; docker image prune -f >/dev/null 2>&1; docker container prune -f >/dev/null 2>&1' || true
}

light_clean() { # light_clean <ct> : temporaires de plus de deux jours (disque du conteneur seulement), journaux, cache apt
  pct exec "$1" -- sh -c 'find /tmp /var/tmp -xdev -mindepth 1 -type f -mtime +1 -delete 2>/dev/null
    command -v journalctl >/dev/null && journalctl --vacuum-size=100M >/dev/null 2>&1
    command -v apt-get >/dev/null && apt-get clean >/dev/null 2>&1
    true' >/dev/null 2>&1 || true
}

extra_clean() { # dossiers de GUARD_EXTRA_TMP : fichiers de plus de deux jours
  for entry in $GUARD_EXTRA_TMP; do
    id=${entry%%:*}; dir=${entry#*:}
    case "$dir" in /?*) ;; *) log "GUARD_EXTRA_TMP ignoré : $entry"; continue ;; esac
    is_running "$id" || continue
    pct exec "$id" -- find "$dir" -xdev -mindepth 1 -type f -mtime +1 -delete >/dev/null 2>&1 || true
  done
}

trim_all() { [ -x "$FSTRIM" ] && "$FSTRIM" >/dev/null 2>&1; true; }

# ——— 1. Pool LVM « thin » ———
p=$(pool_pct)
if [ -n "$p" ] && [ "$p" -ge "$GUARD_POOL_PCT" ]; then
  before=$p
  log "pool $THIN_POOL à $p % : cache Docker et fstrim"
  docker_clean
  trim_all
  p=$(pool_pct)
  if [ -n "$p" ] && [ "$p" -ge "$GUARD_POOL_HARD_PCT" ]; then
    log "pool encore à $p % : temporaires, journaux et cache apt des conteneurs"
    for id in $(running_cts); do light_clean "$id"; done
    extra_clean
    trim_all
    p=$(pool_pct)
  fi
  log "pool $THIN_POOL : $before % → ${p:-?} %"
  if [ "${p:-100}" -ge "$GUARD_POOL_HARD_PCT" ]; then
    alert pool-guard "Pool LVM presque plein ⛔" "Nettoyage automatique de pve/data : $before % → ${p:-?} %. Ça ne suffit pas : libère de la place dans une VM ou agrandis le pool."
  else
    alert pool-guard "Pool LVM nettoyé 🧹" "pve/data était à $before % : nettoyage automatique, il est à $p %."
  fi
fi

# ——— 2. Disque du LXC Mandrix ———
if is_running "$CT"; then
  c=$(ct_pct "$CT")
  if [ -n "$c" ] && [ "$c" -ge "$GUARD_CT_PCT" ]; then
    before=$c
    docker_clean
    light_clean "$CT"
    pct fstrim "$CT" --ignore-mountpoints 1 >/dev/null 2>&1 || true
    c=$(ct_pct "$CT")
    log "disque du LXC $CT : $before % → ${c:-?} %"
    if [ "${c:-100}" -ge "$GUARD_CT_PCT" ]; then
      alert ct-guard "Disque de Mandrix presque plein ⛔" "Nettoyage automatique du LXC $CT : $before % → ${c:-?} %. Il faut agrandir son disque (pct resize)."
    else
      alert ct-guard "Disque de Mandrix nettoyé 🧹" "Le disque du LXC $CT était à $before % : nettoyage automatique, il est à $c %."
    fi
  fi
fi

# ——— 3. Partage NAS de Mandrix (sauvegardes) ———
# NAS endormi exprès ou éteint : on n'y touche pas (un df sur son montage NFS « hard » resterait bloqué).
if [ ! -e "$NAS_SLEEP_FLAG" ] && ping -c 1 -W 2 "$NAS_IP" >/dev/null 2>&1 && timeout 15 stat "$NAS_MOUNT" >/dev/null 2>&1; then
  free_gb() { timeout 15 df -Pk "$NAS_MOUNT" 2>/dev/null | awk 'NR==2 {print int($4 / 1048576)}'; }
  g=$(free_gb)
  if [ -n "$g" ] && [ "$g" -lt "$GUARD_NAS_MIN_FREE_GB" ] && is_running "$CT"; then
    before=$g
    # Suppression depuis le LXC avec l'uid du NAS : root est écrasé par le partage NFS (root_squash).
    removed=$(pct exec "$CT" -- setpriv --reuid="$NAS_UID" --regid="$NAS_UID" --clear-groups -- \
      env DIR="$CT_BACKUPS" KEEP="$BACKUP_MIN_KEEP" LIMIT_KB=$(( GUARD_NAS_MIN_FREE_GB * 1048576 )) sh -c '
        avail() { timeout 15 df -Pk "$DIR" 2>/dev/null | awk "NR==2 {print \$4}"; }
        n=0
        while [ "$(avail)" -lt "$LIMIT_KB" ] 2>/dev/null && [ "$(ls -1 "$DIR"/mandrix-*.dump 2>/dev/null | wc -l)" -gt "$KEEP" ]; do
          old=$(ls -1 "$DIR"/mandrix-*.dump | sort | head -n 1)
          case "$old" in "$DIR"/mandrix-*.dump) rm -f -- "$old" || break; n=$((n + 1)) ;; *) break ;; esac
        done
        echo "$n"' 2>/dev/null)
    g=$(free_gb)
    log "NAS à $before Go libres : ${removed:-0} sauvegarde(s) ancienne(s) supprimée(s), maintenant ${g:-?} Go libres"
    if [ "${g:-0}" -lt "$GUARD_NAS_MIN_FREE_GB" ]; then
      alert nas-guard "NAS presque plein ⛔" "Plus que ${g:-?} Go libres sur le NAS (${removed:-0} vieille(s) sauvegarde(s) supprimée(s)). Mandrix refusera les envois sous 2 Go : libère de la place sur le NAS."
    else
      alert nas-guard "NAS nettoyé 🧹" "Le NAS n'avait plus que $before Go libres : ${removed:-0} vieille(s) sauvegarde(s) de Mandrix supprimée(s), il en a $g."
    fi
  fi
fi
exit 0
