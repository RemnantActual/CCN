// Manual: something done outside Discord. Members press "I did it" on the
// announcement and an admin approves the claim (see ../claims.js).
const MAX_TASK = 1000;

module.exports = {
  key: "manual",
  label: "Manual (done outside Discord)",
  target: "text",
  claimable: true,
  maxTask: MAX_TASK,
  parseTask(text) {
    const task = (text ?? "").trim();
    if (!task) return { error: "Describe what members have to do." };
    if (task.length > MAX_TASK) return { error: `Keep the task under ${MAX_TASK} characters.` };
    return { target: { task } };
  },
  describe: (target) => `${target.task}\n\nDone it? Press **I did it** below. An admin checks each claim before it pays.`
};
