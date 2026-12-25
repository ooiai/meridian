FROM redis:7-alpine
RUN apk add --no-cache openssh-server openssh-keygen \
 && adduser -D -s /bin/sh fixture && passwd -d fixture \
 && mkdir -p /run/sshd
ENTRYPOINT ["/bin/sh", "-ec", "cp /fixture/authorized_keys /etc/ssh/fixture.pub && exec /usr/sbin/sshd -D -e -f /fixture/sshd_config"]
