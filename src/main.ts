import "./style.css";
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
  type ArisanGroup,
} from "./domain";
import { createIdentity, validatePayAddress, type LocalIdentity } from "./identity";
import { paymentAdapter } from "./payment";
import { connectInjectedWallet, type EvmWallet } from "./permit2";
import { formatUnits, type Address } from "viem";

const app = document.getElementById("app")!;

let group: ArisanGroup | undefined;
let myIdentity: LocalIdentity | undefined;
let myPayAddress = "";
/** In-memory keyrings for locally generated (demo) members, by member id. */
const memberKeyrings = new Map<string, LocalIdentity["keyring"]>();
let wallet: EvmWallet | undefined;
let shieldedBalanceText = "";
let error = "";
let lastReceipt = "";

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

function seedDemo(): void {
  group = createGroup({
    name: "Arisan Ibu-Ibu RT 05",
    contributionUsdt: 25,
    memberTarget: 4,
    schedule: "Every Friday",
  });
  memberKeyrings.clear();
  for (const name of ["Sari (you)", "Dewi", "Rina", "Maya"]) {
    const id = createIdentity(name);
    if (name.includes("(you)")) {
      myIdentity = id;
      myPayAddress = id.payAddress;
    }
    const member = addMember(group, { name, payAddress: id.payAddress, localDemo: true });
    memberKeyrings.set(member.id, id.keyring);
  }
  error = "";
  lastReceipt = "";
  render();
}

function render(): void {
  const round = group ? currentRound(group) : undefined;
  const recipient = group && round ? recipientOf(group, round) : undefined;
  const ready = round ? allContributed(round) : false;

  app.innerHTML = `
  <div class="wrap">
    <header>
      <div>
        <h1>Arisan<span class="shield">Shield</span></h1>
        <p class="tagline">Private rotating savings groups, powered by AnomaPay.
        Members contribute shielded USDT on BNB Chain directly to whoever's
        payout turn it is — amounts and counterparties stay inside the
        shielded pool, while the group still sees who has contributed.</p>
      </div>
      <span class="badge ${paymentAdapter.status === "live" ? "" : "sim"}">${
        paymentAdapter.status === "live"
          ? "LIVE — AnomaPay backend connected (BSC + USDT)"
          : paymentAdapter.status === "simulation"
            ? "SIMULATION MODE — backend unreachable from here"
            : "Checking AnomaPay backend…"
      }</span>
    </header>
    <p class="hint">${esc(paymentAdapter.statusDetail)}</p>

    <div class="grid">
      <section class="card">
        <h2>1 · Your AnomaPay identity</h2>
        <p class="hint">A real keyring + Pay Address generated locally by the
        official <b>@anomaorg/anoma-app-sdk</b>. Nothing leaves this browser.</p>
        ${myPayAddress
          ? `<div class="mono">${esc(myPayAddress)}</div>
             <p class="hint">${myPayAddress.length} characters · valid AnomaPay address</p>`
          : `<button id="btn-identity">Generate my Pay Address</button>`}
        <h2 style="margin-top:22px">2 · Create a group</h2>
        <label>Group name</label>
        <input id="g-name" value="Arisan Ibu-Ibu RT 05" />
        <div class="row">
          <div><label>Contribution (USDT / round)</label>
          <input id="g-amount" type="number" value="25" min="1" /></div>
          <div><label>Members</label>
          <input id="g-members" type="number" value="4" min="2" max="20" /></div>
        </div>
        <label>Schedule</label>
        <input id="g-schedule" value="Every Friday" />
        <button id="btn-create">Create group</button>
        <button id="btn-demo" class="secondary">Load demo group</button>
        <div class="error">${esc(error)}</div>
      </section>

      <section class="card">
        <h2>3 · Invite members</h2>
        <p class="hint">Members join with their AnomaPay Pay Address — no wallet
        address is ever shown to the group or the public.</p>
        <label>Member name</label>
        <input id="m-name" placeholder="e.g. Dewi" />
        <label>Pay Address</label>
        <input id="m-address" placeholder="Paste a 184-character Pay Address" />
        <button id="btn-add" ${group ? "" : "disabled"}>Add member</button>
        <button id="btn-add-demo" class="secondary" ${group ? "" : "disabled"}>Add demo member</button>
        ${group ? `<p class="hint" style="margin-top:14px">${group.members.length}/${group.memberTarget} members joined.
        ${group.rounds.length ? "Rounds are live." : "Rounds start when the group is full."}</p>` : ""}
      </section>
    </div>

    <section class="card" style="margin-top:18px">
      <h2>4 · Shielded wallet (mint · transfer · withdraw)</h2>
      <p class="hint">Real AnomaPay cycle on BSC: mint USDT from your EVM wallet
      into the shielded pool (Permit2 signature, exact-amount approval), transfer
      shielded to any Pay Address, or withdraw back to your wallet. Amounts are
      USDT on <b>BNB Chain (chainId 56)</b>. ${paymentAdapter.status === "live"
        ? "Backend is live from your region."
        : "Disabled until the backend is reachable from your region — simulation above still works."}</p>
      <button id="btn-wallet" class="secondary">${wallet ? `Wallet: ${esc(wallet.address.slice(0, 10))}…` : "Connect EVM wallet"}</button>
      <button id="btn-balance" class="secondary" ${myIdentity && paymentAdapter.status === "live" ? "" : "disabled"}>Check shielded balance</button>
      ${shieldedBalanceText ? `<p class="hint">${esc(shieldedBalanceText)}</p>` : ""}
      <div class="row">
        <div><label>Amount (USDT)</label><input id="p-amount" type="number" value="2" min="0" step="0.1" /></div>
        <div><label>Transfer to Pay Address</label><input id="p-to" placeholder="184-character Pay Address" /></div>
      </div>
      <button id="btn-mint" ${wallet && myIdentity && paymentAdapter.status === "live" ? "" : "disabled"}>Mint into shielded pool</button>
      <button id="btn-transfer" class="secondary" ${myIdentity && paymentAdapter.status === "live" ? "" : "disabled"}>Shielded transfer</button>
      <button id="btn-burn" class="secondary" ${wallet && myIdentity && paymentAdapter.status === "live" ? "" : "disabled"}>Withdraw to wallet</button>
    </section>

    ${group ? `
    <section class="card" style="margin-top:18px">
      <h2>${esc(group.name)} — ${group.contributionUsdt} USDT × ${group.members.length} members · ${esc(group.schedule)}</h2>
      ${round && recipient ? `
      <div class="turn-banner">
        <b>Round ${round.index} of ${group.rounds.length}</b> — payout turn:
        <b>${esc(recipient.name)}</b> receives <b>${payoutAmount(group)} USDT</b>
        as shielded transfers from every member.
        ${isFinished(group) ? "<br><b>Group finished — everyone has had their turn. 🎉</b>" : ""}
      </div>
      <table>
        <thead><tr><th>Member</th><th>Pay Address</th><th>Round ${round.index} contribution</th><th></th></tr></thead>
        <tbody>
        ${group.members.map((m) => {
          const st = round.contributions[m.id];
          return `<tr>
            <td>${esc(m.name)} ${m.id === recipient.id ? '<span class="pill turn">payout turn</span>' : ""}</td>
            <td class="mono">${esc(m.payAddress.slice(0, 14))}…</td>
            <td><span class="pill ${st === "contributed" ? "done" : "wait"}">${st === "contributed" ? "✓ contributed" : "pending"}</span></td>
            <td>${st === "pending" && !round.payoutTxRef
              ? `<button class="small" data-contribute="${m.id}">Contribute ${group!.contributionUsdt} USDT</button>`
              : ""}</td>
          </tr>`;
        }).join("")}
        </tbody>
      </table>
      <button id="btn-payout" ${ready && !round.payoutTxRef ? "" : "disabled"}>
        Complete round ${round.index} payout → ${esc(recipient.name)}
      </button>
      ${lastReceipt ? `<p class="hint">${esc(lastReceipt)}</p>` : ""}
      ` : `<p class="hint">Waiting for members…</p>`}
    </section>

    <section class="card" style="margin-top:18px">
      <h2>Group history</h2>
      <p class="hint">Visible to members only. Onchain, the public sees just the
      shielded pool total — never who paid whom, or how much.</p>
      <div class="history">
        ${[...group.history].reverse().map((h) =>
          `<div><b>${esc(new Date(h.at).toLocaleTimeString())}</b> · ${esc(h.detail)}</div>`).join("")}
      </div>
    </section>` : ""}

    <footer>
      Built for the BNB Chain Privacy Hackathon, AnomaPay track
      (“Onchain Privacy Made Easy”). Identity uses the real Anoma App SDK
      locally; settlement talks to the public AnomaPay v2 backend + indexer
      from your browser (BSC + USDT configuration fetched at runtime, never
      hardcoded). Where the backend is region-blocked, the app falls back to
      an honestly-labelled local simulation and says so at the top.
    </footer>
  </div>`;

  wire();
}

function fail(e: unknown): void {
  error = e instanceof Error ? e.message : String(e);
  render();
}

function wire(): void {
  document.getElementById("btn-identity")?.addEventListener("click", () => {
    myIdentity = createIdentity("You");
    myPayAddress = myIdentity.payAddress;
    error = "";
    render();
  });
  document.getElementById("btn-wallet")?.addEventListener("click", async () => {
    try {
      wallet = await connectInjectedWallet();
      error = "";
      render();
    } catch (e) { fail(e); }
  });
  const proofAmount = () =>
    Number((document.getElementById("p-amount") as HTMLInputElement).value);
  document.getElementById("btn-balance")?.addEventListener("click", async () => {
    try {
      const bal = await paymentAdapter.live.shieldedBalance(myIdentity!.keyring);
      shieldedBalanceText =
        `Shielded balance: ${formatUnits(bal.quantity, bal.decimals)} USDT ` +
        `(${bal.resources} resource${bal.resources === 1 ? "" : "s"}) on BSC.`;
      error = "";
      render();
    } catch (e) { fail(e); }
  });
  document.getElementById("btn-mint")?.addEventListener("click", async () => {
    const amount = proofAmount();
    if (!confirm(`Mint ${amount} USDT on BNB Chain (chainId 56) from ${wallet!.address} into your shielded pool? This moves real funds.`)) return;
    try {
      const receipt = await paymentAdapter.live.mint(amount, myIdentity!.keyring, wallet!);
      lastReceipt = receipt.detail;
      error = "";
      render();
    } catch (e) { fail(e); }
  });
  document.getElementById("btn-transfer")?.addEventListener("click", async () => {
    const amount = proofAmount();
    const to = (document.getElementById("p-to") as HTMLInputElement).value.trim();
    if (!validatePayAddress(to)) { fail(new Error("That is not a valid AnomaPay Pay Address")); return; }
    if (!confirm(`Shielded-transfer ${amount} USDT on BNB Chain to ${to.slice(0, 14)}…? This moves real funds.`)) return;
    try {
      const receipt = await paymentAdapter.live.transfer(amount, myIdentity!.keyring, to);
      lastReceipt = receipt.detail;
      error = "";
      render();
    } catch (e) { fail(e); }
  });
  document.getElementById("btn-burn")?.addEventListener("click", async () => {
    const amount = proofAmount();
    if (!confirm(`Withdraw ${amount} USDT on BNB Chain (chainId 56) from your shielded pool to ${wallet!.address}? Backend withdrawal fee may apply.`)) return;
    try {
      const receipt = await paymentAdapter.live.burn(amount, myIdentity!.keyring, wallet!.address as Address);
      lastReceipt = receipt.detail;
      error = "";
      render();
    } catch (e) { fail(e); }
  });
  document.getElementById("btn-demo")?.addEventListener("click", seedDemo);
  document.getElementById("btn-create")?.addEventListener("click", () => {
    try {
      group = createGroup({
        name: (document.getElementById("g-name") as HTMLInputElement).value,
        contributionUsdt: Number((document.getElementById("g-amount") as HTMLInputElement).value),
        memberTarget: Number((document.getElementById("g-members") as HTMLInputElement).value),
        schedule: (document.getElementById("g-schedule") as HTMLInputElement).value,
      });
      error = "";
      lastReceipt = "";
      render();
    } catch (e) { fail(e); }
  });
  document.getElementById("btn-add")?.addEventListener("click", () => {
    try {
      const name = (document.getElementById("m-name") as HTMLInputElement).value.trim();
      const address = (document.getElementById("m-address") as HTMLInputElement).value.trim();
      if (!name) throw new Error("Member name is required");
      if (!validatePayAddress(address)) throw new Error("That is not a valid AnomaPay Pay Address");
      addMember(group!, { name, payAddress: address, localDemo: false });
      error = "";
      render();
    } catch (e) { fail(e); }
  });
  document.getElementById("btn-add-demo")?.addEventListener("click", () => {
    try {
      const name = (document.getElementById("m-name") as HTMLInputElement).value.trim()
        || `Member ${group!.members.length + 1}`;
      const id = createIdentity(name);
      const member = addMember(group!, { name, payAddress: id.payAddress, localDemo: true });
      memberKeyrings.set(member.id, id.keyring);
      error = "";
      render();
    } catch (e) { fail(e); }
  });
  document.querySelectorAll<HTMLButtonElement>("[data-contribute]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      try {
        const member = group!.members.find((m) => m.id === btn.dataset.contribute)!;
        const round = currentRound(group!)!;
        const recipient = recipientOf(group!, round);
        if (
          paymentAdapter.status === "live" &&
          !confirm(
            `${member.name} contributes ${group!.contributionUsdt} USDT on BNB Chain (chainId 56) shielded to ${recipient.name}. This moves real funds from ${member.name}'s shielded balance.`,
          )
        ) return;
        const receipt = await paymentAdapter.contribute({
          fromName: member.name,
          toName: recipient.name,
          toPayAddress: recipient.payAddress,
          amountUsdt: group!.contributionUsdt,
          senderKeyring: memberKeyrings.get(member.id),
        });
        markContribution(group!, member.id, "contributed");
        lastReceipt = `${member.name} → ${recipient.name}: ${receipt.detail} Ref ${receipt.ref}${receipt.simulated ? " (SIMULATION)" : ""}.`;
        error = "";
        render();
      } catch (e) { fail(e); }
    });
  });
  document.getElementById("btn-payout")?.addEventListener("click", () => {
    try {
      const round = currentRound(group!)!;
      const live = paymentAdapter.status === "live";
      completePayout(group!, live ? `settled:round-${round.index}` : `sim:payout-round-${round.index}`);
      lastReceipt = live
        ? `Round ${round.index} complete — contributions settled shielded on BSC.`
        : `Round ${round.index} complete (SIMULATION).`;
      error = "";
      render();
    } catch (e) { fail(e); }
  });
}

if (location.hash === "#demo") {
  seedDemo();
  // Pre-mark two contributions so the round state is visible at a glance.
  for (const m of group!.members.slice(0, 2)) {
    markContribution(group!, m.id, "contributed");
  }
  render();
} else {
  render();
}
// Probe the public backend from this browser's region; badge + proof panel
// update to live or labelled-simulation once it answers.
void paymentAdapter.init().then(() => render());
