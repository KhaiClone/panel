// ─────────────────────────────────────────────────────────────────────────────
//  Tools — small features that do not earn a page (and a sidebar slot) of their
//  own. They all live behind the one "Tools" entry: a card each on /tools, the
//  tool itself on /tools/<id>. The sidebar stays the same size however many
//  there are.
//
//  Adding one = one entry here:
//    {
//      id: "word-count",              // URL: /tools/word-count — never rename, links break
//      title: "Word count",           // card + header (English, rule 29)
//      description: "One line on what it does.",
//      icon: "fileText",              // a name from components/ui/Icon.jsx
//      component: lazy(() => import("./WordCount")),
//    }
//  A tool that needs the server gets its own router (/api/tools/<id>) mounted
//  with authMiddleware.
//
//  Owner only for now: /tools has no staff key, so staff never see the section
//  (context/access.js). A tool staff should use needs a key in BOTH
//  context/access.js STAFF_PAGES and server/services/staffService.js PAGES.
// ─────────────────────────────────────────────────────────────────────────────

import { lazy } from "react";

export const TOOLS = [
    {
        id: "bot-token",
        title: "Bot token check",
        description: "Is a Discord bot token still alive, whose bot is it, its intents and servers.",
        icon: "shieldCheck",
        component: lazy(() => import("./BotTokenCheck")),
    },
    {
        id: "bot-invite",
        title: "Bot invite link",
        description: "Build a link that adds a bot to a server, from its ID, with the permissions you tick.",
        icon: "plug",
        component: lazy(() => import("./BotInvite")),
    },
];

export const toolById = (id) => TOOLS.find((t) => t.id === id) || null;
