import { describe, it, expect } from "vitest";
import {
  createGroup,
  addMember,
  currentRound,
  recipientOf,
  payoutAmount,
  markContribution,
  allContributed,
  completePayout,
  isFinished,
} from "../src/domain";
import { createIdentity, validatePayAddress } from "../src/identity";
import { LocalSimulationAdapter, HeliaxBackendAdapter } from "../src/payment";

describe("ArisanShield flow", () => {
  it("creates real SDK Pay Addresses and validates them", () => {
    const id = createIdentity("Sari");
    expect(id.payAddress).toHaveLength(184);
    expect(validatePayAddress(id.payAddress)).toBe(true);
    const corrupted =
      id.payAddress.slice(0, 50) +
      (id.payAddress[50] === "A" ? "B" : "A") +
      id.payAddress.slice(51);
    expect(validatePayAddress(corrupted)).toBe(false);
    expect(validatePayAddress("not-an-address")).toBe(false);
  });

  it("runs group -> members -> contributions -> payout turns to completion", async () => {
    const group = createGroup({
      name: "Arisan Test",
      contributionUsdt: 25,
      memberTarget: 3,
      schedule: "Every Friday",
    });
    const names = ["Sari", "Dewi", "Rina"];
    for (const name of names) {
      const id = createIdentity(name);
      addMember(group, { name, payAddress: id.payAddress, localDemo: true });
    }
    expect(group.rounds).toHaveLength(3);
    expect(payoutAmount(group)).toBe(75);

    const adapter = new LocalSimulationAdapter();
    for (let r = 0; r < 3; r++) {
      const round = currentRound(group)!;
      const recipient = recipientOf(group, round);
      expect(recipient.name).toBe(names[r]); // payout order = join order
      expect(() => completePayout(group, "sim:early")).toThrow(/Not everyone/);

      for (const member of group.members) {
        const receipt = await adapter.contribute({
          fromName: member.name,
          toName: recipient.name,
          toPayAddress: recipient.payAddress,
          amountUsdt: group.contributionUsdt,
        });
        expect(receipt.simulated).toBe(true);
        expect(receipt.ref).toMatch(/^sim:/);
        expect(receipt.payloadBytes).toBeGreaterThan(100); // real SDK resource
        markContribution(group, member.id, "contributed");
      }
      expect(allContributed(round)).toBe(true);
      completePayout(group, `sim:payout-round-${round.index}`);
    }
    expect(isFinished(group)).toBe(true);
    expect(group.history.some((h) => h.kind === "payout")).toBe(true);
  });

  it("rejects duplicate Pay Addresses and over-full groups", () => {
    const group = createGroup({
      name: "Small",
      contributionUsdt: 10,
      memberTarget: 2,
      schedule: "Monthly",
    });
    const a = createIdentity("A");
    addMember(group, { name: "A", payAddress: a.payAddress, localDemo: true });
    expect(() =>
      addMember(group, { name: "A2", payAddress: a.payAddress, localDemo: true }),
    ).toThrow(/already in the group/);
    const b = createIdentity("B");
    addMember(group, { name: "B", payAddress: b.payAddress, localDemo: true });
    const c = createIdentity("C");
    expect(() =>
      addMember(group, { name: "C", payAddress: c.payAddress, localDemo: true }),
    ).toThrow(/full/);
  });

  it("Heliax adapter refuses a live contribution without the sender keyring", async () => {
    const adapter = new HeliaxBackendAdapter();
    const id = createIdentity("Sari");
    await expect(
      adapter.contribute({
        fromName: "Dewi",
        toName: "Sari",
        toPayAddress: id.payAddress,
        amountUsdt: 25,
      }),
    ).rejects.toThrow(/own keyring/);
  });

  it("simulation uses BSC USDT 18 decimals", async () => {
    const adapter = new LocalSimulationAdapter();
    const id = createIdentity("Sari");
    const receipt = await adapter.contribute({
      fromName: "Dewi",
      toName: "Sari",
      toPayAddress: id.payAddress,
      amountUsdt: 2.5,
    });
    expect(receipt.quantityBaseUnits).toBe(25n * 10n ** 17n);
  });
});
