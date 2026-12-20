#!/bin/sh
# No daemon or live credentials required. Exercise the real Makefile in an empty directory.
set -eu
umask 077
sandbox=$(mktemp -d)
trap 'rm -rf -- "$sandbox"' EXIT
mkdir "$sandbox/backend" "$sandbox/deploy"
cp Makefile "$sandbox/"
cp backend/config.example.yml backend/config.production.example.yml "$sandbox/backend/"
cp deploy/docker.sh deploy/config_init.py "$sandbox/deploy/"
cd "$sandbox"
export MERIDIAN_CONFIG_DIR="$sandbox/external"
make config-init config-prod-init
test "$(/usr/bin/python3 deploy/config_init.py --local-password | wc -c)" -eq 65
! grep -q url_file backend/config.yml
test ! -e .lab
cmp external/config.yml backend/config.production.example.yml
test "$(wc -c <external/master.key)" -eq 65
for file in backend/config.yml external/config.yml external/master.key external/admin.secret; do
    test "$(stat -c %a "$file")" = 600
done
printf '\n# local override\n' >>backend/config.yml
sha256sum backend/config.yml external/* >before
make config-init
if make config-prod-init >/dev/null 2>&1; then exit 1; fi
sha256sum -c before
services() { /usr/bin/python3 deploy/config_init.py --services; }
test "$(services)" = "$(printf 'meridian-local-pg\nmeridian-local-redis')"
sed -i 's/127.0.0.1:35471/host.docker.internal:5432/' backend/config.yml
test "$(services)" = meridian-local-redis
sed -i 's/127.0.0.1:35472/host.docker.internal:6379/' backend/config.yml
test -z "$(services)"
sed -i 's/host.docker.internal:5432/meridian-local-pg:5432/' backend/config.yml
test "$(services)" = meridian-local-pg
sed -i 's/meridian-local-pg:5432/db:5432/;s/host.docker.internal:6379/cache:6379/' backend/config.yml
test -z "$(services)"
sed -i 's/local-test/production/' backend/config.yml
if services >/dev/null 2>&1; then exit 1; fi
: >backend/config.yml
if make config-init >/dev/null 2>&1; then exit 1; fi
test ! -s backend/config.yml
