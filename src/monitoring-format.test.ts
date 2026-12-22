import { describe, expect, it } from "vitest";
import {
  formatCreatedSite,
  formatMonitoringHistory,
  formatMonitoringPolicy,
  formatMonitoringSite,
  formatMonitoringStatus,
  formatRunDiff,
  formatSavedChannel,
} from "./monitoring-format.js";
import type { MonitoringHistory, MonitoringPolicy, MonitoringSite, MonitoringStatus } from "./monitoring-api.js";
import recorded from "./fixtures/monitoring.json" with { type: "json" };

const plain = (text: string): string => text.replace(/\x1b\[[0-9;]*m/g, "");
const site = recorded.site_channels.body as MonitoringSite;
const policy = recorded.policy.body as MonitoringPolicy;
const status = (state: MonitoringStatus["state"], body: unknown): string =>
  plain(formatMonitoringStatus({ state, ...(body as Omit<MonitoringStatus, "state">) }));

describe("a monitoring site", () => {
  it("shows the schedule, the policy and the masked channels", () => {
    const text = plain(formatMonitoringSite(site));
    expect(text).toContain("passed.example.com  verified");
    expect(text).toMatch(/Schedule +weekly/);
    expect(text).toMatch(/Policy +version 2/);
    expect(text).toContain("webhook hooks.example.net  verified");
    expect(text).toContain("email o***@example.com  pending");
    expect(text).not.toContain("Run:");
  });

  it("names the next step", () => {
    const next = (change: Partial<MonitoringSite>): string => plain(formatMonitoringSite({ ...site, ...change }));
    expect(next({ status: "paused", schedule: null })).toContain("update --resume");
    expect(next({ status: "ownership_lost" })).toContain("verify-ownership");
    expect(next({ schedule: null, current_policy_version: 0 })).toContain("set-policy");
    expect(next({ schedule: null })).toContain("update --schedule");
  });
});

it("shows a policy with its exceptions, and warns for a policy that never fails", () => {
  const exceptions = [{ checkpoint_id: "1.1", reason: "Migration", expires_at: "2027-02-01T00:00:00Z" }];
  const text = plain(formatMonitoringPolicy({ ...policy, exceptions }));
  expect(text).toContain("1.1  at least pass");
  expect(text).toContain("1.1  until 2027-02-01T00:00:00Z  Migration");
  expect(plain(formatMonitoringPolicy({ ...policy, required_checks: [] }))).toContain("never fails");
});

describe("a monitoring status", () => {
  it("shows the failed check and the score change", () => {
    const text = status("failed", recorded.status_failed.body);
    expect(text).toContain("Failed");
    expect(text).toContain("1.1  fail, needs pass");
    expect(text).toMatch(/Current +71\/100 \(2027-01\) +-13/);
    expect(text).toContain("1.3  partial to pass");
  });

  it("shows a missing score as no score, not as 0", () => {
    const text = status("scan_failed", recorded.status_broken.body);
    expect(text).toMatch(/Current +no score/);
    expect(text).toContain("score_unavailable");
  });

  it("shows a pending run without a result, and a new methodology", () => {
    expect(status("pending", recorded.status_pending.body)).toContain("Pending");
    const newer = status("passed", recorded.status_newer.body);
    expect(newer).toContain("New methodology 2027-06");
    expect(newer).toContain("not comparable");
  });

  it("shows an accepted violation with its exception", () => {
    const violations = [
      { ...recorded.status_failed.body.violations[0], excepted: true, exception_expires_at: "2027-02-01T00:00:00Z" },
    ];
    expect(status("passed", { ...recorded.status_failed.body, violations })).toContain(
      "exception until 2027-02-01T00:00:00Z"
    );
  });
});

it("shows the runs and one run", () => {
  const history = plain(formatMonitoringHistory(recorded.history.body as MonitoringHistory));
  expect(history).toMatch(/failure +71 /);
  expect(history).toMatch(/success +88 /);
  expect(plain(formatMonitoringHistory({ runs: [] }))).toContain("No runs");
  expect(plain(formatRunDiff(recorded.diff.body as never))).toContain("1.1  pass to fail");
  expect(plain(formatRunDiff({}))).toContain("no comparison");
});

it("shows where the token and the secret are", () => {
  const { management_token: _token, ...claim } = recorded.created.body;
  const created = plain(formatCreatedSite({ ...claim, site: claim.site as unknown as MonitoringSite, token_file: "./t" }));
  expect(created).toContain(claim.proof_url);
  expect(created).toContain(claim.challenge);
  expect(created).toMatch(/Token file +\.\/t/);
  const channel = site.channels[1]!;
  expect(plain(formatSavedChannel({ channel }))).toContain("must confirm");
  expect(plain(formatSavedChannel({ channel: { ...channel, kind: "webhook" } }))).toMatch(/2xx.*rotate-secret/s);
  expect(plain(formatSavedChannel({ channel, secret_file: "./s" }))).toMatch(/Secret file +\.\/s/);
});
