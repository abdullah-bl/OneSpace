// plans/23 step 3: the app's thin client for runner sessions (callSession) against the real runner
// (../sandbox-runner, started by tests/sandbox.ts). Step 4 puts it behind run_analysis; here only the
// client: a variable kept between runs, a file sent once and then named by its hash, and what happens
// when the session doesn't have a file. Skipped without Docker or the image.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { callSession, SessionFilesMissing } from "../onebase/lib/sandboxClient";
import { forgetSandboxStatus, sandboxStatus } from "../onebase/lib/sandboxHealth";
import { sandboxAvailable, startRunner, type Runner } from "./sandbox";

const docker = await sandboxAvailable();
let runner: Runner | undefined;
const saved = { url: process.env.SANDBOX_URL, secret: process.env.SANDBOX_SECRET };

beforeAll(async () => {
  if (docker) runner = await startRunner();
});
afterAll(async () => {
  await runner?.stop();
  for (const [k, v] of [["SANDBOX_URL", saved.url], ["SANDBOX_SECRET", saved.secret]] as const) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  forgetSandboxStatus();
});

describe.skipIf(!docker)("callSession against the runner", () => {
  test(
    "the runner and image have sessions; a variable and a file stay between runs",
    async () => {
      forgetSandboxStatus();
      expect(await sandboxStatus({ fresh: true })).toMatchObject({ sessions: true, old: [] });
      const key = new Bun.CryptoHasher("sha256").update(`ws:chat:person:${crypto.randomUUID()}`).digest("hex");
      const csv = Buffer.from("name,score\nسارة,90\nأحمد,80\n").toString("base64");
      const first = await callSession(key, { code: "import pandas as pd\ndf = pd.read_csv('/input/grades.csv')\nprint(len(df))", files: [{ name: "grades.csv", b64: csv }], limits: {} });
      expect(first).toMatchObject({ ok: true, session: "new", stdout: "2\n", received: ["grades.csv"] });
      const sha = first.inputs[0]!.sha256;
      const second = await callSession(key, { code: "print(df['score'].mean())", files: [{ name: "grades.csv", sha256: sha }], limits: {} });
      expect(second).toMatchObject({ ok: true, session: "continued", stdout: "85.0\n", received: [] });
      // Another key (another chat or person) has none of it, and must send the file's data.
      const other = new Bun.CryptoHasher("sha256").update(`ws:chat:other:${crypto.randomUUID()}`).digest("hex");
      const err = await callSession(other, { code: "print(1)", files: [{ name: "grades.csv", sha256: sha }], limits: {} }).catch((e) => e);
      expect(err).toBeInstanceOf(SessionFilesMissing);
      expect(err).toMatchObject({ missing: ["grades.csv"], session: "new" });
      const resent = await callSession(other, { code: "print('df' in globals(), open('/input/grades.csv').read().count('\\n'))", files: [{ name: "grades.csv", b64: csv }], limits: {} });
      expect(resent).toMatchObject({ ok: true, session: "new", stdout: "False 3\n" });
    },
    90_000,
  );
});
