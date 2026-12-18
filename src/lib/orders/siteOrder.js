const orders = require("./orders");
const site = require("../site");
const { TOKENS } = require("../tokens");

// Keeps the message board page showing the active /a Order, in the scrolling bar
// under its header. The order is one issue there, made when it goes live and
// closed when it ends. tick() runs every minute, so whatever happens to an order
// (posted, ended, cancelled, expired, or the bot or GitHub was down at the time)
// the page catches up; sync() does the same right away.

const RETRY_MS = 10 * 60 * 1000;

// The page is public and outside Discord, so mentions become plain names there.
function plain(client, text) {
  return text
    .replace(/<#(\d+)>/g, (_, id) => {
      const name = client.channels.cache?.get(id)?.name;
      return name ? `#${name}` : "a channel in the server";
    })
    .replace(/<@&\d+>/g, "a role")
    .replace(/<@!?\d+>/g, "a member")
    .replace(/<a?:(\w+):\d+>/g, ":$1:")
    .replace(/<t:(\d+)(?::\w)?>/g, (_, s) => `${new Date(s * 1000).toISOString().slice(0, 16).replace("T", " ")} UTC`);
}

function contentFor(client, order) {
  // A manual order's own description points at the button under the Discord post.
  const task = order.type === "manual" ? order.target.task : orders.describeOrder(order);
  const reward = TOKENS.filter((t) => order.reward[t.key] > 0).map((t) => `${order.reward[t.key]} ${t.label}`).join(" + ");
  return {
    order: String(order.id),
    title: `#${order.id}`,
    body: `${plain(client, task)}\n\nReward: ${reward}`,
    due: order.deadline_at ? `${order.deadline_at.slice(0, 16).replace(" ", "T")}Z` : null,
    // The board's faction colours while it's up; this wins over a Front post on the page.
    front: order.front ?? null
  };
}

// The order to show, or null. One whose poll or thread is still being made isn't up yet.
function wanted(client) {
  const order = orders.getActiveOrder();
  return order && !order.target.pending ? contentFor(client, order) : null;
}

let shown; // what the page has, as JSON; undefined until the first look
let last = null; // the issue we last made, as GitHub's list can lag behind it
let retryAt = 0;
let problem = null;

async function reconcile(client) {
  const want = wanted(client);
  const key = JSON.stringify(want);
  if (key === shown) return;
  const up = await site.listOrders();
  if (last && !up.some((o) => o.id === last.id)) up.push(last);
  const current = want && up.find((o) => o.order === want.order);
  // Old ones go first, so two orders are never up together.
  for (const old of up) if (old !== current) await site.remove(old.id);
  last = want ? { id: await site.saveOrder(current?.id, want), order: want.order } : null;
  shown = key;
}

// One at a time, so the sweep and a button press can't both make the issue.
let queue = Promise.resolve();
function sync(client) {
  if (!site.isConnected()) return Promise.resolve({ connected: false, problem: null });
  const job = queue.then(() => reconcile(client)).then(
    () => { problem = null; retryAt = 0; },
    (err) => {
      if (err.message !== problem) console.warn(`Order didn't reach the website: ${err.message}`);
      problem = err.message;
      retryAt = Date.now() + RETRY_MS;
    }
  ).then(() => ({ connected: true, problem }));
  queue = job;
  return job;
}
const tick = (client) => (Date.now() < retryAt ? Promise.resolve() : sync(client));

const status = () => ({ problem });
const forget = () => { shown = undefined; last = null; retryAt = 0; problem = null; }; // for tests

module.exports = { sync, tick, status, forget, contentFor };
