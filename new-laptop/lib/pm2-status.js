// Reads `pm2 jlist` on stdin and prints one process's key fields as JSON
// (or `null`). Usage: pm2 jlist | node pm2-status.js <name>
let input = "";
process.stdin.on("data", (d) => (input += d));
process.stdin.on("end", () => {
  // pm2 can print daemon-spawn banners before the JSON line, and PowerShell
  // may prepend a BOM when piping into a native command.
  const line = input.replace(/﻿/g, "").split(/\r?\n/).filter((l) => l.startsWith("[")).pop() || "[]";
  let list = [];
  try {
    list = JSON.parse(line);
  } catch {}
  const p = list.find((x) => x.name === process.argv[2]);
  if (!p) return console.log("null");
  const env = p.pm2_env || {};
  console.log(JSON.stringify({
    pid: p.pid,
    status: env.status,
    restarts: env.restart_time,
    uptime: env.pm_uptime,
    out: env.pm_out_log_path,
    err: env.pm_err_log_path
  }));
});
