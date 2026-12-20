"""Generate a synthetic StackLoom file without loading any application configuration."""

import base64
import os
import subprocess
import yaml
from pathlib import Path

os.umask(0o077)
lab = Path(".lab")


def basic(s):
    return base64.b64encode(base64.b64encode(s.encode())).decode()


def client(name):
    p = "stackloom_" + name + "::"
    ident = "STACKLOOM_" + name.upper()
    return dict(
        client_id=ident,
        scope=ident,
        basic_tag=basic(p + "basic"),
        basic_auth=basic(p + "auth"),
        basic_refresh_token=basic(p + "refresh_token"),
        allowed_origins=["http://127.0.0.1:" + ("8606" if name == "web" else "8607")],
    )


url = Path(os.environ["MERIDIAN_DATABASE_FILE"]).read_text().strip()
assert "@127.0.0.1:35471/meridian" in url and os.environ[
    "MERIDIAN_DEPLOYMENT"
].startswith("local-test")
db = dict(url=url.replace("/meridian", "/stackloom_test"), max_size=3)
storage = dict(
    cos_type="aliyun", aliyun_role_arn="test", aliyun_role_session_name="local"
)
for provider in ["aliyun", "minio", "rustfs"]:
    for k in [
        "accesskey_id",
        "accesskey_secret",
        "endpoint",
        "region_id",
        "bucket",
        "expiration",
        "base_url",
    ]:
        storage[provider + "_" + k] = (
            3600
            if k == "expiration"
            else "http://127.0.0.1:39999"
            if k in ["base_url", "endpoint"]
            else "test"
        )
cfg = {
    "server": dict(prefix="meridian-fixture", debug=True, host="127.0.0.1", port=36625),
    "rust-log": {"level": "info", "sql-log": False},
    "pg-database": db,
    "base-database": dict(db),
    "redis": dict(url="redis://127.0.0.1:35472/1"),
    "apalis": dict(url="redis://127.0.0.1:35472/2", concurrency=1),
    "auth": dict(enabled=True, expires_at=900, refresh_expires_at=1296000),
    "auth-clients": [client("web"), client("h5")],
    "captcha-slider": dict(enabled=False, provider="captcha_slider"),
    "ignore-urls": ["/health", "/metrics", "/join/validate"],
    "pms-ignore-urls": [
        "/signin/refresh_token",
        "/signin/account",
        "/signin/tenants",
        "/signin/recover/send_code",
        "/signin/recover/reset",
        "/signup/send_code",
        "/signup/account",
        "/signup/invite",
        "/sms/signin",
        "/email/captcha",
        "/captcha/slider",
    ],
    "email": dict(
        debug=True,
        smtp_host="localhost",
        smtp_port=587,
        from_email="demo@example.test",
        from_name="Demo",
        subject_prefix="Local",
    ),
    "sms": dict(
        debug=True,
        provider="aliyun",
        aliyun_access_key_id="test",
        aliyun_access_key_secret="test",
        aliyun_template_code="test",
        aliyun_sign_name="test",
    ),
    "aws-cos": storage,
}
with (lab / "fixture.yml").open("x") as f:
    yaml.safe_dump(cfg, f)
subprocess.run(
    [
        os.environ["MONOLITH"],
        "meridian-import",
        lab / "fixture.yml",
        lab / "fixture.json",
    ],
    check=True,
)
