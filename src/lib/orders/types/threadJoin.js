// Shared start hook for order types that watch a channel's messages (reply,
// image). Network I/O: call after acking. Discord only delivers plain thread
// messages to thread members; a non-member bot sees just the replies/pings
// that pull it in. Join so every message counts. Returns a warning or null.
async function joinIfThread(client, order) {
  const channel = await client.channels.fetch(order.target.channelId).catch(() => null);
  if (!channel) return `I can't see <#${order.target.channelId}>, so messages there won't count.`;
  if (!channel.isThread() || channel.joined) return null;
  const ok = await channel.join().then(
    () => true,
    () => false
  );
  return ok ? null : `I couldn't join <#${channel.id}>. Add me to the thread (or give me Manage Threads), or only replies to me will count.`;
}

module.exports = { joinIfThread };
