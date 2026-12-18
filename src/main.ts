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
import { createIdentity, validatePayAddress } from "./identity";
import { paymentAdapter } from "./payment";

const app = document.getElementById("app")!;

let group: ArisanGroup | undefined;
let myPayAddress = "";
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
  for (const name of ["Sari (you)", "Dewi", "Rina", "Maya"]) {
    const id = createIdentity(name);
    if (name.includes("(you)")) myPayAddress = id.payAddress;
    addMember(group, { name, payAddress: id.payAddress, localDemo: true });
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
      <span class="badge sim">SIMULATION MODE — no onchain transfer yet</span>
    </header>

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
      (“Onchain Privacy Made Easy”). Identity and transfer resources use the
      real Anoma App SDK locally. Shielded settlement on BSC activates once
      Heliax grants backend access — the published SDK ships no
      backend/indexer client and chain config comes from the backend, so
      until then every transfer here is an honestly-labelled simulation.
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
    myPayAddress = createIdentity("You").payAddress;
    error = "";
    render();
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
      addMember(group!, { name, payAddress: id.payAddress, localDemo: true });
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
        const receipt = await paymentAdapter.contribute({
          fromName: member.name,
          toName: recipient.name,
          toPayAddress: recipient.payAddress,
          amountUsdt: group!.contributionUsdt,
        });
        markContribution(group!, member.id, "contributed");
        lastReceipt = `${member.name} → ${recipient.name}: ${receipt.detail} Ref ${receipt.ref} (SIMULATION).`;
        error = "";
        render();
      } catch (e) { fail(e); }
    });
  });
  document.getElementById("btn-payout")?.addEventListener("click", () => {
    try {
      const round = currentRound(group!)!;
      completePayout(group!, `sim:payout-round-${round.index}`);
      lastReceipt = `Round ${round.index} complete (SIMULATION).`;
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
