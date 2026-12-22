import { describe, expect, it, vi } from "vitest";
import { ApiError, ApiResponseError, ApiTransportError, ClientConfigError } from "./api.js";
import { createMonitoringApi } from "./monitoring-api.js";
import recorded from "./fixtures/monitoring.json" with { type: "json" };

const SITE = "00000000-0000-4000-8000-000000000001";
const RUN = "00000000-0000-4000-8000-000000000011";
const CHANNEL = "00000000-0000-4000-8000-000000000027";
const TOKEN = `iar_mon_${"T".repeat(43)}`;
const access = { siteId: SITE, token: TOKEN };

const answer = ({ status, body }: { status: number; body: unknown }): Response =>
  new Response(body === null ? null : JSON.stringify(body), { status });

const setup = (recording: { status: number; body: unknown }, baseUrl?: string) => {
  const fetch = vi.fn(async (_url: unknown, _init?: RequestInit): Promise<Response> => answer(recording));
  const api = createMonitoringApi({ fetch, baseUrl });
  const sent = () => {
    const [url, init] = fetch.mock.calls[0]!;
    return {
      method: init?.method ?? "GET",
      path: String(url).replace("https://isagentready.com/api/v1/monitoring/sites", ""),
      authorization: new Headers(init?.headers).get("authorization"),
      redirect: init?.redirect,
      body: init?.body === undefined ? undefined : (JSON.parse(String(init.body)) as unknown),
    };
  };
  return { api, fetch, sent };
};

const errorOf = async (run: Promise<unknown>): Promise<unknown> =>
  run.then(
    () => expect.fail("The call did not fail"),
    (error: unknown) => error
  );

describe("monitoring reads", () => {
  it("reads the site with the token in the header and refuses a redirect", async () => {
    const { api, sent } = setup(recorded.site_channels);
    expect(await api.getSite(access)).toEqual(recorded.site_channels.body);
    expect(sent()).toEqual({
      method: "GET",
      path: `/${SITE}`,
      authorization: `Bearer ${TOKEN}`,
      redirect: "error",
      body: undefined,
    });
  });

  it("reads the policy, the history with its cursor, and one run", async () => {
    const policy = setup(recorded.policy);
    expect(await policy.api.getPolicy(access)).toEqual(recorded.policy.body);
    expect(policy.sent().path).toBe(`/${SITE}/policy`);

    const history = setup(recorded.history);
    expect(await history.api.listRuns(access, { limit: 5, before: RUN })).toEqual(recorded.history.body);
    expect(history.sent().path).toBe(`/${SITE}/history?limit=5&before=${RUN}`);

    const diff = setup(recorded.diff);
    expect(await diff.api.getRunDiff(access, RUN)).toEqual(recorded.diff.body);
    expect(diff.sent().path).toBe(`/${SITE}/runs/${RUN}/diff`);
  });

  it.each([
    ["passed", recorded.status_passed],
    ["passed", recorded.status_newer],
    ["pending", recorded.status_pending],
    ["failed", recorded.status_failed],
    ["scan_failed", recorded.status_broken],
  ])("gives the state %s for the HTTP status of the answer", async (state, recording) => {
    expect(await setup(recording).api.getStatus(access)).toEqual({ state, ...recording.body });
  });

  it("does not read a 503 or a 412 without a run as a result of the check", async () => {
    for (const status of [412, 503]) {
      const { api } = setup({ status, body: { error: "monitoring_unavailable", message: "Not available" } });
      const error = await errorOf(api.getStatus(access));
      expect(error).toBeInstanceOf(ApiError);
      expect(error).toMatchObject({ status, message: "Not available", code: "monitoring_unavailable" });
    }
  });

  it("does not pass a 200 that is not a monitoring answer", async () => {
    for (const body of [{}, [], { state: "passed" }, { runs: [{}] }]) {
      const calls = [
        setup({ status: 200, body }).api.getStatus(access),
        setup({ status: 200, body }).api.getSite(access),
        setup({ status: 200, body }).api.getPolicy(access),
        setup({ status: 200, body }).api.listRuns(access),
      ];
      for (const call of calls) expect(await errorOf(call)).toBeInstanceOf(ApiResponseError);
    }
  });

  it("gives the 404 of a wrong token and of a site without a run", async () => {
    expect(await errorOf(setup(recorded.wrong_token).api.getSite(access))).toMatchObject({ status: 404 });
    expect(await errorOf(setup(recorded.status_norun).api.getStatus(access))).toMatchObject({ status: 404 });
  });
});

describe("monitoring changes", () => {
  it("creates a site without a token", async () => {
    const { api, sent } = setup(recorded.created);
    expect(await api.createSite({ url: "https://claim.example.com", locale: "nl" })).toEqual(recorded.created.body);
    expect(sent()).toMatchObject({
      method: "POST",
      path: "",
      authorization: null,
      redirect: "error",
      body: { url: "https://claim.example.com", locale: "nl" },
    });
  });

  it("gives the code of a conflict and the details of a refused request", async () => {
    const conflict = await errorOf(setup(recorded.created_again).api.createSite({ url: "https://claim.example.com" }));
    expect(conflict).toMatchObject({ status: 409, code: "claim_pending" });

    const input = {
      request_id: RUN,
      schema_version: "1" as const,
      profile: "stable_core" as const,
      baseline_scan_id: RUN,
      required_checks: [{ id: "ia.robots-txt", minimum_status: "pass" as const }],
    };
    expect(await errorOf(setup(recorded.policy_refused).api.createPolicy(access, input))).toMatchObject({
      status: 422,
      details: "required_checks is not a stable checkpoint",
    });
    const channel = { request_id: RUN, kind: "webhook" as const, target: "http://hooks.example.net/in" };
    expect(await errorOf(setup(recorded.channel_refused).api.createChannel(access, channel))).toMatchObject({
      status: 422,
      details: '[target: {"must use HTTPS", []}]',
    });
  });

  it("sends each change to its route", async () => {
    const update = setup(recorded.paused);
    expect(await update.api.updateSite(access, { status: "paused" })).toEqual(recorded.paused.body);
    expect(update.sent()).toMatchObject({ method: "PATCH", path: `/${SITE}`, body: { status: "paused" } });

    const verify = setup(recorded.verify);
    expect(await verify.api.verifyOwnership(access)).toEqual({ status: "verification_queued" });
    expect(verify.sent()).toMatchObject({ method: "POST", path: `/${SITE}/verify` });

    const recover = setup(recorded.recover);
    expect(await recover.api.recoverSite(SITE)).toEqual({ status: "recovery_requested" });
    expect(recover.sent()).toMatchObject({ method: "POST", path: `/${SITE}/recovery`, authorization: null });

    const rotate = setup(recorded.rotated);
    expect(await rotate.api.rotateChannelSecret(access, CHANNEL)).toEqual(recorded.rotated.body);
    expect(rotate.sent()).toMatchObject({ method: "POST", path: `/${SITE}/channels/${CHANNEL}/rotate-secret` });
  });

  it("deletes with an empty 204 answer", async () => {
    const channel = setup(recorded.channel_deleted);
    expect(await channel.api.deleteChannel(access, CHANNEL)).toBeUndefined();
    expect(channel.sent()).toMatchObject({ method: "DELETE", path: `/${SITE}/channels/${CHANNEL}` });

    const site = setup({ status: 204, body: null });
    expect(await site.api.deleteSite(access)).toBeUndefined();
    expect(site.sent()).toMatchObject({ method: "DELETE", path: `/${SITE}` });

    // Another 2xx is not the proof of a delete.
    expect(await errorOf(setup({ status: 200, body: {} }).api.deleteSite(access))).toBeInstanceOf(ApiResponseError);
  });
});

describe("the token of a monitoring call", () => {
  it("refuses a bad token or site ID before a request, without the value in the message", async () => {
    const { api, fetch } = setup(recorded.site);
    for (const bad of [
      { siteId: SITE, token: "secret\nvalue" },
      { siteId: SITE, token: "" },
      { siteId: TOKEN, token: TOKEN },
      { siteId: "../rankings", token: TOKEN },
    ]) {
      const error = await errorOf(api.getSite(bad));
      expect(error).toMatchObject({ name: "ValidationError" });
      expect(String(error)).not.toMatch(/secret|iar_mon_T|rankings/);
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it("does not use plain HTTP to another machine", async () => {
    expect(() => createMonitoringApi({ baseUrl: "http://api.example" })).toThrow(ClientConfigError);
    for (const baseUrl of ["http://localhost:4000", "http://127.0.0.1:4000", "http://[::1]:4000"]) {
      expect(await setup(recorded.site, baseUrl).api.getSite(access)).toEqual(recorded.site.body);
    }
  });

  it("removes the token from the error of the transport", async () => {
    const fetch = vi.fn(async (): Promise<Response> => Promise.reject(new Error(`bad header Bearer ${TOKEN}`)));
    const error = await errorOf(createMonitoringApi({ fetch }).getSite(access));
    expect(error).toBeInstanceOf(ApiTransportError);
    expect(String(error)).not.toContain(TOKEN);
  });
});
