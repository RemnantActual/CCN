const { ActionRowBuilder, StringSelectMenuBuilder, ButtonBuilder, ButtonStyle } = require("discord.js");
const { zonedTimeToUnix, discordTimestampFromUnix } = require("../../time");
const { setState, getState, clearState } = require("../pendingState");

// All-dropdown date/time picker, no typing anywhere. Split across two
// screens (date, then time) because Discord caps a message at 5 action rows
// and day-of-month alone needs two select menus (Discord caps a single
// select at 25 options, and there are 31 possible days) — month + 2 day
// selects + year + a Continue button is already 5 rows on its own.
const MONTH_SELECT_ID = "mn:timestamp:month";
const DAY_LOW_SELECT_ID = "mn:timestamp:day-low"; // days 1-20
const DAY_HIGH_SELECT_ID = "mn:timestamp:day-high"; // days 21-31
const YEAR_SELECT_ID = "mn:timestamp:year";
const CONTINUE_BUTTON_ID = "mn:timestamp:continue";

const HOUR_SELECT_ID = "mn:timestamp:hour";
const MINUTE_SELECT_ID = "mn:timestamp:minute";
const TIMEZONE_SELECT_ID = "mn:timestamp:timezone";
const GENERATE_BUTTON_ID = "mn:timestamp:generate";
const BACK_BUTTON_ID = "mn:timestamp:back";

const MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December"
];

const TIMEZONES = [
  { name: "Eastern (default)", value: "America/New_York" },
  { name: "Central", value: "America/Chicago" },
  { name: "Mountain", value: "America/Denver" },
  { name: "Pacific", value: "America/Los_Angeles" },
  { name: "UTC", value: "UTC" }
];

const STYLES = [
  { style: "f", label: "Short date/time" },
  { style: "F", label: "Long date/time" },
  { style: "t", label: "Short time" },
  { style: "T", label: "Long time" },
  { style: "d", label: "Short date" },
  { style: "D", label: "Long date" },
  { style: "R", label: "Relative" }
];

// Defaults to "right now" so Generate works with zero clicks if that's all
// you wanted, while every field stays freely changeable before that.
function defaultState() {
  const now = new Date();
  return {
    month: String(now.getMonth()),
    day: String(now.getDate()),
    year: String(now.getFullYear()),
    hour: String(now.getHours()),
    minute: String(Math.round(now.getMinutes() / 5) * 5 % 60).padStart(2, "0"),
    timezone: "America/New_York"
  };
}

function yearOptions(state) {
  const current = new Date().getFullYear();
  return Array.from({ length: 6 }, (_, i) => {
    const y = String(current - 1 + i);
    return { label: y, value: y, default: state.year === y };
  });
}

function dateComponents(state) {
  return [
    new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId(MONTH_SELECT_ID)
        .setPlaceholder("Month...")
        .addOptions(MONTHS.map((name, i) => ({ label: name, value: String(i), default: state.month === String(i) })))
    ),
    new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId(DAY_LOW_SELECT_ID)
        .setPlaceholder("Day (1-20)...")
        .addOptions(
          Array.from({ length: 20 }, (_, i) => {
            const d = String(i + 1);
            return { label: d, value: d, default: state.day === d };
          })
        )
    ),
    new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId(DAY_HIGH_SELECT_ID)
        .setPlaceholder("Day (21-31)...")
        .addOptions(
          Array.from({ length: 11 }, (_, i) => {
            const d = String(i + 21);
            return { label: d, value: d, default: state.day === d };
          })
        )
    ),
    new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder().setCustomId(YEAR_SELECT_ID).setPlaceholder("Year...").addOptions(yearOptions(state))
    ),
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(CONTINUE_BUTTON_ID).setLabel("Continue → pick time").setStyle(ButtonStyle.Primary)
    )
  ];
}

function buildHourOptions(state) {
  return Array.from({ length: 24 }, (_, h) => ({
    label: `${String(h).padStart(2, "0")}:00`,
    value: String(h),
    default: state.hour === String(h)
  }));
}

function buildMinuteOptions(state) {
  return Array.from({ length: 12 }, (_, i) => {
    const m = String(i * 5).padStart(2, "0");
    return { label: m, value: m, default: state.minute === m };
  });
}

function timeComponents(state) {
  return [
    new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder().setCustomId(HOUR_SELECT_ID).setPlaceholder("Hour (24h)...").addOptions(buildHourOptions(state))
    ),
    new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder().setCustomId(MINUTE_SELECT_ID).setPlaceholder("Minute...").addOptions(buildMinuteOptions(state))
    ),
    new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId(TIMEZONE_SELECT_ID)
        .setPlaceholder("Timezone...")
        .addOptions(TIMEZONES.map((tz) => ({ label: tz.name, value: tz.value, default: state.timezone === tz.value })))
    ),
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(BACK_BUTTON_ID).setLabel("← Back to date").setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(GENERATE_BUTTON_ID).setLabel("Generate timestamp").setStyle(ButtonStyle.Success)
    )
  ];
}

function dateSummary(state) {
  const month = state.month !== undefined ? MONTHS[parseInt(state.month, 10)] : "?";
  return `Date: **${month} ${state.day ?? "?"}, ${state.year}**. Pick each field, then Continue.`;
}

function timeSummary(state) {
  return `Time: **${String(state.hour).padStart(2, "0")}:${state.minute} ${state.timezone}**. Pick each field, then Generate.`;
}

async function start(interaction) {
  const state = defaultState();
  const payload = { content: dateSummary(state), components: dateComponents(state) };

  setState(interaction.message.id, state);
  return interaction.update(payload);
}

function handleDateSelect(field) {
  return (interaction) => {
    const state = setState(interaction.message.id, { [field]: interaction.values[0] });
    return interaction.update({ content: dateSummary(state), components: dateComponents(state) });
  };
}

function handleTimeSelect(field) {
  return (interaction) => {
    const state = setState(interaction.message.id, { [field]: interaction.values[0] });
    return interaction.update({ content: timeSummary(state), components: timeComponents(state) });
  };
}

function handleContinue(interaction) {
  const state = getState(interaction.message.id);
  return interaction.update({ content: timeSummary(state), components: timeComponents(state) });
}

function handleBack(interaction) {
  const state = getState(interaction.message.id);
  return interaction.update({ content: dateSummary(state), components: dateComponents(state) });
}

function handleGenerate(interaction) {
  const state = getState(interaction.message.id);
  clearState(interaction.message.id);

  const monthIndex = parseInt(state.month, 10);
  const day = parseInt(state.day, 10);
  const year = parseInt(state.year, 10);
  const hour = parseInt(state.hour, 10);
  const minute = parseInt(state.minute, 10);
  const timeZone = state.timezone;

  const unixSeconds = zonedTimeToUnix(year, monthIndex, day, hour, minute, timeZone);
  if (unixSeconds === null) {
    return interaction.update({ content: `"${MONTHS[monthIndex]} ${day}, ${year}" isn't a valid date.`, components: [] });
  }

  const lines = STYLES.map(({ style, label }) => {
    const tag = discordTimestampFromUnix(unixSeconds, style);
    return `**${label}:** ${tag} — \`${tag}\``;
  });

  return interaction.update({
    content: `Timestamp for ${MONTHS[monthIndex]} ${day}, ${year} ${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")} (${timeZone}):\n\n${lines.join("\n")}`,
    components: []
  });
}

module.exports = {
  MONTH_SELECT_ID,
  DAY_LOW_SELECT_ID,
  DAY_HIGH_SELECT_ID,
  YEAR_SELECT_ID,
  CONTINUE_BUTTON_ID,
  HOUR_SELECT_ID,
  MINUTE_SELECT_ID,
  TIMEZONE_SELECT_ID,
  GENERATE_BUTTON_ID,
  BACK_BUTTON_ID,
  start,
  handleMonthSelect: handleDateSelect("month"),
  handleDayLowSelect: handleDateSelect("day"),
  handleDayHighSelect: handleDateSelect("day"),
  handleYearSelect: handleDateSelect("year"),
  handleContinue,
  handleHourSelect: handleTimeSelect("hour"),
  handleMinuteSelect: handleTimeSelect("minute"),
  handleTimezoneSelect: handleTimeSelect("timezone"),
  handleBack,
  handleGenerate,
  TIMEZONES,
  STYLES
};
