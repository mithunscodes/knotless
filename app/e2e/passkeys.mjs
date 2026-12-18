// End to end in a real browser, against a local Stellar node, with real
// WebAuthn: Chrome's virtual authenticator creates the passkeys and signs
// every approval (P-256, DER, either S form), and each member wallet checks
// those signatures on chain.
//
//   make node                 # local quickstart node on :8000
//   npm run build && npm run e2e
//
// E2E_NETWORK=testnet runs it on testnet instead (through HTTPS_PROXY, if
// set). SCREENSHOTS=dir saves a screenshot after each stage.
import fs from "node:fs";
import path from "node:path";
import puppeteer from "puppeteer";
import { preview } from "vite";

const APP = path.resolve(import.meta.dirname, "..");
const NETWORK = process.env.E2E_NETWORK === "testnet" ? "testnet" : "local";
const PROXY = process.env.HTTPS_PROXY ?? process.env.https_proxy;
const SHOTS = process.env.SCREENSHOTS;
const FLOW_TIMEOUT = 240_000;

const server = await preview({ root: APP, logLevel: "warn", preview: { port: 4173, strictPort: true, host: "localhost" } });
const browser = await puppeteer.launch({
  headless: true,
  args: [
    "--no-sandbox",
    NETWORK === "testnet" && PROXY ? `--proxy-server=${PROXY}` : "--no-proxy-server",
    "--disable-background-networking",
    "--disable-component-update",
  ],
});

let failures = 0;
const check = (label, ok, detail = "") => {
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${detail ? `: ${detail}` : ""}`);
};

try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 900 });
  page.on("pageerror", (e) => console.log(`page error: ${e.message}`));
  page.on("console", (m) => m.type() === "error" && console.log(`console: ${m.text()}`));

  /** A platform authenticator (Face ID, Windows Hello…) that always says yes. */
  const addAuthenticator = async (target) => {
    const session = await target.createCDPSession();
    await session.send("WebAuthn.enable");
    const { authenticatorId } = await session.send("WebAuthn.addVirtualAuthenticator", {
      options: {
        protocol: "ctap2",
        transport: "internal",
        hasResidentKey: true,
        hasUserVerification: true,
        isUserVerified: true,
        automaticPresenceSimulation: true,
      },
    });
    return { session, authenticatorId };
  };
  const { session: cdp, authenticatorId } = await addAuthenticator(page);

  const shot = async (name) => SHOTS && (fs.mkdirSync(SHOTS, { recursive: true }), page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true }));

  /** Waits until a step list has steps and none is still running; returns them. */
  const settle = async (testId) => {
    await page.waitForFunction(
      (id) => {
        const list = document.querySelector(`[data-testid="${id}"]`);
        return list && list.children.length > 0 && !list.querySelector('[data-status="active"]');
      },
      { timeout: FLOW_TIMEOUT },
      testId,
    );
    return page.$$eval(`[data-testid="${testId}"] li`, (lis) =>
      lis.map((li) => ({
        status: li.dataset.status,
        text: li.innerText.replace(/\s+/g, " "),
        link: li.querySelector(".step-link a")?.href ?? null,
      })),
    );
  };
  const latestActivity = () => page.$eval('[data-testid="activity"] li', (li) => ({ tone: li.className, text: li.innerText.replace(/\s+/g, " ") }));
  const activityCount = () => page.$$eval('[data-testid="activity"] li', (lis) => lis.length);
  const waitForActivity = async (count) => page.waitForFunction((n) => document.querySelectorAll('[data-testid="activity"] li').length > n, { timeout: FLOW_TIMEOUT }, count);
  const clickByText = async (scope, text) => {
    const button = await page.waitForSelector(`${scope} ::-p-text(${text})`);
    await button.click();
  };
  const setInput = async (selector, value) => {
    await page.$eval(selector, (el) => el.select());
    await page.type(selector, value);
  };
  const balance = () => page.$eval('[data-testid="balance"]', (el) => el.innerText.replace(/\s+/g, " "));
  const waitIdle = () => page.waitForSelector('[data-testid="pay"]:not([disabled])', { timeout: FLOW_TIMEOUT });

  // ----- Start a family with two passkeys -----
  console.log(`network: ${NETWORK}`);
  await page.goto(`http://localhost:4173/?network=${NETWORK}#/`);
  await page.waitForSelector('[data-testid="create-family"]');
  await shot("01-setup");
  await page.click('[data-testid="create-family"]');
  await page.waitForSelector('[data-testid="balance-card"]', { timeout: FLOW_TIMEOUT });
  await page.waitForFunction(() => /500\.00/.test(document.querySelector('[data-testid="balance"]')?.innerText ?? ""), { timeout: 60_000 });
  check("family created with two passkey wallets and 500 XLM", true, await balance());
  const { credentials } = await cdp.send("WebAuthn.getCredentials", { authenticatorId });
  check("the authenticator holds two passkeys", credentials.length === 2, `${credentials.length}`);
  await shot("02-dashboard");

  const pay = async (label, amount, { payer = "Mom", alone = false, expect }) => {
    await waitIdle();
    await clickByText('[data-testid="pay-card"] [role="radiogroup"]', payer);
    await setInput('[data-testid="amount"]', amount);
    const before = await activityCount();
    const button = await page.waitForSelector(alone ? '[data-testid="pay-alone"]:not([disabled])' : '[data-testid="pay"]:not([disabled])', { timeout: 60_000 });
    await button.click();
    const steps = await settle("pay-steps");
    await waitForActivity(before);
    const last = steps.at(-1);
    const outcome = last.status === "done" ? "ok" : "refused";
    check(label, outcome === expect, last.link ?? last.text);
    return steps;
  };

  // ----- Payments -----
  await waitIdle();
  await setInput('[data-testid="amount"]', "60");
  const capVerdict = await page
    .waitForFunction(() => /Needs/.test(document.querySelector('[data-testid="verdict"]')?.innerText ?? "") && document.querySelector('[data-testid="verdict"]').innerText, { timeout: 30_000 })
    .then((h) => h.jsonValue(), () => "no verdict");
  check("60 XLM needs two approvals: over the 50 XLM limit for one payment", /limit for one payment/.test(capVerdict) && /Needs 2/.test(capVerdict), capVerdict);
  await pay("Mom tries 60 XLM alone, over the per-payment limit", "60", { alone: true, expect: "refused" });
  const solo = await pay("Mom pays 50 XLM alone with her passkey", "50", { expect: "ok" });
  check("one passkey approval for a solo payment", solo.filter((s) => / approves with the passkey/.test(s.text)).length === 1);
  await pay("Dad pays 50 XLM alone (same daily allowance)", "50", { payer: "Dad", expect: "ok" });
  await pay("Mom tries 1 XLM alone after the allowance is used", "1", { alone: true, expect: "refused" });
  const shared = await pay("Mom and Dad pay 200 XLM together", "200", { expect: "ok" });
  check("two passkey approvals for a shared payment", shared.filter((s) => / approves with the passkey/.test(s.text)).length === 2);
  const settled = await page
    .waitForFunction(() => /200\.00/.test(document.querySelector('[data-testid="balance"]')?.innerText ?? ""), { timeout: 60_000 })
    .then(() => true, () => false);
  check("balance after paying 300", settled, await balance());
  await shot("03-after-payments");

  // ----- Mom asks Dad, who approves on his own phone from a link -----
  // Dad's phone: a separate browser profile with its own authenticator,
  // holding only Dad's passkey (as if created on, or synced to, his phone).
  // It knows nothing about the family: it reads everything from the link and
  // the chain, and finds Dad's wallet by checking his passkey's signature
  // against the waiting wallets' keys.
  const dadCredentialId = await page.evaluate((net) => {
    const record = JSON.parse(localStorage.getItem(`knotless:${net}:family`));
    return record.members.find((m) => m.name === "Dad").keys[0].credentialId;
  }, NETWORK);
  const toStd = (b64url) => b64url.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (b64url.length % 4)) % 4);
  const laptopKeys = (await cdp.send("WebAuthn.getCredentials", { authenticatorId })).credentials;
  const dadKey = laptopKeys.find((c) => c.credentialId === toStd(dadCredentialId));
  const phone = await browser.createBrowserContext();
  const phonePage = await phone.newPage();
  await phonePage.setViewport({ width: 430, height: 900 });
  phonePage.on("pageerror", (e) => console.log(`phone page error: ${e.message}`));
  const phoneAuth = await addAuthenticator(phonePage);
  await phoneAuth.session.send("WebAuthn.addCredential", { authenticatorId: phoneAuth.authenticatorId, credential: dadKey });

  await waitIdle();
  await clickByText('[data-testid="pay-card"] [role="radiogroup"]', "Mom");
  await setInput('[data-testid="amount"]', "120");
  await (await page.waitForSelector('[data-testid="ask"]:not([disabled])', { timeout: 60_000 })).click();
  const link = await (await page.waitForSelector('[data-testid="open-request"]', { timeout: FLOW_TIMEOUT })).evaluate((a) => a.href);
  check("Mom signs her part and gets a link for Dad", link.includes("#/approve/"), `${link.length} characters`);
  await shot("03b-request");
  await phonePage.goto(link);
  await (await phonePage.waitForSelector('[data-testid="approve-with-passkey"]:not([disabled])', { timeout: 60_000 })).click();
  const done = await phonePage
    .waitForSelector('[data-testid="approve-done"]', { timeout: FLOW_TIMEOUT })
    .then(() => true, () => false);
  const phoneSteps = await phonePage.$$eval('[data-testid="approve-steps"] li', (lis) => lis.map((li) => li.innerText.replace(/\s+/g, " ")));
  check("Dad approves on his phone with his passkey, and his phone pays", done, phoneSteps.at(-1));
  if (SHOTS) await phonePage.screenshot({ path: `${SHOTS}/03c-phone-approval.png`, fullPage: true });
  const seen = await page
    .waitForSelector('[data-testid="request"][data-state="done"]', { timeout: 60_000 })
    .then(() => true, () => false);
  check("Mom's laptop sees the request used", seen);
  const paid120 = await page
    .waitForFunction(() => /80\.00/.test(document.querySelector('[data-testid="balance"]')?.innerText ?? ""), { timeout: 60_000 })
    .then(() => true, () => false);
  check("balance after the linked payment of 120", paid120, await balance());
  await phone.close();

  // ----- Dad moves to a new phone -----
  await waitIdle();
  let before = await activityCount();
  await page.click('[data-testid="new-phone-Dad"]');
  await waitForActivity(before);
  check("Dad moves to a new phone (new passkey added, old one removed)", (await latestActivity()).text.includes("moved to a new phone"), (await latestActivity()).text);
  await waitIdle();
  before = await activityCount();
  await page.click('[data-testid="old-phone-Dad"]');
  await waitForActivity(before);
  const old = await latestActivity();
  check("Dad's old phone is refused by his own wallet", old.tone.includes("refused") && /does not know that key/.test(old.text), old.text);

  // ----- Rule change: needs both -----
  await waitIdle();
  await page.click('[data-testid="change-allowance"]');
  await setInput('input[aria-label="New daily allowance in XLM"]', "150");
  before = await activityCount();
  await clickByText('[data-testid="allowance-card"]', "Approve as");
  await waitForActivity(before);
  check("Mom and Dad (new phone) raise the allowance to 150 XLM", (await latestActivity()).text.includes("changed the daily allowance"), (await latestActivity()).text);
  await page.waitForFunction(() => /of 150/.test(document.querySelector('[data-testid="allowance-left"]')?.innerText ?? ""), { timeout: 60_000 });
  await waitIdle();
  await page.click('[data-testid="change-cap"]');
  await setInput('input[aria-label="New per-payment limit in XLM"]', "60");
  before = await activityCount();
  await clickByText('[data-testid="allowance-card"]', "Approve as");
  await waitForActivity(before);
  check("Mom and Dad raise the per-payment limit to 60 XLM", (await latestActivity()).text.includes("changed the per-payment limit"), (await latestActivity()).text);
  await page.waitForFunction(() => /Up to 60 XLM/.test(document.querySelector('[data-testid="payment-cap-text"]')?.innerText ?? ""), { timeout: 60_000 });
  await pay("Dad pays 55 XLM alone with his new phone", "55", { payer: "Dad", expect: "ok" });
  const final = await page
    .waitForFunction(() => /25\.00/.test(document.querySelector('[data-testid="balance"]')?.innerText ?? ""), { timeout: 60_000 })
    .then(() => true, () => false);
  check("final balance", final, await balance());
  await shot("04-after-rotation");

  const after = await cdp.send("WebAuthn.getCredentials", { authenticatorId });
  console.log(`passkeys: ${after.credentials.map((c) => `sign count ${c.signCount}`).join(", ")}`);

  // ----- Loop Lab -----
  await page.goto(`http://localhost:4173/?network=${NETWORK}#/lab`);
  await page.waitForSelector('[data-testid="run-lab"]');
  await page.click('[data-testid="run-lab"]');
  await page.waitForSelector('[data-testid="lab-result"]', { timeout: FLOW_TIMEOUT });
  const lab = await page.$eval('[data-testid="lab-result"]', (el) => el.innerText.replace(/\s+/g, " "));
  check("Loop Lab: unguarded account drained with zero signatures", /Drained/.test(lab), lab);
  check("Loop Lab: Knotless refused 3 of 3 and Mom's approval worked", /Refused 3 of 3/.test(lab) && /still worked/.test(lab));
  for (const s of await settle("lab-steps")) console.log(`      ${s.status.padEnd(7)} ${s.text}${s.link ? `  ${s.link}` : ""}`);
  await shot("05-loop-lab");
} catch (e) {
  failures++;
  console.log(`FAIL  ${e.message}`);
} finally {
  await browser.close();
  await server.close();
}

console.log(failures === 0 ? "BROWSER E2E: all checks passed" : `BROWSER E2E: ${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
