"""The app's own model and sandbox, read at run time (never printed, never written anywhere):
- the main role from «مزوّدو النماذج» (aiSettings.ai → aiProviders), read-only from the app's DB;
- the sandbox runner's URL and secret from the app's env file.
Override with BASE_URL / API_KEY / MODEL, SANDBOX_URL / SANDBOX_SECRET / SANDBOX_ENV."""
import json, os, sqlite3

APP = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "app")
DB = os.environ.get("ONEBASE_DB", os.path.join(APP, "onebase_data", "db.sqlite"))
# The live app's data lives in the main checkout; a worktree has none.
if not os.path.exists(DB):
    DB = os.path.expanduser("~/one-space/app/onebase_data/db.sqlite")


def main_role():
    """(baseUrl, apiKey, model, providerName) of the app's main role."""
    if os.environ.get("BASE_URL") and os.environ.get("MODEL"):
        return os.environ["BASE_URL"].rstrip("/"), os.environ.get("API_KEY", ""), os.environ["MODEL"], "env"
    con = sqlite3.connect(f"file:{DB}?mode=ro", uri=True)
    try:
        rows = con.execute("select id, tbl, doc from documents where tbl in ('aiSettings','aiProviders')").fetchall()
    finally:
        con.close()
    settings = [json.loads(d) for _, t, d in rows if t == "aiSettings"]
    roles = next(s["value"] for s in settings if isinstance(s.get("value"), dict) and "main" in s["value"])
    main = roles["main"]
    prov = next(json.loads(d) for i, t, d in rows if t == "aiProviders" and i == main["providerId"])
    return prov["baseUrl"].rstrip("/"), prov.get("apiKey") or "", main["model"], prov["name"]


def sandbox():
    """(url, secret) of the sandbox runner."""
    url = os.environ.get("SANDBOX_URL", "http://127.0.0.1:8787").rstrip("/")
    secret = os.environ.get("SANDBOX_SECRET")
    if not secret:
        env = os.environ.get("SANDBOX_ENV", os.path.expanduser("~/one-space/app/.env.demo"))
        for line in open(env):
            if line.startswith("SANDBOX_SECRET="):
                secret = line.split("=", 1)[1].strip().strip('"').strip("'")
    return url, secret
