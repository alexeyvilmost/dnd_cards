#!/bin/sh
set -eu

PORT="${PORT:-3000}"
export PORT

echo ">>> dnd-cards frontend: PORT=${PORT}"

/write-build-info.sh

# The same UI image serves installations with and without the campaigns API.
# A release can discover an explicitly enabled companion on its private network.
# An explicit 0 always disables discovery. Never interpolate arbitrary env in HTML.
campaigns=0
if [ "${CAMPAIGNS_ENABLED:-0}" = 1 ]; then campaigns=1; fi
if [ -z "${CAMPAIGNS_ENABLED+x}" ]; then
  case "${RELEASE_ID:-}" in candidate-*) campaigns=detect ;; esac
fi
index=/usr/share/nginx/html/index.html
sed -i -E "s/data-campaigns=\"(0|1|detect)\"/data-campaigns=\"$campaigns\"/" "$index"
grep -q "data-campaigns=\"$campaigns\"" "$index"

rm -f /etc/nginx/conf.d/default.conf

envsubst '${PORT}' < /etc/nginx/templates/app.conf.template > /etc/nginx/conf.d/app.conf

nginx -t
echo ">>> dnd-cards frontend: nginx config OK, starting..."
exec nginx -g 'daemon off;'
