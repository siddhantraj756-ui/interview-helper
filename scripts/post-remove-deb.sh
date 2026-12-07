#!/bin/sh
# Debian calls postrm for both package removal and upgrades. Keep user data
# during upgrades, but remove OpenCluely's per-user settings and caches when
# the package is actually removed or purged.

case "${1:-}" in
  remove|purge)
    getent passwd | while IFS=: read -r _ _ _ _ _ user_home _; do
      case "$user_home" in
        /*) ;;
        *) continue ;;
      esac
      [ -d "$user_home" ] || continue
      rm -rf -- \
        "$user_home/.config/opencluely" \
        "$user_home/.config/OpenCluely" \
        "$user_home/.cache/opencluely" \
        "$user_home/.cache/OpenCluely" \
        "$user_home/.local/share/opencluely" \
        "$user_home/.local/share/OpenCluely"
    done
    ;;
esac

exit 0
