/**
 * questTasks.js
 * The Discord Quest task types the engine can run, in ONE place so the engine
 * (questEngine.js) and the settings/UI (questSettings.js) share a single source —
 * and so a test that stubs questEngine still sees the real list. No logic here,
 * just the catalog + its English labels for the toggles on /quests.
 */

const SUPPORTED_TASKS = [
    "WATCH_VIDEO",
    "WATCH_VIDEO_ON_MOBILE",
    "PLAY_ON_DESKTOP",
    "PLAY_ON_XBOX",
    "PLAY_ON_PLAYSTATION",
    "PLAY_ACTIVITY",
    "ACHIEVEMENT_IN_ACTIVITY",
];

// A plain English label per type for the "Quest types" switches. A type added above
// without a label here shows with its raw name until one is added.
const TASK_TYPE_LABELS = {
    WATCH_VIDEO: "Watch video",
    WATCH_VIDEO_ON_MOBILE: "Watch video (mobile)",
    PLAY_ON_DESKTOP: "Play on desktop",
    PLAY_ON_XBOX: "Play on Xbox",
    PLAY_ON_PLAYSTATION: "Play on PlayStation",
    PLAY_ACTIVITY: "Play activity",
    ACHIEVEMENT_IN_ACTIVITY: "Achievement in activity",
};

const TASK_TYPES = SUPPORTED_TASKS.map((type) => ({ type, label: TASK_TYPE_LABELS[type] || type }));

module.exports = { SUPPORTED_TASKS, TASK_TYPES };
