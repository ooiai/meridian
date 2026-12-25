set -eu
[[ $(uname -s) == Linux ]]
for tool in curl openssl sha256sum loginctl; do command -v "$tool" >/dev/null; done
docker compose version >/dev/null && docker ps >/dev/null || exit 12
systemctl --user show-environment >/dev/null || exit 13
case $(uname -m) in
    x86_64) exit 10 ;;
    aarch64|arm64) exit 11 ;;
    *) exit 14 ;;
esac
